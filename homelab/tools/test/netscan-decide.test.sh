#!/bin/bash
# Тестове за scripts/netscan-decide.py — диференцирането спрямо регистъра.
# Всеки случай подава синтетични JSON файлове. Без мрежа, без ARP, без AdGuard.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
DECIDE="$REPO/scripts/netscan-decide.py"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT

NOW=1787000000   # фиксирано „сега", за да са тестовете детерминистични

# run <known_json_или_празно> <observed_json>
run(){
  if [ -n "$1" ]; then echo "$1" > "$T/known.json"; else rm -f "$T/known.json"; fi
  echo "$2" > "$T/observed.json"
  python3 "$DECIDE" --known "$T/known.json" --observed "$T/observed.json" \
                    --now "$NOW" --absent-days 30
}

# --- първо пускане ----------------------------------------------------------
OUT=$(run "" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]}]')
has "първо пускане се маркира" '"first_run": true' "$OUT"
hasnt "първо пускане не праща NEW_DEVICE" 'NEW_DEVICE' "$OUT"
has "първо пускане записва устройството" '54:df:1b:f6:eb:de' "$OUT"

# --- познато устройство, нищо ново ------------------------------------------
KNOWN='{"devices":[{"mac":"54:df:1b:f6:eb:de","state":"known","last_seen":1786999000,
        "first_seen":1786000000,"ips":["192.168.1.12"],"hostnames":["tv"],"randomized":false}]}'
OUT=$(run "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]}]')
eq "познато устройство не дава находки" '0' "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["findings"]))')"

# --- ново устройство --------------------------------------------------------
OUT=$(run "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]},
                     {"mac":"aa:bb:cc:dd:ee:01","ips":["192.168.1.99"],"hostnames":[]}]')
has "ново устройство дава NEW_DEVICE" 'NEW_DEVICE' "$OUT"
has "находката носи MAC-а" 'aa:bb:cc:dd:ee:01' "$OUT"

# --- рандомизиран MAC се разпознава ----------------------------------------
# 0xea = 11101010 → бит 1 вдигнат → locally administered
OUT=$(run "$KNOWN" '[{"mac":"ea:85:59:a8:0a:01","ips":["192.168.1.13"],"hostnames":["iphone"]}]')
has "рандомизиран MAC се маркира" '"randomized": true' "$OUT"
# 0x54 = 01010100 → бит 1 нулев → истински vendor MAC
OUT=$(run "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]}]')
has "vendor MAC не се маркира" '"randomized": false' "$OUT"

# --- връщане след дълго отсъствие ------------------------------------------
OLD='{"devices":[{"mac":"54:df:1b:f6:eb:de","state":"known","last_seen":1784000000,
      "first_seen":1780000000,"ips":["192.168.1.12"],"hostnames":["tv"],"randomized":false}]}'
OUT=$(run "$OLD" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]}]')
has "връщане след 30+ дни дава RETURNED" 'RETURNED' "$OUT"

# --- отсъстващо устройство не е находка ------------------------------------
OUT=$(run "$KNOWN" '[]')
eq "изчезнало устройство мълчи" '0' "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["findings"]))')"

# --- смяна на hostname при познат MAC (сигнал за spoofing) ------------------
OUT=$(run "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["not-a-tv"]}]')
has "смяна на hostname дава HOSTNAME_CHANGED" 'HOSTNAME_CHANGED' "$OUT"
has "находката казва старото име" 'tv' "$OUT"

# --- цикъл без AdGuard не бива да трие имената (Critical 2 от финалното ревю)
# collect_arp ВИНАГИ слага "hostnames": [], значи при спрян AdGuard регистърът
# получаваше празен списък и сравнителната база за HOSTNAME_CHANGED изчезваше.
# Следващият път устройството може да се представи с друго име и находката
# мълчи. Празен списък значи „нямаме информация", не „няма имена".
OUT=$(run "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":[]}]')
has "цикъл без имена пази старото име в регистъра" '"tv"' "$OUT"
REG=$(echo "$OUT" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["registry"]))')
OUT=$(run "$REG" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["not-a-tv"]}]')
has "и HOSTNAME_CHANGED пак се задейства след такъв цикъл" 'HOSTNAME_CHANGED' "$OUT"

