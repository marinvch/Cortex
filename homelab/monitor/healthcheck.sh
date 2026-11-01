#!/bin/bash
# healthcheck.sh — Tier 1 здравна проверка за Pi 4 / CasaOS
#
# Чист bash. НЕ вика LLM. Консумация: няколко MB и под секунда CPU.
# Ескалира към Tier 2 (claude -p) САМО когато аномалия се потвърди
# DEBOUNCE поредни пъти И cooldown-ът е изтекъл.
#
# Модел на debounce-а е взет от qbit-watchdog.sh — доказан на тази машина.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$BASE/config.env"

# Код и конфигурация живеят в BASE; състоянието и логовете — в RUNTIME. По
# подразбиране са едно място (поведението отпреди 2026-09-23). Когато кодът се
# вика от репото, cron подава HOMELAB_RUNTIME=~/claude-monitor, иначе скриптът
# тихо губи отпечатъците и debounce броячите си — виж tools/test/runtime-split.test.sh.
RUNTIME="${HOMELAB_RUNTIME:-$BASE}"
LOGDIR="$RUNTIME/logs"; STATEDIR="$RUNTIME/state"
mkdir -p "$LOGDIR" "$STATEDIR"
LOG="$LOGDIR/healthcheck-$(date +%F).log"

ts(){ date '+%Y-%m-%d %H:%M:%S'; }
log(){ echo "$(ts) $*" >> "$LOG"; }

ISSUES=()
add(){ ISSUES+=("$1"); }
# сравнение на числа с плаваща запетая (bash не може)
gt(){ awk -v a="$1" -v b="$2" 'BEGIN{exit !(a>b)}'; }

# ═══ ТЕРМАЛНИ ═══════════════════════════════════════════════════════════
TEMP="$(vcgencmd measure_temp 2>/dev/null | tr -dc '0-9.')"
if [ -n "$TEMP" ]; then
  gt "$TEMP" "$TEMP_CRIT" && add "КРИТИЧНО: температура ${TEMP}°C > ${TEMP_CRIT}°C"
  if ! gt "$TEMP" "$TEMP_CRIT" && gt "$TEMP" "$TEMP_WARN"; then
    add "температура ${TEMP}°C > ${TEMP_WARN}°C (пасивно охлаждане)"
  fi
fi

# Битове 0-3 = throttling В МОМЕНТА. Битове 16-19 = случило се от boot насам.
# Алармираме само за текущо — иначе един стар епизод алармира вечно.
THR_RAW="$(vcgencmd get_throttled 2>/dev/null | cut -d= -f2)"
if [ -n "$THR_RAW" ]; then
  THR_NOW=$(( THR_RAW & 0xF ))
  [ "$THR_NOW" -ne 0 ] && add "SoC throttle-ва В МОМЕНТА (get_throttled=$THR_RAW)"
fi

# ═══ НЕЧИСТО СПИРАНЕ ════════════════════════════════════════════════════
# 2026-07-21: машината падна в 16:46 без нито един ред в журнала — открихме
# го случайно, часове по-късно. Нечистият рестарт е СЪБИТИЕ, не състояние:
# засича се веднъж на буут, но находката се повтаря UNCLEAN_BOOT_REPEAT
# проверки, за да преживее DEBOUNCE — иначе никога не би ескалирала.
BOOT_ID=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
BOOT_F="$STATEDIR/last-boot-id"
UNCLEAN_F="$STATEDIR/unclean-boot-pending"
UNCLEAN_CAUSE_F="$STATEDIR/unclean-boot-cause"
# 2026-09-30: регистърът PM_RSTS казва ЗАЩО е рестартът, но важи само за
# текущия буут и следващият го презаписва — затова се чете веднага. На 26.09
# беше 0x1000 (power-on reset: захранването е изчезнало); watchdog или
# софтуерен reboot дава бит 0x20. Без него 24.09 остана недоказуем.
rsts_cause() {
  local hex v
  hex=$(od -An -tx1 /proc/device-tree/chosen/bootloader/rsts 2>/dev/null | tr -d ' \n')
  [ -n "$hex" ] || { echo "причина: неизвестна (няма rsts)"; return; }
  v=$(( 16#$hex ))
  if (( v & 0x20 )); then echo "причина: rsts=0x$hex — watchdog/reboot (забиване или софтуерен рестарт)"
  elif (( v & 0x1000 )); then echo "причина: rsts=0x$hex — power-on reset (захранването е изчезнало: контакт, кабел, хъб)"
  else echo "причина: rsts=0x$hex — непозната"; fi
}
if [ -n "$BOOT_ID" ] && [ "$BOOT_ID" != "$(cat "$BOOT_F" 2>/dev/null || echo)" ]; then
  echo "$BOOT_ID" > "$BOOT_F"
  # `last` върви от най-ново към най-старо, значи редът ПОД текущия буут е
  # краят на предишния. Има ли там "shutdown" — спирането е било нормално.
  # Празен ред (ротирал wtmp, първи буут) броим за чист, за да няма фалшива тревога.
  case "$(last -x reboot shutdown 2>/dev/null | sed -n 2p | awk '{print $1}')" in
    shutdown|"") log "нов буут след нормално спиране" ;;
    *) echo "$UNCLEAN_BOOT_REPEAT" > "$UNCLEAN_F"
       rsts_cause > "$UNCLEAN_CAUSE_F"
       log "ЗАСЕЧЕН НЕЧИСТ РЕСТАРТ — предишният буут е свършил без спиране; $(cat "$UNCLEAN_CAUSE_F")" ;;
  esac
