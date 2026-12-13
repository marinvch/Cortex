#!/bin/bash
# Тест за Important 1 от ревюто на задача 6: провалът на decide.py не бива да
# мине за „няма находки". Преди поправката netscan.sh не проверяваше изходния
# код: счупен JSON или липсващ decide.py водеха до RESULT="", FINDINGS="",
# лог „няма находки", изход 0 — на всеки 15 мин, безшумно, завинаги. За
# инвентар това е най-лошият възможен режим на отказ.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=0'; } >> "$T/mon/config.env"

cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
STUB
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "$@" >> "$CLAUDE_CALLS"
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
echo "$1 :: $2" >> "$NOTIFY_CALLS"
STUB
# decide.py, който винаги гърми — симулира счупен JSON/липсващ файл/изключение.
cat > "$T/mon/bad-decide.py" <<'STUB'
#!/usr/bin/env python3
import sys
sys.exit(1)
STUB
chmod +x "$T/bin/"* "$T/mon/notify.sh"

export CLAUDE_CALLS="$T/claude.calls" NOTIFY_CALLS="$T/notify.calls"
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

NET_DECIDE="$T/mon/bad-decide.py" PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 \
  bash "$T/mon/netscan.sh" >/dev/null 2>&1
RC=$?

[ "$RC" -ne 0 ] && ok "провал на decide.py дава ненулев изход" \
  || bad "провал на decide.py дава ненулев изход" "изходът беше 0"

LOGF="$T/mon/logs/netscan-$(date +%F).log"
has "провалът се логва изрично" 'decide.py се провали' "$(cat "$LOGF" 2>/dev/null)"
eq "провалът не известява нищо" '0' "$(wc -l < "$NOTIFY_CALLS")"
eq "провалът не вика Claude" '0' "$(wc -l < "$CLAUDE_CALLS")"

summary
