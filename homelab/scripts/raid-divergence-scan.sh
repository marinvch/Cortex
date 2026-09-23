#!/bin/bash
# raid-divergence-scan.sh — намира КЪДЕ се разминават огледалата на md0.
#
# Защо изобщо: mismatch_cnt=1920 расте три поредни седмици (виж паметта
# pi4-raid-mirror-divergence), но `md` не казва КОИ блокове се разминават.
# Без това не може да се реши кой диск е прав, а `repair` копира от sda
# (Active device 0) — точно заподозрения — и би презаписал доброто копие.
#
# Метод: чете двата члена паралелно на парчета, сравнява sha256 на всяко.
#
# ⚠️ ТРИ НЕЩА, КОИТО ПРАВЯТ ТОЗИ СКРИПТ РАЗЛИЧЕН ОТ ЕДНО `cmp`:
#
# 1. ДРОСЕЛИРАНЕ. Четенето на 2×931 GB през USB е точно натоварването, което
#    вече е заковавало машината за дни (pi4-usb-hub-raid-freeze). Пауза между
#    парчетата + ionice -c3. По-бавно е нарочно.
# 2. ПРОВЕРКА ПОВТОРНО. Файловата система е МОНТИРАНА и жива. Запис, който
#    падне между четенето на sda и на sdb, изглежда като разминаване, без да е.
#    Всяко съвпадение се препрочита и се брои само ако е стабилно.
# 3. ВЪЗСТАНОВИМ. Пази позиция; прекъсване (или забиване) не значи от нулата.
#
# Само за ЧЕТЕНЕ. Не пипа нищо по дисковете.
#
# Употреба:  sudo ./raid-divergence-scan.sh [--resume] [--from N] [--to N]
set -uo pipefail

DEV_A=/dev/sda            # Active device 0 — заподозреният
DEV_B=/dev/sdb            # Active device 1
DATA_OFFSET=135266304     # 264192 сектора × 512, потвърдено с mdadm --examine
DATA_SIZE=1000069595136   # 976630464 KiB — размерът на масива
CHUNK=$((32 * 1024 * 1024))

STATEDIR=/home/casaos/claude-monitor/state
POS_F="$STATEDIR/raid-scan.pos"
HITS_F="$STATEDIR/raid-scan.hits"
LOG_F="$STATEDIR/raid-scan.log"

THROTTLE="${THROTTLE:-0.25}"   # секунди пауза между парчетата
MAX_TEMP="${MAX_TEMP:-55}"     # °C — над това спираме и чакаме
TEMP_EVERY=50                  # на колко парчета да мерим температура

TOTAL=$(( (DATA_SIZE + CHUNK - 1) / CHUNK ))
START=0; END=$TOTAL

while [ $# -gt 0 ]; do
  case "$1" in
    --resume) START=$(cat "$POS_F" 2>/dev/null || echo 0) ;;
    --from)   START="$2"; shift ;;
    --to)     END="$2"; shift ;;
    *) echo "непознат аргумент: $1" >&2; exit 2 ;;
  esac
  shift
done

log(){ echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG_F"; }

[ "$(id -u)" -eq 0 ] || { echo "трябва root — суровите устройства не се четат иначе" >&2; exit 1; }

# Хеш на едно парче от едно устройство.
chunk_hash(){ # $1=устройство $2=отместение $3=дължина
  dd if="$1" bs=1M iflag=skip_bytes,count_bytes skip="$2" count="$3" \
     status=none 2>/dev/null | sha256sum | cut -d' ' -f1
}

disk_temp(){
  smartctl -A -d sat "$1" 2>/dev/null \
    | awk '/Temperature_Celsius/{print $10; exit}'
}

trap 'log "ПРЕКЪСНАТ на парче $i — продължи с --resume"; echo "$i" > "$POS_F"; exit 130' INT TERM

log "═══ старт: парчета $START..$END от $TOTAL (по $((CHUNK/1024/1024)) MiB), throttle=${THROTTLE}s"
log "    $DEV_A (dev 0) срещу $DEV_B (dev 1), data offset $DATA_OFFSET"

FOUND=0
for (( i=START; i<END; i++ )); do
  POS=$(( DATA_OFFSET + i * CHUNK ))
  LEN=$CHUNK
  REMAIN=$(( DATA_SIZE - i * CHUNK ))
  [ "$REMAIN" -lt "$CHUNK" ] && LEN=$REMAIN
  [ "$LEN" -le 0 ] && break

  HA=$(chunk_hash "$DEV_A" "$POS" "$LEN")
  HB=$(chunk_hash "$DEV_B" "$POS" "$LEN")

  if [ -z "$HA" ] || [ -z "$HB" ]; then
    log "!! ГРЕШКА ПРИ ЧЕТЕНЕ на парче $i (отместение $POS) — спирам"
    echo "$i" > "$POS_F"; exit 1
  fi

  if [ "$HA" != "$HB" ]; then
    # Може да е жив запис между двете четения. Препрочитаме и двете.
    sleep 1
    HA2=$(chunk_hash "$DEV_A" "$POS" "$LEN")
    HB2=$(chunk_hash "$DEV_B" "$POS" "$LEN")
    if [ "$HA2" != "$HB2" ]; then
      if [ "$HA" = "$HA2" ] && [ "$HB" = "$HB2" ]; then
        VERDICT="СТАБИЛНО"      # истинско разминаване
      else
        VERDICT="ПОДВИЖНО"      # разминава се, но и се променя — активен запис
      fi
      FOUND=$((FOUND+1))
      printf '%s\tchunk=%d\toffset=%d\tlen=%d\tsda=%s\tsdb=%s\n' \
        "$VERDICT" "$i" "$POS" "$LEN" "${HA2:0:16}" "${HB2:0:16}" >> "$HITS_F"
      log ">>> РАЗМИНАВАНЕ #$FOUND ($VERDICT) парче $i, отместение $POS"
    fi
  fi

  echo "$i" > "$POS_F"

  if [ $(( i % TEMP_EVERY )) -eq 0 ]; then
    TA=$(disk_temp "$DEV_A"); TB=$(disk_temp "$DEV_B")
    PCT=$(( (i - START) * 100 / (END - START > 0 ? END - START : 1) ))
    log "  ${PCT}% (парче $i/$END) sda=${TA:-?}°C sdb=${TB:-?}°C намерени=$FOUND"
    # Прегреят ли, изчакваме — по-добре бавно, отколкото ново забиване.
    while [ -n "${TA:-}" ] && [ "${TA:-0}" -ge "$MAX_TEMP" ] 2>/dev/null; do
      log "  !! sda на ${TA}°C ≥ ${MAX_TEMP} — пауза 5 мин"
      sleep 300; TA=$(disk_temp "$DEV_A")
    done
  fi

  sleep "$THROTTLE"
done

log "═══ готово: $FOUND разминавания, резултатите са в $HITS_F"
