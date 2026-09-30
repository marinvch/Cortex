#!/bin/bash
# Тестове за monitor/morning-brief.sh. Стъбове за docker/vcgencmd, фикстурни логове и mdstat —
# без живия Docker, без MQTT, без Radarr/Sonarr.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

SCRIPT="$REPO/monitor/morning-brief.sh"

setup(){ # $1 = mdstat ред за масива, $2 = „running“ брой контейнери
  T="$(mktemp -d)"; mkdir -p "$T/bin" "$T/rt/logs" "$T/brain"
  git -C "$T/brain" init -q
  printf 'md0 : active raid1 sda[2] sdb[1]\n      976630464 blocks super 1.2 [2/2] %s\n' "$1" > "$T/mdstat"
  cat > "$T/bin/docker" <<EOF
#!/bin/bash
case "\$*" in
  "ps -q") seq ${2:-24} ;;
  "ps -aq") seq 24 ;;
  ps\ --filter*) : ;;
  exec*) echo "\$@" > "$T/published" ;;
esac
EOF
  printf '#!/bin/bash\necho "temp=51.2'"'"'C"\n' > "$T/bin/vcgencmd"
  chmod +x "$T/bin/"*
  now=$(date '+%Y-%m-%d %H:%M:%S')
  printf '%s ЕСКАЛАЦИЯ към Claude (режим: report)\n2020-01-01 00:00:00 ЕСКАЛАЦИЯ към Claude (режим: report)\n' "$now" \
    > "$T/rt/logs/healthcheck-$(date +%F).log"
  printf '%s РЕАЛНО на диска: 1 нови, 2 обновени\n' "$now" > "$T/rt/logs/dream-$(date +%F).log"
  printf '===== 2026-09-30 03:30:36 BACKUP DONE (local=1 offsite=0) =====\n' > "$T/backup.log"
  printf 'MQTT_USER=u\nMQTT_PW=p\n' > "$T/mqtt.env"
}
run(){ PATH="$T/bin:$PATH" HOMELAB_RUNTIME="$T/rt" CORTEX_BRAIN="$T/brain" BRIEF_MDSTAT="$T/mdstat" \
       BRIEF_BACKUP_LOG="$T/backup.log" BRIEF_SKIP_ARR=1 BRIEF_MQTT_CREDS="$T/mqtt.env" "$@" bash "$SCRIPT"; }
teardown(){ rm -rf "$T"; }

echo "morning-brief"

setup "[UU]" 24
out=$(run env BRIEF_DRY_RUN=1)
has "здрав ден → „Всичко е наред“" "Всичко е наред" "$out"
has "RAID и контейнери" "RAID [UU]" "$out"
has "брои само ескалациите от последните 24 ч" "Нощта: 1 ескалации" "$out"
has "резултатът на dream" "1 нови, 2 обновени" "$out"
has "бекъпът казва, че е само локален" "само локално" "$out"
has "линкът към навигатора" ":10443" "$out"
teardown

setup "[U_]" 22
out=$(run env BRIEF_DRY_RUN=1)
has "деградирал RAID излиза в заглавието" "⚠️ RAID [U_]" "$out"
has "спрени контейнери също" "спрени контейнери: 2" "$out"
teardown

setup "[UU]" 24
run env >/dev/null; eq "изпращане → изход 0" 0 "$?"
has "публикува в homeserver/brief" "-t homeserver/brief" "$(cat "$T/published" 2>/dev/null)"
teardown

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
