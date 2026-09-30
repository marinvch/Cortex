#!/bin/bash
# qbit-watchdog.sh
# Self-heals qBittorrent when it wedges into 0 peer connections while downloads
# are pending, and captures full diagnostics at the moment of the wedge.
#
# Runs from cron every 15 min. The wedge decision lives in qbit-watchdog-decide.py
# (tested by test-qbit-watchdog.sh) — see the comment there for why the old
# "stuck seeders + slow" rule restarted the client ~40 times a day.
set -u
. /home/casaos/.cortex/mqtt-creds.env 2>/dev/null
MQTT_USER="${MQTT_USER:-}"; MQTT_PW="${MQTT_PW:-}"

QBIT="http://localhost:8091"
LOG=/home/casaos/qbit-watchdog.log
STATE=/home/casaos/.qbit-watchdog-state.json
# Сестринският код се търси до скрипта, не в ~/ — иначе след преместването в репото
# редакция на .py в репото не би влязла в сила (виж плана single-live-place, Step 5).
DECIDE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/qbit-watchdog-decide.py"
MQTT_TOPIC="homeserver/alerts/qbittorrent"
TMP=$(mktemp -d) || exit 0
trap 'rm -rf "$TMP"' EXIT

ts(){ date "+%Y-%m-%d %H:%M:%S"; }

# --- read qBit state ---
curl -s --max-time 15 "$QBIT/api/v2/sync/maindata" > "$TMP/main.json"
if [ ! -s "$TMP/main.json" ]; then
  echo "$(ts) ERROR: qBit API unreachable" >> "$LOG"
  exit 0
fi
curl -s --max-time 15 "$QBIT/api/v2/torrents/info?filter=downloading" > "$TMP/tors.json"
[ -s "$TMP/tors.json" ] || echo '[]' > "$TMP/tors.json"

peers=$(python3 -c "import sys,json;print(json.load(open('$TMP/main.json'))['server_state'].get('total_peer_connections',0))" 2>/dev/null || echo 0)

decision=$(python3 "$DECIDE" --state "$STATE" --maindata "$TMP/main.json" --torrents "$TMP/tors.json" 2>&1)
if [ -z "$decision" ]; then
  echo "$(ts) ERROR: decision module produced no output" >> "$LOG"
  exit 0
fi
echo "$(ts) peers=$peers $decision" >> "$LOG"

case "$decision" in
  action=restart*) ;;
  *) exit 0 ;;
esac

echo "$(ts) === WEDGE DETECTED — capturing diagnostics before restart ===" >> "$LOG"
{
  echo "--- qbit global ---"
  python3 -c "import json;s=json.load(open('$TMP/main.json'))['server_state'];print('conn',s.get('connection_status'),'dht_nodes',s.get('dht_nodes'),'peers',s.get('total_peer_connections'))" 2>/dev/null
  echo "--- stalled torrents with seeders in swarm ---"
  python3 -c "
import json
for t in json.load(open('$TMP/tors.json')):
    if t.get('num_complete',0)>=5 and t.get('num_seeds',0)==0:
        print(' ', t['state'], 'swarm=%s' % t.get('num_complete'), '%.1f%%' % (t['progress']*100), t['name'][:70])
" 2>/dev/null
  echo "--- host external IP (did it change / ISP reconnect?) ---"; curl -s --max-time 10 https://ifconfig.me 2>/dev/null; echo
  echo "--- conntrack ---"; echo "count=$(cat /proc/sys/net/netfilter/nf_conntrack_count 2>/dev/null) max=$(cat /proc/sys/net/netfilter/nf_conntrack_max 2>/dev/null)"
  QPID=$(docker inspect qbittorrent --format '{{.State.Pid}}' 2>/dev/null)
  echo "--- qbit open FDs (host PID $QPID) ---"; ls /proc/$QPID/fd 2>/dev/null | wc -l
  echo "--- established TCP connections on host ---"; ss -tn 2>/dev/null | grep -c ESTAB
  echo "--- qbit container network ---"; docker inspect qbittorrent --format '{{json .NetworkSettings.Networks}}' 2>/dev/null
} >> "$LOG" 2>&1

echo "$(ts) === restarting qbittorrent ===" >> "$LOG"
docker restart qbittorrent >> "$LOG" 2>&1

# best-effort push alert via the mosquitto container
if [ -n "$MQTT_USER" ]; then
  msg="qBittorrent wedged (peers=$peers) — auto-restarted at $(ts)"
  docker exec mosquitto mosquitto_pub -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
    -t "$MQTT_TOPIC" -m "$msg" 2>/dev/null \
    || echo "$(ts) (mqtt alert failed — check mosquitto auth)" >> "$LOG"
  docker exec mosquitto mosquitto_pub -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" -r \
    -t "homeserver/alerts/last" -m "$msg" 2>/dev/null || true
fi
