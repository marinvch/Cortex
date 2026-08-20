#!/bin/bash
# LAN cutover 2026-07-29: move 192.168.1.10 from wlan0 to eth0, disable the
# BCM43455 entirely (it is the documented SDIO freeze vector), self-heal on failure.
#
# Runs detached, because it severs the SSH session it was launched from.
# Safety net: if eth0 cannot reach the gateway AND own .10 afterwards, WiFi comes back.

set -u
LOG=/home/casaos/lan-cutover.log
ETH="Wired connection 1"
WIFI="preconfigured"
GW=192.168.1.1
VIP=192.168.1.10

log() { echo "$(date -Is) $*" >>"$LOG"; }

log "===== cutover start ====="
log "before: $(ip -br addr show eth0 | tr -s ' ') | $(ip -br addr show wlan0 | tr -s ' ')"

revert() {
    log "!! FAILED: $1 -- reverting"
    nmcli con mod "$ETH" -ipv4.addresses "$VIP/24" >>"$LOG" 2>&1
    rm -f /etc/modprobe.d/99-brcmfmac-disable.conf
    modprobe brcmfmac >>"$LOG" 2>&1
    nmcli con mod "$WIFI" connection.autoconnect yes >>"$LOG" 2>&1
    nmcli radio wifi on >>"$LOG" 2>&1
    sleep 20
    nmcli con up "$WIFI" >>"$LOG" 2>&1
    nmcli con up "$ETH" >>"$LOG" 2>&1
    log "revert done: $(ip -br addr show wlan0 | tr -s ' ')"
    exit 1
}

# 1. release .10 from wlan0 by taking the wireless down
nmcli con mod "$WIFI" connection.autoconnect no >>"$LOG" 2>&1
nmcli dev disconnect wlan0 >>"$LOG" 2>&1
nmcli radio wifi off >>"$LOG" 2>&1
sleep 2

# 2. pin .10 onto eth0 alongside its DHCP lease
nmcli con mod "$ETH" +ipv4.addresses "$VIP/24" >>"$LOG" 2>&1 || revert "nmcli con mod"
nmcli con up "$ETH" >>"$LOG" 2>&1 || revert "nmcli con up eth0"
sleep 5

# 3. tell the switch and every ARP cache on the segment that .10 moved
for i in 1 2 3; do
    arping -c 2 -U -I eth0 "$VIP" >>"$LOG" 2>&1 || true
    sleep 1
done

# 4. verify the cable path really works before burning the bridge
ip -4 addr show eth0 | grep -q "$VIP" || revert ".10 not on eth0"
ping -c 3 -W 3 -I eth0 "$GW" >/dev/null 2>&1 || revert "eth0 cannot reach gateway"
log "verified: .10 on eth0 and gateway reachable"

# 5. now unload and blacklist the WiFi chip - this is the freeze vector
cat >/etc/modprobe.d/99-brcmfmac-disable.conf <<'EOF'
# Disabled 2026-07-29: the BCM43455 dies on the SDIO bus and hangs the machine.
# The Pi is on gigabit ethernet now; the radio has no job. See ~/lan-cutover.log
blacklist brcmfmac
blacklist brcmfmac_wcc
blacklist brcmutil
EOF
modprobe -r brcmfmac >>"$LOG" 2>&1 || log "note: brcmfmac unload deferred to next boot"

# 6. final confirmation
sleep 3
if ping -c 3 -W 3 "$GW" >/dev/null 2>&1; then
    log "after: $(ip -br addr show eth0 | tr -s ' ')"
    log "wlan0: $(ip -br addr show wlan0 2>/dev/null | tr -s ' ' || echo 'gone (module unloaded)')"
    log "===== cutover OK ====="
else
    revert "gateway unreachable after wifi shutdown"
fi
