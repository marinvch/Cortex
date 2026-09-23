#!/bin/bash
# dream-cron.sh — консолидира вчерашните Tier 2 находки в трайна памет.
#
# Защо съществува: Tier 2 произвежда истинска диагностика (напр. на 06.08
# разплете load=20 до jellyfin транскод + два VS Code сървъра + два Claude
# процеса), но тя умира в лог файл, който никой не чете. На следващата сесия
# знанието го няма и същото се разплита отначало.
#
# Пуска се след дневния cortex ритуал. Държи СЪЩИЯ lock като healthcheck.sh —
# двете скъпи Claude задачи не бива да се засичат на 4-ядрен SoC.
#
# Тих по подразбиране: ако вчера не е имало ескалации (нормалното състояние
# след acks.conf), излиза веднага и не харчи нищо.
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
MEMDIR="/home/casaos/.claude/projects/-home-casaos/memory"
LOG="$LOGDIR/dream-$(date +%F).log"
log(){ echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }

DAY="${1:-$(date -d yesterday +%F)}"
SRC="$LOGDIR/healthcheck-$DAY.log"

log "=== dream за $DAY ==="
[ -r "$SRC" ] || { log "няма лог $SRC — нищо за консолидиране"; exit 0; }

# Изрязваме само отговорите на Tier 2. Всичко останало е шум от Tier 1.
FINDINGS=$(sed -n '/НАЧАЛО ОТГОВОР НА CLAUDE/,/КРАЙ ОТГОВОР НА CLAUDE/p' "$SRC")
if [ -z "$FINDINGS" ]; then
  log "нула ескалации вчера — нищо за консолидиране (това е добрата новина)"
  exit 0
fi
COUNT=$(grep -c 'НАЧАЛО ОТГОВОР НА CLAUDE' "$SRC")
log "намерени $COUNT ескалации, $(echo "$FINDINGS" | wc -l) реда"

# Един Claude процес на машината — виж коментара в healthcheck.sh.
LOCK_F="$STATEDIR/claude.lock"
exec 9>"$LOCK_F"
if ! flock -w 300 9; then
  log "не успях да взема $LOCK_F за 5 мин — пропускам днес"
  exit 0
fi

