#!/usr/bin/env bash
# homelab-health.sh — print a markdown health block for this Raspberry Pi to stdout.
#
# PURE: no arguments (except --frontmatter), no state, no writes, no network.
# NEVER exits non-zero — partial data is the desired outcome, not an error.
# Deliberately does NOT use `set -e`: every probe degrades to n/a on its own,
# because this is called from cortex-cron.sh, which performs the only working
# automatic backup on this machine.
#
# Usage:
#   bash homelab-health.sh                 # markdown table block
#   bash homelab-health.sh --frontmatter   # machine-readable YAML lines
#
# Injection points (tests override these; they default to the real system):
HL_MDSTAT="${HL_MDSTAT:-/proc/mdstat}"
HL_MISMATCH="${HL_MISMATCH:-/sys/block/md0/md/mismatch_cnt}"
HL_ROAMOFF="${HL_ROAMOFF:-/sys/module/brcmfmac/parameters/roamoff}"
HL_ROAMOFF_CONF="${HL_ROAMOFF_CONF:-/etc/modprobe.d/99-brcmfmac-roamoff.conf}"
HL_WINDOW="${HL_WINDOW:--24 hours}"
HL_MOUNTS="${HL_MOUNTS:-/ /mnt/RAID_Storage}"

# The signature that precedes a lockup by ~45 min. sdpcm_shared means the
# firmware is already dead and only a reboot recovers it.
HL_BRCMF_RE='mmc[0-9]+: Timeout waiting for hardware interrupt|CMD53 sg block|brcmf_sdio_txfail|failed w/status -110|sdpcm_shared'

# ── probes ──────────────────────────────────────────────────────────────

# `last` lists newest first, so line 2 is how the PREVIOUS boot ended.
# "shutdown" there means a normal stop. Empty (rotated wtmp, first boot)
# counts as clean so we never raise a false alarm.
# Mirrors the proven detector in ~/claude-monitor/healthcheck.sh.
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
  if [ -n "$u" ]; then echo "$u"; else echo "n/a"; fi
}

probe_brcmf() {
  local n
  # `|| true` — grep -c exits 1 on zero matches but still prints "0".
  # Without it, a `|| echo 0` fallback would emit "0" twice.
  n="$(journalctl -k --since "$HL_WINDOW" --no-pager 2>/dev/null \
       | grep -cE "$HL_BRCMF_RE" || true)"
  if [ -n "$n" ]; then echo "$n"; else echo "n/a"; fi
}

# The live sysfs value is 0400 root-only, and this script runs unprivileged
# from cron. Fall back to the modprobe.d config, which is world-readable, and
# label it "(cfg)" so the reader knows it is the configured value, not the
# running one. Both agreeing is the normal case; only a reboot can diverge them.
probe_roamoff() {
  local v
  v="$(cat "$HL_ROAMOFF" 2>/dev/null || true)"
  if [ -n "$v" ]; then echo "$v"; return; fi
  v="$(grep -hoE 'roamoff=[0-9]+' "$HL_ROAMOFF_CONF" 2>/dev/null | head -1 || true)"
  if [ -n "$v" ]; then echo "${v#roamoff=} (cfg)"; else echo "n/a"; fi
}

probe_raid() {
  local s
  s="$(grep -oE '\[[U_]+\]' "$HL_MDSTAT" 2>/dev/null | head -1 || true)"
  if [ -n "$s" ]; then echo "$s"; else echo "n/a"; fi
}

probe_mismatch() {
  cat "$HL_MISMATCH" 2>/dev/null || echo "n/a"
}

probe_containers() {
  local n
  n="$(docker ps -q 2>/dev/null | wc -l 2>/dev/null | tr -d ' ' || true)"
  if [ -n "$n" ]; then echo "$n"; else echo "n/a"; fi
}

probe_temp() {
  local t
  t="$(vcgencmd measure_temp 2>/dev/null | sed 's/^temp=//' || true)"
  if [ -n "$t" ]; then echo "$t"; return; fi
  # Fallback: sysfs millidegrees, e.g. 55991 -> 55.9'C
  t="$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null || true)"
  case "$t" in
    ''|*[!0-9]*) echo "n/a" ;;
    *)           echo "$((t / 1000)).$(( (t % 1000) / 100 ))'C" ;;
  esac
}

probe_throttled() {
  local t
  t="$(vcgencmd get_throttled 2>/dev/null | sed 's/^throttled=//' || true)"
  if [ -n "$t" ]; then echo "$t"; else echo "n/a"; fi
}

probe_disk() {
  local out="" m pct
  for m in $HL_MOUNTS; do
    pct="$(df -h "$m" 2>/dev/null | awk 'NR==2{print $5}' || true)"
    [ -n "$pct" ] || pct="n/a"
    [ -n "$out" ] && out="$out · "
    out="$out$m $pct"
  done
  if [ -n "$out" ]; then echo "$out"; else echo "n/a"; fi
}

# ── output ──────────────────────────────────────────────────────────────

render() {
  echo "## Homelab"
  echo
  echo "| signal | value |"
  echo "|---|---|"
  echo "| uptime | $(probe_uptime) |"
  echo "| last boot | $(probe_boot) |"
  echo "| wifi errors (24h) | $(probe_brcmf) |"
  echo "| roamoff | $(probe_roamoff) |"
  echo "| raid | $(probe_raid) |"
  echo "| mismatch_cnt | $(probe_mismatch) |"
  echo "| containers up | $(probe_containers) |"
  echo "| temp | $(probe_temp) |"
  echo "| throttled | $(probe_throttled) |"
  echo "| disk | $(probe_disk) |"
}

frontmatter() {
  local boot
  boot="$(probe_boot)"
  echo "mismatch_cnt: $(probe_mismatch)"
  if [ "$boot" = "UNCLEAN" ]; then echo "unclean_boot: true"; else echo "unclean_boot: false"; fi
  echo "brcmf_errors: $(probe_brcmf)"
}

case "${1:-}" in
  --frontmatter) frontmatter ;;
  *)             render ;;
esac
exit 0
