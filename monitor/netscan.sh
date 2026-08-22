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

# add_ports <json-масив> — добавя "ports" за MAC, който е НОВ (не е в
# регистъра KNOWN_F), ИЛИ чийто `last_probe` е по-стар от NET_REPROBE_SEC
# секунди (в секунди, не часове — NET_REPROBE_HOURS се преобразува веднъж
# долу, преди първото извикване). Устройство, което не се пробва този цикъл,
# изобщо НЕ получава "ports" ключ — decide.py разчита точно на това, за да
# различи "не е проверено" от "проверено, нула отворени портове".
#
# Изисква KNOWN_F, NOW и NET_REPROBE_SEC да са зададени от викащия — дефинирана
# е ТУК, преди --lib пазача, за да могат тестовете да я викат поединично.
#
# Три ясни стъпки, вместо да се събира всичко по два пъти:
#   1. python казва кои MAC-ове са дължими за проверка и на кой адрес са
#   2. bash ги пробва един по един
#   3. python слива резултата обратно в JSON-а, само за пробваните
add_ports(){
  local devs="$1" mac ip ports
  local tmp; tmp=$(mktemp); trap 'rm -f "$tmp"' RETURN

  while IFS=$'\t' read -r mac ip; do
    [ -n "$mac" ] && [ -n "$ip" ] || continue
    ports=$(probe_ports "$ip")
    log "проверка на портове $mac ($ip) — отворени: ${ports:-няма}"
    printf '%s\t%s\n' "$mac" "$ports" >> "$tmp"
  done < <(printf '%s' "$devs" | python3 -c '
import json, sys
devs = json.load(sys.stdin)
now = int(sys.argv[2])
reprobe_sec = int(sys.argv[3])
try:
    known = {d["mac"]: d for d in json.load(open(sys.argv[1]))["devices"]}
except (OSError, ValueError, KeyError):
    known = {}          # няма регистър още → първо пускане, нищо не е "дължимо"
    devs = []
for d in devs:
    if not d.get("ips"):
        continue
    prev = known.get(d["mac"])
    if prev is None:
        due = True                                   # нов MAC — винаги се пробва
    else:
        last_probe = prev.get("last_probe")
        due = last_probe is None or (now - int(last_probe)) >= reprobe_sec
    if due:
        print("%s\t%s" % (d["mac"], d["ips"][0]))
' "$KNOWN_F" "$NOW" "$NET_REPROBE_SEC")

  printf '%s' "$devs" | python3 -c '
import json, sys
devs = json.load(sys.stdin)
ports = {}
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        for line in fh:
            mac, _, p = line.rstrip("\n").partition("\t")
            ports[mac] = [int(x) for x in p.split(",") if x]
except OSError:
    pass
for d in devs:
    if d["mac"] in ports:      # само пробваните тук — липсата на ключ е информация
        d["ports"] = ports[d["mac"]]
json.dump(devs, sys.stdout, ensure_ascii=False)
print()
' "$tmp"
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

KNOWN_F="$STATEDIR/net-known.json"
SEEN_F="$STATEDIR/net-seen.json"
DECIDE="$NET_DECIDE"

# NETSCAN_SKIP_SWEEP съществува само за тестовете — живото пускане винаги пингва.
[ -n "${NETSCAN_SKIP_SWEEP:-}" ] || sweep

DEVS=$(collect_arp)
DEVS=$(enrich_adguard "$DEVS")

# NOW се изчислява веднъж и се преизползва навсякъде долу (реprobe прага,
# decide.py, обобщението при първо пускане) — една консистентна представа за
# "сега" за целия цикъл, вместо разминаващи се `date +%s` извиквания.
NOW=$(date +%s)
NET_REPROBE_SEC=$(( ${NET_REPROBE_HOURS:-24} * 3600 ))

DEVS=$(add_ports "$DEVS")
printf '%s\n' "$DEVS" > "$SEEN_F.tmp" && mv "$SEEN_F.tmp" "$SEEN_F"

PENDING_F="$STATEDIR/netscan-pending.json"
RESULT=$(python3 "$DECIDE" --known "$KNOWN_F" --observed "$SEEN_F" \
                 --now "$NOW" --absent-days "${NET_ABSENT_DAYS:-30}" \
                 --pending "$PENDING_F" --confirm-runs "${NET_CONFIRM_RUNS:-2}") || {
  log "netscan: decide.py се провали (изход $?) — НЕ приемам това за 'няма находки'"
  exit 1
}
[ -n "$RESULT" ] || { log "netscan: decide.py върна празно — прекратявам"; exit 1; }

python3 -c '
import json, sys
json.dump(json.load(sys.stdin)["pending"], open(sys.argv[1], "w"), ensure_ascii=False)
' "$PENDING_F.tmp" <<< "$RESULT" && mv "$PENDING_F.tmp" "$PENDING_F"

python3 -c '
import json, sys
json.dump(json.load(sys.stdin)["registry"], open(sys.argv[1], "w"),
          ensure_ascii=False, indent=1)
' "$KNOWN_F.tmp" <<< "$RESULT" && mv "$KNOWN_F.tmp" "$KNOWN_F"

FIRST_RUN=$(printf '%s' "$RESULT" | python3 -c 'import json,sys; print(json.load(sys.stdin)["first_run"])')
FINDINGS=$(printf '%s' "$RESULT" | python3 -c '
import json, sys
for f in json.load(sys.stdin)["findings"]:
    print("- %s %s: %s" % (f["type"], f["mac"], f["detail"]))
')

if [ "$FIRST_RUN" = "True" ]; then
  COUNT=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["devices"]))' "$KNOWN_F")
  FINDINGS="Първо пускане: заварени $COUNT устройства, всички записани в регистъра.
$(python3 -c '
import json, sys
for d in json.load(open(sys.argv[1]))["devices"]:
    print("- %s ips=%s имена=%s рандомизиран=%s" % (
        d["mac"], ",".join(d["ips"]) or "-",
        ",".join(d["hostnames"]) or "-", d["randomized"]))
' "$KNOWN_F")"
elif [ -z "$FINDINGS" ]; then
  log "няма находки"
  exit 0
fi

# Дедупликация по отпечатък — едно и също устройство не звъни повторно.
# ВНИМАНИЕ: FP_F се записва едва СЛЕД успешно известяване (виж по-долу), не
# тук — умре ли процесът по време на 300s чакането на Claude, находката не
# бива да остане маркирана като вече обработена.
FP_F="$STATEDIR/netscan-escalation.fp"
FP=$(printf '%s' "$FINDINGS" | md5sum | cut -d' ' -f1)
[ "$FP" = "$(cat "$FP_F" 2>/dev/null || echo)" ] && { log "същата находка — без ескалация"; exit 0; }

# Rate-limit — най-много едно Claude пускане на ESCALATE_COOLDOWN_SEC, по
# същия образец като healthcheck.sh: рандомизиран MAC дава нов текст (и оттам
# нов отпечатък) при всяко свързване, а самата дедупликация по-горе не пази
# от това. Без спирачка това е ескалация на всеки 15-минутен цикъл.
ESC_F="$STATEDIR/netscan-last-escalation"
ESC_PREV=$(cat "$ESC_F" 2>/dev/null || echo 0)
if [ $(( NOW - ESC_PREV )) -lt "${ESCALATE_COOLDOWN_SEC:-3600}" ]; then
  log "cooldown активен ($(( (${ESCALATE_COOLDOWN_SEC:-3600} - NOW + ESC_PREV) / 60 )) мин остават) — без ескалация"
  exit 0
fi

# Същият lock като healthcheck.sh и dream-cron.sh: два Claude процеса на 4 ядра
# вече веднъж вдигнаха load до 20 (06.08.2026).
exec 9>"$STATEDIR/claude.lock"
if ! flock -n 9; then
  log "друг Claude процес държи lock-а — пропускам, ще ескалирам следващия път"
  exit 0
fi
# Заключваме ПРЕДИ да запишем ESC_F — пропуснат пуск не бива да изяде
# cooldown прозореца, иначе истинска ескалация се губи за цял час.
echo "$NOW" > "$ESC_F"

log "ЕСКАЛАЦИЯ към Claude"
PROMPT="$(cat "$BASE/netscan-prompt.md")

## Находки от инвентара:
$FINDINGS
"
# Tier 2 не събира сам — Tier 1 му подава всичко. Затова нула инструменти.
OUT=$(timeout "${CLAUDE_TIMEOUT_SEC:-300}" "$CLAUDE_BIN" -p "$PROMPT" \
        --model "${CLAUDE_MODEL:-sonnet}" \
        --max-turns 1 \
        --output-format text \
        --strict-mcp-config \
        --disallowedTools "Bash" --disallowedTools "Write" --disallowedTools "Edit" \
        2>&1) || OUT="$OUT
(claude -p се провали или изтече)"

{ echo "----- НАЧАЛО ОТГОВОР -----"; echo "$OUT"; echo "----- КРАЙ ОТГОВОР -----"; } >> "$LOG"

STATUS=$(echo "$OUT" | grep -oE 'STATUS: (OK|ISSUE_FOUND)' | tail -1 | cut -d' ' -f2)
[ -z "$STATUS" ] && STATUS=ISSUE_FOUND
SUMMARY=$(echo "$OUT" | grep -vE '^\s*$' | grep -v '^STATUS:' | tail -3 | tr '\n' ' ' | cut -c1-300)
log "STATUS: $STATUS"
if "$BASE/notify.sh" "$STATUS" "$SUMMARY"; then
  printf '%s\n' "$FP" > "$FP_F"
else
  log "notify.sh се провали — находката НЕ се маркира като известена, ще опитаме пак"
fi
exit 0
