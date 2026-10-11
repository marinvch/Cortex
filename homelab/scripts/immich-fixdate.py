#!/usr/bin/env python3
"""Set the capture date on an Immich import batch whose EXIF was stripped.

Facebook (and similar) remove EXIF on upload, so photos downloaded back have no
original timestamp. Immich then falls back to the import date. This restores the
real date on a whole batch at once.

Selects assets by the (wrong) date Immich currently shows for them, so the batch
is exactly the one you inspected. Dry run by default.

    ./immich-fixdate.py --batch 2026-07-02 --date 2020-10-10
    ./immich-fixdate.py --batch 2026-07-02 --date 2020-10-10 --apply
"""

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta

BASE = os.environ.get("IMMICH_URL", "http://127.0.0.1:2283")
OFFSET = os.environ.get("IMMICH_TZ_OFFSET", "+03:00")  # Europe/Sofia in October
FILENAME_DATE = re.compile(r"(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})")


def load_key():
    key = os.environ.get("IMMICH_API_KEY")
    if key:
        return key.strip()
    path = os.path.expanduser("~/.immich-api-key")
    if os.path.exists(path):
        with open(path) as f:
            return f.read().strip()
    sys.exit("No API key. See ~/immich-dedup.py for how to create one.")


def api(method, path, key, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        BASE + path, data=data, method=method,
        headers={"x-api-key": key, "Content-Type": "application/json",
                 "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} failed: HTTP {e.code} "
                 f"{e.read()[:300].decode(errors='replace')}")


def fetch_batch(batch_date):
    """Read the batch straight from postgres - no pagination games."""
    sql = (
        'select a.id, a."originalFileName" from asset a '
        'where a."deletedAt" is null '
        f"and a.\"fileCreatedAt\"::date='{batch_date}' "
        'order by a."originalFileName";'
    )
    out = subprocess.run(
        ["docker", "exec", "immich_postgres", "psql", "-U", "postgres",
         "-d", "immich", "-tAF", "\t", "-c", sql],
        capture_output=True, text=True)
    if out.returncode != 0:
        sys.exit(f"psql failed: {out.stderr.strip()}")
    rows = []
    for line in out.stdout.strip().splitlines():
        if "\t" in line:
            aid, name = line.split("\t", 1)
            rows.append((aid.strip(), name.strip()))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", required=True,
                    help="the wrong date Immich currently shows, e.g. 2026-07-02")
    ap.add_argument("--date", required=True,
                    help="the real capture date, e.g. 2020-10-10")
    ap.add_argument("--time", default="18:00:00",
                    help="time of day for photos with no time info (default 18:00:00)")
    ap.add_argument("--spread", action="store_true",
                    help="give each photo a distinct minute so album order stays stable")
    ap.add_argument("--apply", action="store_true", help="actually write the change")
    args = ap.parse_args()

    try:
        base_dt = datetime.strptime(f"{args.date} {args.time}", "%Y-%m-%d %H:%M:%S")
    except ValueError as e:
        sys.exit(f"bad --date/--time: {e}")

    key = load_key()
    rows = fetch_batch(args.batch)
    if not rows:
        sys.exit(f"No assets found dated {args.batch}.")

    print(f"{len(rows)} assets currently dated {args.batch}\n")

    # Group by the timestamp we will write, so we can bulk-update per timestamp.
    plan = []
    from_filename = 0
    genuine = []
    batch_parts = tuple(args.batch.split("-"))
    for i, (aid, name) in enumerate(rows):
        m = FILENAME_DATE.search(name)

        # A filename stamped with the batch date means the photo really was
        # taken that day - its date is correct, leave it alone.
        if m and m.group(1, 2, 3) == batch_parts:
            genuine.append(name)
            continue

        if m and m.group(1, 2, 3) == tuple(args.date.split("-")):
            # The filename carries the real time - use it, it beats any guess.
            dt = datetime(*(int(x) for x in m.groups()))
            from_filename += 1
        elif args.spread:
            dt = base_dt + timedelta(minutes=i)
        else:
            dt = base_dt
        plan.append((aid, name, dt))

    for aid, name, dt in plan[:10]:
        print(f"  {name[:55]:<55} -> {dt.isoformat()}{OFFSET}")
    if len(plan) > 10:
        print(f"  ... and {len(plan) - 10} more")

    print("\n" + "-" * 60)
    if genuine:
        print(f"SKIPPED, really from {args.batch}: {len(genuine)}")
        for n in genuine[:3]:
            print(f"    {n}")
        if len(genuine) > 3:
            print(f"    ... and {len(genuine) - 3} more")
    print(f"assets to update      : {len(plan)}")
    print(f"exact time from name  : {from_filename}")
    print(f"given {args.time}       : {len(plan) - from_filename}"
          + ("  (spread one per minute)" if args.spread else "  (all identical)"))

    if not args.apply:
        print("\nDRY RUN - nothing changed. Re-run with --apply to write it.")
        return

    buckets = {}
    for aid, _, dt in plan:
        buckets.setdefault(dt.isoformat() + OFFSET, []).append(aid)

    done = 0
    for stamp, ids in buckets.items():
        for i in range(0, len(ids), 100):
            chunk = ids[i:i + 100]
            api("PUT", "/api/assets", key,
                {"ids": chunk, "dateTimeOriginal": stamp})
            done += len(chunk)
    print(f"\nUpdated {done} assets.")
    print("Immich re-sorts the timeline immediately; no rescan needed.")


if __name__ == "__main__":
    main()