# --- един IP с два MAC-а в един цикъл (ARP spoofing) ------------------------
OUT=$(run "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]},
                     {"mac":"aa:bb:cc:dd:ee:02","ips":["192.168.1.12"],"hostnames":[]}]')
has "дублиран IP дава MAC_COLLISION" 'MAC_COLLISION' "$OUT"
has "колизията сочи спорния адрес" '192.168.1.12' "$OUT"

# --- познато устройство отваря нов порт -------------------------------------
KNOWN_P='{"devices":[{"mac":"54:df:1b:f6:eb:de","state":"known","last_seen":1786999000,
          "first_seen":1786000000,"ips":["192.168.1.12"],"hostnames":["tv"],
          "randomized":false,"ports":[80]}]}'
OUT=$(run "$KNOWN_P" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"],"ports":[80,23]}]')
has "нов порт дава NEW_LISTENER" 'NEW_LISTENER' "$OUT"
has "находката казва кой е портът" '23' "$OUT"

# --- затворен порт не е находка ---------------------------------------------
OUT=$(run "$KNOWN_P" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"],"ports":[]}]')
hasnt "затворен порт мълчи" 'NEW_LISTENER' "$OUT"


OBS_P='[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"],"ports":[80,23]}]'

# --- многоцикълна симулация: базата и pending-ът се веригат между цикли ----
# Коренна поправка (2026-08-22, второ ревю): по-старата версия на този тест
# подаваше ЕДИН И СЪЩ немутиран $KNOWN_P на всеки цикъл — свят, в който
# регистърът никога не се мести. decide.py всъщност движеше last_seen/ports
# в СЪЩИЯ цикъл, в който находката още само чакаше потвърждение, което убива
# RETURNED и NEW_LISTENER безшумно (втори цикъл вече не вижда разлика — базата
# е скочила напред заедно с наблюдението). Тестът минаваше зелен върху мъртъв
# код, защото никога не подаваше обратно истинския изход. Тук всеки цикъл
# получава known.json/pending.json от изхода на ПРЕДИШНИЯ — точно както
# netscan.sh прави между реални пускания.
init3(){ # init3 <known_json_или_празно>
  if [ -n "$1" ]; then echo "$1" > "$T/known.json"; else rm -f "$T/known.json"; fi
  rm -f "$T/pending.json"
}
run3(){ # run3 <observed_json> — верижи known.json/pending.json автоматично
  echo "$1" > "$T/observed.json"
  local out
  out=$(python3 "$DECIDE" --known "$T/known.json" --observed "$T/observed.json" \
                    --now "$NOW" --absent-days 30 \
                    --pending "$T/pending.json" --confirm-runs 2)
  echo "$out" | python3 -c '
import json, sys
json.dump({"devices": json.load(sys.stdin)["registry"]["devices"]}, open(sys.argv[1], "w"))
' "$T/known.json"
  echo "$out" | python3 -c '
import json, sys
json.dump(json.load(sys.stdin)["pending"], open(sys.argv[1], "w"))
' "$T/pending.json"
  echo "$out"
}
registry_ports(){ # registry_ports <mac> — портовете на MAC-а в текущия known.json
  python3 -c '
import json, sys
for d in json.load(open(sys.argv[1]))["devices"]:
    if d["mac"] == sys.argv[2]:
        print(",".join(str(p) for p in d.get("ports", [])))
        sys.exit()
print("MISSING")
' "$T/known.json" "$1"
}

# --- NEW_LISTENER: два поредни цикъла с probe → излъчва се -----------------
init3 "$KNOWN_P"   # база: ports=[80]
OUT=$(run3 "$OBS_P")   # OBS_P: ports=[80,23] (дефиниран по-горе)
hasnt "NEW_LISTENER: първи цикъл още не пуска" '"type": "NEW_LISTENER"' "$OUT"
has   "NEW_LISTENER: но го запомня като чакащ" 'NEW_LISTENER' "$OUT"
eq    "NEW_LISTENER: базата НЕ помръдва, докато чака" '80' "$(registry_ports '54:df:1b:f6:eb:de')"

OUT=$(run3 "$OBS_P")
has "NEW_LISTENER: втори пореден цикъл го излъчва" '"type": "NEW_LISTENER"' "$OUT"
eq  "NEW_LISTENER: базата се обновява СЛЕД излъчването" '80,23' "$(registry_ports '54:df:1b:f6:eb:de')"

OUT=$(run3 "$OBS_P")   # трети цикъл, портовете вече са в базата — тишина
hasnt "NEW_LISTENER: не звъни трети път" '"type": "NEW_LISTENER"' "$OUT"

# --- NEW_LISTENER: цикъл БЕЗ probe между двете потвърждения пази брояча ----
init3 "$KNOWN_P"
OUT=$(run3 "$OBS_P")
has "pending преживява: първи цикъл запомня чакащ" 'NEW_LISTENER' "$OUT"
OUT=$(run3 '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]}]')  # без "ports" — непробвано
eq "pending преживява: непробван цикъл не дава находка" '0' \
  "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["findings"]))')"
eq "pending преживява: базата остава непроменена" '80' "$(registry_ports '54:df:1b:f6:eb:de')"
OUT=$(run3 "$OBS_P")   # трети цикъл, отново пробвано — брояч е 1+1=2 → излъчва
has "pending преживява: следващият probe довършва потвърждението" '"type": "NEW_LISTENER"' "$OUT"
eq  "pending преживява: базата се обновява при излъчването" '80,23' "$(registry_ports '54:df:1b:f6:eb:de')"

# --- NEW_LISTENER: истинско изчезване (пробвано, портът реално липсва) -----
# нулира брояча — това поведение вече е тествано и трябва да остане така.
init3 "$KNOWN_P"
run3 "$OBS_P" >/dev/null   # цикъл 1: пробвано, находка чака (pending=1)
OUT=$(run3 '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"],"ports":[80]}]')  # пробвано, 23 вече го няма
eq "истинско изчезване: не дава находка" '0' \
  "$(echo "$OUT" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["findings"]))')"
OUT=$(run3 "$OBS_P")   # цикъл 3: същата находка се появява отново — брои от нула
hasnt "истинско изчезване нулира брояча" '"type": "NEW_LISTENER"' "$OUT"

# --- RETURNED: два поредни цикъла → излъчва се, базата не мърда до тогава --
OLD2='{"devices":[{"mac":"54:df:1b:f6:eb:de","state":"known","last_seen":'"$((NOW - 40*86400))"',
       "first_seen":1780000000,"ips":["192.168.1.12"],"hostnames":["tv"],"randomized":false}]}'
