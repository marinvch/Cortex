#!/bin/bash
# Тестове за обогатяването от AdGuard. `curl` е подменен със стъб — без мрежа.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"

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
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$REPO"'/monitor/netscan.sh --lib; enrich_adguard '"'$DEVS'")
has "взима името от AdGuard" 'dnevna-tv' "$OUT"

# --- AdGuard е недостъпен ---------------------------------------------------
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
chmod +x "$T/bin/curl"
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$REPO"'/monitor/netscan.sh --lib; enrich_adguard '"'$DEVS'")
has "при отказ връща входа непроменен" '54:df:1b:f6:eb:de' "$OUT"
eq "при отказ пак е валиден JSON с 1 запис" '1' \
   "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"

# --- AdGuard връща боклук ---------------------------------------------------
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
echo "<html>502 Bad Gateway</html>"
STUB
chmod +x "$T/bin/curl"
OUT=$(PATH="$T/bin:$PATH" bash -c '. '"$REPO"'/monitor/netscan.sh --lib; enrich_adguard '"'$DEVS'")
eq "при невалиден отговор пак е валиден JSON" '1' \
   "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"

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