fi
UNCLEAN=$(cat "$UNCLEAN_F" 2>/dev/null || echo 0)
if [ "${UNCLEAN:-0}" -gt 0 ]; then
  echo $(( UNCLEAN - 1 )) > "$UNCLEAN_F"
  add "НЕЧИСТ РЕСТАРТ: машината е паднала без нормално спиране, вдигнала се е в $(uptime -s), $(cat "$UNCLEAN_CAUSE_F" 2>/dev/null || echo 'причина: незаписана') (виж 'journalctl -b -1 -k | tail -40' — търси brcmf/-110, USB reset, undervoltage)"
fi

# ═══ WiFi / SDIO ШИНА ═══════════════════════════════════════════════════
# 2026-07-21: двата срива (16:46 и 18:19) започнаха ЕДНАКВО и се разпознават
# 45 минути преди машината да забие:
#   mmc1: Timeout waiting for hardware interrupt
#   brcmfmac: mmc_submit_one: CMD53 sg block write failed -110
#   brcmfmac: brcmf_sdio_readshared: invalid sdpcm_shared address 0x00000000
# Последният ред значи, че фърмуерът на BCM4345 е МЪРТЪВ. brcmfmac няма
# механизъм да го рестартира — мрежата остава мъртва до рестарт на машината.
# НЕ действаме автоматично (reload на модула може да не се върне и да
# отреже достъпа) — само алармираме, докато още има мрежа да го изпрати.
#
# 2026-08-30: машината мина на кабел (eth0, 192.168.1.10). wl* интерфейс вече
# НЯМА, значи този блок не може да сработи и всеки journalctl тук е чиста
# загуба на 96 извиквания на ден. Не го трием — заграждаме го с проверка за
# наличен wl* интерфейс, за да се събуди сам, ако WiFi някога се върне.
WIFI_IF=$(ls /sys/class/net 2>/dev/null | grep -m1 '^wl')
if [ -n "$WIFI_IF" ]; then
  WIFI_LOG=$(journalctl -k --since "-${WIFI_SDIO_WINDOW_MIN} min" --no-pager 2>/dev/null)
  if echo "$WIFI_LOG" | grep -q 'sdpcm_shared address 0x00000000'; then
    add "КРИТИЧНО: WiFi фърмуерът е МЪРТЪВ (brcmf_sdio_readshared) — няма да се възстанови сам и е предвестник на забиване; нужен е рестарт"
  else
    SDIO_ERR=$(echo "$WIFI_LOG" | grep -cE 'mmc[0-9]+: Timeout waiting for hardware interrupt|CMD53 sg block|brcmf_sdio_txfail|failed w/status -110')
    [ "${SDIO_ERR:-0}" -gt 0 ] && \
      add "SDIO шината към WiFi чипа дава грешки — $SDIO_ERR за ${WIFI_SDIO_WINDOW_MIN} мин (виж 'journalctl -k -S -${WIFI_SDIO_WINDOW_MIN}min | grep -E \"mmc|brcmf\"')"
  fi
fi

# ═══ ПАМЕТ ══════════════════════════════════════════════════════════════
MEM_AVAIL=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
[ "$MEM_AVAIL" -lt "$MEM_AVAIL_MIN_MB" ] && \
  add "свободна RAM ${MEM_AVAIL}MB < ${MEM_AVAIL_MIN_MB}MB"

SWAP_TOTAL=$(awk '/SwapTotal/{print $2}' /proc/meminfo)
SWAP_FREE=$(awk '/SwapFree/{print $2}' /proc/meminfo)
SWAP_PCT=0
[ "$SWAP_TOTAL" -gt 0 ] && SWAP_PCT=$(( (SWAP_TOTAL-SWAP_FREE)*100/SWAP_TOTAL ))
# 2026-09-05: swap % САМ ПО СЕБЕ СИ не е сигнал на zram машина. На 21.08 swap
# стоя 99-100% цял ден (70 находки, 19 ескалации), а MemAvailable не падна под
# 2252 MB. Нула OOM събития за 30 дни. Затова алармата е ГАТИРАНА: звъни само
# ако swap е висок И наличната памет е под гейта.
if [ "$SWAP_PCT" -gt "$SWAP_PCT_MAX" ] && [ "$MEM_AVAIL" -lt "${SWAP_MEM_GATE_MB:-800}" ]; then
  # Подаваме и виновниците. Tier 2 иначе хаби ходове да ги търси сам.
  TOPMEM=$(ps -eo comm,rss --sort=-rss --no-headers 2>/dev/null | head -3 \
           | awk '{printf "%s(%dMB) ", $1, $2/1024}')
  add "swap ${SWAP_PCT}% зает (>${SWAP_PCT_MAX}%) ПРИ mem_avail ${MEM_AVAIL}MB (<${SWAP_MEM_GATE_MB:-800}MB); най-лакоми: $TOPMEM"
fi

# ═══ OOM ════════════════════════════════════════════════════════════════
# 2026-09-05: swap% беше единственият сигнал за памет и се оказа шум. OOM е
# истинското събитие, а досега изобщо не се следеше. Еднократно е, затова се
# повтаря OOM_REPEAT проверки по модела на нечистия рестарт — иначе никога
# няма да мине DEBOUNCE.
OOM_F="$STATEDIR/oom-pending"
OOM_LOG=$(journalctl -k --since "-${OOM_WINDOW_MIN:-20} min" --no-pager 2>/dev/null)
OOM_HITS=$(echo "$OOM_LOG" | grep -cE 'oom-kill|Out of memory: Killed process|oom_reaper' || true)
if [ "${OOM_HITS:-0}" -gt 0 ]; then
  OOM_VICTIM=$(echo "$OOM_LOG" | grep -oE 'Killed process [0-9]+ \([^)]+\)' | tail -1)
  echo "${OOM_REPEAT:-3}" > "$OOM_F"
  log "ЗАСЕЧЕН OOM — $OOM_HITS реда за ${OOM_WINDOW_MIN:-20} мин ($OOM_VICTIM)"
