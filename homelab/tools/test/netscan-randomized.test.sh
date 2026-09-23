#!/bin/bash
# Тест за продуктовото решение около рандомизираните MAC-ове (BLOCKER 2, б).
#
# Телефон в джоба сменя MAC при всяко свързване. След като NEW_DEVICE вече се
# известява независимо от оценката на Claude, всяко такова свързване би било
# ИСТИНСКО известие — и това изгаря доверието в целия канал. Затова:
#   рандомизиран MAC + NEW_DEVICE → в регистъра и в лога, БЕЗ известие и БЕЗ
#   ескалация към Claude, ОСВЕН ако устройството слуша на порт от
#   NET_ALERT_PORTS.
#
# Слушателят е истински сокет на 127.0.0.1 (същият похват като
# netscan-ports.test.sh) — не се докосва нито едно устройство в мрежата.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"

PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
python3 -c "
import socket, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', $PORT)); s.listen(16); time.sleep(30)
" &
LISTENER=$!
trap 'kill $LISTENER 2>/dev/null; rm -rf "$T"' EXIT
sleep 1

mkconf(){   # mkconf <NET_ALERT_PORTS>
  cp "$REPO/monitor/config.env" "$T/mon/config.env"
  { echo "NET_PORTS=\"$PORT\""
    echo 'ESCALATE_COOLDOWN_SEC=0'
    echo "NET_ALERT_PORTS=\"$1\""
  } >> "$T/mon/config.env"
}

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "===CALL===" >> "$CLAUDE_CALLS"
echo "$@" >> "$CLAUDE_CALLS"
echo "STATUS: OK"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
# Копира поведението на истинския notify.sh: при STATUS != ISSUE_* мълчи.
case "$1" in ISSUE_FOUND|ISSUE_FIXED) echo "$1 :: $2" >> "$NOTIFY_CALLS" ;; esac
exit 0
STUB
chmod +x "$T/bin/curl" "$T/bin/claude" "$T/mon/notify.sh"

export CLAUDE_CALLS="$T/claude.calls" NOTIFY_CALLS="$T/notify.calls"
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

arp(){ { echo '#!/bin/bash'; for a in "$@"; do echo "echo '$a'"; done; } > "$T/bin/ip"; chmod +x "$T/bin/ip"; }
run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1; }
KNOWN="$T/mon/state/net-known.json"
LOGF="$T/mon/logs/netscan-$(date +%F).log"
in_registry(){ if grep -q "$1" "$KNOWN" 2>/dev/null; then echo 1; else echo 0; fi; }

HOME_DEV="192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
# Вдигнат locally-administered бит (0x02) в първия октет = рандомизиран.
RAND_DEV="127.0.0.1 dev eth0 lladdr 02:11:22:33:44:55 REACHABLE"

# === 1. рандомизиран MAC БЕЗ опасен порт: тихо в регистъра ==================
# Портът $PORT наистина слуша, но НЕ е в NET_ALERT_PORTS.
mkconf "23,5555,445,3389"
arp "$HOME_DEV"; run_scan
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"; : > "$LOGF"

arp "$HOME_DEV" "$RAND_DEV"; run_scan
eq "рандомизиран MAC без опасен порт: нула извиквания на Claude" '0' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS"; true)"
eq "рандомизиран MAC без опасен порт: нула известия" '0' "$(wc -l < "$NOTIFY_CALLS")"
eq "но ВЛИЗА в регистъра" '1' "$(in_registry '02:11:22:33:44:55')"
has "и се вижда в лога" '02:11:22:33:44:55' "$(cat "$LOGF" 2>/dev/null)"

# === 2. същият сценарий, но портът Е опасен → нормалният път ================
rm -rf "$T/mon/state"; mkdir -p "$T/mon/state"
mkconf "$PORT,23"
arp "$HOME_DEV"; run_scan
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

arp "$HOME_DEV" "$RAND_DEV"; run_scan
eq "рандомизиран MAC с опасен порт: ескалира" '1' "$(grep -c '^===CALL===$' "$CLAUDE_CALLS"; true)"
has "и известява" '02:11:22:33:44:55' "$(cat "$NOTIFY_CALLS")"

# === 3. филтърът е САМО за NEW_DEVICE ======================================
# HOSTNAME_CHANGED на вече познат рандомизиран MAC минава винаги.
rm -rf "$T/mon/state"; mkdir -p "$T/mon/state"
mkconf "23,5555,445,3389"
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
cat <<'EOF2'
{"clients":[{"name":"telefon-1","ids":["127.0.0.1"]}]}
EOF2
STUB
chmod +x "$T/bin/curl"
arp "$HOME_DEV" "$RAND_DEV"; run_scan      # baseline: устройството е с име telefon-1
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
cat <<'EOF2'
{"clients":[{"name":"telefon-2","ids":["127.0.0.1"]}]}
EOF2
STUB
chmod +x "$T/bin/curl"
run_scan
has "HOSTNAME_CHANGED на рандомизиран MAC НЕ се филтрира" 'HOSTNAME_CHANGED' "$(cat "$CLAUDE_CALLS")"
eq "и стига до известие" '1' "$(wc -l < "$NOTIFY_CALLS")"

# === 4. подразбиращата се стойност в config.env носи класическите вектори ===
DEFAULT_PORTS=$(grep -E '^NET_ALERT_PORTS=' "$REPO/monitor/config.env" | head -1)
has "config.env дефинира NET_ALERT_PORTS" 'NET_ALERT_PORTS=' "$DEFAULT_PORTS"
has "telnet (23) е в подразбиращия се списък" '23' "$DEFAULT_PORTS"
has "ADB (5555) е в подразбиращия се списък" '5555' "$DEFAULT_PORTS"

summary
