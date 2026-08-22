#!/bin/bash
# netscan.sh — Tier 1 инвентар на мрежата за Pi 4 / CasaOS.
#
# Чист bash. НЕ вика LLM в този режим. Само чете: ping sweep попълва ARP
# таблицата, от която се вадят MAC адресите. Няма нито една команда, която
# променя мрежа, контейнер или файл извън state/.
#
# Не изисква sudo: `ping` носи cap_net_raw=ep на тази машина.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$BASE/config.env"

LOGDIR="$BASE/logs"; STATEDIR="$BASE/state"
LOG="$LOGDIR/netscan-$(date +%F).log"

ts(){ date '+%Y-%m-%d %H:%M:%S'; }
log(){ mkdir -p "$LOGDIR" 2>/dev/null; echo "$(ts) $*" >> "$LOG"; }

IP_BIN="${NETSCAN_IP_BIN:-ip}"

# sweep — пингва всеки адрес от подмрежата, за да се появи в ARP таблицата.
# На групи по NET_SWEEP_BATCH, за да не се пуснат 254 процеса наведнъж на 4 ядра.
sweep(){
  local i n=0
  local base="${NET_SUBNET%%/*}"; base="${base%.*}"
  # Само /24. Пълна CIDR аритметика е излишна за тази мрежа, но настройка, която
  # тихо сканира грешен диапазон, е по-опасна от настройка, която отказва.
  case "$NET_SUBNET" in
    */24) ;;
    *) log "netscan: NET_SUBNET=$NET_SUBNET — поддържа се само /24, sweep пропуснат"
       return 1 ;;
  esac
  for i in $(seq 1 254); do
    case " $NET_SKIP_IPS " in *" $base.$i "*) continue ;; esac
    ping -c1 -W1 -n "$base.$i" >/dev/null 2>&1 &
    n=$(( n + 1 ))
    [ $(( n % NET_SWEEP_BATCH )) -eq 0 ] && wait
  done
  wait
}

# collect_arp — чете ARP таблицата и я превръща в JSON масив.
# Взимат се само IPv4 записи с истински lladdr; INCOMPLETE/FAILED отпадат.
collect_arp(){
  "$IP_BIN" neigh show dev "${NET_IFACE:-eth0}" 2>/dev/null \
  | awk '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && /lladdr/ {
           for (i = 1; i <= NF; i++) if ($i == "lladdr") print tolower($(i+1)), $1
         }' \
  | sort -u \
  | python3 -c '
import json, sys
devs = {}
for line in sys.stdin:
    parts = line.split()
    if len(parts) != 2:
        continue
    mac, ip = parts
    d = devs.setdefault(mac, {"mac": mac, "ips": [], "hostnames": []})
    if ip not in d["ips"]:
        d["ips"].append(ip)
json.dump(sorted(devs.values(), key=lambda d: d["mac"]), sys.stdout,
          ensure_ascii=False)
print()
'
}

if [ "${1:-}" = "--collect-only" ]; then
  collect_arp
  exit 0
fi

mkdir -p "$STATEDIR"
sweep
collect_arp
