#!/bin/bash
# Tests for scripts/qbit-watchdog-decide.py — the wedge-detection logic.
# Each case builds synthetic qBittorrent API payloads + a state file and asserts
# the decision. No Docker, no network, no real qBittorrent.
set -u
DECIDE="$(cd "$(dirname "$0")/../.." && pwd)/scripts/qbit-watchdog-decide.py"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
pass=0; fail=0
HOUR=3600

# ---- helpers ---------------------------------------------------------------
# maindata <dl_KBps>
maindata(){ printf '{"server_state":{"dl_info_speed":%d,"total_peer_connections":20,"connection_status":"connected","dht_nodes":300}}' $(( $1 * 1024 )); }

# torrent <hash> <state> <completed_bytes> <swarm> <seeds>
torrent(){ printf '{"hash":"%s","name":"%s","state":"%s","completed":%s,"num_complete":%s,"num_seeds":%s}' "$1" "t-$1" "$2" "$3" "$4" "$5"; }

# run <case> <now_epoch> <state_json_or_empty> <dl_KBps> <torrents_json_array>
run(){
  local name=$1 now=$2 state=$3 dl=$4 tors=$5
  echo "$state" > "$TMP/state.json"
  [ -z "$state" ] && rm -f "$TMP/state.json"
  maindata "$dl" > "$TMP/main.json"
  echo "$tors" > "$TMP/tors.json"
  python3 "$DECIDE" --state "$TMP/state.json" --maindata "$TMP/main.json" \
                    --torrents "$TMP/tors.json" --now "$now"
}

# run_keep <case> <now_epoch> <dl_KBps> <torrents_json> — reuses the existing state file
run_keep(){
  local name=$1 now=$2 dl=$3 tors=$4
  maindata "$dl" > "$TMP/main.json"
  echo "$tors" > "$TMP/tors.json"
  python3 "$DECIDE" --state "$TMP/state.json" --maindata "$TMP/main.json" \
                    --torrents "$TMP/tors.json" --now "$now"
}

check(){ # check <label> <expected_substring> <actual>
  if echo "$3" | grep -q "$2"; then pass=$((pass+1)); echo "  ok   $1";
  else fail=$((fail+1)); echo "  FAIL $1"; echo "       expected to contain: $2"; echo "       actual: $3"; fi
}
state_of(){ cat "$TMP/state.json"; }

NOW=1787100000

echo "== 1. dead torrent (no progress for days) must NOT trigger a restart"
# seen 3 days ago, byte count identical ever since — this is the Lion King case
S=$(printf '{"streak":1,"last_restart":0,"backoff_h":2,"torrents":{"aaa":{"bytes":1000,"last_progress":%d}}}' $((NOW - 72*HOUR)))
out=$(run dead $NOW "$S" 0 "[$(torrent aaa stalledDL 1000 5 0)]")
check "no restart for a torrent dead >24h" "action=none" "$out"
check "reason names it dead"               "reason=no-live-wedge" "$out"

echo "== 2. healthy download (bytes advancing) must NOT trigger a restart"
S=$(printf '{"streak":1,"last_restart":0,"backoff_h":2,"torrents":{"bbb":{"bytes":1000,"last_progress":%d}}}' $((NOW - HOUR)))
out=$(run healthy $NOW "$S" 0 "[$(torrent bbb stalledDL 50000000 9 0)]")
check "progress beats a 0 KB/s reading" "action=none" "$out"
check "streak resets"                   "streak=0"    "$out"

echo "== 3. real wedge: live torrent, seeders exist, zero bytes, twice in a row"
S=$(printf '{"streak":1,"last_restart":0,"backoff_h":2,"torrents":{"ccc":{"bytes":1000,"last_progress":%d}}}' $((NOW - 2*HOUR)))
out=$(run wedge $NOW "$S" 0 "[$(torrent ccc stalledDL 1000 40 0)]")
check "restarts on a genuine wedge" "action=restart" "$out"