fi
OOM_PEND=$(cat "$OOM_F" 2>/dev/null || echo 0)
if [ "${OOM_PEND:-0}" -gt 0 ]; then
  echo $(( OOM_PEND - 1 )) > "$OOM_F"
  add "КРИТИЧНО: OOM killer е убивал процеси (виж 'journalctl -k -S -${OOM_WINDOW_MIN:-20}min | grep -i oom')"
fi

# ═══ НАТОВАРВАНЕ ════════════════════════════════════════════════════════
LOAD1=$(cut -d' ' -f1 /proc/loadavg)
gt "$LOAD1" "$LOAD_MAX" && add "load average $LOAD1 > $LOAD_MAX (4 ядра)"

# ═══ ДИСК ═══════════════════════════════════════════════════════════════
D_ROOT=$(df -P / | awk 'NR==2{gsub(/%/,"",$5); print $5}')
[ "$D_ROOT" -gt "$DISK_ROOT_PCT_MAX" ] && \
  add "SD карта / е ${D_ROOT}% пълна (>${DISK_ROOT_PCT_MAX}%)"

if mountpoint -q /mnt/RAID_Storage 2>/dev/null; then
  D_RAID=$(df -P /mnt/RAID_Storage | awk 'NR==2{gsub(/%/,"",$5); print $5}')
  [ "$D_RAID" -gt "$DISK_RAID_PCT_MAX" ] && \
    add "RAID е ${D_RAID}% пълен (>${DISK_RAID_PCT_MAX}%)"

  # Тенденция. Голият праг мълчи на 89% и крещи на 91% — на масив от 916 GB
  # това е предупреждение от дни, не от седмици. Масивът мина 74% (20.08) →
  # 75% (30.08) → 84% (13.09) без нито едно известие, защото история на
  # стойността никога не се е пазила. Прагът остава непроменен; това е
  # ОТДЕЛНА, по-ранна находка.
  if [ -r "$BASE/lib-disk-trend.sh" ]; then
    # shellcheck disable=SC1091
    . "$BASE/lib-disk-trend.sh"
    disk_trend_record "$STATEDIR/disk-history.tsv" "$(date +%F)" "$D_RAID"
    D_LEFT=$(disk_trend_days_left "$STATEDIR/disk-history.tsv" \
               "$D_RAID" "$DISK_RAID_PCT_MAX" "${DISK_TREND_MIN_SPAN_DAYS:-7}")
    if [ -n "$D_LEFT" ] && [ "$D_LEFT" -le "${DISK_RAID_PROJECT_DAYS:-30}" ]; then
      add "RAID е ${D_RAID}% пълен и расте — по темпото от последните седмици стига ${DISK_RAID_PCT_MAX}% след ~${D_LEFT} дни"
    fi
  fi
else
  add "КРИТИЧНО: /mnt/RAID_Storage не е монтиран"
fi

# ═══ RAID ЗДРАВЕ ════════════════════════════════════════════════════════
# Евтино, но най-важната проверка — деградирал масив е тих до втория отказ.
if [ -r /proc/mdstat ]; then
  MD_STATE=$(grep -oE '\[[U_]+\]' /proc/mdstat | head -1)
  case "$MD_STATE" in
    *_*) add "КРИТИЧНО: RAID е ДЕГРАДИРАЛ — $MD_STATE" ;;
    "")  add "КРИТИЧНО: md0 не се вижда в /proc/mdstat" ;;
  esac
  grep -qE 'resync|recovery' /proc/mdstat && \
    add "RAID се ресинхронизира (очаквано след нечисто спиране)"
fi

# ═══ ТИХО РАЗМИНАВАНЕ НА ОГЛЕДАЛАТА ═════════════════════════════════════
# 2026-07-21: sda върна СТАРА версия на блок от inode таблицата, а масивът
# показваше [UU] — „напълно здрав". Деградацията се вижда, разминаването НЕ.
# Брои се само след checkarray; по време на sync стойността е безсмислена.
SYNC_ACT=$(cat /sys/block/md0/md/sync_action 2>/dev/null || echo idle)
if [ "$SYNC_ACT" = "idle" ]; then
  MISMATCH=$(cat /sys/block/md0/md/mismatch_cnt 2>/dev/null || echo 0)
  [ "${MISMATCH:-0}" -gt 0 ] && \
    add "КРИТИЧНО: огледалата на md0 се разминават — mismatch_cnt=$MISMATCH (НЕ пускай repair, виж паметта)"
  # 2026-09-05: публикуваме СТОЙНОСТТА като отделен retained топик. Дотук
  # числото живееше само вътре в текста на находката, затова бутонът „Заспи"
  # в телефона пишеше value='*' — заглушаваше 24ч независимо дали е 3840 или
  # 50000. Със свой топик HA може да направи сензор и потвърждението да се
  # върже за конкретното число. Само публикуване; никой още не го чете.
  "$BASE/publish-metric.sh" "$MQTT_TOPIC_MISMATCH" "${MISMATCH:-0}" || true
fi

# ═══ EXT4 ГРЕШКИ ════════════════════════════════════════════════════════
# Броячът в суперблока оцелява рестарти и се нулира само от e2fsck, затова
# следим РАСТЕЖ спрямо запомнената база, не абсолютната стойност.
EXT4_ERR=$(cat /sys/fs/ext4/md0/errors_count 2>/dev/null || echo 0)
EXT4_BASE_F="$STATEDIR/ext4-errors-baseline"
EXT4_BASE=$(cat "$EXT4_BASE_F" 2>/dev/null || echo "$EXT4_ERR")
# 2026-09-05: базата се презаписваше на ВСЯКО пускане, включително това, което
# току-що е докладвало растеж. Находката живееше една проверка, streak стигаше
# 1, DEBOUNCE=2 никога не се удовлетворяваше — ext4 грешка НЕ МОЖЕШЕ да стигне
# до телефона. Случи се реално на 2026-08-29 16:10 (0 → 1, изчезна до 16:22).
# Затова базата се движи само когато НЯМА растеж, т.е. след e2fsck нулиране.
if [ "${EXT4_ERR:-0}" -gt "${EXT4_BASE:-0}" ]; then
  add "КРИТИЧНО: НОВИ ext4 грешки по md0 — ${EXT4_BASE} → ${EXT4_ERR}"
