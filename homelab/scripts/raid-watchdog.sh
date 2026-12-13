#!/bin/bash
# raid-watchdog.sh
# Self-heals the RAID_Storage array + mount that 15 containers depend on.
# Root cause it defends against: the two USB-SATA disks (ASMedia 174c:55aa)
# intermittently drop off the bus and re-enumerate (sda/sdb -> sdc/sdd). md0
# then keeps running on the stale/ghost device nodes, the ext4 mount throws EIO
# and dies, and every container bind-mounted under /mnt/RAID_Storage breaks.
# (Full incident: 2026-07-09 22:25 -> adguard/vaultwarden crashed, stack broke.)
#
# container-watchdog.sh can't fix this: restarting a container can't recreate a
# missing mount. This watchdog heals the STORAGE layer, then hands off.
#
# Runs from ROOT cron every 5 min (needs host mdadm + docker + mount).
#
# Safety rails:
#  - HEALTHY fast-path: array [UU] + mount present + write test -> exit in ms.
#  - The disruptive full heal (stop 15 containers, reassemble, fsck, remount)
#    only fires after 2 consecutive CATASTROPHIC checks (~10 min), so a transient
#    blip never triggers a mass restart.
#  - A degraded-but-mounted array (one disk dropped, survivor still serving) is
#    healed NON-disruptively by re-adding the member — no downtime, no restarts.
#  - Per-day cap of 3 full heals; past that it escalates instead of looping.
#  - flock so a long heal never overlaps the next cron tick.
set -u
# Root cron runs with PATH=/usr/bin:/bin, where mdadm, fsck.ext4 and blkid do not exist
# (they live in /usr/sbin). Until 2026-09-23 every heal logged "fsck rc=127" and
# "reassembling from: <none found>" and still reported success. Set it explicitly.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

MNT=/mnt/RAID_Storage
MD=/dev/md0
UUID=1f5f9da3:3fca391a:843463d0:c5f76f5f
MOUNT_UNIT=mnt-RAID_Storage.mount
# start order: messaging + DBs first, then apps that depend on them
RAID_CTRS="mosquitto nextcloud-db nextcloud immich_server homeassistant vaultwarden adguardhome prowlarr qbittorrent radarr sonarr bazarr jellyfin jellyseerr uptime-kuma"

LOG=/home/casaos/raid-watchdog.log
STATE=/home/casaos/.raid-watchdog
LOCK=/tmp/raid-watchdog.lock
mkdir -p "$STATE"
TODAY=$(date +%Y%m%d)
MAX_PER_DAY=3
ALERT_TOPIC="homeserver/alerts/raid"

MQTT_CREDS=/home/casaos/.cortex/mqtt-creds.env
[ -f "$MQTT_CREDS" ] && . "$MQTT_CREDS"

ts(){ date "+%Y-%m-%d %H:%M:%S"; }
log(){ echo "$(ts) $*" >> "$LOG"; }

alert(){ # $1=message
  docker exec mosquitto mosquitto_pub -h 127.0.0.1 \
    -u "${MQTT_USER:-}" -P "${MQTT_PW:-}" -t "$ALERT_TOPIC" -m "$1" 2>/dev/null
  docker exec mosquitto mosquitto_pub -h 127.0.0.1 \
    -u "${MQTT_USER:-}" -P "${MQTT_PW:-}" -r -t "homeserver/alerts/last" -m "$1" 2>/dev/null \
    || log "(mqtt alert failed): $1"
}

heal_count(){ cat "$STATE/heals-$TODAY" 2>/dev/null || echo 0; }
bump_heal(){ echo $(( $(heal_count) + 1 )) > "$STATE/heals-$TODAY"; }

# --- bounded execution -------------------------------------------------------
# Nothing in the heal path may block forever. When both USB-SATA bridges drop at
# once, the ext4 on md0 wedges and processes touching it sit in uninterruptible
# D state; `docker stop` and `mdadm --stop` then never return. On 2026-07-25 that
# held the flock for 36 min, left the stack down, and the box was hard-reset by
# the systemd hardware watchdog. Every blocking call below is capped.
TIMED_OUT=0
run(){ # run <seconds> <label> <cmd...>
  local secs="$1" label="$2"; shift 2
  timeout --kill-after=15s "$secs" "$@" >> "$LOG" 2>&1
  local rc=$?
  if [ $rc -eq 124 ] || [ $rc -eq 137 ]; then
    TIMED_OUT=1
    log "TIMEOUT after ${secs}s: $label"
  fi
  return $rc
}