echo "== 4. one bad check alone is not enough"
S=$(printf '{"streak":0,"last_restart":0,"backoff_h":2,"torrents":{"ccc":{"bytes":1000,"last_progress":%d}}}' $((NOW - 2*HOUR)))
out=$(run single $NOW "$S" 0 "[$(torrent ccc stalledDL 1000 40 0)]")
check "first bad check only arms the streak" "action=none" "$out"
check "streak advanced to 1"                 "streak=1"    "$out"

echo "== 5. cooldown blocks a second restart inside the backoff window"
S=$(printf '{"streak":1,"last_restart":%d,"backoff_h":2,"torrents":{"ccc":{"bytes":1000,"last_progress":%d}}}' $((NOW - HOUR)) $((NOW - 2*HOUR)))
out=$(run cooldown $NOW "$S" 0 "[$(torrent ccc stalledDL 1000 40 0)]")
check "restart held off during cooldown" "action=none" "$out"
check "and says why"                     "reason=cooldown" "$out"

echo "== 6. an ineffective restart doubles the backoff instead of looping"
S=$(printf '{"streak":1,"last_restart":%d,"backoff_h":2,"torrents":{"ccc":{"bytes":1000,"last_progress":%d}}}' $((NOW - 3*HOUR)) $((NOW - 4*HOUR)))
out=$(run backoff $NOW "$S" 0 "[$(torrent ccc stalledDL 1000 40 0)]")
check "restarts once the window passes" "action=restart" "$out"
check "backoff doubled to 4h"           "backoff_h=4"    "$out"

echo "== 7. backoff is capped"
S=$(printf '{"streak":1,"last_restart":%d,"backoff_h":24,"torrents":{"ccc":{"bytes":1000,"last_progress":%d}}}' $((NOW - 30*HOUR)) $((NOW - 40*HOUR)))
out=$(run cap $NOW "$S" 0 "[$(torrent ccc stalledDL 1000 40 0)]")
check "no wedge once the torrent is stale >24h" "action=none" "$out"

echo "== 8. a healthy check resets the backoff to base"
S=$(printf '{"streak":0,"last_restart":%d,"backoff_h":16,"torrents":{"bbb":{"bytes":1000,"last_progress":%d}}}' $((NOW - 5*HOUR)) $((NOW - HOUR)))
out=$(run reset $NOW "$S" 500 "[$(torrent bbb downloading 90000000 9 3)]")
check "progress resets the backoff" "backoff_h=2" "$out"

echo "== 9. first sighting of a torrent never restarts (no prior bytes to compare)"
out=$(run firstseen $NOW "" 0 "[$(torrent zzz stalledDL 1000 40 0)]")
check "unknown torrent is not evidence" "action=none" "$out"

echo "== 9b. cold start: a stuck torrent stays a non-candidate on the next check too"
out=$(run coldstart1 $NOW "" 0 "[$(torrent yyy stalledDL 1000 40 0)]")
check "first check arms nothing"       "action=none" "$out"
out=$(run_keep coldstart2 $((NOW + 900)) 0 "[$(torrent yyy stalledDL 1000 40 0)]")
check "second check finds no live wedge" "reason=no-live-wedge" "$out"

echo "== 10. speed above the floor means we are not wedged"
S=$(printf '{"streak":1,"last_restart":0,"backoff_h":2,"torrents":{"ccc":{"bytes":1000,"last_progress":%d}}}' $((NOW - 2*HOUR)))
out=$(run speed $NOW "$S" 500 "[$(torrent ccc stalledDL 1000 40 0)]")
check "global speed vetoes the wedge" "action=none" "$out"

echo "== 11. state prunes torrents that are gone"
S=$(printf '{"streak":0,"last_restart":0,"backoff_h":2,"torrents":{"old":{"bytes":1,"last_progress":%d},"bbb":{"bytes":1000,"last_progress":%d}}}' $NOW $NOW)
run prune $NOW "$S" 100 "[$(torrent bbb downloading 2000 9 3)]" >/dev/null
if ! grep -q '"old"' "$TMP/state.json"; then pass=$((pass+1)); echo "  ok   removed torrent is dropped from state";
else fail=$((fail+1)); echo "  FAIL removed torrent still in state"; state_of; fi

echo
echo "passed: $pass  failed: $fail"
[ "$fail" -eq 0 ]
