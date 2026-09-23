#!/usr/bin/env bash
# disk-trend.test.sh — tests for the disk trend projection (monitor/lib-disk-trend.sh).
# Run: bash homelab/tools/test/disk-trend.test.sh, or all tests via run.sh.
#
# cortex:no-root-guard — every deletion here is "$ROOT", a mktemp -d this script
# created itself; no path comes from outside this file.
#
# Why a separate unit: healthcheck.sh is 39 KB and runs every few minutes from
# cron. Arithmetic that decides whether to wake a human is worth testing on its
# own, with dates supplied rather than read from the clock.

HERE="$(cd "$(dirname "$0")/../../monitor" && pwd)"
. "$HERE/lib-disk-trend.sh"

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  ok   $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL $1"; echo "         wanted [$3], got [$2]"; }
is()  { [ "$2" = "$3" ] && ok "$1" || bad "$1" "$2" "$3"; }

# ── recording ────────────────────────────────────────────────────────────
F="$ROOT/h.tsv"

disk_trend_record "$F" 2026-09-01 70
is "records a first sample" "$(wc -l < "$F" | tr -d ' ')" "1"

disk_trend_record "$F" 2026-09-01 71
is "same day twice does not append" "$(wc -l < "$F" | tr -d ' ')" "1"

is "and keeps the first value of that day" "$(cut -f2 "$F")" "70"

disk_trend_record "$F" 2026-09-02 72
is "a new day appends" "$(wc -l < "$F" | tr -d ' ')" "2"

# A cron job running every few minutes must not grow the file without bound.
for d in $(seq -w 1 40); do disk_trend_record "$F" "2026-10-$d" 80; done
is "history is pruned" "$([ "$(wc -l < "$F")" -le 120 ] && echo yes)" "yes"

# ── projection ───────────────────────────────────────────────────────────
G="$ROOT/g.tsv"
: > "$G"
disk_trend_record "$G" 2026-08-30 75
disk_trend_record "$G" 2026-09-13 84
# 9 points over 14 days = 0.642/day; 90-84 = 6 points => 9 days
is "projects days to the threshold" "$(disk_trend_days_left "$G" 84 90 7)" "9"

# The library reports the distance; deciding whether that distance is worth
# waking someone for belongs to the caller (DISK_RAID_PROJECT_DAYS).
is "reports a far-off threshold too" "$(disk_trend_days_left "$G" 84 200 7)" "180"

H="$ROOT/flat.tsv"
: > "$H"
disk_trend_record "$H" 2026-08-30 75
disk_trend_record "$H" 2026-09-13 75
is "a flat disk projects nothing" "$(disk_trend_days_left "$H" 75 90 7)" ""

S="$ROOT/shrink.tsv"
: > "$S"
disk_trend_record "$S" 2026-08-30 84
disk_trend_record "$S" 2026-09-13 75
is "a shrinking disk projects nothing" "$(disk_trend_days_left "$S" 75 90 7)" ""

# Two samples an hour apart must not extrapolate to a screaming alert.
T="$ROOT/short.tsv"
: > "$T"
disk_trend_record "$T" 2026-09-12 83
disk_trend_record "$T" 2026-09-13 84
is "refuses to project from too short a span" "$(disk_trend_days_left "$T" 84 90 7)" ""

U="$ROOT/one.tsv"
: > "$U"
disk_trend_record "$U" 2026-09-13 84
is "one sample projects nothing" "$(disk_trend_days_left "$U" 84 90 7)" ""

is "a missing file projects nothing" "$(disk_trend_days_left "$ROOT/nope.tsv" 84 90 7)" ""

# Already past the threshold: the hard check owns that case, not this one.
V="$ROOT/over.tsv"
: > "$V"
disk_trend_record "$V" 2026-08-30 88
disk_trend_record "$V" 2026-09-13 92
is "past the threshold projects nothing" "$(disk_trend_days_left "$V" 92 90 7)" ""

# A corrupt line must not crash a monitoring script.
W="$ROOT/junk.tsv"
printf 'not-a-date\tzz\n2026-08-30\t75\n2026-09-13\t84\n' > "$W"
is "survives a malformed line" "$(disk_trend_days_left "$W" 84 90 7)" "9"

echo
echo "passed: $PASS  failed: $FAIL"   # the format run.sh counts
[ "$FAIL" -eq 0 ]
