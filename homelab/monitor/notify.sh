#!/bin/bash
# notify.sh — публикува известие по MQTT към Home Assistant.
# Ползва същия канал и креденшъли като qbit-watchdog.sh.
#
# Употреба: notify.sh <STATUS> <съобщение> [етикет на викащия]
# Известява САМО при ISSUE_FOUND / ISSUE_FIXED. При OK мълчи.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$BASE/config.env"

STATUS="${1:-}"
MESSAGE="${2:-}"
# Трети аргумент = кой вика. Незадължителен НАРОЧНО: healthcheck.sh и
# dream-cron.sh работят на живата машина и продължават непроменени.
CALLER="${3:-}"

[ -z "$STATUS" ] && { echo "употреба: notify.sh <STATUS> <съобщение>" >&2; exit 2; }

# Тишина при рутинна проверка — това е целта на цялото упражнение.
case "$STATUS" in
  ISSUE_FOUND|ISSUE_FIXED) ;;
  *) exit 0 ;;
esac

if [ ! -r "$MQTT_CREDS" ]; then
  echo "notify: $MQTT_CREDS не е четим от $(whoami) — известието НЕ е изпратено" >&2
  exit 1
fi
# shellcheck disable=SC1090
. "$MQTT_CREDS"

if [ -z "${MQTT_USER:-}" ] || [ -z "${MQTT_PW:-}" ]; then
  echo "notify: MQTT креденшълите са празни — известието НЕ е изпратено" >&2
  exit 1
fi

TS="$(date '+%Y-%m-%d %H:%M:%S')"
PAYLOAD="[$STATUS] $TS — $MESSAGE"

# --- Заглушаване на повторения (2026-08-10) -------------------------------
# Проблемът: healthcheck.sh се пуска на 15 мин и препубликува ЕДНА И СЪЩА
# находка при всяко пускане. Понеже PAYLOAD носи час, състоянието на
# sensor.self_heal_posleden_signal винаги се сменя → автоматизацията винаги
# пали → ~96 еднакви известия на ден. (Реално измерено: 85-96/ден от 2 авг.)
#
# Затова сравняваме СЪДЪРЖАНИЕТО без часа. Смени ли се текстът — напр.
# mismatch_cnt=1920 стане 2432 — известието минава веднага, точно както
# досега. Не се ли е сменил, мълчим и не пипаме retained топика, за да не
# предизвикаме смяна на състоянието в HA.
#
# NOTIFY_REPEAT_HOURS в config.env: >0 = напомняй пак след толкова часа дори
# при непроменен текст. 0 (по подразбиране) = само при промяна.
#
# Отпечатъкът е ПО ВИКАЩ (2026-08-22). Дотогава healthcheck.sh, netscan.sh и
# dream-cron.sh делеха един-единствен notify-last.fp, защото BASE е ~/claude-monitor
# и за трите: всяко известие от netscan обръщаше отпечатъка и хронична находка на
# healthcheck, която вече е мълчала, се препубликуваше. Тоест точно проблемът,
# заради който файлът съществува, се връщаше през задната врата.
# Без трети аргумент името остава старото — съвместимост с живите скриптове.
FINGERPRINT="$STATUS|$MESSAGE"
FP_HASH="$(printf '%s' "$FINGERPRINT" | md5sum | cut -d' ' -f1)"
# Етикетът се почиства до [A-Za-z0-9._-]: идва от аргумент и не бива да може да
# изведе пътя извън state/.
CALLER_SAFE="$(printf '%s' "$CALLER" | tr -c 'A-Za-z0-9._-' '_')"
if [ -n "$CALLER_SAFE" ]; then
  FP_FILE="${NOTIFY_STATE_DIR:-$BASE/state}/notify-last-$CALLER_SAFE.fp"
else
  FP_FILE="${NOTIFY_STATE_DIR:-$BASE/state}/notify-last.fp"
fi
REPEAT_H="${NOTIFY_REPEAT_HOURS:-0}"

mkdir -p "$(dirname "$FP_FILE")" 2>/dev/null
if [ -r "$FP_FILE" ]; then
  read -r PREV_HASH PREV_EPOCH < "$FP_FILE" 2>/dev/null || { PREV_HASH=""; PREV_EPOCH=0; }
  if [ "$PREV_HASH" = "$FP_HASH" ]; then
    AGE_H=$(( ( $(date +%s) - ${PREV_EPOCH:-0} ) / 3600 ))
    if [ "$REPEAT_H" -le 0 ] || [ "$AGE_H" -lt "$REPEAT_H" ]; then
      # Същата находка, вече известена — тишина. Не е грешка.
      exit 0
    fi
  fi
fi
printf '%s %s\n' "$FP_HASH" "$(date +%s)" > "$FP_FILE"
# --------------------------------------------------------------------------

docker exec "$MQTT_CONTAINER" mosquitto_pub \
  -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
  -t "$MQTT_TOPIC" -m "$PAYLOAD" 2>/dev/null || {
    echo "notify: mosquitto_pub се провали" >&2; exit 1; }

# retained топик за HA карта — винаги показва последното събитие
docker exec "$MQTT_CONTAINER" mosquitto_pub \
  -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
  -r -t "$MQTT_TOPIC_LAST" -m "$PAYLOAD" 2>/dev/null

exit 0
