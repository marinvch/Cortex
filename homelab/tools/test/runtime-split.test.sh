#!/bin/bash
# Тест за разделянето код ↔ състояние (план 2026-09-22, стъпка 3).
#
# Защо: скриптовете на монитора извеждат state/ и logs/ от собствената си папка.
# Преместен както си е, скрипт тихо губи паметта си — отпечатъците, debounce
# броячите, ext4 базата, disk-history.tsv — и хроничните находки звънят отново като
# нови. HOMELAB_RUNTIME отделя състоянието от кода; без него всичко е както преди.
#
# Проверява се свойството, не симптомът: при код в една папка и HOMELAB_RUNTIME
# в друга (1) нищо не се пише до кода и (2) отпечатък от предишно пускане в
# RUNTIME се прочита обратно — т.е. преместването не нулира заглушаването.
#
# healthcheck.sh и netscan.sh не могат да се пуснат тук, без да пипнат живата
# машина (/proc, docker, journalctl, мрежата). За тях е статичната проверка най-долу:
# нито един скрипт не бива да извежда state/ или logs/ от $BASE.
#
# `docker` и `claude` са стъбове: нито един mosquitto_pub и нито една сесия не тръгват.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/code" "$T/rt/state" "$T/rt/logs"

cp "$REPO/monitor/"{notify.sh,dream-cron.sh,config.env} "$T/code/"
printf 'MQTT_CREDS=%s/creds.env\n' "$T" >> "$T/code/config.env"
printf 'MQTT_USER=u\nMQTT_PW=p\n' > "$T/creds.env"

cat > "$T/bin/docker" <<'STUB'
#!/bin/bash
for a in "$@"; do case "$a" in homeserver/alerts/healthcheck) echo "publish" >> "$PUBS"; esac; done
exit 0
STUB
printf '#!/bin/bash\necho "claude-stub: не биваше да бъда извикан" >> "%s/claude-called"\nexit 1\n' "$T" > "$T/bin/claude"
chmod +x "$T/bin/docker" "$T/bin/claude"
export PUBS="$T/pubs"; : > "$PUBS"
export CLAUDE_BIN="$T/bin/claude"

run(){ HOMELAB_RUNTIME="$T/rt" PATH="$T/bin:$PATH" bash "$@"; }
pubs(){ wc -l < "$PUBS" | tr -d ' '; }
nothing_beside_code(){
  local extra
  extra=$(cd "$T/code" && ls -A | grep -vxE 'notify.sh|dream-cron.sh|config.env')
  eq "$1: до кода не се появи нищо (state/, logs/)" '' "$extra"
}

# --- notify.sh: отпечатъкът и логът отиват в RUNTIME ----------------------------
run "$T/code/notify.sh" ISSUE_FOUND "raid mismatch_cnt=6144" healthcheck
eq "notify: първото известие минава" '1' "$(pubs)"
[ -f "$T/rt/state/notify-last-healthcheck.fp" ] && ok "notify: отпечатъкът е в RUNTIME/state" \
  || bad "notify: отпечатъкът е в RUNTIME/state" "липсва $T/rt/state/notify-last-healthcheck.fp"
has "notify: логът е в RUNTIME/logs" "доставено" "$(cat "$T/rt/logs/notify-"*.log 2>/dev/null)"
nothing_beside_code "notify"

# --- свойството: паметта оцелява при смяна на папката на кода -------------------
# Нова папка с код, същият RUNTIME — точно това прави превключването в cron.
mkdir -p "$T/code2"; cp "$T/code/"{notify.sh,config.env} "$T/code2/"
run "$T/code2/notify.sh" ISSUE_FOUND "raid mismatch_cnt=6144" healthcheck
eq "notify: преместен код чете стария отпечатък и мълчи" '1' "$(pubs)"
run "$T/code2/notify.sh" ISSUE_FOUND "raid mismatch_cnt=6528" healthcheck
eq "notify: нов текст след преместването минава" '2' "$(pubs)"

# --- без HOMELAB_RUNTIME: поведението отпреди ------------------------------------
mkdir -p "$T/legacy"; cp "$T/code/"{notify.sh,config.env} "$T/legacy/"
PATH="$T/bin:$PATH" bash "$T/legacy/notify.sh" ISSUE_FOUND "x" healthcheck
[ -f "$T/legacy/state/notify-last-healthcheck.fp" ] && ok "без RUNTIME: state/ е до кода, както досега" \
  || bad "без RUNTIME: state/ е до кода, както досега" "липсва $T/legacy/state/notify-last-healthcheck.fp"

# --- dream-cron.sh: чете healthcheck лога от RUNTIME и пише своя там ------------
DAY=2026-09-22
echo "$DAY 07:07:00 всичко е наред, нула ескалации" > "$T/rt/logs/healthcheck-$DAY.log"
run "$T/code/dream-cron.sh" "$DAY"; rc=$?
eq "dream: излиза чисто" '0' "$rc"
has "dream: намери healthcheck лога в RUNTIME/logs" "нула ескалации вчера" \
  "$(cat "$T/rt/logs/dream-"*.log 2>/dev/null)"
[ -e "$T/claude-called" ] && bad "dream: не вика claude" "$(cat "$T/claude-called")" || ok "dream: не вика claude"
nothing_beside_code "dream"

# --- статично: никой скрипт не извежда състояние от BASE -------------------------
# Хваща и скриптове, които тестът не може да пусне (healthcheck.sh, netscan.sh).
LEAKS=$(grep -nE '\$\{?BASE\}?/(state|logs)\b' "$REPO/monitor/"*.sh | grep -vE '^[^:]+:[0-9]+:\s*#')
eq "нито един monitor/*.sh не пише state/ или logs/ под \$BASE" '' "$LEAKS"
for f in healthcheck.sh dream-cron.sh netscan.sh notify.sh; do
  grep -qF 'RUNTIME="${HOMELAB_RUNTIME:-$BASE}"' "$REPO/monitor/$f" \
    && ok "$f извежда RUNTIME от HOMELAB_RUNTIME с подразбиране \$BASE" \
    || bad "$f извежда RUNTIME от HOMELAB_RUNTIME с подразбиране \$BASE" "липсва редът в monitor/$f"
done
# Tier 2 чете логовете и състоянието си — когато не са под BASE, трябва им отделно право.
grep -qF '"Read($RUNTIME/**)"' "$REPO/monitor/healthcheck.sh" && ok "Tier 2 има право да чете RUNTIME" \
  || bad "Tier 2 има право да чете RUNTIME" "липсва Read(\$RUNTIME/**) в ALLOW на healthcheck.sh"

summary