else
  echo "$EXT4_ERR" > "$EXT4_BASE_F"
fi

# ═══ DOCKER КОНТЕЙНЕРИ ══════════════════════════════════════════════════
if docker info >/dev/null 2>&1; then
  while IFS='|' read -r name state status; do
    [ -z "$name" ] && continue
    [ "$state" != "running" ] && add "контейнер '$name' не работи (state=$state)"
    case "$status" in *unhealthy*) add "контейнер '$name' е UNHEALTHY" ;; esac
  done < <(docker ps -a --format '{{.Names}}|{{.State}}|{{.Status}}')

  # Crash-loop: сравняваме RestartCount с предишното пускане.
  # Всичките 25 контейнера са unless-stopped, значи Docker сам ги вдига —
  # растящ брояч е единственият сигнал, че нещо циклично пада.
  RC_NOW="$STATEDIR/restart-counts"; RC_PREV="$STATEDIR/restart-counts.prev"
  [ -f "$RC_NOW" ] && mv "$RC_NOW" "$RC_PREV"
  docker ps -a --format '{{.Names}}' | while read -r n; do
    echo "$n $(docker inspect --format '{{.RestartCount}}' "$n" 2>/dev/null || echo 0)"
  done > "$RC_NOW"

  # 2026-09-12: единичен рестарт е СЪБИТИЕ, не състояние — RC_PREV се мести
  # безусловно на всяко пускане, значи делтата се вижда само ЕДНА проверка и
  # изчезва, същият клас като ext4 грешката преди 05.09 поправката. Модел
  # идентичен на UNCLEAN_BOOT_REPEAT/OOM_REPEAT, но с TSV pending файл вместо
  # единичен брояч — няколко контейнера могат да crash-loop-ват едновременно
  # и общ брояч би ги слял.
  CRASH_PEND_F="$STATEDIR/crash-loop-pending"
  CRASH_PEND_NEW="$STATEDIR/crash-loop-pending.new"
  : > "$CRASH_PEND_NEW"
  if [ -f "$RC_PREV" ]; then
    while read -r n cnt; do
      prev=$(awk -v k="$n" '$1==k{print $2}' "$RC_PREV")
      [ -z "$prev" ] && continue
      if [ "$cnt" -gt "$prev" ]; then
        printf '%s\t%s\t%s\n' "$n" "${CRASH_LOOP_REPEAT:-3}" \
          "контейнер '$n' се е рестартирал $((cnt-prev))× от последната проверка (crash-loop?)" \
          >> "$CRASH_PEND_NEW"
      fi
    done < "$RC_NOW"
  fi
  # Пренасяме стари редове само ако контейнерът: (а) не е току-що засечен
  # по-горе — иначе би получил двойно нулиране на REPEAT в едно пускане,
  # (б) все още съществува — иначе трупаме боклук след премахнат контейнер,
  # (в) има остатък >1 след намаляване с ЕДНО на това пускане, не на ред.
  if [ -r "$CRASH_PEND_F" ]; then
    while IFS=$'\t' read -r n rep msg; do
      [ -z "$n" ] && continue
      case "${rep:-}" in ''|*[!0-9]*) rep=0 ;; esac
      awk -F'\t' -v k="$n" '$1==k{f=1} END{exit !f}' "$CRASH_PEND_NEW" && continue
      docker inspect "$n" >/dev/null 2>&1 || continue
      [ "$rep" -gt 1 ] && printf '%s\t%s\t%s\n' "$n" "$((rep-1))" "$msg" >> "$CRASH_PEND_NEW"
    done < "$CRASH_PEND_F"
  fi
  mv "$CRASH_PEND_NEW" "$CRASH_PEND_F"
  if [ -s "$CRASH_PEND_F" ]; then
    while IFS=$'\t' read -r _ _ msg; do add "$msg"; done < "$CRASH_PEND_F"
  fi
else
  add "КРИТИЧНО: Docker daemon не отговаря"
fi

# ═══ SYSTEMD ════════════════════════════════════════════════════════════
FAILED=$(systemctl --failed --no-legend --plain 2>/dev/null | awk '{print $1}' | tr '\n' ' ')
[ -n "${FAILED// /}" ] && add "провалени systemd услуги: $FAILED"

# Услуга в безкраен цикъл на рестартиране НЕ се вижда от `systemctl --failed`:
# тя е в SubState=auto-restart, тоест „вечно стартираща", а не „провалена".
# 2026-07-21: rclone.service се рестартираше на всеки 10с — 537 пъти за буут,
# напълно невидим за монитора, докато не го намерихме на ръка в журнала.
# Кратък легитимен рестарт се хваща от DEBOUNCE (2 проверки през 15 мин).
RESTARTING=$(systemctl list-units --type=service --state=auto-restart \
             --no-legend --plain 2>/dev/null | awk '{print $1}')
if [ -n "$RESTARTING" ]; then
  LOOPLIST=$(for u in $RESTARTING; do
               printf '%s(%s рестарта) ' "$u" "$(systemctl show "$u" -p NRestarts --value 2>/dev/null || echo '?')"
             done)
  add "systemd услуги в цикъл на рестартиране: $LOOPLIST"
fi

