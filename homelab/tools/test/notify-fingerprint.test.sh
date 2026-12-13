#!/bin/bash
# Тест за Important 2 от финалното ревю: notify.sh делеше ЕДИН отпечатък между
# всички викащи.
#
# `BASE` е ~/claude-monitor и за healthcheck.sh, и за netscan.sh, и за
# dream-cron.sh, значи всички пишеха в state/notify-last.fp. Всяко известие от
# netscan обръщаше отпечатъка и хронична находка на healthcheck, която е
# мълчала, се препубликуваше — тоест частично връщане на проблема „85-96
# еднакви известия на ден", заради който файлът съществува.
#
# `docker` е стъб: нито един mosquitto_pub не тръгва.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state"

cp "$REPO/monitor/notify.sh" "$REPO/monitor/config.env" "$T/mon/"
printf 'MQTT_CREDS=%s/creds.env\n' "$T" >> "$T/mon/config.env"
printf 'MQTT_USER=u\nMQTT_PW=p\n' > "$T/creds.env"

cat > "$T/bin/docker" <<'STUB'
#!/bin/bash
# Записва само публикуванията към основния топик; retained топикът е шум тук.
for a in "$@"; do case "$a" in homeserver/alerts/healthcheck) echo "publish" >> "$PUBS"; esac; done
exit 0
STUB
chmod +x "$T/bin/docker"
export PUBS="$T/pubs"; : > "$PUBS"

notify(){ PATH="$T/bin:$PATH" bash "$T/mon/notify.sh" "$@"; }
pubs(){ wc -l < "$PUBS" | tr -d ' '; }

# --- обратна съвместимост: без трети аргумент, както досега ------------------
: > "$PUBS"
notify ISSUE_FOUND "raid mismatch_cnt=3072"
eq "без етикет: първото известие минава" '1' "$(pubs)"
notify ISSUE_FOUND "raid mismatch_cnt=3072"
eq "без етикет: повторението мълчи" '1' "$(pubs)"
[ -f "$T/mon/state/notify-last.fp" ] && ok "без етикет ползва стария файл notify-last.fp" \
  || bad "без етикет ползва стария файл notify-last.fp" "липсва $T/mon/state/notify-last.fp"
notify ISSUE_FOUND "нещо друго"
eq "без етикет: смененият текст минава" '2' "$(pubs)"

# --- същият текст с ДРУГ етикет е друго известие -----------------------------
rm -f "$T/mon/state/"*.fp; : > "$PUBS"
notify ISSUE_FOUND "raid mismatch_cnt=3072" healthcheck
eq "healthcheck: първото минава" '1' "$(pubs)"
notify ISSUE_FOUND "ново устройство 00:11:22:33:44:55" netscan
eq "netscan: неговото известие минава" '2' "$(pubs)"
notify ISSUE_FOUND "raid mismatch_cnt=3072" healthcheck
eq "хроничната находка на healthcheck ПАК мълчи след известие от netscan" '2' "$(pubs)"
[ -f "$T/mon/state/notify-last-healthcheck.fp" ] && ok "ключът е per-caller" \
  || bad "ключът е per-caller" "липсва notify-last-healthcheck.fp"

# --- етикет с опасни знаци не бяга от state/ ---------------------------------
notify ISSUE_FOUND "тест" '../../evil name'
[ -e "$T/mon/evil" ] || [ -e "$T/evil" ] && bad "етикетът не излиза от state/" "създаден е файл извън state/" \
  || ok "етикетът не излиза от state/"

summary
