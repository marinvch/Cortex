#!/bin/bash
# Публикува състоянието на Pi-то по MQTT (за Home Assistant).
PW=$(cat /home/casaos/.cortex/ha-creds)
pub(){ docker exec mosquitto mosquitto_pub -h 127.0.0.1 -u hass -P "$PW" -r -t "home/pi/$1" -m "$2" 2>/dev/null; }

# --- системни метрики ---
ROOT=$(df / | tail -1 | awk '{print $5}' | tr -d '%')
RAID=$(df /mnt/RAID_Storage | tail -1 | awk '{print $5}' | tr -d '%')
TEMP=$(awk '{printf "%.1f", $1/1000}' /sys/class/thermal/thermal_zone0/temp)
RAM=$(free | awk '/Mem:/{printf "%.0f", $3/$2*100}')
UP=$(uptime -p | sed 's/up //')
pub disk_root_pct "$ROOT"
pub disk_raid_pct "$RAID"
pub cpu_temp "$TEMP"
pub ram_pct "$RAM"
pub uptime "$UP"

# --- RAID здраве: 1 = проблем, 0 = ОК ---
if grep -A1 md0 /proc/mdstat 2>/dev/null | grep -qE '\[[U]+\]' && ! grep -A1 md0 /proc/mdstat | grep -q '_'; then
  pub raid_problem "0"
else
  pub raid_problem "1"
fi

# --- статус на услуги: 1 = живо, 0 = падна ---
chk(){ local port=$1 path=$2 topic=$3; local c
  c=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "http://127.0.0.1:${port}${path}" 2>/dev/null)
  case "$c" in 200|204|301|302|401|403) pub "$topic" "1";; *) pub "$topic" "0";; esac; }
chk 2283 /api/server/ping svc_immich
chk 8095 /status.php      svc_nextcloud
chk 8090 /                svc_adguard
chk 8093 /alive           svc_vaultwarden
chk 3001 /                svc_kuma
