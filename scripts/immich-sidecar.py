#!/usr/bin/env python3
"""Write XMP sidecars to restore capture dates on an Immich external library.

For an external library Immich treats the file on disk as the source of truth,
so editing a date through the API does not stick. A sidecar (`photo.jpg.xmp`)
is the supported way to add metadata without modifying the original file.

Generates the sidecars into a staging directory first, then installs them with
sudo (the library directory is root-owned). Originals are never touched.

    ./immich-sidecar.py --batch 2026-07-02 --date 2020-10-10 --spread
    ./immich-sidecar.py --batch 2026-07-02 --date 2020-10-10 --spread --apply
"""

import argparse
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta

STAGING = "/tmp/claude-1000/-home-casaos/immich-sidecars"
OFFSET = os.environ.get("IMMICH_TZ_OFFSET", "+03:00")  # Europe/Sofia in October
FILENAME_DATE = re.compile(r"(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})")

XMP = """<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:exif="http://ns.adobe.com/exif/1.0/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">
   <exif:DateTimeOriginal>{ts}</exif:DateTimeOriginal>
   <xmp:CreateDate>{ts}</xmp:CreateDate>
   <photoshop:DateCreated>{ts}</photoshop:DateCreated>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
"""


def psql(sql):
    out = subprocess.run(
        ["docker", "exec", "immich_postgres", "psql", "-U", "postgres",
         "-d", "immich", "-tAF", "\t", "-c", sql],
        capture_output=True, text=True)
    if out.returncode != 0:
        sys.exit(f"psql failed: {out.stderr.strip()}")
    return [l.split("\t") for l in out.stdout.strip().splitlines() if "\t" in l]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", required=True, help="wrong date Immich shows now")
    ap.add_argument("--date", required=True, help="real capture date")
    ap.add_argument("--time", default="18:00:00")
    ap.add_argument("--spread", action="store_true",
                    help="one distinct minute per photo so album order is stable")
    ap.add_argument("--apply", action="store_true",
                    help="install the sidecars into the library (needs sudo)")
    args = ap.parse_args()

    base_dt = datetime.strptime(f"{args.date} {args.time}", "%Y-%m-%d %H:%M:%S")
    batch_parts = tuple(args.batch.split("-"))

    # Sidecars only apply to external libraries; Immich-managed uploads
    # (libraryId is null) are editable through the API instead.
    rows = psql(
        'select a."originalPath", a."originalFileName" from asset a '
        'where a."deletedAt" is null and a."libraryId" is not null '
        f"and a.\"fileCreatedAt\"::date='{args.batch}' "
        'order by a."originalFileName";')
    if not rows:
        sys.exit(f"No assets dated {args.batch}.")

    plan, genuine = [], []
    for i, (path, name) in enumerate(rows):
        m = FILENAME_DATE.search(name)
        if m and m.group(1, 2, 3) == batch_parts:
            genuine.append(name)          # really taken that day - leave alone
            continue
        if m and m.group(1, 2, 3) == tuple(args.date.split("-")):
            dt = datetime(*(int(x) for x in m.groups()))
        elif args.spread:
            dt = base_dt + timedelta(minutes=i)
        else:
            dt = base_dt
        # Container path -> host path
        host = path.replace("/external/", "/mnt/RAID_Storage/Pictures/Libraries/", 1)
        plan.append((host, name, dt))

    missing = [h for h, _, _ in plan if not os.path.exists(h)]
    if missing:
        sys.exit(f"{len(missing)} files not found on host, first: {missing[0]}")

    os.makedirs(STAGING, exist_ok=True)
    for host, name, dt in plan:
        with open(os.path.join(STAGING, name + ".xmp"), "w", encoding="utf-8") as f:
            f.write(XMP.format(ts=dt.isoformat() + OFFSET))

    for host, name, dt in plan[:5]:
        print(f"  {name[:52]:<52} -> {dt.isoformat()}{OFFSET}")
    print(f"  ... and {max(0, len(plan) - 5)} more\n")
    print("-" * 60)
    print(f"skipped, really from {args.batch}: {len(genuine)}")
    print(f"sidecars generated                : {len(plan)}  in {STAGING}")

    if not args.apply:
        print("\nDRY RUN - sidecars written to staging only, library untouched.")
        print("Re-run with --apply to install them.")
        return

    target_dir = os.path.dirname(plan[0][0])
    print(f"\nInstalling into {target_dir} ...")
    for host, name, _ in plan:
        src = os.path.join(STAGING, name + ".xmp")
        dst = host + ".xmp"
        if os.path.exists(dst):
            print(f"  SKIP (exists): {os.path.basename(dst)}")
            continue
        r = subprocess.run(["sudo", "cp", "--no-clobber", src, dst],
                           capture_output=True, text=True)
        if r.returncode != 0:
            sys.exit(f"cp failed for {name}: {r.stderr.strip()}")
    print(f"Installed {len(plan)} sidecars.")
    print("\nNow tell Immich to read them:")
    print("  Administration -> Jobs -> Sidecar Metadata -> Sync,")
    print("  then Metadata Extraction -> Refresh.")


if __name__ == "__main__":
    main()
