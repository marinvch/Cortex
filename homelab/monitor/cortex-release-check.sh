#!/bin/bash
# cortex-release-check.sh — веднъж седмично пита upstream Cortex има ли нова версия.
#
# Защо съществува: човекът обновява Cortex на ръка (skill `cortex-sync`), но разбира
# за нова версия случайно — на 30.09.2026 машината беше на 2.41.1 и никой не знаеше
# дали upstream е избягал напред. Тази проверка само КАЗВА; не мърджва, не пипа
# работното дърво и никога не пише към `origin` (само `git fetch`).
#
# Известие отива през notify.sh, чийто отпечатък пази от повторение: една и съща
# нова версия звъни веднъж, не всяка седмица.
#
# Употреба: cortex-release-check.sh        (cron: събота 10:11)
# Изход: винаги 0 — провалена проверка се логва, но не буди никого.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNTIME="${HOMELAB_RUNTIME:-$BASE}"
REPO="${CORTEX_REPO:-/home/casaos/ai-os}"
NOTIFY="${CORTEX_NOTIFY:-$BASE/notify.sh}"
LOG="$RUNTIME/logs/cortex-release.log"
mkdir -p "$(dirname "$LOG")"
log(){ echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }

# 05:55–06:35 е прозорецът на ритуала (06:00, 06:10 пон.) и dream-cron (06:20) —
# там не пипаме нищо в ~/ai-os, дори само fetch.
now=$(date +%H%M)
if [ -z "${CORTEX_IGNORE_WINDOW:-}" ] && [ "$now" -ge 0555 ] && [ "$now" -le 0635 ]; then
  log "в прозореца на ритуала ($now) — пропускам"; exit 0
fi

if ! timeout 120 git -C "$REPO" fetch -q origin master 2>>"$LOG"; then
  log "ПРОВАЛ: git fetch origin master не мина — проверката пропада тази седмица"; exit 0
fi

have=$(tr -d '[:space:]' < "$REPO/VERSION" 2>/dev/null)
want=$(git -C "$REPO" show origin/master:VERSION 2>/dev/null | tr -d '[:space:]')
behind=$(git -C "$REPO" rev-list --count HEAD..origin/master 2>/dev/null || echo "?")

if [ -z "$have" ] || [ -z "$want" ]; then
  log "ПРОВАЛ: не мога да прочета VERSION (локално='$have', upstream='$want')"; exit 0
fi

# sort -V: по-високата версия излиза последна. Локално пред upstream не е новина.
newest=$(printf '%s\n%s\n' "$have" "$want" | sort -V | tail -1)
if [ "$want" != "$have" ] && [ "$newest" = "$want" ]; then
  log "НОВА ВЕРСИЯ: upstream $want, тук $have, $behind commit-а назад"
  "$NOTIFY" ISSUE_FOUND "Cortex $want е наличен (тук е $have, $behind commit-а назад). Кажи на Claude „обнови cortex“ — skill cortex-sync." cortex-release 2>>"$LOG" || true
else
  log "актуално: тук $have, upstream $want ($behind commit-а без нова версия)"
fi
exit 0
