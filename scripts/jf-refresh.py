#!/usr/bin/env python3
# Trigger Jellyfin full library scan. Reads the Jellyfin API key from Jellyseerr's
# settings.json and prints ONLY the HTTP status (never the key).
import json, urllib.request
KEY = json.load(open("/mnt/RAID_Storage/appdata/jellyseerr/settings.json"))["jellyfin"]["apiKey"]
req = urllib.request.Request("http://localhost:8096/Library/Refresh", method="POST",
                            headers={"X-Emby-Token": KEY})
try:
    with urllib.request.urlopen(req, timeout=30) as r:
        print("Jellyfin Library/Refresh -> HTTP", r.status, "(204 = scan started)")
except Exception as e:
    print("ERR:", e)
