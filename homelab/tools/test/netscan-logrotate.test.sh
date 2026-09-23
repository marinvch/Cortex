#!/bin/bash
# Тест за Important 5 от финалното ревю: netscan-*.log не се ротираше.
#
# healthcheck.sh (ред 339) и dream-cron.sh (ред 167) чистят своите по
# LOG_RETENTION_DAYS от config.env; netscan нямаше нищо, а ОС-ът е на SD карта.
# Механизмът тук е СЪЩИЯТ (`find … -mtime +N -delete`), но се вика в началото на
# цикъла: netscan има пет възможни изхода, а healthcheck чисти само по тихия си.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/state" "$T/mon/logs"

cp "$REPO/monitor/netscan.sh" "$REPO/monitor/netscan-prompt.md" "$T/mon/"
export NET_DECIDE="$REPO/scripts/netscan-decide.py"
export CLAUDE_BIN="$T/bin/claude"
cp "$REPO/monitor/config.env" "$T/mon/config.env"
{ echo 'NET_PORTS=""'; echo 'ESCALATE_COOLDOWN_SEC=0'; echo 'LOG_RETENTION_DAYS=14'; } >> "$T/mon/config.env"

cat > "$T/bin/ip" <<'STUB'
#!/bin/bash
echo "192.168.1.12 dev eth0 lladdr 54:df:1b:f6:eb:de REACHABLE"
STUB
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
exit 7
STUB
cat > "$T/bin/claude" <<'STUB'
#!/bin/bash
echo "STATUS: ISSUE_FOUND"
STUB
cat > "$T/mon/notify.sh" <<'STUB'
#!/bin/bash
exit 0
STUB
chmod +x "$T/bin/"* "$T/mon/notify.sh"

# Стар лог (20 дни), пресен лог (2 дни) и чужд файл със същата възраст.
: > "$T/mon/logs/netscan-2026-08-01.log"; touch -d '20 days ago' "$T/mon/logs/netscan-2026-08-01.log"
: > "$T/mon/logs/netscan-2026-08-19.log"; touch -d '2 days ago'  "$T/mon/logs/netscan-2026-08-19.log"
: > "$T/mon/logs/healthcheck-2026-08-01.log"; touch -d '20 days ago' "$T/mon/logs/healthcheck-2026-08-01.log"

PATH="$T/bin:$PATH" NETSCAN_SKIP_SWEEP=1 bash "$T/mon/netscan.sh" >/dev/null 2>&1

[ -e "$T/mon/logs/netscan-2026-08-01.log" ] && bad "старият netscan лог е изтрит" "още е там" \
  || ok "старият netscan лог е изтрит"
[ -e "$T/mon/logs/netscan-2026-08-19.log" ] && ok "пресният netscan лог остава" \
  || bad "пресният netscan лог остава" "изтрит е"
[ -e "$T/mon/logs/healthcheck-2026-08-01.log" ] && ok "чуждите логове не се пипат" \
  || bad "чуждите логове не се пипат" "netscan е изтрил лог на healthcheck"
[ -s "$T/mon/logs/netscan-$(date +%F).log" ] && ok "днешният лог се пише нормално" \
  || bad "днешният лог се пише нормално" "празен или липсващ"

summary