# ═══ РАЗДУТИ DOCKER ЛОГОВЕ ══════════════════════════════════════════════
# Изисква sudo (директорията е root-only). Ако няма — просто пропускаме.
if sudo -n true 2>/dev/null; then
  # Разрешаваме id-то до име на контейнер още тук. Tier 2 няма право на
  # 'find' (има -delete и -exec), затова фактите му се подават наготово.
  BIGLIST=$(sudo -n find /var/lib/docker/containers -name '*-json.log' \
            -size +"${DOCKER_LOG_MAX_MB}"M -printf '%s %h\n' 2>/dev/null \
            | while read -r sz dir; do
                cid="$(basename "$dir")"
                nm="$(docker inspect --format '{{.Name}}' "$cid" 2>/dev/null | tr -d '/')"
                echo -n "${nm:-$cid}=$((sz/1048576))MB "
              done)
  [ -n "$BIGLIST" ] && add "раздути docker логове (износват SD картата): $BIGLIST"
fi

# ═══ ЪПДЕЙТИ (веднъж дневно, кеширано между проверките) ═════════════════
APT_STAMP="$STATEDIR/apt-last-check"
APT_COUNT_F="$STATEDIR/apt-security-count"
NOW_EPOCH=$(date +%s)
APT_PREV=$(cat "$APT_STAMP" 2>/dev/null || echo 0)
if [ $(( NOW_EPOCH - APT_PREV )) -gt $(( APT_CHECK_HOURS * 3600 )) ]; then
  echo "$NOW_EPOCH" > "$APT_STAMP"
  # Репото е "oldstable-security" на тази машина. Търсим суфикса "-security"
  # в полето за репо, а не думата навсякъде — иначе пакет с "security" в
  # името дава фалшиво съвпадение.
  UPG=$(apt list --upgradable 2>/dev/null | tail -n +2 \
        | cut -d' ' -f1 | cut -d/ -f2 | grep -c -- '-security' || true)
  echo "${UPG:-0}" > "$APT_COUNT_F"
fi
# 2026-09-05: находката се преиздава от кеша при ВСЯКА проверка. Преди това
# UPG се смяташе само веднъж на 24ч, находката се появяваше за ЕДНА проверка,
# streak стигаше 1 при DEBOUNCE=2 и се нулираше — чакащ ъпдейт за сигурност
# НИКОГА не стигаше до известие. Скъпата команда пак се пуска веднъж дневно.
UPG_CACHED=$(cat "$APT_COUNT_F" 2>/dev/null || echo 0)
[ "${UPG_CACHED:-0}" -gt 0 ] && add "$UPG_CACHED чакащи ъпдейта за сигурност"

# ═══ БЕКЪП — СВЕЖЕСТ ════════════════════════════════════════════════════
# Добавено 2026-07-31. Бекъпът се проваляше 23 поредни нощи (мъртъв OAuth токен
# към Google Drive) и НИЩО не съобщаваше за това — открихме го случайно. Тихо
# провалящият се бекъп е по-лош от липсващ, защото създава увереност.
#
# Четем `last-status`, който backup.sh пренаписва при всяко пускане. Тук нарочно
# се гледа СВЕЖЕСТТА на файла, а не изходният код на последното пускане: ако
# скриптът изобщо не се е стартирал (изтрит cron ред, счупен път), няма кой да
# докладва провал — но файлът остарява. Мълчанието трябва да е откриваемо.
BK_STATUS=/mnt/RAID_Storage/appdata/backup/last-status
BK_MAX_AGE_H="${BACKUP_MAX_AGE_HOURS:-30}"   # дневен бекъп в 3:30 + запас
if [ -r "$BK_STATUS" ]; then
  BK_EPOCH=$(grep -oP '^epoch=\K[0-9]+' "$BK_STATUS" 2>/dev/null || echo 0)
  BK_LOCAL=$(grep -oP '^local_ok=\K[01]' "$BK_STATUS" 2>/dev/null || echo 0)
  BK_OFF=$(grep -oP '^offsite_ok=\K[01]' "$BK_STATUS" 2>/dev/null || echo 0)
  BK_AGE_H=$(( (NOW_EPOCH - ${BK_EPOCH:-0}) / 3600 ))
  if [ "${BK_EPOCH:-0}" -eq 0 ]; then
    add "бекъп: last-status е нечетим или повреден"
  elif [ "$BK_AGE_H" -gt "$BK_MAX_AGE_H" ]; then
    add "КРИТИЧНО: бекъпът не е минавал от ${BK_AGE_H}ч (праг ${BK_MAX_AGE_H}ч)"
  elif [ "$BK_LOCAL" != "1" ]; then
    add "КРИТИЧНО: локалният бекъп се провали при последното пускане"
  fi
  # ОФСАЙТ — СЪЗНАТЕЛНО НЕ СЕ ПРОВЕРЯВА (решение на собственика, 2026-08-06).
  #
  # Стратегията за резервиране на тази машина е RAID1 огледало на два диска,
  # нарочно избрано вместо платен облак. Google Drive е премахнат окончателно
  # (15 GB безплатен таван при 88 GB снимки — не е решение, а излишен разход).
  # Мъртвият gdrive remote е изтрит от rclone на същата дата.
  #
  # Затова липсата на офсайт вече НЕ Е находка: тя е проектното решение, а
  # мониторингът не бива да алармира за нарочен избор. Аларма за нещо, което
  # никой няма да поправи, е точно шумът, който тази система премахна.
  #
  # ОСТАВАЩИЯТ РИСК, записан честно: RAID1 пази от умрял диск, не от пожар,
  # кражба или грешно изтриване. Ако някога се сдобиеш с втора локация
  # (външен диск, NAS у роднина), върни реда по-долу и махни този коментар.
  #   [ "$BK_OFF" != "1" ] && add "офсайт бекъп липсва — няма конфигуриран таргет"
  :
else
  add "бекъп: липсва $BK_STATUS — backup.sh не се е пускал нито веднъж след 2026-07-31"
fi