# --- state probes ---
array_present(){ grep -q "^md0 " /proc/mdstat; }
array_degraded(){ grep -A1 "^md0 " /proc/mdstat | grep -qE '\[[U_]*_[U_]*\]'; }
# both probes touch the possibly-wedged filesystem, so both are capped too
mount_ok(){ timeout 10 mountpoint -q "$MNT"; }
write_ok(){ timeout 15 touch "$MNT/.raid-wd-test" 2>/dev/null \
            && timeout 15 rm -f "$MNT/.raid-wd-test" 2>/dev/null; }

# devices that currently carry this array's superblock (rename-proof discovery)
array_members(){
  local d
  for d in /dev/sd?; do
    [ -b "$d" ] || continue
    timeout 15 mdadm --examine "$d" 2>/dev/null | grep -q "$UUID" && echo "$d"
  done
}

# --- take the lock; if a heal is already running, skip this tick ---
exec 9>"$LOCK" || exit 0
if ! flock -n 9; then
  # A heal in progress is normal for a few minutes. A heal still holding the lock
  # after 20 min means it is stuck — say so instead of skipping silently for an
  # hour, which is what masked the 2026-07-25 incident until the box was reset.
  # NB: the lock file's own mtime is useless here — `exec 9>"$LOCK"` above
  # truncates it and resets mtime on every tick. The heal writes its own marker.
  started=$(cat "$STATE/heal-started" 2>/dev/null || echo 0)
  if [ "$started" -gt 0 ]; then held=$(( $(date +%s) - started )); else held=0; fi
  log "another run holds the lock — skipping (heal running ${held}s)"
  if [ "$held" -gt 1200 ] && [ ! -f "$STATE/stuck-alerted" ]; then
    touch "$STATE/stuck-alerted"
    alert "⛔ RAID_Storage heal has been running ${held}s and is not finishing — storage layer is wedged. Needs you. $(ts)"
  fi
  exit 0
fi
rm -f "$STATE/stuck-alerted"
# we own the lock: any exit from here on must clear the heal marker
trap 'rm -f "$STATE/heal-started"' EXIT

# ---------- HEALTHY fast-path ----------
if array_present && ! array_degraded && mount_ok && write_ok; then
  rm -f "$STATE/cat-streak"
  log "heartbeat: OK (array [UU], mount rw)"
  exit 0
fi

# ---------- DEGRADED but still mounted: non-disruptive re-add ----------
if array_present && mount_ok && write_ok && array_degraded; then
  rm -f "$STATE/cat-streak"
  # rate-limit these alerts/attempts to once per hour
  now=$(date +%s); last=$(cat "$STATE/degraded-last" 2>/dev/null || echo 0)
  if [ $(( now - last )) -lt 3600 ]; then exit 0; fi
  echo "$now" > "$STATE/degraded-last"
  log "DEGRADED: array running on one disk, mount still OK — attempting online re-add"
  added=""
  for d in $(array_members); do
    # skip devices already active in the array
    if ! grep -A1 "^md0 " /proc/mdstat | grep -q "$(basename "$d")"; then
      if mdadm --add "$MD" "$d" >> "$LOG" 2>&1 || mdadm --re-add "$MD" "$d" >> "$LOG" 2>&1; then
        added="$added $d"
      fi
    fi
  done
  if [ -n "$added" ]; then
    alert "⚠️ RAID was degraded (a disk dropped) — re-added$added, resyncing. No downtime. $(ts)"
  else
    alert "⚠️ RAID is DEGRADED and no spare member found to re-add — check the USB disks. $(ts)"
  fi
  exit 0
fi

# ---------- CATASTROPHIC: mount gone or unwritable ----------
# require 2 consecutive bad checks before the disruptive full heal
streak=$(cat "$STATE/cat-streak" 2>/dev/null || echo 0); streak=$((streak+1))
echo "$streak" > "$STATE/cat-streak"
log "CATASTROPHIC signal (mount/array broken) streak=$streak"
if [ "$streak" -lt 2 ]; then
  exit 0
