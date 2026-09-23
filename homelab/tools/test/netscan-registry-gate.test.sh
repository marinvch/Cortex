#!/bin/bash
# Тест за Critical 1 от финалното ревю: регистърът не бива да се вдига, преди
# находката да е стигнала до човека.
#
# netscan.sh записваше net-known.json веднага след decide.py, а известието се
# доставя десетки реда по-долу — след ТРИ възможни `exit 0` (дедупликация,
# cooldown, зает claude.lock). Всеки от тях оставяше чуждото устройство
# записано като „known", а следващият цикъл вече нямаше какво да сравни:
# находката изчезваше завинаги, без човекът да научи за нея.
#
# Тук се доказва обратното: блокиран цикъл ОСТАВЯ регистъра непроменен, а
# първият допустим цикъл след това излъчва същата находка и известява.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=0'; } >> "$T/mon/config.env"

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "===CALL===" >> "$CLAUDE_CALLS"
echo "$@" >> "$CLAUDE_CALLS"
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
echo "$1 :: $2" >> "$NOTIFY_CALLS"
STUB
chmod +x "$T/bin/curl" "$T/bin/claude" "$T/mon/notify.sh"

export CLAUDE_CALLS="$T/claude.calls" NOTIFY_CALLS="$T/notify.calls"
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1; }
KNOWN="$T/mon/state/net-known.json"
LOGF="$T/mon/logs/netscan-$(date +%F).log"
in_registry(){ if grep -q "$1" "$KNOWN" 2>/dev/null; then echo 1; else echo 0; fi; }

only_one(){
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
STUB
chmod +x "$T/bin/ip"
}
plus_intruder(){
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
echo "192.168.1.77 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE"
STUB
chmod +x "$T/bin/ip"
}

# --- baseline: първо пускане с едно устройство ------------------------------
only_one; run_scan
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
eq "baseline: нарушителят още го няма в регистъра" '0' "$(in_registry '00:11:22:33:44:55')"

# === СЦЕНАРИЙ 1: зает claude.lock ==========================================
plus_intruder
# Lock-ът се държи от САМИЯ тест през fd 8. netscan.sh отваря собствен fd 9 →
# друг open file description → `flock -n` отказва, точно както при истински
# успореден Claude процес. Затварянето на fd 8 го освобождава детерминистично,
# без `sleep`-ове и без надежда, че `kill` е убил и наследника на flock(1).
exec 8>"$T/mon/state/claude.lock"
flock -n 8 || bad "тестът успя да вземе claude.lock" "lock-ът вече е зает"
run_scan
exec 8>&-

eq "зает lock: не вика Claude" '0' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS")"
eq "зает lock: НЕ вдига регистъра" '0' "$(in_registry '00:11:22:33:44:55')"
has "зает lock: логът го казва" 'lock' "$(cat "$LOGF" 2>/dev/null)"

# --- следващият цикъл със свободен lock: същата находка се доставя ---------
run_scan
eq "свободен lock: находката се излъчва" '1' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS")"
has "свободен lock: известява" 'ISSUE_FOUND' "$(cat "$NOTIFY_CALLS")"
eq "след известието регистърът приема устройството" '1' "$(in_registry '00:11:22:33:44:55')"

# === СЦЕНАРИЙ 2: активен cooldown ==========================================
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
rm -f "$T/mon/state/net-known.json" "$T/mon/state/netscan-escalation.fp"
only_one; run_scan                      # нов baseline само с домашното устройство
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"

# Истински cooldown прозорец + прясна ескалация → следващият цикъл е блокиран.
echo 'ESCALATE_COOLDOWN_SEC=3600' >> "$T/mon/config.env"
date +%s > "$T/mon/state/netscan-last-escalation"
plus_intruder; run_scan
eq "cooldown: не вика Claude" '0' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS")"
eq "cooldown: НЕ вдига регистъра" '0' "$(in_registry '00:11:22:33:44:55')"

# --- прозорецът изтече: находката все още съществува и се доставя ----------
rm -f "$T/mon/state/netscan-last-escalation"
run_scan
eq "след cooldown: находката се излъчва" '1' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS")"
has "след cooldown: известява" 'ISSUE_FOUND' "$(cat "$NOTIFY_CALLS")"
eq "и чак сега влиза в регистъра" '1' "$(in_registry '00:11:22:33:44:55')"

summary
