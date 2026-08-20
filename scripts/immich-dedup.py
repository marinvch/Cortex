#!/usr/bin/env python3
"""Resolve Immich duplicate groups by keeping the camera original.

Rule: within each duplicate group, keep the asset whose filename looks like it
came straight off a camera (IMG_1234.JPG, PA108550.JPG, DSC_0001.JPG, ...).
Everything else in the group is moved to the Immich trash, which is
recoverable for 30 days.

Groups the rule cannot decide are SKIPPED, never guessed at:
  - no camera-original filename in the group
  - more than one camera-original filename (unless --include-ties)

Dry run by default. Nothing is deleted without --apply.

    export IMMICH_API_KEY=...        (or put it in ~/.immich-api-key)
    ./immich-dedup.py                # show what would happen
    ./immich-dedup.py --apply        # actually move to trash
"""

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("IMMICH_URL", "http://127.0.0.1:2283")

# Filenames that cameras and phones produce natively.
ORIGINAL_RE = re.compile(
    r"^(IMG_|IMG-|DSC|DSCN|DSCF|_MG_|GOPR|PANO|MVIMG|"
    r"P[0-9A-Z]{7}|PA[0-9]{6}|"
    r"[0-9]{8}_[0-9]{6})",
    re.IGNORECASE,
)

# If the kept file is this many times smaller than something being trashed,
# the "original" is probably a downscaled copy - flag instead of acting.
SUSPICIOUS_RATIO = 3.0


def load_key():
    key = os.environ.get("IMMICH_API_KEY")
    if key:
        return key.strip()
    path = os.path.expanduser("~/.immich-api-key")
    if os.path.exists(path):
        with open(path) as f:
            return f.read().strip()
    sys.exit(
        "No API key. Create one in Immich: Account Settings -> API Keys,\n"
        "then:  echo '<key>' > ~/.immich-api-key && chmod 600 ~/.immich-api-key"
    )


def api(method, path, key, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"x-api-key": key, "Content-Type": "application/json",
                 "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} failed: HTTP {e.code} {e.read()[:300].decode(errors='replace')}")
    except urllib.error.URLError as e:
        sys.exit(f"Cannot reach Immich at {BASE}: {e.reason}")


def size_of(asset):
    exif = asset.get("exifInfo") or {}
    return exif.get("fileSizeInByte") or 0


def human(n):
    return f"{n/1024/1024:.1f} MB" if n else "?"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true",
                    help="actually move duplicates to trash (default: dry run)")
    ap.add_argument("--include-ties", action="store_true",
                    help="also resolve groups with several camera-original names, "
                         "keeping the largest of them")
    ap.add_argument("--limit", type=int, default=0,
                    help="only process the first N decidable groups")
    args = ap.parse_args()

    key = load_key()
    groups = api("GET", "/api/duplicates", key) or []
    print(f"{len(groups)} duplicate groups reported by Immich\n")

    to_trash, plan = [], []
    skipped_none = skipped_tie = skipped_suspicious = 0

    for g in groups:
        assets = g.get("assets") or []
        if len(assets) < 2:
            continue

        originals = [a for a in assets if ORIGINAL_RE.match(a.get("originalFileName") or "")]

        if not originals:
            skipped_none += 1
            continue
        if len(originals) > 1:
            if not args.include_ties:
                skipped_tie += 1
                continue
            keep = max(originals, key=size_of)
        else:
            keep = originals[0]

        losers = [a for a in assets if a["id"] != keep["id"]]
        if not losers:
            continue

        # Safety: never trash something dramatically larger than what we keep.
        biggest_loser = max(size_of(a) for a in losers)
        if size_of(keep) and biggest_loser > size_of(keep) * SUSPICIOUS_RATIO:
            skipped_suspicious += 1
            continue

        plan.append((keep, losers))
        to_trash.extend(a["id"] for a in losers)

        if args.limit and len(plan) >= args.limit:
            break

    for keep, losers in plan:
        print(f"  KEEP   {keep.get('originalFileName')}  ({human(size_of(keep))})")
        for a in losers:
            print(f"  trash  {a.get('originalFileName')}  ({human(size_of(a))})")
        print()

    print("-" * 60)
    print(f"groups resolved      : {len(plan)}")
    print(f"assets to trash      : {len(to_trash)}")
    print(f"skipped, no original : {skipped_none}")
    print(f"skipped, several     : {skipped_tie}"
          + ("  (use --include-ties)" if skipped_tie and not args.include_ties else ""))
    print(f"skipped, suspicious  : {skipped_suspicious}  (kept file much smaller)")

    if not args.apply:
        print("\nDRY RUN - nothing was changed. Re-run with --apply to move these to trash.")
        return

    if not to_trash:
        print("\nNothing to do.")
        return

    print(f"\nMoving {len(to_trash)} assets to trash...")
    for i in range(0, len(to_trash), 100):
        batch = to_trash[i:i + 100]
        api("DELETE", "/api/assets", key, {"ids": batch, "force": False})
        print(f"  trashed {i + len(batch)}/{len(to_trash)}")
    print("\nDone. These are in the Immich trash and recoverable for 30 days.")
    print("Review at: Immich -> Trash, then empty it once you are happy.")


if __name__ == "__main__":
    main()
