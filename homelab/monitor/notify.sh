#!/bin/bash
# notify.sh — публикува известие по MQTT към Home Assistant.
# Ползва същия канал и креденшъли като qbit-watchdog.sh.
#
# Употреба: notify.sh <STATUS> <съобщение> [етикет на викащия]
# Известява САМО при ISSUE_FOUND / ISSUE_FIXED. При OK мълчи.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$BASE/config.env"

# Код и конфигурация живеят в BASE; състоянието и логовете — в RUNTIME. По
# подразбиране са едно място (поведението отпреди 2026-09-23). Когато кодът се
# вика от репото, cron подава HOMELAB_RUNTIME=~/claude-monitor, иначе скриптът
# тихо губи отпечатъците и debounce броячите си — виж tools/test/runtime-split.test.sh.
RUNTIME="${HOMELAB_RUNTIME:-$BASE}"
LOGDIR="$RUNTIME/logs"
mkdir -p "$LOGDIR"
LOG="$LOGDIR/notify-$(date +%F).log"
log(){ echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }
# Само на първото пускане за деня — notify.sh се вика ~96 пъти/ден, обхождане
# на logs/ на всяко от тях е излишен I/O на машина, чийто основен проблем
# вече е I/O wait от RAID-а.
[ -f "$LOG" ] || find "$LOGDIR" -name 'notify-*.log' -mtime +"${LOG_RETENTION_DAYS:-14}" -delete 2>/dev/null

STATUS="${1:-}"
MESSAGE="${2:-}"
# Трети аргумент = кой вика. Незадължителен НАРОЧНО: healthcheck.sh и
# dream-cron.sh работят на живата машина и продължават непроменени.
CALLER="${3:-}"

[ -z "$STATUS" ] && { echo "употреба: notify.sh <STATUS> <съобщение> [етикет на викащия]" >&2; log "ПРОВАЛ: извикан без STATUS аргумент"; exit 2; }

# Тишина при рутинна проверка — това е целта на цялото упражнение.
case "$STATUS" in
  ISSUE_FOUND|ISSUE_FIXED) ;;
  *) log "STATUS=$STATUS — не е аларма, без известие"; exit 0 ;;
esac

if [ ! -r "$MQTT_CREDS" ]; then
  echo "notify: $MQTT_CREDS не е четим от $(whoami) — известието НЕ е изпратено" >&2
  log "ПРОВАЛ: $MQTT_CREDS не е четим от $(whoami) — [$STATUS] $MESSAGE НЕ е доставено"
  exit 1
fi
# shellcheck disable=SC1090
. "$MQTT_CREDS"

if [ -z "${MQTT_USER:-}" ] || [ -z "${MQTT_PW:-}" ]; then
  echo "notify: MQTT креденшълите са празни — известието НЕ е изпратено" >&2
  log "ПРОВАЛ: MQTT креденшълите са празни — [$STATUS] $MESSAGE НЕ е доставено"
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
# 2026-09-12: дедупът е насочен срещу фиксирания текст на Tier1 (cooldown
# клона в healthcheck.sh маха живите RSS стойности точно затова), не срещу
# свободния изход на Tier2 — той варира достатъчно, че на практика никога не
# съвпада между две различни Claude сесии. Виж monitoring.md.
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
  FP_FILE="${NOTIFY_STATE_DIR:-$RUNTIME/state}/notify-last-$CALLER_SAFE.fp"
else
  FP_FILE="${NOTIFY_STATE_DIR:-$RUNTIME/state}/notify-last.fp"
fi
REPEAT_H="${NOTIFY_REPEAT_HOURS:-0}"

mkdir -p "$(dirname "$FP_FILE")" 2>/dev/null
if [ -r "$FP_FILE" ]; then
  read -r PREV_HASH PREV_EPOCH < "$FP_FILE" 2>/dev/null || { PREV_HASH=""; PREV_EPOCH=0; }
  if [ "$PREV_HASH" = "$FP_HASH" ]; then
    AGE_H=$(( ( $(date +%s) - ${PREV_EPOCH:-0} ) / 3600 ))
    if [ "$REPEAT_H" -le 0 ] || [ "$AGE_H" -lt "$REPEAT_H" ]; then
      # Същата находка, вече известена — тишина. Не е грешка.
      log "заглушено по дедуп — идентичен текст от преди ${AGE_H}ч (REPEAT_H=$REPEAT_H)"
      exit 0
    fi
  fi
fi
# 2026-09-12: НЕ пишем отпечатъка тук. Преди тази поправка редът стоеше
# точно на това място — ПРЕДИ опита за доставка — тоест находката се
# маркираше като "известена", преди изобщо да сме публикували каквото и да
# е. При провален mosquitto_pub това заглушаваше находката ЗАВИНАГИ (при
# NOTIFY_REPEAT_HOURS=0 и непроменен текст, какъвто е случаят при всяка
# хронична находка) — точно семейството дефекти, което ext4/apt и cooldown
# ексцесите вече показаха два пъти. Отпечатъкът се пише само след потвърдена
# доставка до човека, долу.
# --------------------------------------------------------------------------

FAIL_MAIN=0; FAIL_LAST=0

docker exec "$MQTT_CONTAINER" mosquitto_pub \
  -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
  -t "$MQTT_TOPIC" -m "$PAYLOAD" 2>/dev/null || FAIL_MAIN=1

# retained топик за HA карта — единственият, който HA реално чете
# (packages/foundation.yaml:40, sensor.self_heal_posleden_signal, проверено
# 2026-09-12). $MQTT_TOPIC по-горе няма абонат в конфигурацията — провалът
# му не бива да маркира цялото известяване като неуспешно.
docker exec "$MQTT_CONTAINER" mosquitto_pub \
  -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
  -r -t "$MQTT_TOPIC_LAST" -m "$PAYLOAD" 2>/dev/null || FAIL_LAST=1

if [ "$FAIL_LAST" -eq 1 ]; then
  # Единственият път до телефона се е провалил — не пишем отпечатъка, за да
  # опита пак следващото пускане.
  echo "notify: mosquitto_pub към $MQTT_TOPIC_LAST (retained, единственият път до телефона) се провали" >&2
  log "ПРОВАЛ: $MQTT_TOPIC_LAST (retained) — [$STATUS] $MESSAGE НЕ стигна до телефона"
  exit 1
elif [ "$FAIL_MAIN" -eq 1 ]; then
  # Доставката ДО ЧОВЕКА е минала (retained мина); само нечетеният топик се
  # е провалил. Пишем отпечатъка, иначе ще преизвестяваме на всеки 15 мин
  # заради топик, който никой не чете.
  echo "notify: mosquitto_pub към $MQTT_TOPIC (няма известен абонат) се провали" >&2
  log "частичен провал: $MQTT_TOPIC се провали, но $MQTT_TOPIC_LAST (retained) мина — [$STATUS] $MESSAGE достигна телефона"
  printf '%s %s\n' "$FP_HASH" "$(date +%s)" > "$FP_FILE"
  exit 0
else
  log "доставено: [$STATUS] $MESSAGE"
  printf '%s %s\n' "$FP_HASH" "$(date +%s)" > "$FP_FILE"
  exit 0
fi
