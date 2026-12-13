#!/usr/bin/env bash
# test-homelab-health.sh — zero-dependency tests for the health collector.
# Run: bash tools/server/test-homelab-health.sh
#
# Every test builds a fake system in a temp dir: PATH shims for commands,
# files for /proc and /sys. Nothing here touches the real machine.
#
# cortex:no-root-guard — teardown deletes only `$ROOT`, the mktemp -d that setup made
# for that one test; no path comes from outside this file.

HERE="$(cd "$(dirname "$0")" && pwd)"
COLLECTOR="$HERE/homelab-health.sh"
PASS=0; FAIL=0

setup() {
  ROOT="$(mktemp -d)"; SHIM="$ROOT/bin"; FIX="$ROOT/fix"
  mkdir -p "$SHIM" "$FIX"
}
teardown() { [ -n "${ROOT:-}" ] && rm -rf "$ROOT"; }

# mkshim <name> — reads the fake executable's body from stdin (heredoc),
# so shim bodies can contain quotes freely.
mkshim() {
  { echo '#!/usr/bin/env bash'; cat; } > "$SHIM/$1"
  chmod +x "$SHIM/$1"
}

assert_contains() { # <haystack> <needle> <label>
  case "$1" in
    *"$2"*) PASS=$((PASS+1)); echo "  ok   $3" ;;
    *)      FAIL=$((FAIL+1)); echo "  FAIL $3"
            echo "       wanted substring: $2"
            echo "       got: $1" ;;
  esac
}
assert_missing() { # <haystack> <needle> <label>
  case "$1" in
    *"$2"*) FAIL=$((FAIL+1)); echo "  FAIL $3 (found unwanted: $2)" ;;
    *)      PASS=$((PASS+1)); echo "  ok   $3" ;;
  esac
}
assert_exit0() { # <code> <label>
  if [ "$1" = "0" ]; then PASS=$((PASS+1)); echo "  ok   $2"
  else FAIL=$((FAIL+1)); echo "  FAIL $2 (exit $1)"; fi
}

# Shims common to most tests: a clean boot, an idle journal.
common_shims() {
  mkshim last <<'EOS'
printf "reboot   system boot  Wed Jul 29 06:31   still running\nshutdown system down  Wed Jul 29 06:31 - 06:31\n"
EOS
  mkshim uptime <<'EOS'
echo "up 2 days, 3 hours"
EOS
  mkshim journalctl <<'EOS'
echo "nothing interesting here"
EOS
}

# ── Test: an unclean boot is reported as UNCLEAN ────────────────────────
echo "test: unclean boot detected"
setup
# Line 2 is how the PREVIOUS boot ended. "reboot" there = it never shut down.
mkshim last <<'EOS'
printf "reboot   system boot  Wed Jul 29 06:31   still running\nreboot   system boot  Mon Jul 27 15:17 - 06:31\n"
EOS
mkshim uptime <<'EOS'
echo "up 3 minutes"
EOS
out="$(PATH="$SHIM:$PATH" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| last boot | UNCLEAN |" "unclean boot shows UNCLEAN"
assert_exit0 "$code" "exits 0 on unclean boot"
teardown

# ── Test: a clean boot is reported as clean ─────────────────────────────
echo "test: clean boot detected"
setup
common_shims
out="$(PATH="$SHIM:$PATH" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| last boot | clean |" "clean boot shows clean"
assert_contains "$out" "| uptime | 2 days, 3 hours |" "uptime strips the 'up ' prefix"
assert_exit0 "$code" "exits 0 on clean boot"
teardown

# ── Test: zero brcmf errors renders exactly "0", not "0\n0" ─────────────
# grep -c prints 0 AND exits 1. A naive `|| echo 0` would double it.
echo "test: brcmf zero-count is not doubled"
setup
common_shims
echo 1 > "$FIX/roamoff"
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/roamoff" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| wifi errors (24h) | 0 |" "zero count renders as a single 0"
assert_contains "$out" "| roamoff | 1 |" "roamoff value is read from the file"
assert_exit0 "$code" "exits 0 with zero errors"
teardown

# ── Test: brcmf errors are counted ──────────────────────────────────────
echo "test: brcmf errors counted"
setup
common_shims
mkshim journalctl <<'EOS'
printf "brcmf_sdio_txfail boom\nmmc1: Timeout waiting for hardware interrupt\nfailed w/status -110\n"
EOS
echo 1 > "$FIX/roamoff"
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/roamoff" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| wifi errors (24h) | 3 |" "three matching lines counted"
assert_exit0 "$code" "exits 0 with errors present"
teardown

# ── Test: missing roamoff file degrades to n/a ──────────────────────────
echo "test: missing roamoff degrades"
setup
common_shims
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/does-not-exist" \
       HL_ROAMOFF_CONF="$FIX/does-not-exist" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| roamoff | n/a |" "absent roamoff renders n/a"
assert_exit0 "$code" "exits 0 when roamoff is absent"
teardown

# ── Test: unreadable sysfs falls back to the modprobe.d config ──────────
# The live value is 0400 root-only and cron runs unprivileged, so this
# fallback is the normal path on this machine, not an edge case.
echo "test: roamoff falls back to config"
setup
common_shims
printf '# comment\noptions brcmfmac roamoff=1\n' > "$FIX/roamoff.conf"
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/unreadable" \
       HL_ROAMOFF_CONF="$FIX/roamoff.conf" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| roamoff | 1 (cfg) |" "falls back to configured value, labelled"
