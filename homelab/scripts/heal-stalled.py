#!/usr/bin/env python3
# Runs ON THE HOST. Self-heal stalled/dead downloads.
# qBit accessed via `docker exec sonarr curl` (auth-whitelist 172.16/12); arr via published localhost ports.
import json, subprocess, urllib.request, urllib.parse

QBIT = "http://qbittorrent:8091"
import os


def _secret(name):
    """Ключът идва от средата или от ~/.homelab-secrets.env (chmod 600).

    Държи се извън скрипта, за да може той да влезе в git — виж ~/ai-os/homelab/AGENTS.md.
    Липсващ ключ спира скрипта веднага: по-добре ясен отказ, отколкото HTTP 401
    насред обхождане на опашката.
    """
    val = os.environ.get(name)
    if val:
        return val
    path = os.path.expanduser(os.environ.get("HOMELAB_SECRETS", "~/.homelab-secrets.env"))
    try:
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                if key.strip() == name:
                    return value.strip().strip('"').strip("'")
    except OSError:
        pass
    raise SystemExit("липсва %s (нито в средата, нито в %s) — виж ~/ai-os/homelab/AGENTS.md"
                     % (name, path))


SONARR = ("http://localhost:8989", _secret("SONARR_API_KEY"))
RADARR = ("http://localhost:7878", _secret("RADARR_API_KEY"))

def qbit_get(path):
    out = subprocess.check_output(
        ["docker", "exec", "sonarr", "sh", "-c", "curl -s '%s%s'" % (QBIT, path)])
    return json.loads(out)

def qbit_post(path, data):
    body = urllib.parse.urlencode(data)
    subprocess.check_output(
        ["docker", "exec", "sonarr", "sh", "-c",
         "curl -s -X POST '%s%s' --data '%s'" % (QBIT, path, body)])

def http_get(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.load(r)

def http_delete(url):
    req = urllib.request.Request(url, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status
    except Exception as e:
        return "ERR:%s" % e

# 1) dead set from qBit
tors = qbit_get("/api/v2/torrents/info")
dead = {}
for t in tors:
    if t["progress"] < 1.0 and t["num_complete"] == 0 and t["dlspeed"] == 0 \
       and t["state"] in ("metaDL", "forcedMetaDL", "stalledDL", "error", "queuedDL", "missingFiles"):
        dead[t["hash"].lower()] = t["name"]
print("DEAD torrents (no live seeders): %d" % len(dead))

# 2) blocklist + auto re-search via Sonarr/Radarr, matched by downloadId(hash)
handled = set()
for name, (base, key) in (("SONARR", SONARR), ("RADARR", RADARR)):
    q = http_get("%s/api/v3/queue?apikey=%s&pageSize=500" % (base, key))
    for r in q.get("records", []):
        h = (r.get("downloadId") or "").lower()
        if h in dead and h not in handled:
            url = "%s/api/v3/queue/%d?apikey=%s&removeFromClient=true&blocklist=true&skipRedownload=false" % (
                base, r["id"], key)
            st = http_delete(url)
            print("  [%s] re-search -> %-55s (%s)" % (name, dead[h][:55], st))
            handled.add(h)

# 3) orphans (dead but not tracked by arr) -> delete from qBit
orphans = [h for h in dead if h not in handled]
print("Orphan dead torrents (not in Sonarr/Radarr): %d" % len(orphans))
if orphans:
    qbit_post("/api/v2/torrents/delete", {"hashes": "|".join(orphans), "deleteFiles": "true"})
    for h in orphans:
        print("   removed orphan:", dead[h][:60])

print("\nSUMMARY: %d dead re-searched via arr, %d orphans removed, %d alive left downloading"
      % (len(handled), len(orphans), sum(1 for t in tors if t["progress"] < 1.0) - len(dead)))
