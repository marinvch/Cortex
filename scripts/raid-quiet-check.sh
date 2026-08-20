#!/bin/bash
# raid-quiet-check.sh — run an md0 `check` on a QUIET array to find out whether
# mismatch_cnt is real divergence or just in-flight-write noise.
#
# Why: RAID1 `check` reads the copy on sda, then the copy on sdb. Any write
# landing between those two reads is reported as a mismatch that was never
# corruption. checkarray runs Sundays 00:57 — while qBittorrent is writing. So
# the weekly numbers (1024/1408/1920/2560) may measure disk activity, not damage.
#
# This pauses the torrents, runs one check, reports, and resumes them. It writes
# NOTHING to the array: `check` compares, it never repairs. No `repair`, no
# `--fail`, no fsck. Requires root only to write to sync_action.
set -uo pipefail

QBIT=http://localhost:8091
LOG=/home/casaos/raid-quiet-check.log
MD=/sys/block/md0/md
MAX_TEMP=75          # °C — abort the check rather than cook the box
MAX_HOURS=12         # hard ceiling on the whole run
SETTLE=90            # seconds to let writes drain after pausing
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

ts(){ date "+%Y-%m-%d %H:%M:%S"; }
log(){ echo "$(ts) $*" | tee -a "$LOG"; }
temp(){ awk '{printf "%.0f", $1/1000}' /sys/class/thermal/thermal_zone0/temp 2>/dev/null || echo 0; }

PAUSED_LIST=""
resume_torrents(){
  [ -z "$PAUSED_LIST" ] && return 0
  local n=0
  for h in $PAUSED_LIST; do
    curl -s --max-time 15 -d "hashes=$h" "$QBIT/api/v2/torrents/resume" >/dev/null && n=$((n+1))
  done
  log "resumed $n torrent(s)"
  PAUSED_LIST=""
}
trap 'resume_torrents' EXIT INT TERM

log "=== quiet check starting (dry_run=$DRY_RUN) ==="

# --- preconditions -----------------------------------------------------------
state=$(cat "$MD/sync_action")
if [ "$state" != "idle" ]; then
  log "ABORT: array is busy (sync_action=$state) — refusing to queue another check"
  exit 1
fi
before=$(cat "$MD/mismatch_cnt")
log "mismatch_cnt before = $before  (last_sync_action=$(cat $MD/last_sync_action))"
log "array: $(grep -A1 '^md0' /proc/mdstat | tail -1 | tr -s ' ')"

# --- pause the writers -------------------------------------------------------
active=$(curl -s --max-time 20 "$QBIT/api/v2/torrents/info" | python3 -c "
import sys,json
try: d=json.load(sys.stdin)
except Exception: sys.exit(0)
# only torrents we would actually be interrupting — leave already-paused ones alone
print(' '.join(t['hash'] for t in d if not t['state'].startswith(('paused','stopped'))))
" 2>/dev/null)

if [ -n "$active" ]; then
  count=$(echo "$active" | wc -w)
  if [ "$DRY_RUN" -eq 1 ]; then
    log "DRY RUN: would pause $count active torrent(s), then resume them afterwards"
  else
    for h in $active; do
      curl -s --max-time 15 -d "hashes=$h" "$QBIT/api/v2/torrents/pause" >/dev/null
    done
    PAUSED_LIST="$active"
    log "paused $count active torrent(s)"
    sleep "$SETTLE"
    sync
  fi
else
  log "no active torrents to pause"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY RUN: would run 'echo check > $MD/sync_action' and poll until idle"
  log "=== dry run complete, nothing was changed ==="
  exit 0
fi

# --- the check ---------------------------------------------------------------
log "starting check (temp now $(temp)°C)"
echo check > "$MD/sync_action" || { log "ABORT: could not start check (need root?)"; exit 1; }

deadline=$(( $(date +%s) + MAX_HOURS*3600 ))
while :; do
  sleep 60
  cur=$(cat "$MD/sync_action")
  [ "$cur" = "idle" ] && break
  t=$(temp)
  if [ "$t" -ge "$MAX_TEMP" ]; then
    log "ABORT: ${t}°C >= ${MAX_TEMP}°C — stopping the check"
    echo idle > "$MD/sync_action"
    exit 1
  fi
  if [ "$(date +%s)" -gt "$deadline" ]; then
    log "ABORT: check still running after ${MAX_HOURS}h — stopping it"
    echo idle > "$MD/sync_action"
    exit 1
  fi
  prog=$(awk '/resync|check/ {print $NF}' /proc/mdstat | head -1)
  log "  running… ${prog:-?} temp=${t}°C"
done

after=$(cat "$MD/mismatch_cnt")
log "mismatch_cnt after = $after   (before = $before)"
if [ "$after" -eq 0 ]; then
  log "VERDICT: zero mismatches on a quiet array — the weekly numbers were write noise, not corruption"
elif [ "$after" -lt "$before" ]; then
  log "VERDICT: mismatches dropped $before -> $after — partly write noise; a real residue may remain"
else
  log "VERDICT: $after mismatches with the writers stopped — this is REAL divergence, escalate to the block scan"
fi
log "=== quiet check done ==="
