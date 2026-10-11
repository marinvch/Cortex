#!/usr/bin/env python3
# Loop-until-dry heal. Runs ON HOST. Re-searches dead downloads, but gives up on
# an arr item once it has produced a dead release GIVEUP times in a row (no live
# release exists on the configured indexers) so it never churns forever.
import json, subprocess, urllib.request, urllib.parse, time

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
MAX_PASSES = 5
GIVEUP = 2          # dead attempts for the same item before we stop re-searching it
WARMUP = 45         # seconds to let fresh grabs announce before re-checking

def qbit_get(path):
    out = subprocess.check_output(["docker","exec","sonarr","sh","-c","curl -s '%s%s'"%(QBIT,path)])
    return json.loads(out)

def http_get(url):
    with urllib.request.urlopen(url, timeout=30) as r: return json.load(r)

def http_delete(url):
    req = urllib.request.Request(url, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status
    except Exception as e: return "ERR:%s"%e

def dead_hashes():
    d = {}
    for t in qbit_get("/api/v2/torrents/info"):
        if t["progress"]<1.0 and t["num_complete"]==0 and t["dlspeed"]==0 \
           and t["state"] in ("metaDL","forcedMetaDL","stalledDL","error","queuedDL","missingFiles"):
            d[t["hash"].lower()] = t["name"]
    return d

attempts = {}   # arr item key -> count of dead attempts
gaveup = []
for p in range(1, MAX_PASSES+1):
    dead = dead_hashes()
    if not dead:
        print("PASS %d: no dead torrents left -> DRY. Done." % p); break
    print("PASS %d: %d dead" % (p, len(dead)))
    acted = 0
    for name,(base,key) in (("SONARR",SONARR),("RADARR",RADARR)):
        q = http_get("%s/api/v3/queue?apikey=%s&pageSize=500"%(base,key))
        for r in q.get("records",[]):
            h=(r.get("downloadId") or "").lower()
            if h not in dead: continue
            # identity of the wanted item (so re-grabs of the same episode/movie are tracked)
            ikey = "%s:%s:%s" % (name, r.get("seriesId") or r.get("movieId"),
                                 r.get("episodeId") if name=="SONARR" else "")
            attempts[ikey] = attempts.get(ikey,0)+1
            skip = attempts[ikey] >= GIVEUP     # give up -> blocklist without redownload
            url="%s/api/v3/queue/%d?apikey=%s&removeFromClient=true&blocklist=true&skipRedownload=%s"%(
                base, r["id"], key, "true" if skip else "false")
            st=http_delete(url); acted+=1
            if skip:
                gaveup.append(dead[h]); tag="GAVE UP (no live release)"
            else: tag="re-search"
            print("  [%s] %-24s %-52s (%s)"%(name, tag, dead[h][:52], st))
    if acted==0:
        print("  (dead torrents not tracked by arr; leaving them)"); break
    if p < MAX_PASSES:
        time.sleep(WARMUP)

print("\n==== FINAL ====")
final = dead_hashes()
tors = qbit_get("/api/v2/torrents/info")
inc=[t for t in tors if t["progress"]<1.0]
print("torrents total=%d complete=%d incomplete=%d still-dead=%d"%(
    len(tors), len(tors)-len(inc), len(inc), len(final)))
if gaveup:
    print("Gave up (no seeded release on indexers) — left as WANTED:")
    for n in sorted(set(gaveup)): print("   -", n[:60])
