#!/usr/bin/env python3
"""Decide whether qBittorrent is genuinely wedged and worth restarting.

The old rule ("any torrent with seeders in the swarm but none connected, while
global speed is ~0") fired ~40 times a day: a single permanently dead torrent
pinned the condition true forever, so every normal dip to 0 KB/s restarted the
client — which itself dropped every peer and caused the next dip.

This version demands evidence that the stall is NEW:

  * the torrent must have made progress within the last 24h (a torrent nobody
    has seeded for days is dead, not wedged — restarting cannot help it);
  * its byte count must be unchanged since the previous check, so we compare
    real progress rather than an instantaneous speed reading;
  * two consecutive bad checks (~30 min) are still required;
  * restarts are rate-limited, and a restart that does not restore progress
    doubles the backoff instead of repeating every 30 minutes.

Reads the two qBittorrent API payloads from files, updates the state file, and
prints one `key=value` line for the caller to act on and for the log.
"""
import argparse, json, os, sys, time

MIN_SPEED_KB   = 20    # global download speed below this counts as "stopped"
STREAK_MIN     = 2     # consecutive bad checks before acting (~30 min)
ALIVE_WINDOW_H = 24    # no progress for longer than this = dead, not wedged
SWARM_MIN      = 5     # seeders must provably exist in the swarm
BASE_BACKOFF_H = 2     # minimum gap between restarts
MAX_BACKOFF_H  = 24    # cap when restarts keep failing to help

DOWNLOAD_STATES = ("downloading", "stalledDL", "metaDL", "forcedDL")


def load_state(path):
    try:
        with open(path) as fh:
            st = json.load(fh)
    except (OSError, ValueError):
        st = {}
    if not isinstance(st, dict):
        st = {}
    st.setdefault("streak", 0)
    st.setdefault("last_restart", 0)
    st.setdefault("backoff_h", BASE_BACKOFF_H)
    st.setdefault("torrents", {})
    return st


def save_state(path, st):
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(st, fh)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", required=True)
    ap.add_argument("--maindata", required=True)
    ap.add_argument("--torrents", required=True)
    ap.add_argument("--now", type=int, default=None)
    args = ap.parse_args()
    now = args.now if args.now is not None else int(time.time())

    with open(args.maindata) as fh:
        server = json.load(fh).get("server_state", {})
    with open(args.torrents) as fh:
        torrents = json.load(fh)

    dl_kb = round(server.get("dl_info_speed", 0) / 1024)
    st = load_state(args.state)
    prev_torrents = st["torrents"]
    seen, candidates, progressed_any = {}, [], False

    for t in torrents:
        if t.get("state") not in DOWNLOAD_STATES:
            continue
        h = t.get("hash", "")
        done = int(t.get("completed", 0))
        prev = prev_torrents.get(h)
        if prev is None:
            # First sighting. Stamping this as "progressed just now" would give
            # a long-dead torrent a 24h window in which it looks wedged, which
            # is exactly the cold-start loop we are removing: we have observed
            # no progress, so we record none.
            seen[h] = {"bytes": done, "last_progress": now - ALIVE_WINDOW_H * 3600 - 1}
            continue
        moved = done > int(prev.get("bytes", 0))
        last_progress = now if moved else int(prev.get("last_progress", now))
        seen[h] = {"bytes": done, "last_progress": last_progress}
        if moved:
            progressed_any = True
            continue
        alive = (now - last_progress) <= ALIVE_WINDOW_H * 3600
        if alive and t.get("num_complete", 0) >= SWARM_MIN and t.get("num_seeds", 0) == 0:
            candidates.append(h)

    st["torrents"] = seen  # torrents that vanished are dropped

    if candidates and dl_kb < MIN_SPEED_KB:
        st["streak"] += 1
        if st["streak"] >= STREAK_MIN:
            waited = now - int(st["last_restart"])
            if waited < int(st["backoff_h"]) * 3600:
                action, reason = "none", "cooldown"
            else:
                action, reason = "restart", "wedged"
                st["last_restart"] = now
                st["streak"] = 0
                # The previous restart clearly did not fix it — back off.
                st["backoff_h"] = min(int(st["backoff_h"]) * 2, MAX_BACKOFF_H)
        else:
            action, reason = "none", "arming"
    else:
        st["streak"] = 0
        reason = "speed-ok" if candidates else "no-live-wedge"
        action = "none"
        if progressed_any or dl_kb >= MIN_SPEED_KB:
            st["backoff_h"] = BASE_BACKOFF_H  # the client is working again

    save_state(args.state, st)
    print("action=%s reason=%s streak=%d backoff_h=%d dl_kb=%d candidates=%d live_dl=%d"
          % (action, reason, st["streak"], st["backoff_h"], dl_kb, len(candidates), len(seen)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
