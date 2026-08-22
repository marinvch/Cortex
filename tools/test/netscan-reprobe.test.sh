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

NOW=1787000000
REPROBE_SEC=86400   # 24ч, колкото NET_REPROBE_HOURS по подразбиране

# call <known_json_или_празно> <observed_devs_json>
call(){
  if [ -n "$1" ]; then echo "$1" > "$T/known.json"; else echo '{"devices":[]}' > "$T/known.json"; fi
  DEVS_JSON="$2" KNOWN_F="$T/known.json" NOW="$NOW" NET_REPROBE_SEC="$REPROBE_SEC" \
    bash -c '. "'"$REPO"'/monitor/netscan.sh" --lib; NET_PORTS=""; add_ports "$DEVS_JSON"'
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

summary