assert_exit0 "$code" "exits 0 on config fallback"
teardown

# ── Test: live sysfs value wins over the config when readable ───────────
echo "test: live roamoff beats config"
setup
common_shims
echo 0 > "$FIX/roamoff.live"
printf 'options brcmfmac roamoff=1\n' > "$FIX/roamoff.conf"
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/roamoff.live" \
       HL_ROAMOFF_CONF="$FIX/roamoff.conf" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| roamoff | 0 |" "live value takes precedence and is unlabelled"
assert_exit0 "$code" "exits 0 when live value is readable"
teardown

# ── Test: healthy hardware renders every row ────────────────────────────
echo "test: full healthy system"
setup
common_shims
mkshim docker <<'EOS'
printf "a\nb\nc\n"
EOS
mkshim vcgencmd <<'EOS'
case "$1" in
  measure_temp)  echo "temp=56.0'C" ;;
  get_throttled) echo "throttled=0x0" ;;
esac
EOS
mkshim df <<'EOS'
echo "Filesystem Size Used Avail Use% Mounted"
case "$2" in
  /)                 echo "/dev/root 118G 30G 81G 27% /" ;;
  /mnt/RAID_Storage) echo "/dev/md0 916G 429G 442G 50% /mnt/RAID_Storage" ;;
esac
EOS
printf 'md0 : active raid1 sda[2] sdb[1]\n      976630464 blocks super 1.2 [2/2] [UU]\n' > "$FIX/mdstat"
echo 0 > "$FIX/mismatch"
echo 1 > "$FIX/roamoff"
out="$(PATH="$SHIM:$PATH" HL_MDSTAT="$FIX/mdstat" HL_MISMATCH="$FIX/mismatch" \
       HL_ROAMOFF="$FIX/roamoff" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| raid | [UU] |"       "raid state parsed from mdstat"
assert_contains "$out" "| mismatch_cnt | 0 |"  "mismatch_cnt read"
assert_contains "$out" "| containers up | 3 |" "container count from docker ps"
assert_contains "$out" "| temp | 56.0"         "temperature parsed"
assert_contains "$out" "| throttled | 0x0 |"   "throttled parsed"
assert_contains "$out" "/ 27%"                 "root disk usage rendered"
assert_contains "$out" "/mnt/RAID_Storage 50%" "raid disk usage rendered"
assert_exit0 "$code" "exits 0 on a healthy system"
teardown

# ── Test: a degraded array is visible ───────────────────────────────────
echo "test: degraded raid"
setup
common_shims
printf 'md0 : active raid1 sda[2]\n      976630464 blocks super 1.2 [2/1] [U_]\n' > "$FIX/mdstat"
echo 42 > "$FIX/mismatch"
out="$(PATH="$SHIM:$PATH" HL_MDSTAT="$FIX/mdstat" HL_MISMATCH="$FIX/mismatch" \
       bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| raid | [U_] |"       "degraded array shown as [U_]"
assert_contains "$out" "| mismatch_cnt | 42 |" "non-zero mismatch_cnt surfaced"
assert_exit0 "$code" "exits 0 on a degraded array"
teardown

# ── Test: THE degraded path — nothing available at all ──────────────────
# This is the guarantee that protects the backup: no commands, no files,
# and the collector must still emit a table and exit 0.
echo "test: everything missing still exits 0"
setup
# NOTE: /bin/bash by absolute path — with an emptied PATH the shell cannot
# even find `bash` to launch, which would fail with 127 for the wrong reason.
out="$(PATH="$SHIM" HL_MDSTAT="$FIX/nope" HL_MISMATCH="$FIX/nope" \
       HL_ROAMOFF="$FIX/nope" /bin/bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "## Homelab" "still emits the heading"
assert_contains "$out" "n/a"        "renders n/a for missing probes"
assert_exit0 "$code" "exits 0 with an empty PATH"
teardown

# ── Test: --frontmatter emits YAML lines only ───────────────────────────
echo "test: frontmatter mode"
setup
mkshim last <<'EOS'
printf "reboot   system boot  x\nreboot   system boot  y\n"
EOS
mkshim uptime <<'EOS'
echo "up 1 hour"
EOS
mkshim journalctl <<'EOS'
printf "brcmf_sdio_txfail one\nfailed w/status -110\n"
EOS
echo 7 > "$FIX/mismatch"
out="$(PATH="$SHIM:$PATH" HL_MISMATCH="$FIX/mismatch" bash "$COLLECTOR" --frontmatter 2>/dev/null)"; code=$?
assert_contains "$out" "mismatch_cnt: 7"    "frontmatter carries mismatch_cnt"
assert_contains "$out" "unclean_boot: true" "unclean boot is true"
assert_contains "$out" "brcmf_errors: 2"    "frontmatter carries brcmf count"
assert_missing  "$out" "## Homelab"         "frontmatter contains no table"
assert_exit0 "$code" "frontmatter mode exits 0"
teardown

# ── Test: clean boot reports unclean_boot false ─────────────────────────
echo "test: frontmatter clean boot"
setup
common_shims
out="$(PATH="$SHIM:$PATH" bash "$COLLECTOR" --frontmatter 2>/dev/null)"; code=$?
assert_contains "$out" "unclean_boot: false" "clean boot is false"
assert_exit0 "$code" "frontmatter clean-boot exits 0"
teardown

echo; echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
