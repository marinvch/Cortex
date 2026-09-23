#!/bin/bash
# Тест за BLOCKER 1: записът на net-seen.json беше единственият от трите записа
# без проверка (`printf … > "$SEEN_F.tmp" && mv …`, без `||`).
#
# Failure mode: зает `.tmp` път → пренасочването се проваля, `mv` не се
# изпълнява, `$SEEN_F` остава от предишния цикъл (или изобщо липсва), decide.py
# сравнява срещу СТАРО наблюдение, netscan логва „няма находки" и излиза с 0.
# Тоест тих фалшив „чисто" — точно failure mode-ът, който другите два записа
# вече пазят.
#
# Тук се доказва: провален запис → ненулев изход, ред в лога, никакво „няма
# находки" и никакво вдигане на регистъра.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=0'; } >> "$T/mon/config.env"

cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "===CALL===" >> "$CLAUDE_CALLS"
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
echo "$1 :: $2" >> "$NOTIFY_CALLS"
STUB
cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
STUB
chmod +x "$T/bin/curl" "$T/bin/claude" "$T/mon/notify.sh" "$T/bin/ip"

export CLAUDE_CALLS="$T/claude.calls" NOTIFY_CALLS="$T/notify.calls"
: > "$CLAUDE_CALLS"; : > "$NOTIFY_CALLS"

run_scan(){ PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1; }
SEEN="$T/mon/state/net-seen.json"
KNOWN="$T/mon/state/net-known.json"
LOGF="$T/mon/logs/netscan-$(date +%F).log"

# --- нормален цикъл: записът минава ----------------------------------------
run_scan
eq "нормален цикъл: изход 0" '0' "$?"
[ -s "$SEEN" ] && ok "нормален цикъл: net-seen.json е записан" \
                || bad "нормален цикъл: net-seen.json е записан" "файлът липсва или е празен"

# --- зает `.tmp` път: директория на мястото на временния файл ---------------
# Пренасочването към път, който е директория, се проваля — същото, каквото
# прави пълен диск или отнето право за запис в state/.
rm -f "$KNOWN"; : > "$LOGF"
mkdir -p "$SEEN.tmp"
run_scan; RC=$?
rmdir "$SEEN.tmp" 2>/dev/null

[ "$RC" -ne 0 ] && ok "провален запис на net-seen.json → ненулев изход" \
                || bad "провален запис на net-seen.json → ненулев изход" "получих изход $RC — тих фалшив 'чисто'"
has "провалът се вижда в лога" 'net-seen' "$(cat "$LOGF" 2>/dev/null)"
# Търси се РЕДЪТ „няма находки", не подниз: самото съобщение за провала
# съдържа израза в кавички.
eq "провалът НЕ се представя за 'няма находки'" '0' \
   "$(grep -cE ' няма находки$' "$LOGF" 2>/dev/null; true)"
[ -f "$KNOWN" ] && bad "провален запис НЕ вдига регистъра" "net-known.json е записан въпреки провала" \
                || ok "провален запис НЕ вдига регистъра"

summary
