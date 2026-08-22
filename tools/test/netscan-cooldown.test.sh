#!/bin/bash
# Тест за Important 2 от ревюто на задача 6: rate-limit на ескалациите.
#
# Дедупликацията по отпечатък (netscan-escalate.test.sh) пази само от ТОЧНО
# същата находка. Рандомизиран MAC дава нов текст при всяко свързване — нов
# отпечатък, нова ескалация. Без cooldown това е `claude -p` на всеки 15-мин
# цикъл. ESCALATE_COOLDOWN_SEC (същата променлива като в healthcheck.sh) го
# спира: две различни находки в рамките на прозореца → само първата ескалира.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
# NET_PORTS="" — без реални TCP опити. ESCALATE_COOLDOWN_SEC истински голям
# (1 час), за да можем да докажем, че блокира — обратно на другите тестове,
# които изрично го изключват, за да симулират разредени във времето цикли.
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=3600'; } >> "$T/mon/config.env"

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
# Маркер на отделен ред: $@ съдържа целия многоредов PROMPT, така че `wc -l`
# върху самото извикване не брои извиквания, а редове от промпта.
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

# --- първо пускане: изгражда регистъра с едно устройство --------------------
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
STUB
chmod +x "$T/bin/ip"
run_scan
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
# Първото пускане САМО ПО СЕБЕ СИ е ескалация (first_run прескача проверката
# за празни находки) и вече консумира cooldown слота. Нулираме го тук — тестът
# доказва cooldown между ДВЕ РЕАЛНИ находки, не между baseline-а и първата.
rm -f "$T/mon/state/netscan-last-escalation"

# --- второ пускане: ново устройство №1 — ескалира, cooldown стартира -------
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
echo "192.168.1.77 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE"
STUB
chmod +x "$T/bin/ip"
run_scan
eq "първата находка ескалира" '1' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS")"
eq "първата находка известява" '1' "$(wc -l < "$NOTIFY_CALLS")"

# --- трето пускане: РАЗЛИЧНО ново устройство №2, секунди по-късно ----------
# Различен MAC → различен отпечатък → дедупликацията НЕ би спряла това. Само
# cooldown-ът може.
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
echo "192.168.1.77 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE"
echo "192.168.1.88 dev eth0 lladdr 66:77:88:99:aa:bb REACHABLE"
STUB
chmod +x "$T/bin/ip"
run_scan
eq "втората (различна) находка е спряна от cooldown-а" '0' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS")"
eq "и не известява" '0' "$(wc -l < "$NOTIFY_CALLS")"
LOGF="$T/mon/logs/netscan-$(date +%F).log"
has "логът казва защо" 'cooldown' "$(cat "$LOGF" 2>/dev/null)"

summary
