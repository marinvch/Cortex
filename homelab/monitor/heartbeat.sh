#!/usr/bin/env bash
# heartbeat.sh — prove to an OFF-MACHINE observer that this Pi is still alive.
#
# Why this exists: every alert path on this box is in-band. notify.sh publishes
# via `docker exec mosquitto` -> MQTT -> Home Assistant, so an alert needs Docker,
# mosquitto and HA all healthy. The failure that matters most — the machine
# wedging solid — is precisely the one that can never send an alert.
#
# So instead of pushing an alarm out on failure, we push a HEARTBEAT out on
# success. GitHub watches the freshness of that heartbeat and shouts when it
# goes stale. Silence becomes the alarm.
#
# Costs nothing on this machine: no daemon, no container, no open port.
# Pushes a ~200 byte dangling commit to refs/heartbeat/pi4 and force-updates it.
#
# Cron: */15 * * * *  bash /home/casaos/claude-monitor/heartbeat.sh
set -uo pipefail

REPO="${HEARTBEAT_REPO:-/home/casaos/ai-os}"
REMOTE="${HEARTBEAT_REMOTE:-offsite}"
REF="${HEARTBEAT_REF:-refs/heartbeat/pi4}"

cd "$REPO" 2>/dev/null || exit 0

# A payload worth reading when it is the last thing that arrived before a hang.
UP="$(uptime -p 2>/dev/null | sed 's/^up //')"
LOAD="$(awk '{print $1}' /proc/loadavg 2>/dev/null)"
TEMP="$(vcgencmd measure_temp 2>/dev/null | sed 's/^temp=//')"
CONT="$(docker ps -q 2>/dev/null | wc -l | tr -d ' ')"
MSG="pi4 heartbeat $(date -Is) up=${UP:-?} load=${LOAD:-?} temp=${TEMP:-?} containers=${CONT:-?}"

# Empty tree -> the commit carries no files, only the message. Cheap forever.
TREE="$(git hash-object -t tree /dev/null 2>/dev/null)" || exit 0
COMMIT="$(printf '%s\n' "$MSG" | git commit-tree "$TREE" 2>/dev/null)" || exit 0
git update-ref "$REF" "$COMMIT" 2>/dev/null || exit 0

# Force: each heartbeat replaces the last, so the ref never grows a history.
#
# Retries added 2026-07-31, together with tightening the watcher's threshold from
# 90 to 45 minutes. At a 15-minute cadence that threshold means THREE consecutive
# failed pushes raise the alarm — so every dropped push now costs a third of the
# safety margin, where before it cost a sixth. A single `git push` to github.com
# does fail here occasionally: observed `ssh: connect to host github.com port 22:
# No route to host`, which succeeded immediately on retry. Without this loop those
# blips accumulate into false alarms, and a watchdog that cries wolf gets ignored
# — which is exactly how a real freeze goes unnoticed.
#
# Three tries over ~45 s, well inside the 15-minute gap to the next run. Failure
# stays silent and non-fatal: a genuinely dead link is not this script's problem
# to report, it is precisely what the missing heartbeat itself reports.
for attempt in 1 2 3; do
  git push -q --force "$REMOTE" "$REF:$REF" 2>/dev/null && exit 0
  [ "$attempt" -lt 3 ] && sleep $(( attempt * 15 ))
done
exit 0
