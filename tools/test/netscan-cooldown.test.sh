#!/bin/bash
# Тест за Important 2 от ревюто на задача 6: rate-limit на ескалациите.
#
# 2026-08-22 (Important 8 от финалното ревю): този файл твърдеше „не известява"
# като ЖЕЛАНО крайно състояние и никога не проверяваше, че блокираната находка
# се доставя по-късно — тоест узаконяваше Critical 1. Сега всеки блокиран цикъл
# се проверява и за това, че находката е ОЦЕЛЯЛА: регистърът не я е погълнал и
# следващият допустим цикъл я излъчва.
#
# Дедупликацията по отпечатък (netscan-escalate.test.sh) пази само от ТОЧНО
# същата находка. Рандомизиран MAC дава нов текст при всяко свързване — нов
# отпечатък, нова ескалация. Без cooldown това е `claude -p` на всеки 15-мин
# цикъл. ESCALATE_COOLDOWN_SEC (същата променлива като в healthcheck.sh) го
# спира: две различни находки в рамките на прозореца → само първата ескалира.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
# NET_PORTS="" — без реални TCP опити. ESCALATE_COOLDOWN_SEC истински голям
# (1 час), за да можем да докажем, че блокира — обратно на другите тестове,
# които изрично го изключват, за да симулират разредени във времето цикли.
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=3600'; } >> "$T/mon/config.env"

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
# Маркер на отделен ред: $@ съдържа целия многоредов PROMPT, така че `wc -l`
# върху самото извикване не брои извиквания, а редове от промпта.
echo "===CALL===" >> "$CLAUDE_CALLS"
echo "$@" >> "$CLAUDE_CALLS"
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
echo "$1 :: $2" >> "$NOTIFY_CALLS"
STUB
chmod +x "$T/bin/curl" "$T/bin/claude" "$T/mon/notify.sh"

export CLAUDE_CALLS="$T/claude.calls" NOTIFY_CALLS="$T/notify.calls"
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1; }
KNOWN="$T/mon/state/net-known.json"
LOGF="$T/mon/logs/netscan-$(date +%F).log"
calls(){ grep -c '^===CALL===$' "$CLAUDE_CALLS"; }
in_registry(){ if grep -q "$1" "$KNOWN" 2>/dev/null; then echo 1; else echo 0; fi; }
reset_calls(){ : > "$NOTIFY_CALLS"; : > "$CLAUDE_CALLS"; }
# Прозорецът е изтекъл — cooldown-ът НЕ е ack. Изтриването на маркера тук
# симулира минаването на часа, не отменя механизма.
window_passed(){ rm -f "$T/mon/state/netscan-last-escalation"; }

arp(){ printf '#!/bin/bash\n' > "$T/bin/ip"; printf 'echo "%s"\n' "$@" >> "$T/bin/ip"; chmod +x "$T/bin/ip"; }
DEV_A="192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
DEV_B="192.168.1.77 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE"
# 64:.., не 66:..: при 0x66 е вдигнат locally-administered битът, значи MAC-ът
# е РАНДОМИЗИРАН и от 2026-08-22 NEW_DEVICE за такова устройство без порт от
# NET_ALERT_PORTS се записва тихо. Тук се тества cooldown-ът, не онзи филтър.
DEV_C="192.168.1.88 dev eth0 lladdr 64:77:88:99:aa:bb REACHABLE"

# --- първо пускане: изгражда регистъра и консумира cooldown слота -----------
# (Първото пускане САМО ПО СЕБЕ СИ е известие — first_run прескача проверката
# за празни находки.) Тук НЕ нулираме маркера: точно този слот прави следващия
# цикъл блокиран, което е сценарият под тест.
arp "$DEV_A"; run_scan
reset_calls

# --- нова находка вътре в прозореца: спряна --------------------------------
arp "$DEV_A" "$DEV_B"; run_scan
eq "находка вътре в прозореца не вика Claude" '0' "$(calls)"
eq "и не известява" '0' "$(wc -l < "$NOTIFY_CALLS")"
has "логът казва защо" 'cooldown' "$(cat "$LOGF" 2>/dev/null)"
# Ето заради какво съществува този тест: спряната находка НЕ бива да изчезне.
eq "спряната находка НЕ влиза в регистъра" '0' "$(in_registry '00:11:22:33:44:55')"

# --- прозорецът минава: същата находка се доставя --------------------------
window_passed; run_scan
eq "след прозореца находката се излъчва" '1' "$(calls)"
has "и известява" 'ISSUE_FOUND' "$(cat "$NOTIFY_CALLS")"
eq "чак сега влиза в регистъра" '1' "$(in_registry '00:11:22:33:44:55')"

# --- РАЗЛИЧНА находка веднага след това: пак спряна -------------------------
# Различен MAC → различен отпечатък → дедупликацията НЕ би спряла това. Само
# cooldown-ът може.
reset_calls
arp "$DEV_A" "$DEV_B" "$DEV_C"; run_scan
eq "втората (различна) находка е спряна от cooldown-а" '0' "$(calls)"
eq "и тя не известява" '0' "$(wc -l < "$NOTIFY_CALLS")"
eq "и тя не изчезва от регистъра" '0' "$(in_registry '64:77:88:99:aa:bb')"

# --- и тя се доставя при следващия допустим цикъл --------------------------
window_passed; run_scan
eq "втората находка също стига до човека" '1' "$(calls)"
has "и известява" 'ISSUE_FOUND' "$(cat "$NOTIFY_CALLS")"
eq "и чак тогава влиза в регистъра" '1' "$(in_registry '64:77:88:99:aa:bb')"

summary
