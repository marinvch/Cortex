#!/bin/bash
# Тестове за monitor/netscan.sh — превръщането на ARP изхода в JSON.
# `ip` е подменен със стъб; НИТО ЕДИН пакет не тръгва по мрежата.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT

# Стъб на `ip neigh` с реалистичен изход, вкл. INCOMPLETE и IPv6 запис.
mkdir -p "$T/bin"
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
cat <<'EOF'
192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE
192.168.1.9 dev eth0  INCOMPLETE
192.168.1.13 dev eth0 lladdr ea:85:59:a8:0a:01 STALE
fe80::1 dev eth0 lladdr 54:df:1b:f6:eb:de router REACHABLE
EOF
STUB
chmod +x "$T/bin/ip"

OUT=$(NETSCAN_IP_BIN="$T/bin/ip" bash "$REPO/monitor/netscan.sh" --collect-only)

has "намира vendor MAC"        '54:df:1b:f6:eb:de' "$OUT"
has "намира рандомизиран MAC"  'ea:85:59:a8:0a:01' "$OUT"
hasnt "пропуска INCOMPLETE"    '192.168.1.9'       "$OUT"
hasnt "пропуска IPv6 link-local" 'fe80::1'         "$OUT"
eq "два уникални MAC-а" '2' "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"

summary
