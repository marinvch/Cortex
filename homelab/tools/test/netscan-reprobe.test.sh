#!/bin/bash
# Тестове за Critical 1 от ревюто на задача 6: add_ports пробва MAC, който е
# НОВ, ИЛИ чийто last_probe е по-стар от NET_REPROBE_HOURS. Устройство, което
# не е дължимо този цикъл, не бива да получи "ports" ключ изобщо — decide.py
# разчита на липсата на ключа, за да различи „не е проверено" от „проверено,
# нула отворени портове". NET_PORTS="" по-долу, за да няма реални TCP опити —
# тук се тества КОЙ се пробва, не КАКВО намира probe_ports.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
# netscan.sh се копира в пясъчника и се source-ва ОТТАМ: BASE се смята от пътя
# на файла, значи source-ване направо от репото пращаше логовете на add_ports в
# monitor/logs/ на работното дърво.
mkdir -p "$T/mon/logs"
cp "$REPO/monitor/netscan.sh" "$REPO/monitor/config.env" "$T/mon/"
NS="$T/mon/netscan.sh"
LOGF="$T/mon/logs/netscan-$(date +%F).log"

NOW=1787000000
REPROBE_SEC=86400   # 24ч, колкото NET_REPROBE_HOURS по подразбиране

# call <known_json_или_празно> <observed_devs_json>
call(){
  if [ -n "$1" ]; then echo "$1" > "$T/known.json"; else echo '{"devices":[]}' > "$T/known.json"; fi
  DEVS_JSON="$2" KNOWN_F="$T/known.json" NOW="$NOW" NET_REPROBE_SEC="$REPROBE_SEC" \
    SKIP_IPS="${SKIP_IPS:-}" \
    bash -c '. "'"$NS"'" --lib; NET_PORTS=""; NET_SKIP_IPS="$SKIP_IPS"; add_ports "$DEVS_JSON"'
}

has_ports(){ # has_ports <json> <mac> → "yes"/"no"
  python3 -c '
import json, sys
devs = json.load(sys.stdin)
mac = sys.argv[1]
for d in devs:
    if d["mac"] == mac:
        print("yes" if "ports" in d else "no")
        sys.exit()
print("missing-device")
' "$2" <<< "$1"
}

# --- нов MAC (без регистър) — винаги се пробва -------------------------------
OUT=$(call '' '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]')
eq "нов MAC получава ports ключ" 'yes' "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"

# --- известен MAC, скорошен last_probe — НЕ е дължим -------------------------
KNOWN_RECENT='{"devices":[{"mac":"54:df:1b:f6:eb:de","last_probe":'"$((NOW-100))"',"ports":[80]}]}'
OUT=$(call "$KNOWN_RECENT" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]')
eq "скоро пробван MAC не получава ports ключ" 'no' "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"

# --- известен MAC, стар last_probe (>24ч) — дължим за препроверка -----------
KNOWN_STALE='{"devices":[{"mac":"54:df:1b:f6:eb:de","last_probe":'"$((NOW-REPROBE_SEC-100))"',"ports":[80]}]}'
OUT=$(call "$KNOWN_STALE" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]')
eq "остарял last_probe е дължим за препроверка" 'yes' "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"

# --- известен MAC БЕЗ last_probe (баseline от първо пускане) — дължим -------
KNOWN_NO_PROBE='{"devices":[{"mac":"54:df:1b:f6:eb:de","ports":[]}]}'
OUT=$(call "$KNOWN_NO_PROBE" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]')
eq "липсващ last_probe означава дължим" 'yes' "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"

# --- смесен цикъл: нов и непробван едновременно, само новият получава ports -
KNOWN_MIX='{"devices":[{"mac":"54:df:1b:f6:eb:de","last_probe":'"$((NOW-100))"',"ports":[80]}]}'
OUT=$(call "$KNOWN_MIX" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]},
                          {"mac":"aa:bb:cc:dd:ee:01","ips":["192.168.1.99"],"hostnames":[]}]')
eq "непробваният познат остава без ключ" 'no'  "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"
eq "новият получава ключ дори в същия цикъл" 'yes' "$(has_ports "$OUT" 'aa:bb:cc:dd:ee:01')"

# --- NET_SKIP_IPS важи и за пробването на портове (Important 1) --------------
# Спецът казва „адреси, които да не се пипат ИЗОБЩО", а досега само sweep-ът го
# спазваше: изключен адрес пак получаваше 10 TCP опита от add_ports.
: > "$LOGF"
OUT=$(SKIP_IPS="192.168.1.12" call '' '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]')
eq "изключен адрес не се пробва (няма ports ключ)" 'no' "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"
has "и логът го казва" 'NET_SKIP_IPS' "$(cat "$LOGF" 2>/dev/null)"
OUT=$(SKIP_IPS="192.168.1.99" call '' '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]},
                                        {"mac":"aa:bb:cc:dd:ee:01","ips":["192.168.1.99"],"hostnames":[]}]')
eq "непроменен съсед пак се пробва" 'yes' "$(has_ports "$OUT" '54:df:1b:f6:eb:de')"
eq "изключеният в същия цикъл остава непробван" 'no' "$(has_ports "$OUT" 'aa:bb:cc:dd:ee:01')"

summary
