#!/usr/bin/env python3
"""Сравнява наблюдаваните устройства срещу регистъра и класифицира находките.

Чиста логика: чете два JSON файла, пише един на stdout. Не пипа мрежата, не пише
никъде. Точно затова е тестваема с фикстури — същият модел като
qbit-watchdog-decide.py.

Ключът е MAC адресът, не IP-то: IP се мени при всеки DHCP лизинг.
"""
import argparse
import json
import os
import sys

DAY = 86400


def is_randomized(mac):
    """Вдигнат locally-administered бит (бит 1 на първия октет) значи, че MAC-ът
    е рандомизиран от устройството — съвременните телефони го правят при всяко
    свързване. Без това всяко свързване би изглеждало като ново устройство."""
    try:
        return bool(int(mac.split(":")[0], 16) & 0x02)
    except (ValueError, IndexError):
        return False


def load(path, default):
    if not path or not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--known", required=True)
    ap.add_argument("--observed", required=True)
    ap.add_argument("--now", type=int, required=True)
    ap.add_argument("--absent-days", type=int, default=30)
    args = ap.parse_args()

    known_doc = load(args.known, None)
    first_run = known_doc is None
    registry = {d["mac"]: d for d in (known_doc or {}).get("devices", [])}
    observed = load(args.observed, [])

    findings = []
    for dev in observed:
        mac = dev["mac"].lower()
        prev = registry.get(mac)
        rand = is_randomized(mac)

        if prev is None:
            registry[mac] = {
                "mac": mac,
                "label": "",
                "vendor": dev.get("vendor", ""),
                "state": "known",
                "first_seen": args.now,
                "last_seen": args.now,
                "ips": dev.get("ips", []),
                "hostnames": dev.get("hostnames", []),
                "randomized": rand,
            }
            # При първо пускане всичко е ново по дефиниция — това не е находка,
            # а базата. Обобщеното известие се сглобява от netscan.sh.
            if not first_run:
                findings.append({
                    "type": "NEW_DEVICE",
                    "mac": mac,
                    "detail": "ips=%s hostnames=%s randomized=%s" % (
                        ",".join(dev.get("ips", [])) or "-",
                        ",".join(dev.get("hostnames", [])) or "-",
                        rand),
                })
            continue

        gap_days = (args.now - prev.get("last_seen", args.now)) / DAY
        if gap_days >= args.absent_days:
            findings.append({
                "type": "RETURNED",
                "mac": mac,
                "detail": "върна се след %d дни отсъствие" % int(gap_days),
            })

        prev["last_seen"] = args.now
        prev["ips"] = dev.get("ips", prev.get("ips", []))
        prev["hostnames"] = dev.get("hostnames", prev.get("hostnames", []))
        prev["randomized"] = rand

    json.dump({
        "first_run": first_run,
        "findings": findings,
        "registry": {"devices": sorted(registry.values(), key=lambda d: d["mac"])},
    }, sys.stdout, ensure_ascii=False, indent=1)
    print()


if __name__ == "__main__":
    main()
