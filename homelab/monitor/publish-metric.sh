#!/bin/bash
# publish-metric.sh — публикува ЕДНА стойност като retained MQTT топик.
#
# Употреба: publish-metric.sh <топик> <стойност>
#
# Отделен е от notify.sh нарочно. notify.sh е КАНАЛ ЗА ИЗВЕСТИЯ: има
# дедупликация, мълчи при STATUS=OK и всяко негово съобщение стига до
# телефона. Този скрипт е ТЕЛЕМЕТРИЯ: пише число, което никого не буди.
# Смесването на двете беше причината числото на mismatch_cnt да съществува
# само вътре в текста на една аларма.
#
# Тих е по замисъл. Провали ли се (спрян mosquitto, липсващи креденшъли),
# връща различен от нула код и НЕ пише в stderr при рутинна работа, за да
# не пълни лога на cron-а. Извиква се с `|| true`.
set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$BASE/config.env"

TOPIC="${1:-}"
VALUE="${2:-}"

[ -z "$TOPIC" ] && exit 2
[ -z "$VALUE" ] && exit 2

[ -r "$MQTT_CREDS" ] || exit 1
# shellcheck disable=SC1090
. "$MQTT_CREDS"
[ -n "${MQTT_USER:-}" ] && [ -n "${MQTT_PW:-}" ] || exit 1

docker exec "$MQTT_CONTAINER" mosquitto_pub \
  -h 127.0.0.1 -u "$MQTT_USER" -P "$MQTT_PW" \
  -r -t "$TOPIC" -m "$VALUE" 2>/dev/null || exit 1

exit 0
