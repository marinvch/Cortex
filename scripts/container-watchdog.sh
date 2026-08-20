#!/bin/bash
# container-watchdog.sh
# Restarts containers that have exited or gone unhealthy.
#
# History: the original lived in /DATA/AppData/claude-code/workspace/ and was
# destroyed when that CasaOS appdata directory was removed around 2026-07-21
# 07:50. Root cron kept invoking the missing path every 10 min with output to
# /dev/null, so the container-restart layer was silently absent for four days —
# including through the 2026-07-25 storage incident. Rebuilt 2026-07-25 and
# moved to /home/casaos so a CasaOS app removal can never take it out again.
#
# Layering: raid-watchdog.sh owns the STORAGE layer and hands off to this one.
# If /mnt/RAID_Storage is not writable, this script does nothing — restarting a
# container cannot fix a missing bind mount, and churning them just adds noise
# while the storage heal is running.
#
# Runs from ROOT cron every 10 min.
set -u

LOG=/home/casaos/container-watchdog.log
STATE=/home/casaos/.container-watchdog
LOCK=/tmp/container-watchdog.lock
MNT=/mnt/RAID_Storage
ALERT_TOPIC="homeserver/alerts/containers"
mkdir -p "$STATE"
TODAY=$(date +%Y%m%d)

# Per-container restart cap. A container that will not stay up is a problem to
# report, not to restart forever — endless restarts hide the real fault and
# hammer the SD card with log writes.
MAX_ACTS_PER_DAY=4

# Containers that are expected to exit on their own — never "healed".
SKIP_CTRS="certbot backup"

# Containers whose healthcheck is unreliable ON THIS HARDWARE. immich_machine_learning
# reports "unhealthy" because `python3 healthcheck.py` exceeds its 30s timeout while
# the container is loading models on a passively-cooled Pi 4 CPU — checked 2026-07-25:
# FailingStreak=44 but RestartCount=0, ExitCode=0, and the logs show it working fine.
# Restarting it on that signal would kill in-flight ML work and force a full model
# reload, which is the single biggest heat source on this box. Only a real exit heals
# these; the health flag is ignored.
NO_HEALTH_CTRS="immich_machine_learning"

MQTT_CREDS=/home/casaos/.cortex/mqtt-creds.env
[ -f "$MQTT_CREDS" ] && . "$MQTT_CREDS"

ts(){ date "+%Y-%m-%d %H:%M:%S"; }
log(){ echo "$(ts) $*" >> "$LOG"; }

alert(){
  timeout 20 docker exec mosquitto mosquitto_pub -h 127.0.0.1 \
    -u "${MQTT_USER:-}" -P "${MQTT_PW:-}" -t "$ALERT_TOPIC" -m "$1" 2>/dev/null \
    || log "(mqtt alert failed): $1"
}

acts(){ cat "$STATE/acts-$1-$TODAY" 2>/dev/null || echo 0; }
bump_act(){ echo $(( $(acts "$1") + 1 )) > "$STATE/acts-$1-$TODAY"; }

# --- one run at a time -------------------------------------------------------
exec 9>"$LOCK" || exit 0
flock -n 9 || { log "another run holds the lock — skipping"; exit 0; }

# --- storage gate ------------------------------------------------------------
# Bounded probes: on a wedged ext4 these calls block in uninterruptible D state.
if ! timeout 10 mountpoint -q "$MNT"; then
  log "SKIP: $MNT not mounted — storage layer is broken, leaving it to raid-watchdog"
  exit 0
fi
if ! timeout 15 touch "$MNT/.ctr-wd-test" 2>/dev/null; then
  log "SKIP: $MNT not writable — leaving it to raid-watchdog"
  exit 0
fi
timeout 15 rm -f "$MNT/.ctr-wd-test" 2>/dev/null

# --- docker must be responsive ----------------------------------------------
if ! timeout 30 docker info >/dev/null 2>&1; then
  log "SKIP: docker daemon not responding"
  exit 0
fi

managed=0; healthy=0; acted=0; capped=""

# NB: this docker's ps formatter has no {{.Health}} field — it errors out. The
# health state is only available as the "(healthy)"/"(unhealthy)" suffix on
# {{.Status}}, so it is parsed from there.
while IFS=$'\t' read -r name state status; do
  [ -n "$name" ] || continue
  case " $SKIP_CTRS " in *" $name "*) continue ;; esac
  managed=$((managed+1))

  # decide whether this container needs help
  reason=""
  if [ "$state" = "exited" ] || [ "$state" = "dead" ] || [ "$state" = "created" ]; then
    reason="$state"
  elif [ "${status#*\(unhealthy\)}" != "$status" ]; then
    case " $NO_HEALTH_CTRS " in
      *" $name "*) : ;;                 # health flag not trustworthy here — ignore
      *) reason="unhealthy" ;;
    esac
  fi

  if [ -z "$reason" ]; then
    healthy=$((healthy+1))
    continue
  fi

  n=$(acts "$name")
  if [ "$n" -ge "$MAX_ACTS_PER_DAY" ]; then
    capped="$capped $name"
    continue
  fi

  log "HEAL: start $name ($reason)"
  bump_act "$name"
  acted=$((acted+1))

  if [ "$reason" = "unhealthy" ]; then
    # An unhealthy container is running, so it needs a stop before a start.
    # Home Assistant needs ~36s to close its SQLite DB; a 10s SIGKILL corrupts it.
    if [ "$name" = "homeassistant" ]; then
      timeout 180 docker stop -t 120 "$name" >> "$LOG" 2>&1
    else
      timeout 120 docker stop -t 30 "$name" >> "$LOG" 2>&1
    fi
  fi
  timeout 120 docker start "$name" >> "$LOG" 2>&1 \
    || log "HEAL FAILED: docker start $name returned $?"
done < <(timeout 30 docker ps -a --format '{{.Names}}\t{{.State}}\t{{.Status}}' 2>/dev/null)

if [ -n "$capped" ]; then
  if [ ! -f "$STATE/capped-alerted-$TODAY" ]; then
    touch "$STATE/capped-alerted-$TODAY"
    alert "⛔ Контейнери, които не се задържат горе (над $MAX_ACTS_PER_DAY рестарта днес):$capped — искат ръчна проверка. $(ts)"
  fi
  log "CAP REACHED (>$MAX_ACTS_PER_DAY today), not restarting:$capped"
fi

log "heartbeat: managed=$managed healthy=$healthy acted=$acted"
exit 0
