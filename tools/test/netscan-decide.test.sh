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

# --- нископриоритетните чакат потвърждение ----------------------------------
# run2 <known> <observed> — като run, но с pending файл, който преживява цикли.
run2(){
  if [ -n "$1" ]; then echo "$1" > "$T/known.json"; else rm -f "$T/known.json"; fi
  echo "$2" > "$T/observed.json"
  python3 "$DECIDE" --known "$T/known.json" --observed "$T/observed.json" \
                    --now "$NOW" --absent-days 30 \
                    --pending "$T/pending.json" --confirm-runs 2
}
save_pending(){ echo "$1" | python3 -c 'import json,sys; json.dump(json.load(sys.stdin)["pending"], open(sys.argv[1],"w"))' "$T/pending.json"; }

rm -f "$T/pending.json"
OBS_P='[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"],"ports":[80,23]}]'

OUT=$(run2 "$KNOWN_P" "$OBS_P")
hasnt "първи цикъл още не пуска NEW_LISTENER" '"type": "NEW_LISTENER"' "$OUT"
has   "но го запомня като чакащ" 'NEW_LISTENER' "$OUT"
save_pending "$OUT"

OUT=$(run2 "$KNOWN_P" "$OBS_P")
has "втори пореден цикъл го пуска" '"type": "NEW_LISTENER"' "$OUT"
save_pending "$OUT"

# --- прекъсването нулира брояча --------------------------------------------
rm -f "$T/pending.json"
OUT=$(run2 "$KNOWN_P" "$OBS_P"); save_pending "$OUT"
OUT=$(run2 "$KNOWN_P" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"],"ports":[80]}]')
save_pending "$OUT"
OUT=$(run2 "$KNOWN_P" "$OBS_P")
hasnt "след прекъсване броенето започва отначало" '"type": "NEW_LISTENER"' "$OUT"

# --- високоприоритетните не чакат ------------------------------------------
rm -f "$T/pending.json"
OUT=$(run2 "$KNOWN" '[{"mac":"54:df:1b:f6:eb:de","ips":["192.168.1.12"],"hostnames":["tv"]},
                      {"mac":"aa:bb:cc:dd:ee:03","ips":["192.168.1.98"],"hostnames":[]}]')
has "NEW_DEVICE минава от първия цикъл" '"type": "NEW_DEVICE"' "$OUT"

summary
