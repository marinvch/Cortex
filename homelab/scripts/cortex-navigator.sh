#!/bin/bash
# cortex-navigator.sh — прегенерира навигатора на Cortex мозъка (графика, търсене, бележки)
# и го публикува като статичен файл, който Tailscale сервира само в tailnet-а.
#
# Защо съществува (30.09.2026): човекът иска да отваря мозъка на Pi-то през линк и да вижда
# графиката му. Cortex вече има генератор (tools/cortex.sh → cortex.html); липсваше само
# редовно пускане и място, откъдето да се сервира.
#
# Два капана, заради които не е просто `bash tools/cortex.sh`:
#   1. Генераторът пише cortex.html в КОРЕНА на мозъка, който е git репо — сутрешният ритуал
#      би го commit-нал. Затова работим върху копие без .git и мозъкът само се чете.
#   2. https://home-server…ts.net:443 е Tailscale FUNNEL, т.е. публичен (Home Assistant).
#      Навигаторът НЕ бива да ходи там — сервира се на отделен tailnet-only порт (10443).
#
# Провален build оставя старата страница на място: по-добре вчерашна графика, отколкото празна.
# Изход: 0 = публикувано или пропуснато нарочно, 1 = build-ът се провали.
set -u

BRAIN="${CORTEX_BRAIN:-/home/casaos/ai-os/team/cortex}"
TOOL="${CORTEX_TOOL:-/home/casaos/ai-os/tools/cortex.sh}"
OUTDIR="${CORTEX_WWW:-/home/casaos/claude-monitor/www/cortex}"
RUNTIME="${HOMELAB_RUNTIME:-/home/casaos/claude-monitor}"
LOG="$RUNTIME/logs/cortex-navigator.log"
mkdir -p "$(dirname "$LOG")" "$OUTDIR"
log(){ echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }

# 05:55–06:35 ритуалът и dream-cron пипат мозъка — не четем полу-записан commit.
now=$(date +%H%M)
if [ -z "${CORTEX_IGNORE_WINDOW:-}" ] && [ "$now" -ge 0555 ] && [ "$now" -le 0635 ]; then
  log "в прозореца на ритуала ($now) — пропускам"; exit 0
fi

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
# Копие без .git: генераторът пише в корена на подадената папка, а тя трябва да е нашата.
if ! (cd "$BRAIN" && tar cf - --exclude=./.git --exclude='*.sync-conflict-*' .) | tar xf - -C "$TMP"; then
  log "ПРОВАЛ: не мога да копирам $BRAIN"; exit 1
fi

if ! out=$(bash "$TOOL" "$TMP" 2>&1) || [ ! -s "$TMP/cortex.html" ]; then
  log "ПРОВАЛ: генераторът не мина — старата страница остава. $(echo "$out" | tail -2 | tr '\n' ' ')"
  exit 1
fi

# Атомарно: браузър, който чете в момента, вижда или старата, или новата, никога половин файл.
cp "$TMP/cortex.html" "$OUTDIR/.index.html.new" && mv -f "$OUTDIR/.index.html.new" "$OUTDIR/index.html"
chmod 644 "$OUTDIR/index.html"
log "публикувано: $(echo "$out" | grep -oE '\([0-9]+ notes[^)]*\)' | tail -1)"
exit 0