# ═══ МЕЖДИННА ПАПКА ═════════════════════════════════════════════════════
# ВНИМАНИЕ (разплетено 2026-08-06 след ТРИ провала):
# Паметта живее в ~/.claude/..., а Claude Code третира собствената си папка
# като "sensitive file" и блокира записа там БЕЗУСЛОВНО. Пробвани и отхвърлени:
#   Write($DIR/**)   — правилата с път изобщо не се засичат
#   Edit($DIR/**)    — също
#   --add-dir        — не помага
#   cwd = паметта    — пак блокирано, защото е под ~/.claude
# Първите два провала при това отчетоха "DREAM: 2 нови", без да са писали.
#
# Затова: моделът работи върху КОПИЕ в междинна папка извън ~/.claude, а
# инсталирането го прави самият скрипт с обикновен cp. Bash в скрипта не
# минава през permission системата — тя ограничава модела, не нас.
STAGE="$STATEDIR/dream-stage"
rm -rf "$STAGE"; mkdir -p "$STAGE"
cp "$MEMDIR"/*.md "$STAGE"/ 2>/dev/null
STAGE_BEFORE=$(cd "$STAGE" && md5sum ./*.md 2>/dev/null | sort)
log "междинна папка: $STAGE ($(ls "$STAGE"/*.md 2>/dev/null | wc -l) файла копирани)"

# Голи имена на инструменти; cwd-пясъчникът е ограничението. Bash остава
# запушен за всичко опасно през DENY.
ALLOW=(Read Write Edit Glob Grep)
DENY=(
  "Bash(docker:*)" "Bash(systemctl:*)" "Bash(sudo:*)" "Bash(mdadm:*)"
  "Bash(rm:*)" "Bash(mv:*)" "Bash(curl:*)" "Bash(git:*)"
  "WebFetch" "WebSearch"
)
ALLOW_ARGS=(); for a in "${ALLOW[@]}"; do ALLOW_ARGS+=(--allowedTools "$a"); done
DENY_ARGS=();  for d in "${DENY[@]}";  do DENY_ARGS+=(--disallowedTools "$d"); done

PROMPT="Ти си нощната консолидация на паметта за този Raspberry Pi 4 / CasaOS сървър.

Долу са отговорите на автоматичния мониторинг (Tier 2) от $DAY. Задачата ти е
да превърнеш ТРАЙНОТО знание в тях във файлове с памет в ТЕКУЩАТА директория.

ПРАВИЛА:
1. Пиши САМО неща, които ще са верни и след седмица. Моментни стойности
   (текущ load, температура в даден момент) НЕ са памет.
2. ПЪРВО прочети ./MEMORY.md и провери дали фактът вече е записан.
   Ако да — ОБНОВИ съществуващия файл, не създавай втори за същото.
3. Ако вчерашната находка ПРОТИВОРЕЧИ на съществуваща памет, поправи старата
   и отбележи какво се е променило. Остаряло твърдение за тази машина струва
   часове следващия път, когато му се повярва.
4. Формат: frontmatter с name/description/metadata.type, тяло на български,
   връзки към сродни спомени с [[име]].
5. За всеки нов файл добави един ред в ./MEMORY.md: - [Заглавие](файл.md) — кука
6. Ако няма нищо трайно за запис — не пиши нищо и го кажи. Празната нощ е
   нормален резултат, не провал.

=== ЕСКАЛАЦИИ ОТ $DAY ===
$FINDINGS
=== КРАЙ ===

Накрая изведи един ред: DREAM: <брой създадени> нови, <брой обновени> обновени"

# Отпечатък ПРЕДИ пуска. Сравняваме го след това с реалното състояние на
# диска, защото моделът може да твърди, че е писал, без да е писал.
BEFORE_SNAP=$(cd "$MEMDIR" && md5sum ./*.md 2>/dev/null | sort)

# cd в МЕЖДИННАТА папка — виж бележката при STAGE. Моделът никога не
# докосва истинската памет; това го прави скриптът по-долу.
OUT=$(cd "$STAGE" && timeout "${DREAM_TIMEOUT_SEC:-600}" "$CLAUDE_BIN" -p "$PROMPT" \
        --model "$CLAUDE_MODEL" \
        --max-turns "${DREAM_MAX_TURNS:-30}" \
        --output-format text \
        --strict-mcp-config \
        "${ALLOW_ARGS[@]}" "${DENY_ARGS[@]}" 2>&1) || \
  OUT="${OUT}
(claude излезе с код $? — вероятно timeout)"

{ echo "----- НАЧАЛО ОТГОВОР -----"; echo "$OUT"; echo "----- КРАЙ ОТГОВОР -----"; } >> "$LOG"

# ═══ ИНСТАЛИРАНЕ ОТ МЕЖДИННАТА ПАПКА ════════════════════════════════════
# Копираме обратно САМО файловете, които моделът наистина е променил.
# Прави го скриптът, не моделът — затова permission системата не пречи.
STAGE_AFTER=$(cd "$STAGE" && md5sum ./*.md 2>/dev/null | sort)
TOUCHED=$(comm -13 <(echo "$STAGE_BEFORE") <(echo "$STAGE_AFTER") | awk '{print $2}' | sed 's|^\./||')

if [ -n "$TOUCHED" ]; then
  # Архив преди всяка промяна. Паметта е ръчно натрупвана и незаменима.
  BK="$STATEDIR/memory-backup-$(date +%Y%m%d-%H%M%S).tar.gz"
  tar czf "$BK" -C "$(dirname "$MEMDIR")" "$(basename "$MEMDIR")" 2>/dev/null \
    && log "архив преди инсталиране: $BK"
  echo "$TOUCHED" | while read -r f; do
    [ -n "$f" ] && cp "$STAGE/$f" "$MEMDIR/$f" && log "    инсталиран: $f"
  done
  # Пазим последните 10 архива, останалите пречат на SD картата.
  ls -1t "$STATEDIR"/memory-backup-*.tar.gz 2>/dev/null | tail -n +11 | xargs -r rm -f
else
  log "моделът не промени нищо в междинната папка"
fi

# ═══ ПРОВЕРКА: какво РЕАЛНО се смени на диска ═══════════════════════════
# Не се доверяваме на "DREAM: 2 нови" в отговора. Броим файловете сами.
AFTER_SNAP=$(cd "$MEMDIR" && md5sum ./*.md 2>/dev/null | sort)
# ВНИМАНИЕ: `md5sum | sort` сортира по ХЕША, не по името. comm иска входът
# да е сортиран по същия ключ, който сравнява — иначе връща боклук. На
# 2026-08-06 това докладва "7 нови" при реално 3 пипнати файла.
# Затова: за имената сортираме имената, за целите редове — целите редове.
NEW=$(comm -13 <(echo "$BEFORE_SNAP" | awk '{print $2}' | sort) \
               <(echo "$AFTER_SNAP"  | awk '{print $2}' | sort))
CHANGED=$(comm -13 <(echo "$BEFORE_SNAP" | sort) <(echo "$AFTER_SNAP" | sort) \
          | awk '{print $2}' | sort | grep -vxF "${NEW:-@@none@@}" || true)

N_NEW=$(echo "$NEW" | grep -c . || true)
N_CHG=$(echo "$CHANGED" | grep -c . || true)
log "РЕАЛНО на диска: $N_NEW нови, $N_CHG обновени"
[ -n "$NEW" ]     && echo "$NEW"     | sed 's/^/    нов:     /' >> "$LOG"
[ -n "$CHANGED" ] && echo "$CHANGED" | sed 's/^/    обновен: /' >> "$LOG"

# Моделът твърди, че е писал, но дискът не се е променил → мълчалив провал.
if [ "$N_NEW" -eq 0 ] && [ "$N_CHG" -eq 0 ] && echo "$OUT" | grep -qiE 'DREAM: *[1-9]|създадени|записах'; then
  log "ВНИМАНИЕ: отговорът твърди, че е писал, но НИТО ЕДИН файл не се е променил."
  log "          Почти сигурно правило за права. Виж бележката при ALLOW."
  "$BASE/notify.sh" ISSUE_FOUND "dream: мълчалив провал — нищо не се записа в паметта" dream 2>/dev/null || true
fi

log "готово"

find "$LOGDIR" -name 'dream-*.log' -mtime +"${LOG_RETENTION_DAYS:-14}" -delete 2>/dev/null
exit 0
