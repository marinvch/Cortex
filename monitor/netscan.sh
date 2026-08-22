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

# enrich_adguard <json-масив> — добавя hostname-и от AdGuard.
#
# AdGuard е единственият източник, който знае как се казват устройствата, защото
# е DNS-ът на цялата мрежа. Но е и услуга, която може да е спряна — затова тази
# функция НИКОГА не се проваля: при какъвто и да е отказ връща входа непроменен.
enrich_adguard(){
  local devs="$1" resp=""
  local user="" pass=""
  if [ -r "${NET_ADGUARD_CREDS:-}" ]; then
    # shellcheck disable=SC1090
    . "$NET_ADGUARD_CREDS"
    user="${ADGUARD_USER:-}"; pass="${ADGUARD_PW:-}"
  fi
  resp=$(curl -sS --max-time 5 -u "$user:$pass" \
              "${NET_ADGUARD_URL:-http://127.0.0.1:8090}/control/clients" 2>/dev/null) || {
    log "AdGuard не отговори — продължавам без имена"
    printf '%s\n' "$devs"; return 0
  }
  printf '%s' "$devs" | python3 -c '
import json, sys
devs = json.load(sys.stdin)
raw = sys.argv[1]
names = {}
try:
    doc = json.loads(raw)
    for c in doc.get("clients") or []:
        for ident in c.get("ids") or []:
            names[ident] = c.get("name", "")
    for c in doc.get("auto_clients") or []:
        ip = c.get("ip")
        if ip and ip not in names:
            names[ip] = c.get("name", "")
except (ValueError, AttributeError):
    pass          # боклук от AdGuard не бива да къса инвентара
for d in devs:
    for ip in d.get("ips", []):
        n = names.get(ip)
        if n and n not in d["hostnames"]:
            d["hostnames"].append(n)
json.dump(devs, sys.stdout, ensure_ascii=False)
print()
' "$resp"
}

# probe_ports <ip> — проверява краткия списък NET_PORTS през bash /dev/tcp.
#
# Нарочно НЕ е nmap: няма нов пакет, няма нужда от root, и обхватът е десетина
# порта вместо 65535. Пуска се САМО срещу новооткрито устройство — редовното
# сканиране на всички е точно натоварването, от което стари IoT ключове забиват.
probe_ports(){
  local ip="$1" p open=() _ports=()
  IFS=',' read -ra _ports <<< "${NET_PORTS:-}"
  for p in "${_ports[@]}"; do
    # Интервалите се махат НАРОЧНО: при "22, 23" неквотираният $p се разцепва във
    # вложения bash -c и портът се отчита като затворен, каквото и да е реално.
    # Тихо „затворен" в инструмент за детекция е по-опасно от шумен отказ.
    p="${p// /}"
    [ -n "$p" ] || continue
    if timeout 1 bash -c "exec 3<>/dev/tcp/$ip/$p" 2>/dev/null; then
      open+=("$p")
      # Няма нужда от затваряне: дескриптор 3 живее в подпроцеса на timeout и
      # умира с него, включително когато timeout го убие.
    fi
  done
  local IFS=','; echo "${open[*]:-}"
}

# --lib значи „само дефинирай функциите" — така тестовете ги викат поединично,
# без да пускат sweep по живата мрежа.
#
# Изходът е двоен НАРОЧНО: при source-ване `return` спира четенето тук. При директно
# изпълнение `return` извън функция е грешка, затова `|| exit 0` поема — иначе
# скриптът продължаваше надолу и пускаше истински sweep, точно обратното на това,
# което флагът обещава.
if [ "${1:-}" = "--lib" ]; then
  return 0 2>/dev/null || exit 0
fi

if [ "${1:-}" = "--collect-only" ]; then
  collect_arp
  exit 0
fi

mkdir -p "$STATEDIR"
sweep
collect_arp