# ═══ ЗАГЛУШАВАНЕ НА ПОТВЪРДЕНИ СЪСТОЯНИЯ ════════════════════════════════
# Логваме всичко, но известяваме само за неща, които са СЪБИТИЕ.
#
# Заменя плоския MUTE_PATTERNS (2026-08-06). Причината: MUTE_PATTERNS
# заглушава ВЕЧНО и СЛЯПО. Ако сложиш mismatch_cnt в него, ще пропуснеш и
# деня, в който 1408 стане 5000. Тук заглушаването е обвързано със стойност
# и със срок — виж acks.conf.
ACKS_F="$BASE/acks.conf"
# Втори източник: потвърждения, пуснати от ТЕЛЕФОНА през Home Assistant.
#
# Защо през този файл, а не директно в acks.conf: HA работи в контейнер, на
# който е монтирана САМО собствената му конфигурация (/config). Няма достъп до
# claude-monitor. Но /config на хоста е homeassistant_config/ — тоест HA пише
# там, а ние четем оттук. Нула нови услуги, нула промени по правата.
#
# Форматът е същият като acks.conf (табове), затова се чете със същия код.
HA_ACKS_F="/mnt/RAID_Storage/homeassistant_config/ha-acks.tsv"
TODAY="$(date +%F)"

# Чете един ack файл. 0 = находката е потвърдена; 1 = минава към известяване.
ack_scan(){
  local issue="$1" file="$2" src="$3" untrusted="${4:-}" pat val exp rest
  [ -r "$file" ] || return 1
  # IFS=TAB е задължително: PATTERN може да съдържа шпации ("офсайт бекъп").
  while IFS=$'\t' read -r pat val exp rest || [ -n "$pat" ]; do
    case "$pat" in ''|'#'*) continue ;; esac
    [ -n "${exp:-}" ] || continue
    # 2026-09-05: HA_ACKS_F се пише от процес в контейнер (root, mode 666) —
    # НЕДОВЕРЕН източник. Позволяваме му да потвърждава САМО находки, чийто
    # PATTERN е в allowlist-а, за да не може инжектиран ред да заглуши
    # произволна КРИТИЧНО находка (например деградирал RAID).
    if [ -n "$untrusted" ] && ! echo "|${HA_ACK_ALLOWED_PATTERNS:-}|" | grep -qF "|$pat|"; then
      log "  (ОТХВЪРЛЕН ack от НЕДОВЕРЕН източник — PATTERN '$pat' не е в HA_ACK_ALLOWED_PATTERNS) $issue"
      continue
    fi
    echo "$issue" | grep -qE "$pat" || continue

    # Срокът е изтекъл — находката пак става събитие, нарочно.
    if [[ "$TODAY" > "$exp" ]]; then
      log "  (ack ИЗТЕЧЕ на $exp — пак известявам) $issue"
      return 1
    fi
    # Стойността се е променила — това е НОВО състояние, не потвърденото.
    if [ "$val" != '*' ] && ! echo "$issue" | grep -qF "$val"; then
      log "  (ack НЕВАЛИДЕН — стойността вече не е $val) $issue"
      return 1
    fi
    log "  (потвърдено$src, тихо до $exp) $issue"
    return 0
  done < "$file"
  return 1
}

# Двата източника: ръчният файл и този, който телефонът пълни през HA.
ack_matches(){
  ack_scan "$1" "$ACKS_F" "" && return 0
  ack_scan "$1" "$HA_ACKS_F" " ОТ ТЕЛЕФОНА" "untrusted" && return 0
  return 1
}