OBS_RET='[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]}]'
init3 "$OLD2"
OUT=$(run3 "$OBS_RET")
hasnt "RETURNED: първи цикъл още не пуска" '"type": "RETURNED"' "$OUT"
has   "RETURNED: но го запомня като чакащ" 'RETURNED' "$OUT"

OUT=$(run3 "$OBS_RET")
has "RETURNED: втори пореден цикъл го излъчва" '"type": "RETURNED"' "$OUT"

OUT=$(run3 "$OBS_RET")   # last_seen вече е "сега" — не звъни трети път
hasnt "RETURNED: не звъни трети път" '"type": "RETURNED"' "$OUT"

# --- RETURNED при ДНЕВНА каденца (отложена находка от ревюто на задача 6) ---
# `last_seen` е ЗАМРАЗЕН, докато находката чака потвърждение, значи gap-ът расте
# с всеки изминал ден. Ако ключът на pending носи `int(gap_days)` от detail-а,
# на следващия ден ключът е ДРУГ, броячът пада на 1 и находката не се потвърждава
# НИКОГА. При 15-минутна каденца това е рядкост; при дневна е сигурно.
init3 "$OLD2"
NOW_SAVE=$NOW
OUT=$(run3 "$OBS_RET")
hasnt "RETURNED (дневна каденца): първи цикъл още не пуска" '"type": "RETURNED"' "$OUT"
NOW=$(( NOW_SAVE + 86400 ))   # ден по-късно: detail-ът вече казва „41 дни"
OUT=$(run3 "$OBS_RET")
has "RETURNED се потвърждава и когато денят се смени" '"type": "RETURNED"' "$OUT"
NOW=$NOW_SAVE

# --- високоприоритетните не чакат ------------------------------------------
init3 "$KNOWN"
OUT=$(run3 '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]},
             {"mac":"aa:bb:cc:dd:ee:03","ips":["192.168.1.98"],"hostnames":[]}]')
has "NEW_DEVICE минава от първия цикъл" '"type": "NEW_DEVICE"' "$OUT"

summary
