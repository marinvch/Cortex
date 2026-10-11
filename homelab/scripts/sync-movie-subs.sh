#!/bin/bash
# Sync Bulgarian movie subtitles via Bazarr, one at a time, with abort guards.
# Guards: temp >= 75C, load1 >= 8.0, throttling detected, or RAID degraded.

# Ключът живее извън скрипта, за да може той да влезе в git — виж ~/ai-os/homelab/AGENTS.md.
# Приоритетът е среда → файл, същият като в heal-loop.py и heal-stalled.py. Затова
# файлът се source-ва САМО когато ключът го няма в средата: `.` презаписва средата, а
# това правеше файла по-силен от нея и чупеше пускането с временен ключ.
SECRETS="${HOMELAB_SECRETS:-$HOME/.homelab-secrets.env}"
K="${BAZARR_API_KEY:-}"
if [ -z "$K" ]; then
  [ -r "$SECRETS" ] || { echo "липсва $SECRETS (chmod 600) — виж ~/ai-os/homelab/AGENTS.md" >&2; exit 1; }
  . "$SECRETS"
  K="${BAZARR_API_KEY:?BAZARR_API_KEY липсва в $SECRETS}"
fi
LIST=/home/casaos/sub-sync-list.tsv
LOG=/home/casaos/sub-sync.log
SKIP_ID=35   # Air, already synced during testing

exec >>"$LOG" 2>&1
echo "=== batch started $(date '+%F %T') ==="

guard() {
  local t load thr
  t=$(vcgencmd measure_temp 2>/dev/null | grep -oE '[0-9]+\.[0-9]+')
  load=$(cut -d' ' -f1 /proc/loadavg)
  thr=$(vcgencmd get_throttled 2>/dev/null | cut -d= -f2)
  if [ -n "$t" ] && awk "BEGIN{exit !($t >= 75)}"; then echo "ABORT: temp ${t}C >= 75"; return 1; fi
  if awk "BEGIN{exit !($load >= 8.0)}"; then echo "ABORT: load $load >= 8.0"; return 1; fi
  if [ -n "$thr" ] && [ "$thr" != "0x0" ]; then echo "ABORT: throttled=$thr"; return 1; fi
  if ! grep -q '\[UU\]' /proc/mdstat; then echo "ABORT: RAID not [UU]"; return 1; fi
  return 0
}

total=$(wc -l < "$LIST"); n=0; ok=0; fail=0

while IFS=$'\t' read -r id path title; do
  n=$((n+1))
  [ "$id" = "$SKIP_ID" ] && { echo "[$n/$total] SKIP (already synced): $title"; continue; }

  if ! guard; then echo "=== batch aborted at $n/$total ==="; exit 1; fi

  # host-side path for mtime checking (/data -> /mnt/RAID_Storage)
  hpath="/mnt/RAID_Storage${path#/data}"
  before=$(stat -c %Y "$hpath" 2>/dev/null || echo 0)

  code=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH -H "X-API-KEY: $K" -G \
    --data-urlencode "action=sync" --data-urlencode "language=bg" \
    --data-urlencode "path=$path" --data-urlencode "type=movie" --data-urlencode "id=$id" \
    "http://localhost:6767/api/subtitles")

  if [ "$code" != "204" ]; then
    echo "[$n/$total] REQUEST FAILED (HTTP $code): $title"; fail=$((fail+1)); continue
  fi

  # wait up to 6 min for the file to be rewritten
  done_it=0
  for _ in $(seq 1 36); do
    sleep 10
    after=$(stat -c %Y "$hpath" 2>/dev/null || echo 0)
    if [ "$after" != "$before" ]; then done_it=1; break; fi
  done

  if [ "$done_it" = "1" ]; then
    ok=$((ok+1))
    echo "[$n/$total] OK: $title (temp=$(vcgencmd measure_temp 2>/dev/null | cut -d= -f2) load=$(cut -d' ' -f1 /proc/loadavg))"
  else
    fail=$((fail+1))
    echo "[$n/$total] TIMEOUT (no rewrite in 6m): $title"
  fi

  sleep 5   # breathing room between files
done < "$LIST"

echo "=== batch finished $(date '+%F %T') — ok=$ok failed=$fail ==="
