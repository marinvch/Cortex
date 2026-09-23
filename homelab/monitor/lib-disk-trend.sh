#!/usr/bin/env bash
# lib-disk-trend.sh — disk fill projection for healthcheck.sh.
#
# Why this exists. DISK_RAID_PCT_MAX=90 is a bare threshold: silent at 89%,
# screaming at 91%, and it tells you nothing about how much time you have. The
# array went 74% (2026-08-20) -> 75% (08-30) -> 84% (09-13) with no warning at
# any point, because no history of the value was ever kept. By the time a bare
# threshold fires on an array this size, the runway is days.
#
# This keeps a daily sample and answers a different question: at the rate of the
# last few weeks, how many days until the threshold? The hard check stays
# exactly as it was — this only adds an earlier, quieter finding.
#
# Deliberately NOT a least-squares fit. Two endpoints over a two-week span are
# what the data supports; a regression over a noisy series would look more
# precise without being more correct.

# disk_trend_record FILE DATE PCT
# One sample per day, first write of the day wins. Safe to call every few
# minutes from cron: repeat calls on the same day are no-ops.
disk_trend_record() {
  local file="$1" d="$2" pct="$3" last=""
  [ -n "$file" ] && [ -n "$d" ] && [ -n "$pct" ] || return 0
  if [ -s "$file" ]; then
    last="$(tail -n1 "$file" 2>/dev/null | cut -f1)"
    [ "$last" = "$d" ] && return 0
  fi
  printf '%s\t%s\n' "$d" "$pct" >> "$file" 2>/dev/null || return 0
  # Cron appends forever; keep the file bounded. 120 days is well past any
  # span the projection below looks at.
  if [ "$(wc -l < "$file" 2>/dev/null || echo 0)" -gt 120 ]; then
    tail -n 120 "$file" > "$file.tmp" 2>/dev/null && mv "$file.tmp" "$file"
  fi
  return 0
}

# disk_trend_days_left FILE CURRENT_PCT THRESHOLD MIN_SPAN_DAYS
# Echoes whole days until CURRENT_PCT reaches THRESHOLD at the observed rate,
# or nothing at all when the question cannot be answered honestly:
#   - fewer than two usable samples, or a span shorter than MIN_SPAN_DAYS
#   - the disk is flat or shrinking (no finite answer)
#   - already at or past the threshold (the hard check owns that case)
# Printing nothing is the "no opinion" signal; callers test for empty.
disk_trend_days_left() {
  local file="$1" pct="$2" thresh="$3" min_span="${4:-7}"
  [ -r "$file" ] || return 0
  [ "$pct" -lt "$thresh" ] 2>/dev/null || return 0

  local valid first last d0 p0 d1 p1 e0 e1 span
  valid="$(grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}	[0-9]+$' "$file" 2>/dev/null)"
  [ -n "$valid" ] || return 0
  [ "$(printf '%s\n' "$valid" | wc -l)" -ge 2 ] || return 0

  first="$(printf '%s\n' "$valid" | head -n1)"
  last="$(printf '%s\n' "$valid" | tail -n1)"
  d0="${first%%	*}"; p0="${first##*	}"
  d1="${last%%	*}";  p1="${last##*	}"

  e0="$(date -d "$d0" +%s 2>/dev/null)" || return 0
  e1="$(date -d "$d1" +%s 2>/dev/null)" || return 0
  [ -n "$e0" ] && [ -n "$e1" ] || return 0
  span=$(( (e1 - e0) / 86400 ))
  [ "$span" -ge "$min_span" ] || return 0
  [ "$p1" -gt "$p0" ] || return 0

  awk -v p0="$p0" -v p1="$p1" -v span="$span" -v pct="$pct" -v th="$thresh" \
    'BEGIN{ rate=(p1-p0)/span; if(rate<=0) exit; d=int((th-pct)/rate); if(d<0) d=0; print d }'
  return 0
}
