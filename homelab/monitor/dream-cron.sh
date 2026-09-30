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
#
# 2026-09-30: пише в Cortex бележките (projects/homelab), не в паметта на Claude
# Code. Шест седмици писа в ~/.claude/.../MEMORY.md, а той стигна 227 реда при
# лимит 200 — повечето „пак само препотвърждение“, и последните редове вече не
# се зареждаха. Бележките са git репо с ежедневен offsite бекъп и Syncthing към
# Obsidian, затова всяко нощно писане е отделен commit, който се връща с revert.
# DREAM_DRY_RUN=1 прави всичко без инсталирането — за проба на ръка.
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
NOTES_DIR="${CORTEX_NOTES_DIR:-/home/casaos/ai-os/team/cortex/projects/homelab}"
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
cp "$NOTES_DIR"/*.md "$STAGE"/ 2>/dev/null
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

PROMPT="Ти си нощната консолидация на знанието за този Raspberry Pi 4 / CasaOS сървър.

Текущата директория е копие на бележките за машината в Cortex — тематични
бележки (raid.md, monitoring.md, home-assistant.md, freezes.md ...) с индекс
README.md. Долу са отговорите на автоматичния мониторинг (Tier 2) от $DAY.
Задачата ти е да пренесеш ТРАЙНОТО знание от тях в тези бележки.

ПРАВИЛА:
1. Пиши САМО неща, които ще са верни и след седмица. Моментни стойности
   (текущ load, температура в даден момент) НЕ са знание.
2. НИКОГА не добавяй ред от типа „пак само препотвърждение, нищо ново“. Ако
   находката вече е описана в бележка, НЕ пиши нищо. Празната нощ е нормален
   и желан резултат, не провал.
3. ПЪРВО прочети README.md и grep-ни бележките за темата. Ново знание отива в
   СЪЩЕСТВУВАЩАТА тематична бележка, в нейния раздел, с дата (напр. „30.09:“).
   Нова бележка прави само за наистина нова тема и добави ред за нея в README.md.
4. Ако вчерашната находка ПРОТИВОРЕЧИ на бележка, поправи старото твърдение
   на място и напиши какво се е променило и кога. Остаряло твърдение за тази
   машина струва часове следващия път, когато му се повярва.
5. Не трий раздели, не пренареждай, не преформатирай чужд текст. Промяната
   трябва да е малка и да се чете като diff.
6. Пиши на български, в стила на съседния текст. Връзки към други бележки: [[име]].
7. Числа (mismatch_cnt, заетост на диска) пиши само ако са се ПРОМЕНИЛИ
   спрямо записаното в бележката.

=== ЕСКАЛАЦИИ ОТ $DAY ===
$FINDINGS
=== КРАЙ ===

Накрая изведи един ред: DREAM: <брой създадени> нови, <брой обновени> обновени"

# Отпечатък ПРЕДИ пуска. Сравняваме го след това с реалното състояние на
# диска, защото моделът може да твърди, че е писал, без да е писал.
BEFORE_SNAP=$(cd "$NOTES_DIR" && md5sum ./*.md 2>/dev/null | sort)

# cd в МЕЖДИННАТА папка — виж бележката при STAGE. Моделът никога не
# докосва истинските бележки; това го прави скриптът по-долу.
OUT=$(cd "$STAGE" && timeout "${DREAM_TIMEOUT_SEC:-600}" "$CLAUDE_BIN" -p "$PROMPT" \
        --model "$CLAUDE_MODEL" \
        --max-turns "${DREAM_MAX_TURNS:-30}" \
        --output-format text \
        --strict-mcp-config \
        "${ALLOW_ARGS[@]}" "${DENY_ARGS[@]}" </dev/null 2>&1) || \
  OUT="${OUT}
(claude излезе с код $? — вероятно timeout)"

{ echo "----- НАЧАЛО ОТГОВОР -----"; echo "$OUT"; echo "----- КРАЙ ОТГОВОР -----"; } >> "$LOG"

# ═══ ИНСТАЛИРАНЕ ОТ МЕЖДИННАТА ПАПКА ════════════════════════════════════
# Копираме обратно САМО файловете, които моделът наистина е променил.
# Прави го скриптът, не моделът — затова permission системата не пречи.
STAGE_AFTER=$(cd "$STAGE" && md5sum ./*.md 2>/dev/null | sort)
TOUCHED=$(comm -13 <(echo "$STAGE_BEFORE") <(echo "$STAGE_AFTER") | awk '{print $2}' | sed 's|^\./||')

BRAIN=$(git -C "$NOTES_DIR" rev-parse --show-toplevel 2>/dev/null)
if [ -n "$TOUCHED" ] && [ "${DREAM_DRY_RUN:-0}" = "1" ]; then
  log "DRY RUN — нищо не се инсталира. Предложени промени:"
  echo "$TOUCHED" | while read -r f; do
    [ -n "$f" ] || continue
    if [ -e "$NOTES_DIR/$f" ]; then diff -u "$NOTES_DIR/$f" "$STAGE/$f" >> "$LOG"
    else { echo "+++ НОВ ФАЙЛ $f"; cat "$STAGE/$f"; } >> "$LOG"; fi
  done
elif [ -n "$TOUCHED" ]; then
  INSTALLED=()
  while read -r f; do
    [ -n "$f" ] || continue
    # Бележките се пипат и от човека (Obsidian през Syncthing). Ако файлът се е
    # сменил, докато моделът е работил, НЕ го презаписваме — губи се чужда редакция.
    was=$(echo "$STAGE_BEFORE" | awk -v n="./$f" '$2==n{print $1}')
    now=$( [ -e "$NOTES_DIR/$f" ] && md5sum "$NOTES_DIR/$f" | awk '{print $1}')
    if [ "$was" != "$now" ]; then
      log "    ПРОПУСНАТ (сменен по време на работа): $f"; continue
    fi
    cp "$STAGE/$f" "$NOTES_DIR/$f" && INSTALLED+=("$f") && log "    инсталиран: $f"
  done <<< "$TOUCHED"
  # Всяка нощ е един commit само с пипнатите файлове — чужди незаписани
  # промени в репото остават незасегнати. Бекъпът е git историята.
  if [ ${#INSTALLED[@]} -gt 0 ] && [ -n "$BRAIN" ]; then
    rel=(); for f in "${INSTALLED[@]}"; do rel+=("$(realpath --relative-to="$BRAIN" "$NOTES_DIR/$f")"); done
    if git -C "$BRAIN" add -- "${rel[@]}" \
       && git -C "$BRAIN" commit -q -m "dream: Tier2 находки от $DAY" -- "${rel[@]}"; then
      log "commit в $BRAIN: $(git -C "$BRAIN" log --oneline -1)"
    else
      log "ВНИМАНИЕ: commit в $BRAIN не мина — промените са на диска, но не са записани"
    fi
  fi
else
  log "моделът не промени нищо в междинната папка"
fi

# ═══ ПРОВЕРКА: какво РЕАЛНО се смени на диска ═══════════════════════════
# Не се доверяваме на "DREAM: 2 нови" в отговора. Броим файловете сами.
AFTER_SNAP=$(cd "$NOTES_DIR" && md5sum ./*.md 2>/dev/null | sort)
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
if [ "${DREAM_DRY_RUN:-0}" != "1" ] && [ "$N_NEW" -eq 0 ] && [ "$N_CHG" -eq 0 ] && echo "$OUT" | grep -qiE 'DREAM: *[1-9]|създадени|записах'; then
  log "ВНИМАНИЕ: отговорът твърди, че е писал, но НИТО ЕДИН файл не се е променил."
  log "          Почти сигурно правило за права. Виж бележката при ALLOW."
  "$BASE/notify.sh" ISSUE_FOUND "dream: мълчалив провал — нищо не се записа в бележките" dream 2>/dev/null || true
fi

log "готово"

find "$LOGDIR" -name 'dream-*.log' -mtime +"${LOG_RETENTION_DAYS:-14}" -delete 2>/dev/null
exit 0
