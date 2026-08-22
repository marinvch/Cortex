#!/bin/bash
# Тестове за обогатяването от AdGuard. `curl` е подменен със стъб — без мрежа.
#
# netscan.sh се копира в пясъчника и се source-ва ОТТАМ: BASE се смята от пътя
# на самия файл, значи source-ване направо от репото пишеше логовете в
# monitor/logs/ на работното дърво. Тестовете не пипат репото.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"
cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$REPO/monitor/config.env" "$T/mon/"
NS="$T/mon/netscan.sh"
LOGF="$T/mon/logs/netscan-$(date +%F).log"

DEVS='[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]'

# --- AdGuard отговаря нормално ---------------------------------------------
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
cat <<'EOF'
{"clients":[{"name":"dnevna-tv","ids":["192.168.1.12"]}],
 "auto_clients":[{"name":"auto-tv","ip":"192.168.1.12"}]}
EOF
STUB
chmod +x "$T/bin/curl"
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$NS"' --lib; enrich_adguard '"'$DEVS'")
has "взима името от AdGuard" 'dnevna-tv' "$OUT"

# --- AdGuard е недостъпен ---------------------------------------------------
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
chmod +x "$T/bin/curl"
: > "$LOGF"
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$NS"' --lib; enrich_adguard '"'$DEVS'")
has "при отказ връща входа непроменен" '54:df:1b:f6:eb:de' "$OUT"
eq "при отказ пак е валиден JSON с 1 запис" '1' \
   "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
has "логът различава „не отговори“" 'не отговори' "$(cat "$LOGF")"

# --- AdGuard връща боклук ---------------------------------------------------
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
echo "<html>502 Bad Gateway</html>"
STUB
chmod +x "$T/bin/curl"
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$NS"' --lib; enrich_adguard '"'$DEVS'")
eq "при невалиден отговор пак е валиден JSON" '1' \
   "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"

# --- AdGuard ОТКАЗВА достъп (401) — Critical 2 от финалното ревю ------------
# Без `curl -f` HTTP 401 излиза с код 0, python хваща ValueError и pass-ва:
# нула редове в лога, нула имена, тихо изключена цяла категория находки.
# Стъбът реагира на самия флаг, тоест тестът проверява и че `-f` се подава.
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
for a in "$@"; do
  case "$a" in -f|-fsS|-sSf) exit 22 ;; esac   # curl -f → изход 22 при 4xx/5xx
done
echo '{"message":"Unauthorized"}'              # без -f: тяло и изход 0
STUB
chmod +x "$T/bin/curl"
: > "$LOGF"
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$NS"' --lib; enrich_adguard '"'$DEVS'")
has "401 не къса инвентара" '54:df:1b:f6:eb:de' "$OUT"
has "логът различава „отказан достъп“" 'отказа достъп' "$(cat "$LOGF")"

# --- пълен цикъл: отказаният достъп НЕ трие имената от регистъра ------------
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=0'; } >> "$T/mon/config.env"
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
exit 0
STUB
chmod +x "$T/bin/ip" "$T/bin/claude" "$T/mon/notify.sh"
run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$NS" >/dev/null 2>&1; }

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
echo '{"clients":[{"name":"dnevna-tv","ids":["192.168.1.12"]}]}'
STUB
chmod +x "$T/bin/curl"
run_scan
has "регистърът е записал името" 'dnevna-tv' "$(cat "$T/mon/state/net-known.json")"

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
for a in "$@"; do case "$a" in -f|-fsS|-sSf) exit 22 ;; esac; done
echo '{"message":"Unauthorized"}'
STUB
chmod +x "$T/bin/curl"
run_scan
has "цикъл с отказан достъп ПАЗИ името в регистъра" 'dnevna-tv' "$(cat "$T/mon/state/net-known.json")"

# --- --lib НЕ пуска sweep дори при директно изпълнение --------------------
# Ако този тест падне с таймаут или изведе MAC адреси, пазачът е пропуснал и
# скриптът е пингнал живата мрежа. Времето е доказателството: sweep по /24 отнема
# десетки секунди, а само дефиниране на функции — милисекунди.
START=$(date +%s)
OUT=$(timeout 5 bash "$REPO/monitor/netscan.sh" --lib 2>&1); RC=$?
ELAPSED=$(( $(date +%s) - START ))
eq "директно изпълнение с --lib излиза с 0" '0' "$RC"
[ "$ELAPSED" -lt 3 ] && ok "директно изпълнение с --lib не пуска sweep (${ELAPSED}s)" \
  || bad "директно изпълнение с --lib не пуска sweep" "отне ${ELAPSED}s — вероятно е пингнало мрежата"
hasnt "не изкарва MAC адреси" 'lladdr' "$OUT"

summary
