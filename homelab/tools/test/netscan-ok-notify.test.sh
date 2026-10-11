#!/bin/bash
# Тест за BLOCKER 2: гейтът „STATUS: OK за ново устройство замразява всичко"
# се заменя с „NEW_DEVICE се известява НЕЗАВИСИМО от оценката на Claude".
#
# Старото поведение блокираше commit_state, който пише И ДВАТА файла:
#   - netscan-pending.json замразен → RETURNED и NEW_LISTENER не можеха да
#     наберат потвърждения НИКОГА, за цялата мрежа;
#   - net-known.json замразен → last_seen не мърда → след NET_ABSENT_DAYS дни
#     всяко устройство гърми с RETURNED едновременно (бомба със закъснител);
#   - а при STATUS: OK notify.sh мълчи по проект, тоест човекът и без това не
#     научаваше нищо. Плащаше се квота, за да НЕ се каже на човека.
#
# Тук се проверява новото: известието излиза винаги, състоянието се вдига
# нормално, отпечатъкът пази от повторение, и — критично — MAC-ът е в текста на
# известието, за да не може дедупликацията на notify.sh (по STATUS|MESSAGE) да
# преглътне известието за ВТОРО ново устройство. Затова тук се ползва ИСТИНСКИЯТ
# notify.sh, не стъб: точно неговата дедупликация е под въпрос.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$REPO/monitor/notify.sh" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
{ echo 'NET_PORTS=""'
  echo 'ESCALATE_COOLDOWN_SEC=0'
  echo "MQTT_CREDS=\"$T/mqtt.creds\""
} >> "$T/mon/config.env"
printf 'MQTT_USER=u\nMQTT_PW=p\n' > "$T/mqtt.creds"

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
# `docker exec … mosquitto_pub` е единственият изход на notify.sh към света.
cat > "$T/bin/docker" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "$MQTT_CALLS"
STUB
chmod +x "$T/bin/curl" "$T/bin/docker"

export CLAUDE_CALLS="$T/claude.calls" MQTT_CALLS="$T/mqtt.calls"
: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"

claude_says(){
  cat > "$T/bin/claude" <<STUB
#!/bin/bash
echo "===CALL===" >> "\$CLAUDE_CALLS"
echo "\$@" >> "\$CLAUDE_CALLS"
echo "Устройството изглежда безобидно, нищо тревожно."
echo "STATUS: $1"
STUB
  chmod +x "$T/bin/claude"
}
arp(){ { echo '#!/bin/bash'; for a in "$@"; do echo "echo '$a'"; done; } > "$T/bin/ip"; chmod +x "$T/bin/ip"; }

run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1; }
KNOWN="$T/mon/state/net-known.json"
PENDING="$T/mon/state/netscan-pending.json"
LOGF="$T/mon/logs/netscan-$(date +%F).log"
in_registry(){ if grep -q "$1" "$KNOWN" 2>/dev/null; then echo 1; else echo 0; fi; }
# Само същинските известия, без retained топика (-r … /last).
alerts(){ grep -c 'alerts/healthcheck' "$MQTT_CALLS" 2>/dev/null; true; }

HOME_DEV="192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
NEW_1="192.168.1.77 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE"
NEW_2="192.168.1.78 dev eth0 lladdr 00:11:22:33:44:66 REACHABLE"

# --- baseline ---------------------------------------------------------------
claude_says OK
arp "$HOME_DEV"; run_scan
: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"

# === 1. ново устройство, Claude казва OK → ВСЕ ПАК се известява =============
arp "$HOME_DEV" "$NEW_1"; run_scan
eq "STATUS: OK за ново устройство ВСЕ ПАК известява" '1' "$(alerts)"
has "известието носи MAC-а на устройството" '00:11:22:33:44:55' "$(cat "$MQTT_CALLS")"
has "известието носи типа на находката" 'NEW_DEVICE' "$(cat "$MQTT_CALLS")"
has "известието носи оценката на Claude" 'OK' "$(cat "$MQTT_CALLS")"
eq "регистърът се обновява" '1' "$(in_registry '00:11:22:33:44:55')"
[ -f "$PENDING" ] && ok "pending файлът се обновява (не е замразен)" \
                  || bad "pending файлът се обновява (не е замразен)" "$PENDING липсва"

# === 2. същото устройство следващия цикъл → тишина ==========================
: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"
run_scan
eq "същата находка не ескалира повторно" '0' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS"; true)"
eq "същата находка не известява повторно" '0' "$(alerts)"

# === 3. второ ново устройство → ВТОРО известие, не преглътнато =============
: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"
arp "$HOME_DEV" "$NEW_1" "$NEW_2"; run_scan
eq "второто ново устройство дава собствено известие" '1' "$(alerts)"
has "и то носи ДРУГИЯ MAC" '00:11:22:33:44:66' "$(cat "$MQTT_CALLS")"

# === 4. бомбата е обезвредена: RETURNED набира потвърждения ==================
# Устройство с OK оценка е в мрежата през цялото време. Под старото поведение
# pending беше замразен и броячът не мърдаше НИКОГА.
rm -rf "$T/mon/state"; mkdir -p "$T/mon/state"
: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"
arp "$HOME_DEV"; run_scan                      # baseline с едно познато устройство

# Домашното устройство „отсъства" отдавна — следващият цикъл дава RETURNED.
python3 - "$KNOWN" <<'PY'
import json, sys, time
p = sys.argv[1]
doc = json.load(open(p))
for d in doc["devices"]:
    d["last_seen"] = int(time.time()) - 40 * 86400
json.dump(doc, open(p, "w"), ensure_ascii=False)
PY

: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"
arp "$HOME_DEV" "$NEW_1"; run_scan             # ново устройство + RETURNED (чака)
has "RETURNED набира потвърждение въпреки OK-оценено ново устройство" \
    'RETURNED|54:df:1b:f6:eb:de' "$(cat "$PENDING" 2>/dev/null)"

: > "$CLAUDE_CALLS"; : > "$MQTT_CALLS"
run_scan                                        # вторият цикъл потвърждава
has "RETURNED се излъчва на втория цикъл" 'RETURNED' "$(cat "$CLAUDE_CALLS")"
eq "и стига до човека" '1' "$(alerts)"

summary