if [ ${#ISSUES[@]} -gt 0 ]; then
  KEPT=()
  for i in "${ISSUES[@]}"; do
    ack_matches "$i" || KEPT+=("$i")
  done
  ISSUES=("${KEPT[@]+"${KEPT[@]}"}")
fi

# ═══ РЕЗУЛТАТ ═══════════════════════════════════════════════════════════
STREAK_F="$STATEDIR/streak"

if [ ${#ISSUES[@]} -eq 0 ]; then
  echo 0 > "$STREAK_F"
  log "STATUS: OK (temp=${TEMP}°C mem_avail=${MEM_AVAIL}MB swap=${SWAP_PCT}% load=$LOAD1 root=${D_ROOT}%)"
  find "$LOGDIR" -name 'healthcheck-*.log' -mtime +"$LOG_RETENTION_DAYS" -delete 2>/dev/null
  exit 0
fi

STREAK=$(( $(cat "$STREAK_F" 2>/dev/null || echo 0) + 1 ))
echo "$STREAK" > "$STREAK_F"

ISSUES_FP="$(printf '%s\n' "${ISSUES[@]}" | md5sum | cut -d' ' -f1)"
LOG_FP_F="$STATEDIR/last-logged.fp"
LOG_FP_PREV=""; LOG_FP_DATE=""
[ -r "$LOG_FP_F" ] && read -r LOG_FP_PREV LOG_FP_DATE < "$LOG_FP_F" 2>/dev/null
if [ "$ISSUES_FP" = "$LOG_FP_PREV" ] && [ "$TODAY" = "$LOG_FP_DATE" ]; then
  log "НАМЕРЕНИ ${#ISSUES[@]} проблема, непроменени спрямо предишната проверка (поредност $STREAK/$DEBOUNCE)"
else
  log "НАМЕРЕНИ ${#ISSUES[@]} проблема (поредност $STREAK/$DEBOUNCE):"
  for i in "${ISSUES[@]}"; do log "  - $i"; done
  printf '%s %s\n' "$ISSUES_FP" "$TODAY" > "$LOG_FP_F"
fi

# Debounce — не реагираме на моментен пик.
if [ "$STREAK" -lt "$DEBOUNCE" ]; then
  log "изчаквам потвърждение при следващата проверка; без ескалация"
  exit 0
fi

# ═══ НЕПРОМЕНЕНА НАХОДКА — без нова ескалация (2026-08-10) ══════════════
# Измерено: 2-10 авг. Tier2 ескалираше на ВСЕКИ час за една и съща
# непроменена стойност (mismatch_cnt=1920) — 24 пускания на Claude на ден,
# всяко с нов текст, всяко със свое известие. Самата Tier2 го докладва:
# "Ескалациите за тази стойност (1920) вече са три поред без нов извод".
#
# Ескалацията има смисъл при НОВА информация. Затова пазим отпечатък на
# самите находки: не се ли е сменил, нито ескалираме, нито известяваме.
# Смени ли се текстът (1920 → 2432, нов проблем, изчезнал проблем) —
# минава веднага, без изчакване.
#
# ESCALATE_REPEAT_SEC: и при непроменена находка ескалирай пак веднъж на
# толкова (по подразбиране 24ч), за да не се забрави хроничен проблем.
ESC_FP_F="$STATEDIR/last-escalation.fp"
ESC_FP_PREV=""; ESC_FP_EPOCH=0
[ -r "$ESC_FP_F" ] && read -r ESC_FP_PREV ESC_FP_EPOCH < "$ESC_FP_F" 2>/dev/null
if [ "$ISSUES_FP" = "$ESC_FP_PREV" ] \
   && [ $(( NOW_EPOCH - ${ESC_FP_EPOCH:-0} )) -lt "${ESCALATE_REPEAT_SEC:-86400}" ]; then
  log "находката е непроменена от $(( (NOW_EPOCH - ESC_FP_EPOCH) / 60 )) мин — без ескалация и без известие"
  exit 0
fi

# Rate-limit — най-много едно Claude пускане на ESCALATE_COOLDOWN_SEC.
ESC_F="$STATEDIR/last-escalation"
ESC_PREV=$(cat "$ESC_F" 2>/dev/null || echo 0)
if [ $(( NOW_EPOCH - ESC_PREV )) -lt "$ESCALATE_COOLDOWN_SEC" ]; then
  # Без ЕСКАЛАЦИЯ: "Claude е в cooldown" е вътрешен статус, не нова
  # информация за човека. Точно това генерираше половината шум към телефона.
  log "cooldown активен ($(( (ESCALATE_COOLDOWN_SEC - NOW_EPOCH + ESC_PREV) / 60 )) мин остават) — без ескалация"
  # 2026-09-05: но ИЗВЕСТИЕТО не бива да мълчи. Дотук се стига само ако
  # отпечатъкът СЕ Е СМЕНИЛ (проверката по-горе), значи състоянието е ново и
  # човекът никога не го е чувал. На 2026-08-29 16:22 точно този изход глътна
  # "КРИТИЧНО: RAID е ДЕГРАДИРАЛ" за 48 минути, а в 16:37 и нов crash-loop.
  # sed-ът маха живите RSS стойности, за да не бие дедупликацията на notify.sh;
  # НЕ се прилага към ISSUES_FP, който трябва да остане чувствителен към стойност.
  NOTIFY_TEXT=$(printf '%s\n' "${ISSUES[@]}" | sed 's/; най-лакоми:.*//' | tr '\n' ' ')
  "$BASE/notify.sh" ISSUE_FOUND "$NOTIFY_TEXT" healthcheck
  exit 0
fi
# ═══ ЕДИНСТВЕН CLAUDE ПРОЦЕС ════════════════════════════════════════════
# 2026-08-06: на 06.08 в 18:07 се засякоха ДВЕ Tier2 инстанции едновременно
# и заедно с jellyfin транскод вдигнаха load до 20 на 4 ядра. Самата Tier2
# го докладва ("вероятно двоен watchdog тригер"). Този lock се държи и от
# dream-cron.sh, така че двете скъпи Claude задачи не могат да се засекат.
#
# Заключваме ПРЕДИ да запишем ESC_F — пропуснат пуск не бива да изяде
# часовия cooldown слот, иначе истинска ескалация се губи за цял час.
LOCK_F="$STATEDIR/claude.lock"
exec 9>"$LOCK_F"
if ! flock -n 9; then
  # Пак вътрешен статус, не новина за човека — само в лога. Отпечатъкът
  # НЕ се записва, за да се ескалира при следващото пускане след 15 мин.
  log "друг Claude процес вече държи $LOCK_F — пропускам ескалацията"
  exit 0
fi

echo "$NOW_EPOCH" > "$ESC_F"
printf '%s %s\n' "$ISSUES_FP" "$NOW_EPOCH" > "$ESC_FP_F"

# ═══ TIER 2 — ЕСКАЛАЦИЯ КЪМ CLAUDE ══════════════════════════════════════
log "ЕСКАЛАЦИЯ към Claude (режим: $MODE)"

# Строг allowlist. Точни префикси, не wildcard-и.
#
# НАРОЧНО ЛИПСВАТ, макар да са "read-only" на пръв поглед:
#   find  — има -delete и -exec
#   awk   — има system()
#   sed   — има командата 'e'
#   xargs, perl, python — изпълняват произволен код
# Каквото Tier 2 не може да събере сам, Tier 1 му го подава в находките.
ALLOW=(
  # docker — диагностика
  "Bash(docker ps:*)" "Bash(docker inspect:*)" "Bash(docker logs:*)"
  "Bash(docker stats --no-stream:*)" "Bash(docker system df)"
  # система — процеси и ресурси
  "Bash(ps:*)" "Bash(free:*)" "Bash(df:*)" "Bash(du:*)" "Bash(swapon:*)"
  "Bash(uptime)" "Bash(vcgencmd:*)" "Bash(lsblk:*)" "Bash(date)"
  # systemd и логове
  "Bash(systemctl status:*)" "Bash(systemctl is-active:*)" "Bash(systemctl --failed)"
  "Bash(systemctl list-units:*)" "Bash(journalctl:*)"
  # четене и филтриране (нито един не може да пише)
  "Bash(cat /proc/:*)" "Bash(ls:*)" "Bash(grep:*)" "Bash(head:*)"
  "Bash(tail:*)" "Bash(wc:*)" "Bash(sort:*)" "Bash(uniq:*)"
  # пакети — само списък, никога промяна
  "Bash(apt list:*)"
  "Read($BASE/**)"
  # логовете и състоянието — отделно право, щом не са под BASE (HOMELAB_RUNTIME)
  "Read($RUNTIME/**)"
  # бележките за машината (Cortex) — само четене; Write/Edit са в DENY по-долу
  "Read(${CORTEX_NOTES_DIR:-/nonexistent}/**)"
)
# Право на действие се дава САМО в autofix режим.
if [ "$MODE" = "autofix" ]; then
  ALLOW+=(
    "Bash(docker restart:*)"
    "Bash(docker image prune -f)"
    "Bash(sudo systemctl restart:*)"
    "Bash(truncate -s 0:*)"
  )
fi

# Защита в дълбочина. docker run/exec са тук, защото docker групата е
# root-еквивалент — с 'docker run -v /:/host' allowlist-ът става безсмислен.
DENY=(
  "Bash(docker volume:*)" "Bash(docker system prune:*)" "Bash(docker rm:*)"
  "Bash(docker run:*)" "Bash(docker exec:*)" "Bash(docker compose:*)"
  "Bash(apt:*)" "Bash(apt-get:*)" "Bash(dpkg:*)"
  "Bash(mdadm:*)" "Bash(nmcli:*)" "Bash(ip:*)" "Bash(iw:*)" "Bash(wpa_cli:*)"
  "Bash(rm:*)" "Bash(sudo tee:*)" "Bash(sudo sh:*)" "Bash(sudo bash:*)"
  "Write" "Edit" "NotebookEdit"
)

ALLOW_ARGS=(); for a in "${ALLOW[@]}"; do ALLOW_ARGS+=(--allowedTools "$a"); done
DENY_ARGS=();  for d in "${DENY[@]}";  do DENY_ARGS+=(--disallowedTools "$d"); done

FINDINGS=$(printf -- '- %s\n' "${ISSUES[@]}")
PROMPT="$(cat "$BASE/monitor-prompt.md")

## Знанието за тази машина

Бележките са в ${CORTEX_NOTES_DIR:-<няма>} (индекс: README.md). ПРЕДИ да
диагностицираш, потърси ключова дума от находката с grep -ril в тази папка и
прочети съвпадащата бележка. Много находки са известни, с baseline и решение.
Ако бележката казва, че нещо е нормално или чака човек, кажи го с препратка към
нея и не го преоткривай. Ако живите данни ПРОТИВОРЕЧАТ на бележката, напиши го
изрично в СЛЕДВАЩО — това е най-ценната ти находка.

## РЕЖИМ: $MODE

## Какво засече Tier 1 (потвърдено $STREAK поредни проверки):
$FINDINGS
"

# --strict-mcp-config без --mcp-config = НУЛА MCP сървъра в тази сесия.
# 2026-07-21: добавен е Jellyfin MCP в потребителски обхват; без този флаг той
# щеше да се стартира при всяка ескалация и да яде памет на машина, която вече
# е на ръба. Мониторът няма нужда от MCP — allowlist-ът е само bash + Read.
OUT=$(timeout "$CLAUDE_TIMEOUT_SEC" "$CLAUDE_BIN" -p "$PROMPT" \
        --model "$CLAUDE_MODEL" \
        --max-turns "$CLAUDE_MAX_TURNS" \
        --output-format text \
        --strict-mcp-config \
        "${ALLOW_ARGS[@]}" "${DENY_ARGS[@]}" </dev/null 2>&1) || \
  OUT="${OUT}
(claude -p излезе с грешка или timeout след ${CLAUDE_TIMEOUT_SEC}s)"

{
  echo "----- НАЧАЛО ОТГОВОР НА CLAUDE -----"
  echo "$OUT"
  echo "----- КРАЙ ОТГОВОР НА CLAUDE -----"
} >> "$LOG"

# Последният STATUS: ред е меродавен.
STATUS=$(echo "$OUT" | grep -oE 'STATUS: (OK|ISSUE_FOUND|ISSUE_FIXED)' | tail -1 | cut -d' ' -f2)

SUMMARY=$(echo "$OUT" | grep -vE '^\s*$' | tail -3 | tr '\n' ' ' | cut -c1-300)

# 2026-11-01: без разбираем STATUS (OAuth, timeout, лимит) известието досега
# казваше само „claude -p излезе с грешка". Сега минава през groq-triage.sh:
# grep в Cortex бележките + KNOWN/NEW от Groq. Статусът остава ISSUE_FOUND —
# резервата само обяснява, никога не заглушава.
if [ -z "$STATUS" ]; then
  STATUS=ISSUE_FOUND
  if [ "${GROQ_FALLBACK:-1}" = 1 ]; then
    FALLBACK=$(printf '%s\n' "$FINDINGS" | "$BASE/groq-triage.sh" 2>&1)
    { echo "----- РЕЗЕРВЕН АНАЛИЗ (groq-triage.sh) -----"; echo "$FALLBACK"; } >> "$LOG"
    SUMMARY=$(printf 'Claude недостъпен. %s' "$(echo "$FALLBACK" | grep -vE '^\s*$|^Резервен анализ \(Groq, ниска' | tr '\n' ' ')" | cut -c1-300)
  fi
fi
log "STATUS: $STATUS"
"$BASE/notify.sh" "$STATUS" "$SUMMARY" healthcheck

[ "$STATUS" = "ISSUE_FIXED" ] && echo 0 > "$STREAK_F"
exit 0
