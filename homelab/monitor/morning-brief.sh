#!/bin/bash
# morning-brief.sh — едно сутрешно известие: как е машината, какво стана през нощта, какво
# научи Cortex, какво се свали. Обобщение, не аларма.
#
# Защо съществува (30.09.2026): алармите казват само когато нещо е счупено, а човекът
# искаше да вижда и спокойните дни — иначе единственият признак на живот е тишината.
# Отделен MQTT топик (homeserver/brief) и отделна HA автоматизация към ЕДИН телефон:
# каналът на алармите (homeserver/alerts/last) отива на notify.family със заглавие
# „авто-поправка“ — грешното място за нещо, което не е проблем.
#
# Само чете. BRIEF_DRY_RUN=1 печата съобщението, без да го праща.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$BASE/config.env"
RUNTIME="${HOMELAB_RUNTIME:-$BASE}"
LOGDIR="$RUNTIME/logs"
BRAIN="${CORTEX_BRAIN:-/home/casaos/ai-os/team/cortex}"
BACKUP_LOG="${BRIEF_BACKUP_LOG:-/mnt/RAID_Storage/appdata/backup/backup.log}"
SECRETS="${BRIEF_SECRETS:-/home/casaos/.homelab-secrets.env}"
TOPIC="${BRIEF_TOPIC:-homeserver/brief}"
LINK="${BRIEF_LINK:-https://home-server.tail8a4de.ts.net:10443}"
MDSTAT="${BRIEF_MDSTAT:-/proc/mdstat}"
SINCE_EPOCH=$(( $(date +%s) - 86400 ))
WARN=()

# ── машината ──────────────────────────────────────────────────────────────
up=$(uptime -p 2>/dev/null | sed 's/^up //; s/ days\?/д/; s/ hours\?/ч/; s/ minutes\?/м/g')
temp=$(vcgencmd measure_temp 2>/dev/null | grep -oE '[0-9]+' | head -1)
raid=$(grep -A1 '^md0' "$MDSTAT" 2>/dev/null | grep -oE '\[[U_]+\]' | tail -1)
[ "$raid" = "[UU]" ] || WARN+=("RAID ${raid:-няма данни}")
raid_pct=$(df --output=pcent /mnt/RAID_Storage 2>/dev/null | tail -1 | tr -dc '0-9')
sd_pct=$(df --output=pcent / 2>/dev/null | tail -1 | tr -dc '0-9')
run=$(docker ps -q 2>/dev/null | wc -l); all=$(docker ps -aq 2>/dev/null | wc -l)
unh=$(docker ps --filter health=unhealthy --format '{{.Names}}' 2>/dev/null | tr '\n' ' ')
[ "$run" = "$all" ] || WARN+=("спрени контейнери: $((all-run))")
[ -n "$unh" ] && WARN+=("unhealthy: $unh")

# ── нощта: колко пъти watchdog-ът е стигнал до Claude ─────────────────────
esc=0
for f in "$LOGDIR/healthcheck-$(date -d yesterday +%F).log" "$LOGDIR/healthcheck-$(date +%F).log"; do
  [ -r "$f" ] || continue
  while IFS= read -r ts; do
    [ "$(date -d "$ts" +%s 2>/dev/null || echo 0)" -ge "$SINCE_EPOCH" ] && esc=$((esc+1))
  done < <(grep 'ЕСКАЛАЦИЯ към Claude' "$f" | cut -c1-19)
done

# ── Cortex ─────────────────────────────────────────────────────────────────
dream=$(grep -hE 'РЕАЛНО на диска|нула ескалации|мълчалив провал' "$LOGDIR/dream-$(date +%F).log" 2>/dev/null \
        | tail -1 | cut -c21- | sed 's/РЕАЛНО на диска: //; s/ — нищо за консолидиране.*//')
commits=$(git -C "$BRAIN" log --since='24 hours ago' --oneline 2>/dev/null | wc -l)

# ── свалено за последните 24 ч (Radarr/Sonarr) ────────────────────────────
got=""
if [ -z "${BRIEF_SKIP_ARR:-}" ] && [ -r "$SECRETS" ]; then
  # shellcheck disable=SC1090
  . "$SECRETS"
  since=$(date -u -d @"$SINCE_EPOCH" +%Y-%m-%dT%H:%M:%SZ)
  mv_n=$(curl -s --max-time 10 -H "X-Api-Key: ${RADARR_API_KEY:-}" \
         "http://127.0.0.1:7878/api/v3/history/since?date=$since&eventType=downloadFolderImported" \
         | python3 -c 'import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print("?")' 2>/dev/null)
  ep_n=$(curl -s --max-time 10 -H "X-Api-Key: ${SONARR_API_KEY:-}" \
         "http://127.0.0.1:8989/api/v3/history/since?date=$since&eventType=downloadFolderImported" \
         | python3 -c 'import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print("?")' 2>/dev/null)
  got="${mv_n:-?} филма, ${ep_n:-?} епизода"
fi

# ── бекъп ──────────────────────────────────────────────────────────────────
bk=$(grep -h 'BACKUP DONE' "$BACKUP_LOG" 2>/dev/null | tail -1 | grep -oE '[0-9]{2}:[0-9]{2}:[0-9]{2} BACKUP DONE \(local=[01] offsite=[01]\)')
case "$bk" in
  *local=1\ offsite=1*) bkt="OK (локално + облак)" ;;
  *local=1*)            bkt="OK, само локално — няма копие извън Pi-то" ;;
  *local=0*)            bkt="ПРОВАЛ"; WARN+=("бекъпът не мина") ;;
  *)                    bkt="няма данни" ;;
esac

# ── съобщението ────────────────────────────────────────────────────────────
if [ ${#WARN[@]} -eq 0 ]; then head="Всичко е наред"; else head="⚠️ $(IFS='; '; echo "${WARN[*]}")"; fi
MSG="$head
🖥 ${up:-?} · ${temp:-?}°C · RAID ${raid:-?} ${raid_pct:-?}% · SD ${sd_pct:-?}% · ${run}/${all} контейнера
🔔 Нощта: $esc ескалации към Claude
🧠 Cortex: ${dream:-без dream лог днес}; $commits промени в бележките
🎬 Свалено: ${got:-няма данни}
💾 Бекъп: $bkt
🔗 $LINK"

if [ -n "${BRIEF_DRY_RUN:-}" ]; then echo "$MSG"; exit 0; fi

CREDS="${BRIEF_MQTT_CREDS:-$MQTT_CREDS}"   # config.env задава MQTT_CREDS безусловно — тестовете подменят този
if [ ! -r "$CREDS" ]; then echo "brief: $CREDS не е четим" >&2; exit 1; fi
# shellcheck disable=SC1090
. "$CREDS"
docker exec "$MQTT_CONTAINER" mosquitto_pub -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
  -t "$TOPIC" -m "$MSG" 2>/dev/null || { echo "brief: mosquitto_pub се провали" >&2; exit 1; }
exit 0