fi

n=$(heal_count)
if [ "$n" -ge "$MAX_PER_DAY" ]; then
  if [ ! -f "$STATE/escalated-$TODAY" ]; then
    touch "$STATE/escalated-$TODAY"
    log "CAP REACHED: $n full heals today — escalating, not looping"
    alert "⛔ RAID_Storage has failed $n× today and auto-heal keeps needing to run. Disks are unstable — needs you (check USB/power)."
  fi
  exit 0
fi

date +%s > "$STATE/heal-started"
log "===== FULL HEAL start (attempt $((n+1))/$MAX_PER_DAY today) ====="
alert "🔧 RAID_Storage mount is down — auto-recovering (brief home outage). $(ts)"

# 1. release the block device.
#    Home Assistant needs ~36s to close its SQLite DB cleanly — a 10s default
#    SIGKILL corrupts it, so it gets its own generous stop before the rest.
run 180 "docker stop homeassistant" docker stop -t 120 homeassistant
OTHER_CTRS=$(echo "$RAID_CTRS" | tr ' ' '\n' | grep -v '^homeassistant$' | tr '\n' ' ')
run 240 "docker stop remaining containers" docker stop -t 30 $OTHER_CTRS

# 1b. drop the mount before touching the array, or `mdadm --stop` blocks on EBUSY.
#     A wedged ext4 will not unmount normally; lazy detach is the escape hatch.
run 60 "stop $MOUNT_UNIT" systemctl stop "$MOUNT_UNIT"
if mount_ok; then
  log "mount still present after unit stop — forcing lazy umount"
  run 30 "lazy umount $MNT" umount -l "$MNT"
fi

# 2. tear down whatever ghost array is running
run 60 "mdadm --stop $MD" mdadm --stop "$MD"

# 3. reassemble from the devices that actually hold the superblock right now
members=$(array_members)
log "reassembling from: ${members:-<none found>}"
if [ -n "$members" ]; then
  run 120 "mdadm --assemble" mdadm --assemble --run "$MD" $members
else
  run 120 "mdadm --assemble --scan" mdadm --assemble --scan
fi
run 30 "mdadm --readwrite" mdadm --readwrite "$MD"

# 3b. If the array never came back there is nothing to fsck or mount, and running
#     either against a missing/half-assembled device is how you make things worse.
if ! array_present; then
  log "===== FULL HEAL ABORTED: no array after reassemble — devices absent ====="
  alert "❌ RAID_Storage: disks did not come back on the USB bus — array cannot be assembled. Needs you NOW. $(ts)"
  exit 0
fi

# 4. clean the filesystem (auto-safe fixes only); log the verdict
# Never under timeout: killing a writing e2fsck can corrupt the filesystem. A clean
# check of this array takes ~22 s (measured 2026-09-23); a genuinely stuck heal is
# still reported by the ">20 min" alert above and bounded by cron's outer timeout.
fsck.ext4 -p "$MD" >> "$LOG" 2>&1; fsckrc=$?
log "fsck rc=$fsckrc (0=clean 1=fixed; >=4 needs manual — mount still attempted)"
# 5. remount
run 180 "start $MOUNT_UNIT" systemctl start "$MOUNT_UNIT"

# 6. verify + hand back to the stack
if mount_ok && write_ok; then
  bump_heal
  rm -f "$STATE/cat-streak"
  run 600 "docker start" docker start $RAID_CTRS
  log "===== FULL HEAL success: mount rw, containers restarted ====="
  alert "✅ RAID_Storage recovered & remounted, all containers restarted (fsck rc=$fsckrc). $(ts)"
elif [ "$TIMED_OUT" = 1 ]; then
  log "===== FULL HEAL FAILED: a step timed out and was killed (see TIMEOUT lines) ====="
  alert "❌ RAID_Storage auto-heal hit a TIMEOUT — the USB disks are wedged, not just dropped. Stack is down, box is still up. Needs you NOW. $(ts)"
else
  log "===== FULL HEAL FAILED: mount still not writable ====="
  alert "❌ RAID_Storage auto-heal FAILED — mount still down. Disks may be physically disconnected. Needs you NOW. $(ts)"
fi
exit 0
