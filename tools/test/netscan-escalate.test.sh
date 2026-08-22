#!/bin/bash
# Тестове за решението КОГА да се ескалира. `claude`, `notify.sh` и `ip` са
# стъбове; проверява се кой е бил извикан и с какво. Без мрежа, без Claude.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

# Копие на скриптовете в пясъчник, за да не пишем в живия state/.
cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
# decide.py НЕ се копира: NET_DECIDE се задава ПРЕДИ source-ването на config.env
# (същият идиом като ${VAR:-default} в самия конфиг) и сочи към репото, което е
# кодът под тест — живото инсталиране в ~/claude-monitor няма достъп до него.
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
# config.env ползва идиома ${CLAUDE_BIN:-...} — задаваме го ПРЕДИ source-ването
# на стъба, иначе netscan.sh би викал истинския `claude` от /home/casaos/.local/bin.
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
# NET_PORTS="" — probe_ports няма какво да пробва, значи няма нито един реален
# TCP опит по /dev/tcp. Без това add_ports щеше да прати истински пакети към
# 192.168.1.0/24 (нов MAC на трето пускане, и от Critical-1 поправката насам —
# и препробваните познати устройства на всяко следващо пускане). `ip` и `curl`
# са стъбнати, но /dev/tcp не е — точно тук тестът преди пипаше живата мрежа.
#
# ESCALATE_COOLDOWN_SEC=0 — сценариите по-долу представят ПОРЕДНИ 15-минутни
# цикъла на инвентара, изкуствено притиснати един до друг в рамките на секунди.
# Реалният cooldown от Important 2 би блокирал третото пускане веднага след
# първото. Самият cooldown механизъм се тества отделно в
# netscan-cooldown.test.sh, с истинска (ненулева) стойност.
{
  echo 'NET_PORTS=""'
  echo 'ESCALATE_COOLDOWN_SEC=0'
} >> "$T/mon/config.env"

cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
echo "192.168.1.99 dev eth0 lladdr aa:bb:cc:dd:ee:01 REACHABLE"
STUB
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "$@" >> "$CLAUDE_CALLS"
echo "Устройството изглежда като IP камера. Риск: среден."
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
echo "$1 :: $2" >> "$NOTIFY_CALLS"
STUB
chmod +x "$T/bin/"* "$T/mon/notify.sh"

export CLAUDE_CALLS="$T/claude.calls" NOTIFY_CALLS="$T/notify.calls"
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1; }

# --- първо пускане: едно обобщено известие, регистърът се създава -----------
run_scan
has "първото пускане известява веднъж" 'ISSUE_FOUND' "$(cat "$NOTIFY_CALLS")"
eq "първото пускане праща точно едно известие" '1' "$(wc -l < "$NOTIFY_CALLS")"
[ -f "$T/mon/state/net-known.json" ] && ok "регистърът е създаден" \
  || bad "регистърът е създаден" "липсва $T/mon/state/net-known.json"
eq "регистърът съдържа двете устройства" '2' \
  "$(python3 -c 'import json;print(len(json.load(open("'"$T"'/mon/state/net-known.json"))["devices"]))')"

# --- второ пускане, нищо ново: пълна тишина --------------------------------
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
run_scan
eq "без промяна не известява" '0' "$(wc -l < "$NOTIFY_CALLS")"
eq "без промяна не вика Claude" '0' "$(wc -l < "$CLAUDE_CALLS")"

# --- трето пускане с ново устройство: ескалира -----------------------------
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
echo "192.168.1.99 dev eth0 lladdr aa:bb:cc:dd:ee:01 REACHABLE"
echo "192.168.1.77 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE"
STUB
chmod +x "$T/bin/ip"
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
run_scan
# Проверката е за подниз от самия netscan-prompt.md шаблон, не за файловото му
# име — netscan.sh не бива да пъха маркери в промпта само за да зарадва теста
# (ревюто хвана точно такъв маркер; PROMPT-ът стига до Claude, значи е шум там).
has "новото устройство вика Claude" 'Оценка на устройство в домашната мрежа' "$(cat "$CLAUDE_CALLS")"
has "новото устройство известява" 'ISSUE_FOUND' "$(cat "$NOTIFY_CALLS")"
has "промптът съдържа MAC-а" '00:11:22:33:44:55' "$(cat "$CLAUDE_CALLS")"

# --- четвърто пускане, същото устройство: не звъни пак ----------------------
: > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"
run_scan
eq "същото устройство не звъни повторно" '0' "$(wc -l < "$NOTIFY_CALLS")"

# Провалът на decide.py (Important 1), cooldown-ът (Important 2) и
# препробването на портове (Critical 1) са в отделни файлове —
# netscan-decide-failure.test.sh, netscan-cooldown.test.sh, netscan-reprobe.test.sh.
# Тук всяко run_scan е ~0.8-0.9s (десетина python3 процеса); държим файла само
# на четирите сценария от оригиналния бриф, за да остане бърз.

summary
