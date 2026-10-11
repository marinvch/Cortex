# Homelab Health Digest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Cortex daily digest from "(nothing changed)" into a real homelab health record that answers, on its own, whether the `roamoff=1` WiFi mitigation worked.

**Architecture:** One new pure-stdout bash collector (`tools/server/homelab-health.sh`) that reads the system and prints markdown, plus a ~3-line splice into the existing `tools/server/cortex-cron.sh`. The collector is invoked in a way that cannot abort the cron ritual, because that ritual performs the only working automatic backup on this machine. A zero-dependency bash test harness drives development via PATH shims and file fixtures.

**Tech Stack:** bash (zero runtime deps — matches the repo's "core tooling is a few bash scripts" principle), `journalctl`, `last`, `docker`, `vcgencmd`, `/proc`, `/sys`, git.

## Global Constraints

- **No `sudo`.** Verified 2026-07-29: user `casaos` is in `adm` (journal), `docker`, `video` (vcgencmd); `/sys/block/md0/md/mismatch_cnt` is world-readable. If any step seems to need root, stop and report — do not add `sudo`.
- **The collector must never exit non-zero.** Partial data is a valid, desired outcome.
- **The collector must not use `set -e`.** Every probe degrades to `n/a` independently.
- **Never break the ritual.** `cortex-cron.sh` runs `set -euo pipefail` and ends in `git commit && git push`. Health collection must be unable to abort it.
- **Forbidden in `/home/casaos/ai-os`:** `git pull`, `git reset --hard origin/master`, `git clean -fd`. Upstream force-pushed these 494 commits out of existence on 2026-07-27 and there is no offsite backup. `team/` is untracked and `git clean -fd` would delete the live brain. Only ever `git add` explicit paths — never `git add -A`.
- **Work on branch `feat/homelab-digest`** (already created; spec committed as `0dfa089`).
- **Invoke scripts with `bash <path>`**, matching how cron invokes `cortex-cron.sh`. Do not rely on the executable bit; repo scripts are mode 644.
- **No new cron entry, no new systemd unit, no new service.**
- **`tools/` is in `.cortexignore`** — new scripts there correctly stay out of the knowledge graph. Do not add them to `.cortexignore` again.

---

## File Structure

| File | Responsibility |
|---|---|
| `tools/server/homelab-health.sh` **[create]** | Pure function: read system, print markdown block (default) or YAML frontmatter lines (`--frontmatter`). No writes, no network, no state. |
| `tools/server/test-homelab-health.sh` **[create]** | Zero-dep test harness. Builds PATH shims + file fixtures in a temp dir, asserts on collector stdout and exit code. |
| `tools/server/cortex-cron.sh` **[modify]** | Gains ~3 lines: capture health block, capture frontmatter, splice both into the report. Gains no knowledge of what health means. |
| `team/cortex/projects/homelab/2026-07-29-*.md` **[create]** | The seed incident note (written via the MCP capture path, not by hand). |
| `~/.claude/projects/-home-casaos/memory/pi4-wifi-roamoff-mitigation.md` **[create]** | One-line pointer + MEMORY.md index line. |

**Injection points** (how the collector is made testable without fake hardware) — every one defaults to the real system:

```bash
HL_MDSTAT=${HL_MDSTAT:-/proc/mdstat}
HL_MISMATCH=${HL_MISMATCH:-/sys/block/md0/md/mismatch_cnt}
HL_ROAMOFF=${HL_ROAMOFF:-/sys/module/brcmfmac/parameters/roamoff}
HL_WINDOW=${HL_WINDOW:--24 hours}
HL_MOUNTS=${HL_MOUNTS:-/ /mnt/RAID_Storage}
```

Commands (`last`, `journalctl`, `docker`, `vcgencmd`, `uptime`, `df`) are stubbed in tests by prepending a shim directory to `PATH`.

---

### Task 1: Test harness + boot signals

**Files:**
- Create: `tools/server/homelab-health.sh`
- Create: `tools/server/test-homelab-health.sh`

**Interfaces:**
- Consumes: nothing (first task)
- Produces: `bash tools/server/homelab-health.sh` prints a markdown block to stdout, exit 0. Test harness exposes shell functions `mkshim <name> <body>`, `assert_contains <haystack> <needle> <label>`, `assert_exit0 <label>`, and globals `$SHIM` (PATH shim dir), `$FIX` (fixture dir). Later tasks add tests to the same file and rows to the same `render()` function.

- [ ] **Step 1: Write the failing test**

Create `tools/server/test-homelab-health.sh`:

```bash
#!/usr/bin/env bash
# test-homelab-health.sh — zero-dependency tests for the health collector.
# Run: bash tools/server/test-homelab-health.sh
# Every test builds a fake system in a temp dir: PATH shims for commands,
# files for /proc and /sys. Nothing here touches the real machine.

HERE="$(cd "$(dirname "$0")" && pwd)"
COLLECTOR="$HERE/homelab-health.sh"
PASS=0; FAIL=0

setup() {
  ROOT="$(mktemp -d)"; SHIM="$ROOT/bin"; FIX="$ROOT/fix"
  mkdir -p "$SHIM" "$FIX"
}
teardown() { [ -n "${ROOT:-}" ] && rm -rf "$ROOT"; }

# mkshim <name> <body> — create a fake executable on PATH
mkshim() {
  printf '#!/usr/bin/env bash\n%s\n' "$2" > "$SHIM/$1"
  chmod +x "$SHIM/$1"
}

assert_contains() { # <haystack> <needle> <label>
  case "$1" in
    *"$2"*) PASS=$((PASS+1)); echo "  ok   $3" ;;
    *)      FAIL=$((FAIL+1)); echo "  FAIL $3"; echo "       wanted substring: $2"; echo "       got: $1" ;;
  esac
}
assert_exit0() { # <code> <label>
  if [ "$1" = "0" ]; then PASS=$((PASS+1)); echo "  ok   $2"
  else FAIL=$((FAIL+1)); echo "  FAIL $2 (exit $1)"; fi
}

# ── Test: an unclean boot is reported as UNCLEAN ────────────────────────
echo "test: unclean boot detected"
setup
# `last` lists newest first; line 2 is how the PREVIOUS boot ended.
# "reboot" there means it never shut down = unclean.
mkshim last 'printf "reboot   system boot  Wed Jul 29 06:31   still running\nreboot   system boot  Mon Jul 27 15:17 - 06:31\n"'
mkshim uptime 'echo "up 3 minutes"'
out="$(PATH="$SHIM:$PATH" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "UNCLEAN" "unclean boot shows UNCLEAN"
assert_exit0 "$code" "exits 0 on unclean boot"
teardown

# ── Test: a clean boot is reported as clean ─────────────────────────────
echo "test: clean boot detected"
setup
mkshim last 'printf "reboot   system boot  Wed Jul 29 06:31   still running\nshutdown system down  Wed Jul 29 06:31 - 06:31\n"'
mkshim uptime 'echo "up 3 minutes"'
out="$(PATH="$SHIM:$PATH" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "clean" "clean boot shows clean"
assert_exit0 "$code" "exits 0 on clean boot"
teardown

echo; echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash tools/server/test-homelab-health.sh`
Expected: FAIL — collector does not exist yet, `out` is empty, both `assert_contains` fail.

- [ ] **Step 3: Write minimal implementation**

Create `tools/server/homelab-health.sh`:

```bash
#!/usr/bin/env bash
# homelab-health.sh — print a markdown health block for this Raspberry Pi to stdout.
#
# PURE: no arguments (except --frontmatter), no state, no writes, no network.
# NEVER exits non-zero — partial data is the desired outcome, not an error.
# Deliberately does NOT use `set -e`: every probe degrades to n/a on its own.
#
# Usage:
#   bash homelab-health.sh                 # markdown table block
#   bash homelab-health.sh --frontmatter   # machine-readable YAML lines
#
# Injection points (tests override these; they default to the real system):
HL_MDSTAT="${HL_MDSTAT:-/proc/mdstat}"
HL_MISMATCH="${HL_MISMATCH:-/sys/block/md0/md/mismatch_cnt}"
HL_ROAMOFF="${HL_ROAMOFF:-/sys/module/brcmfmac/parameters/roamoff}"
HL_WINDOW="${HL_WINDOW:--24 hours}"
HL_MOUNTS="${HL_MOUNTS:-/ /mnt/RAID_Storage}"

# ── probes ──────────────────────────────────────────────────────────────
# `last` lists newest first, so line 2 is how the PREVIOUS boot ended.
# "shutdown" there means a normal stop. Empty (rotated wtmp, first boot)
# counts as clean so we never raise a false alarm.
# This mirrors the proven detector in ~/claude-monitor/healthcheck.sh.
probe_boot() {
  case "$(last -x reboot shutdown 2>/dev/null | sed -n 2p | awk '{print $1}')" in
    shutdown|"") echo "clean" ;;
    *)           echo "UNCLEAN" ;;
  esac
}

probe_uptime() {
  local u
  u="$(uptime -p 2>/dev/null)" || u=""
  u="${u#up }"
  [ -n "$u" ] && echo "$u" || echo "n/a"
}

render() {
  echo "## Homelab"
  echo
  echo "| signal | value |"
  echo "|---|---|"
  echo "| uptime | $(probe_uptime) |"
  echo "| last boot | $(probe_boot) |"
}

render
exit 0
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bash tools/server/test-homelab-health.sh`
Expected: PASS — `passed: 4  failed: 0`

- [ ] **Step 5: Sanity-check against the real machine**

Run: `bash tools/server/homelab-health.sh`
Expected: a table with a real uptime and `last boot | clean` (the 06:31 reboot today was clean — it was our own `reboot`).

- [ ] **Step 6: Commit**

```bash
git add tools/server/homelab-health.sh tools/server/test-homelab-health.sh
git commit -m "feat(health): collector skeleton with boot signals + test harness"
```

---

### Task 2: WiFi signals — the roamoff verdict

**Files:**
- Modify: `tools/server/homelab-health.sh` (add `probe_brcmf`, `probe_roamoff`; 2 rows in `render`)
- Modify: `tools/server/test-homelab-health.sh` (append tests before the summary block)

**Interfaces:**
- Consumes: `render()`, `mkshim`, `assert_contains`, `assert_exit0`, `$SHIM`, `$FIX` from Task 1
- Produces: `probe_brcmf()` → integer string; `probe_roamoff()` → `0`, `1`, or `n/a`

**Critical trap:** `grep -c` prints `0` **and exits 1** when there are no matches. Writing `grep -cE ... || echo 0` therefore emits `0\n0`, which corrupts the table. Use `|| true` and let grep's own `0` stand. The first test below exists specifically to catch this.

- [ ] **Step 1: Write the failing test**

Insert into `tools/server/test-homelab-health.sh`, immediately before the final `echo; echo "passed: ..."` lines:

```bash
# ── Test: zero brcmf errors renders exactly "0", not "0\n0" ─────────────
# grep -c prints 0 AND exits 1. A naive `|| echo 0` would double it.
echo "test: brcmf zero-count is not doubled"
setup
mkshim last 'printf "reboot x\nshutdown y\n"'
mkshim uptime 'echo "up 1 day"'
mkshim journalctl 'echo "nothing interesting here"'
echo 1 > "$FIX/roamoff"
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/roamoff" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| wifi errors (24h) | 0 |" "zero count renders as a single 0"
assert_contains "$out" "| roamoff | 1 |" "roamoff value is read from the file"
assert_exit0 "$code" "exits 0 with zero errors"
teardown

# ── Test: brcmf errors are counted ──────────────────────────────────────
echo "test: brcmf errors counted"
setup
mkshim last 'printf "reboot x\nshutdown y\n"'
mkshim uptime 'echo "up 1 day"'
mkshim journalctl 'printf "brcmf_sdio_txfail boom\nmmc1: Timeout waiting for hardware interrupt\nfailed w/status -110\n"'
echo 1 > "$FIX/roamoff"
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/roamoff" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| wifi errors (24h) | 3 |" "three matching lines counted"
assert_exit0 "$code" "exits 0 with errors present"
teardown

# ── Test: missing roamoff file degrades to n/a ──────────────────────────
echo "test: missing roamoff degrades"
setup
mkshim last 'printf "reboot x\nshutdown y\n"'
mkshim uptime 'echo "up 1 day"'
mkshim journalctl 'echo ""'
out="$(PATH="$SHIM:$PATH" HL_ROAMOFF="$FIX/does-not-exist" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| roamoff | n/a |" "absent roamoff renders n/a"
assert_exit0 "$code" "exits 0 when roamoff is absent"
teardown
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash tools/server/test-homelab-health.sh`
Expected: FAIL — no `wifi errors (24h)` or `roamoff` rows exist yet.

- [ ] **Step 3: Write minimal implementation**

Add these probes to `tools/server/homelab-health.sh` after `probe_uptime`:

```bash
# The signature that precedes a lockup by ~45 min. Ordered from most to
# least fatal; sdpcm_shared means the firmware is already dead.
HL_BRCMF_RE='mmc[0-9]+: Timeout waiting for hardware interrupt|CMD53 sg block|brcmf_sdio_txfail|failed w/status -110|sdpcm_shared'

probe_brcmf() {
  local n
  # `|| true` — grep -c exits 1 on zero matches but still prints "0".
  n="$(journalctl -k --since "$HL_WINDOW" --no-pager 2>/dev/null \
       | grep -cE "$HL_BRCMF_RE" || true)"
  [ -n "$n" ] && echo "$n" || echo "n/a"
}

probe_roamoff() {
  cat "$HL_ROAMOFF" 2>/dev/null || echo "n/a"
}
```

Add these two rows to `render()`, after the `last boot` row:

```bash
  echo "| wifi errors (24h) | $(probe_brcmf) |"
  echo "| roamoff | $(probe_roamoff) |"
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bash tools/server/test-homelab-health.sh`
Expected: PASS — `passed: 11  failed: 0`

- [ ] **Step 5: Sanity-check against the real machine**

Run: `bash tools/server/homelab-health.sh`
Expected: `wifi errors (24h) | 0` and `roamoff | 1` (both confirmed live on 2026-07-29).

- [ ] **Step 6: Commit**

```bash
git add tools/server/homelab-health.sh tools/server/test-homelab-health.sh
git commit -m "feat(health): brcmf error count and roamoff state"
```

---

### Task 3: RAID, containers, thermal, disk

**Files:**
- Modify: `tools/server/homelab-health.sh` (add 5 probes; 5 rows in `render`)
- Modify: `tools/server/test-homelab-health.sh` (append tests before the summary block)

**Interfaces:**
- Consumes: everything from Tasks 1–2
- Produces: `probe_raid()` → e.g. `[UU]` or `n/a`; `probe_mismatch()` → integer or `n/a`; `probe_containers()` → integer; `probe_temp()` → e.g. `56.0'C` or `n/a`; `probe_throttled()` → e.g. `0x0` or `n/a`; `probe_disk()` → single-line `/ 27% · /mnt/RAID_Storage 50%` or `n/a`

- [ ] **Step 1: Write the failing test**

Insert into `tools/server/test-homelab-health.sh` before the summary block:

```bash
# ── Test: healthy hardware renders every row ────────────────────────────
echo "test: full healthy system"
setup
mkshim last 'printf "reboot x\nshutdown y\n"'
mkshim uptime 'echo "up 2 days"'
mkshim journalctl 'echo ""'
mkshim docker 'printf "a\nb\nc\n"'
mkshim vcgencmd 'case "$1" in measure_temp) echo "temp=56.0'"'"'C";; get_throttled) echo "throttled=0x0";; esac'
mkshim df 'printf "Mounted on Use%%\n/ 27%%\n/mnt/RAID_Storage 50%%\n"'
printf 'md0 : active raid1 sda[2] sdb[1]\n      976630464 blocks super 1.2 [2/2] [UU]\n' > "$FIX/mdstat"
echo 0 > "$FIX/mismatch"
echo 1 > "$FIX/roamoff"
out="$(PATH="$SHIM:$PATH" HL_MDSTAT="$FIX/mdstat" HL_MISMATCH="$FIX/mismatch" \
       HL_ROAMOFF="$FIX/roamoff" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "| raid | [UU] |"          "raid state parsed from mdstat"
assert_contains "$out" "| mismatch_cnt | 0 |"     "mismatch_cnt read"
assert_contains "$out" "| containers up | 3 |"    "container count from docker ps"
assert_contains "$out" "| temp | 56.0"            "temperature parsed"
assert_contains "$out" "| throttled | 0x0 |"      "throttled parsed"
assert_exit0 "$code" "exits 0 on a healthy system"
teardown

# ── Test: a degraded array is visible ───────────────────────────────────
echo "test: degraded raid"
setup
mkshim last 'printf "reboot x\nshutdown y\n"'
mkshim uptime 'echo "up 2 days"'
mkshim journalctl 'echo ""'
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
out="$(PATH="$SHIM" HL_MDSTAT="$FIX/nope" HL_MISMATCH="$FIX/nope" \
       HL_ROAMOFF="$FIX/nope" bash "$COLLECTOR" 2>/dev/null)"; code=$?
assert_contains "$out" "## Homelab" "still emits the heading"
assert_contains "$out" "n/a"        "renders n/a for missing probes"
assert_exit0 "$code" "exits 0 with an empty PATH"
teardown
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash tools/server/test-homelab-health.sh`
Expected: FAIL — the `raid`, `mismatch_cnt`, `containers up`, `temp`, `throttled` rows do not exist.

- [ ] **Step 3: Write minimal implementation**

Add these probes to `tools/server/homelab-health.sh` after `probe_roamoff`:

```bash
probe_raid() {
  local s
  s="$(grep -oE '\[[U_]+\]' "$HL_MDSTAT" 2>/dev/null | head -1 || true)"
  [ -n "$s" ] && echo "$s" || echo "n/a"
}

probe_mismatch() {
  cat "$HL_MISMATCH" 2>/dev/null || echo "n/a"
}

probe_containers() {
  # `wc -l` always succeeds; a missing docker just yields 0.
  docker ps -q 2>/dev/null | wc -l | tr -d ' '
}

probe_temp() {
  local t
  t="$(vcgencmd measure_temp 2>/dev/null | sed 's/^temp=//' || true)"
  [ -n "$t" ] && { echo "$t"; return; }
  # Fallback: sysfs millidegrees, e.g. 55991 -> 55.9'C
  t="$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || true)"
  [ -n "$t" ] && echo "$((t / 1000)).$(( (t % 1000) / 100 ))'C" || echo "n/a"
}

probe_throttled() {
  local t
  t="$(vcgencmd get_throttled 2>/dev/null | sed 's/^throttled=//' || true)"
  [ -n "$t" ] && echo "$t" || echo "n/a"
}

probe_disk() {
  local out=""
  local m pct
  for m in $HL_MOUNTS; do
    pct="$(df -h "$m" 2>/dev/null | awk 'NR==2{print $5}' || true)"
    [ -n "$pct" ] || pct="n/a"
    [ -n "$out" ] && out="$out · "
    out="$out$m $pct"
  done
  [ -n "$out" ] && echo "$out" || echo "n/a"
}
```

Add these rows to `render()`, after the `roamoff` row:

```bash
  echo "| raid | $(probe_raid) |"
  echo "| mismatch_cnt | $(probe_mismatch) |"
  echo "| containers up | $(probe_containers) |"
  echo "| temp | $(probe_temp) |"
  echo "| throttled | $(probe_throttled) |"
  echo "| disk | $(probe_disk) |"
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bash tools/server/test-homelab-health.sh`
Expected: PASS — `passed: 25  failed: 0`

- [ ] **Step 5: Sanity-check against the real machine**

Run: `bash tools/server/homelab-health.sh`
Expected, matching the 2026-07-29 baseline: `raid | [UU]`, `mismatch_cnt | 0`, `containers up | 23`, `temp | 5x.x'C`, `throttled | 0x0`, `disk | / 27% · /mnt/RAID_Storage 50%`.

If `containers up` reads anything other than 23, **stop and report it** — that is a real finding, not a test failure.

- [ ] **Step 6: Commit**

```bash
git add tools/server/homelab-health.sh tools/server/test-homelab-health.sh
git commit -m "feat(health): raid, container, thermal and disk signals"
```

---

### Task 4: Machine-readable frontmatter mode

**Files:**
- Modify: `tools/server/homelab-health.sh` (add `--frontmatter` branch)
- Modify: `tools/server/test-homelab-health.sh` (append tests before the summary block)

**Interfaces:**
- Consumes: all probes from Tasks 1–3
- Produces: `bash homelab-health.sh --frontmatter` emits exactly three lines — `mismatch_cnt: <v>`, `unclean_boot: <true|false>`, `brcmf_errors: <n>` — with no table and no blank lines. `cortex-cron.sh` (Task 5) splices these into the digest's YAML header.

**Design note:** `cortex-cron.sh` calls this script twice (once plain, once `--frontmatter`). That is deliberate: it keeps the cron edit to ~3 lines and makes each mode independently testable. The cost is one extra `journalctl` read at 06:00 and a theoretical inconsistency if a container stops between the two calls — negligible for a daily snapshot, and not worth complicating the ritual that performs the backup.

- [ ] **Step 1: Write the failing test**

Insert into `tools/server/test-homelab-health.sh` before the summary block:

```bash
# ── Test: --frontmatter emits YAML lines only ───────────────────────────
echo "test: frontmatter mode"
setup
mkshim last 'printf "reboot   system boot  x\nreboot   system boot  y\n"'   # unclean
mkshim uptime 'echo "up 1 hour"'
mkshim journalctl 'printf "brcmf_sdio_txfail one\nfailed w/status -110\n"'
echo 7 > "$FIX/mismatch"
out="$(PATH="$SHIM:$PATH" HL_MISMATCH="$FIX/mismatch" bash "$COLLECTOR" --frontmatter 2>/dev/null)"; code=$?
assert_contains "$out" "mismatch_cnt: 7"     "frontmatter carries mismatch_cnt"
assert_contains "$out" "unclean_boot: true"  "unclean boot is true"
assert_contains "$out" "brcmf_errors: 2"     "frontmatter carries brcmf count"
assert_exit0 "$code" "frontmatter mode exits 0"
# It must NOT contain the table, or it would corrupt the YAML header.
case "$out" in
  *"## Homelab"*) FAIL=$((FAIL+1)); echo "  FAIL frontmatter must not contain the table" ;;
  *)              PASS=$((PASS+1)); echo "  ok   frontmatter contains no table" ;;
esac
teardown

# ── Test: clean boot reports unclean_boot false ─────────────────────────
echo "test: frontmatter clean boot"
setup
mkshim last 'printf "reboot   system boot  x\nshutdown system down  y\n"'
mkshim uptime 'echo "up 1 hour"'
mkshim journalctl 'echo ""'
out="$(PATH="$SHIM:$PATH" bash "$COLLECTOR" --frontmatter 2>/dev/null)"; code=$?
assert_contains "$out" "unclean_boot: false" "clean boot is false"
assert_exit0 "$code" "frontmatter clean-boot exits 0"
teardown
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash tools/server/test-homelab-health.sh`
Expected: FAIL — `--frontmatter` is ignored, so the table is printed and the YAML assertions fail.

- [ ] **Step 3: Write minimal implementation**

In `tools/server/homelab-health.sh`, replace the final two lines (`render` and `exit 0`) with:

```bash
frontmatter() {
  local boot; boot="$(probe_boot)"
  echo "mismatch_cnt: $(probe_mismatch)"
  [ "$boot" = "UNCLEAN" ] && echo "unclean_boot: true" || echo "unclean_boot: false"
  echo "brcmf_errors: $(probe_brcmf)"
}

case "${1:-}" in
  --frontmatter) frontmatter ;;
  *)             render ;;
esac
exit 0
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bash tools/server/test-homelab-health.sh`
Expected: PASS — `passed: 32  failed: 0`

- [ ] **Step 5: Sanity-check against the real machine**

Run: `bash tools/server/homelab-health.sh --frontmatter`
Expected exactly three lines: `mismatch_cnt: 0`, `unclean_boot: false`, `brcmf_errors: 0`.

- [ ] **Step 6: Commit**

```bash
git add tools/server/homelab-health.sh tools/server/test-homelab-health.sh
git commit -m "feat(health): machine-readable --frontmatter mode"
```

---

### Task 5: Splice into the ritual, without endangering the backup

**Files:**
- Modify: `tools/server/cortex-cron.sh:38` (after `mkdir -p`) and `:63-75` (the report block)
- Create: `tools/server/test-cron-isolation.sh`

**Interfaces:**
- Consumes: `bash homelab-health.sh` and `bash homelab-health.sh --frontmatter` from Tasks 1–4
- Produces: digests containing a `## Homelab` section and three extra YAML fields

**This is the task where a mistake costs the backup.** `cortex-cron.sh` runs `set -euo pipefail` and ends in `git commit && git push`. The collector is therefore invoked only inside a command substitution with `|| echo`, which cannot abort the parent.

- [ ] **Step 1: Write the failing test**

Create `tools/server/test-cron-isolation.sh`:

```bash
#!/usr/bin/env bash
# test-cron-isolation.sh — proves the ritual still commits when health
# collection fails. This is the guarantee that protects the only working
# automatic backup on this machine.
# Run: bash tools/server/test-cron-isolation.sh

HERE="$(cd "$(dirname "$0")" && pwd)"
PASS=0; FAIL=0
ROOT="$(mktemp -d)"

# A throwaway brain: a git repo with a bare origin, so pull/push both work.
git init -q --bare "$ROOT/origin.git"
git clone -q "$ROOT/origin.git" "$ROOT/brain"
cd "$ROOT/brain"
git config user.email t@t; git config user.name t
mkdir -p digests && echo seed > digests/.keep
git add digests/.keep && git commit -qm seed && git push -q origin HEAD:master
git branch -q --set-upstream-to=origin/master 2>/dev/null || true

# Sabotage: a collector that fails hard, exactly as a wedged box would.
BROKEN="$ROOT/homelab-health.sh"
printf '#!/usr/bin/env bash\necho "boom" >&2\nexit 1\n' > "$BROKEN"

# Run the real cron script with the broken collector beside it.
cp "$HERE/cortex-cron.sh" "$ROOT/cortex-cron.sh"
set +e
BRAIN_DIR="$ROOT/brain" bash "$ROOT/cortex-cron.sh" --daily >"$ROOT/out" 2>&1
code=$?
set -e

today="$(date +%F)"
if [ "$code" = "0" ]; then PASS=$((PASS+1)); echo "  ok   ritual exits 0 despite collector failure"
else FAIL=$((FAIL+1)); echo "  FAIL ritual exited $code"; cat "$ROOT/out"; fi

if [ -f "$ROOT/brain/digests/$today.md" ]; then PASS=$((PASS+1)); echo "  ok   digest was still written"
else FAIL=$((FAIL+1)); echo "  FAIL no digest written"; fi

if git -C "$ROOT/brain" log --oneline -1 | grep -q "Daily digest"; then
  PASS=$((PASS+1)); echo "  ok   digest was still committed"
else FAIL=$((FAIL+1)); echo "  FAIL digest not committed"; fi

if grep -q "health collection failed" "$ROOT/brain/digests/$today.md"; then
  PASS=$((PASS+1)); echo "  ok   failure is recorded in the note"
else FAIL=$((FAIL+1)); echo "  FAIL failure not recorded"; fi

cd /; rm -rf "$ROOT"
echo; echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bash tools/server/test-cron-isolation.sh`
Expected: FAIL on "failure is recorded in the note" — `cortex-cron.sh` does not call the collector yet, so the marker string is absent. (The other three assertions may already pass; that is fine and expected.)

- [ ] **Step 3: Write minimal implementation**

In `tools/server/cortex-cron.sh`, immediately after line 38 (`mkdir -p "$(dirname "$OUT")"`), insert:

```bash
# 2b. homelab health — isolated so a failure here can never abort the
# commit+push below. `|| echo` absorbs any non-zero exit, 2>/dev/null keeps
# stderr out of the note, and command substitution cannot abort the parent.
HL="$(dirname "$0")/homelab-health.sh"
health="$(bash "$HL" 2>/dev/null || echo '- (health collection failed)')"
health_fm="$(bash "$HL" --frontmatter 2>/dev/null || true)"
```

Then in the report block, change the frontmatter and body. Replace:

```bash
  echo "tags: [cadence, auto]"
  echo "---"
```

with:

```bash
  echo "tags: [cadence, auto]"
  [ -n "$health_fm" ] && echo "$health_fm"
  echo "---"
```

and replace:

```bash
  if [ -n "$summary" ]; then echo "$summary"; echo; fi
```

with:

```bash
  if [ -n "$summary" ]; then echo "$summary"; echo; fi
  echo "$health"
  echo
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bash tools/server/test-cron-isolation.sh`
Expected: PASS — `passed: 4  failed: 0`

Run: `bash tools/server/test-homelab-health.sh`
Expected: still PASS — `passed: 32  failed: 0`

- [ ] **Step 5: Full dry run against the real brain**

```bash
BRAIN_DIR=/home/casaos/ai-os/team/cortex bash tools/server/cortex-cron.sh --daily
cat /home/casaos/ai-os/team/cortex/digests/$(date +%F).md
```

Expected: the digest now opens with YAML including `mismatch_cnt: 0`, `unclean_boot: false`, `brcmf_errors: 0`, followed by a populated `## Homelab` table, followed by the existing file-change list. The script prints `pushed digests/<date>.md`.

Verify the commit landed, rather than trusting the exit code:

```bash
git -C /home/casaos/ai-os/team/cortex show --stat HEAD
```

- [ ] **Step 6: Commit**

```bash
git add tools/server/cortex-cron.sh tools/server/test-cron-isolation.sh
git commit -m "feat(cadence): splice homelab health into the daily digest

Isolated via command substitution with a || fallback so a failing probe
can never abort the commit+push that backs up the brain."
```

---

### Task 6: Seed note + memory pointer

**Files:**
- Create: `team/cortex/projects/homelab/<date>-<id>.md` (written by the MCP `capture` tool, not by hand)
- Create: `~/.claude/projects/-home-casaos/memory/pi4-wifi-roamoff-mitigation.md`
- Modify: `~/.claude/projects/-home-casaos/memory/MEMORY.md` (one line)

**Interfaces:**
- Consumes: the health digest from Task 5 (the note's open question is what the digest answers)
- Produces: a note retrievable by `recall`, pushed to `cortex-brain.git`

- [ ] **Step 1: Write the note through the capture path**

Use the `mcp__ai-os__capture` tool with `project: "homelab"` and `team: "cortex"` so it lands in `team/cortex/projects/homelab/` and inherits the automatic commit-and-push. Do **not** hand-write the file — the point is to exercise the real path.

Content:

```markdown
# WiFi firmware wedge — roamoff=1 mitigation

**Date:** 2026-07-29 · **Status:** mitigation applied, verdict due 2026-08-08

## Signature
The BCM43455 firmware dies on the SDIO bus. In order of escalation:
- `mmc1: Timeout waiting for hardware interrupt`
- `brcmfmac: mmc_submit_one: CMD53 sg block write failed -110`
- `brcmfmac: brcmf_sdio_readshared: invalid sdpcm_shared address 0x00000000`

The last line means the firmware is dead. `brcmfmac` has no way to restart
it, so the network stays dead until the machine reboots — and this box is
WiFi-only. The sequence appears roughly 45 minutes before a full lockup.

## Why roamoff and not feature_disable
`/sys/module/brcmfmac/parameters/` on this build contains exactly:
`alternative_fw_path`, `debug`, `roamoff`. The widely-cited
`feature_disable=0x82000` workaround is **absent here**, and an unknown
module parameter makes `brcmfmac` refuse to load — which would strand a
machine with no Ethernet and no physical access. Verified before applying.

WiFi power-save was already disabled (2026-07-21), so `roamoff` was the one
remaining lever. There is a single fixed AP at 192.168.1.1, so firmware
roaming buys nothing here and is pure risk.

## Applied
- `/etc/modprobe.d/99-brcmfmac-roamoff.conf` → `options brcmfmac roamoff=1`
- `/usr/local/sbin/wifi-rollback.sh`, root `@reboot`: waits 240s, pings the
  gateway, and reverts + reboots if unreachable. Loop-proof because it
  begins with `[ -f "$CONF" ] || exit 0` — once it has reverted, the file is
  gone and it can never fire twice.
- Home Assistant stopped with `docker stop -t 120` first (it corrupts its
  SQLite DB on a short timeout).

## Verified after reboot
roamoff=1 live · wlan0 up on 192.168.1.10 · gateway 1.0ms · 0 brcmf errors ·
23/23 containers up · clean shutdown/boot · guard logged
"roamoff=1 is fine, keeping it".

## Open question
This is a mitigation, not a cure — it reduces how often the firmware wedges;
it cannot fix a chip with no firmware-reset path. **Baseline: 10 unclean
reboots in 8 days. A clean run past 2026-08-08 means it worked.** The daily
digest now records `unclean_boot` and `brcmf_errors`, so the answer is a
grep over `digests/*.md` rather than a fresh investigation.

The real fix remains an Ethernet cable — direct to the Pi, not through the
USB hub that took down the RAID.
```

- [ ] **Step 2: Verify the note is retrievable and backed up**

```bash
ls team/cortex/projects/homelab/
git -C team/cortex log --oneline -2
```
Expected: the note file exists and a commit for it was pushed.

Then confirm `recall` finds it by calling `mcp__ai-os__recall` with query `roamoff`.
Expected: the note is returned. If it is not, stop and report — that means `.cortexignore` or the walk is excluding `team/`, contradicting the spec's verified finding.

- [ ] **Step 3: Write the auto-memory pointer**

Create `~/.claude/projects/-home-casaos/memory/pi4-wifi-roamoff-mitigation.md`:

```markdown
---
name: pi4-wifi-roamoff-mitigation
description: BCM43455 firmware wedge mitigated with roamoff=1 on 2026-07-29; verdict due 2026-08-08
metadata:
  type: project
---

The Pi's WiFi firmware dies on the SDIO bus (`sdpcm_shared 0x00000000`) ~45 min
before the box locks up. On 2026-07-29 we applied `roamoff=1` via
`/etc/modprobe.d/99-brcmfmac-roamoff.conf`, with a loop-proof rollback guard at
`/usr/local/sbin/wifi-rollback.sh`. `feature_disable` does NOT exist in this
driver build — using it would strand the machine.

Baseline was 10 unclean reboots in 8 days. **A clean run past 2026-08-08 means
it worked.** Full write-up is in cortex: `recall` for "roamoff", or
`team/cortex/projects/homelab/`. Daily digests record `unclean_boot` and
`brcmf_errors`. See [[pi4-hardware-wifi]] and [[pi4-freeze-causes-ruled-out]].
```

Append to `~/.claude/projects/-home-casaos/memory/MEMORY.md`:

```markdown
- [WiFi roamoff мitigation](pi4-wifi-roamoff-mitigation.md) — приложено 29 юли; присъдата е чист период до 8 август
```

- [ ] **Step 4: Commit the plan-tracked files**

The seed note is committed automatically by `capture` inside `team/cortex`. Auto-memory lives outside the repo and is not committed. Only the plan document itself needs committing here:

```bash
git add docs/superpowers/plans/2026-07-29-homelab-digest.md
git commit -m "docs(plan): homelab health digest implementation plan"
```

---

## Verification (run before claiming completion)

```bash
bash tools/server/test-homelab-health.sh    # expect passed: 32  failed: 0
bash tools/server/test-cron-isolation.sh    # expect passed: 4   failed: 0
bash tools/server/homelab-health.sh         # expect a fully populated table
git -C team/cortex log --oneline -3         # expect digest + seed note commits, pushed
```

Then confirm the real cron firing at 06:00 on 2026-07-30 produced a populated digest:

```bash
cat team/cortex/digests/2026-07-30.md
```

Do not report success on exit codes alone — read the digest content.
