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

# Тези две находки са шумни по природа: устройство се връща от режим на заспиване,
# порт се появява за миг. Изискваме ги в NET_CONFIRM_RUNS ПОРЕДНИ цикъла.
# Останалите три са или истински, или признак за атака — там закъснението струва
# повече от фалшивата тревога.
NEEDS_CONFIRM = {"RETURNED", "NEW_LISTENER"}


def is_randomized(mac):
    """Вдигнат locally-administered бит (бит 1 на първия октет) значи, че MAC-ът
    е рандомизиран от устройството — съвременните телефони го правят при всяко
    свързване. Без това всяко свързване би изглеждало като ново устройство."""
    try:
        return bool(int(mac.split(":")[0], 16) & 0x02)
    except (ValueError, IndexError):
        return False


def pending_key(f):
    """Ключът, под който находка чака потвърждение между циклите.

    НЕ включва `detail`: при RETURNED той носи „върна се след N дни", а
    `last_seen` е ЗАМРАЗЕН, докато находката чака — значи N расте с всеки
    изминал ден, ключът се сменя и броячът започва отначало. При дневна каденца
    находката не се потвърждава никога. `type|mac` е достатъчно: в един цикъл
    има най-много една находка от даден тип за даден MAC.
    """
    return "%s|%s" % (f["type"], f["mac"])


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
    ap.add_argument("--pending", default=None)
    ap.add_argument("--confirm-runs", type=int, default=1)
    args = ap.parse_args()

    known_doc = load(args.known, None)
    first_run = known_doc is None
    registry = {d["mac"]: d for d in (known_doc or {}).get("devices", [])}
    observed = load(args.observed, [])

    # findings, натрупани в този цикъл, но ОЩЕ НЕ приложени към регистъра.
    findings = []
    # deferred[key] — обновяването на базата, което finding "key" носи. Прилага
    # се към registry само когато находката бъде ИЗЛЪЧЕНА (виж резолюцията на
    # pending по-долу). Докато находка чака потвърждение, базата, която я е
    # породила, НЕ се мести — иначе следващият цикъл я сравнява сама със себе
    # си и находката изчезва след първия поглед, независимо от NET_CONFIRM_RUNS.
    deferred = {}
    # MAC-ове, чиито портове НЕ са пробвани този цикъл (липсва "ports" в
    # наблюдението) — техният pending брояч за NEW_LISTENER трябва да оцелее
    # непроменен, не да се нулира само защото този цикъл не носи нова
    # информация.
    not_probed_macs = set()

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
            # Липсващ ключ значи „не е probe-вано този цикъл", НЕ „няма отворени
            # портове". Празен списък от probe е валидна информация; липсващ
            # ключ не е — затова се пише само ако присъства в наблюдението.
            if "ports" in dev:
                registry[mac]["ports"] = dev["ports"]
                registry[mac]["last_probe"] = args.now
            # При първо пускане всичко е ново по дефиниция — това не е находка,
            # а базата. Обобщеното известие се сглобява от netscan.sh.
            # NEW_DEVICE не е в NEEDS_CONFIRM, значи винаги излиза веднага —
            # регистрирането на новото устройство не се отлага.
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

        # --- RETURNED: базата (last_seen) не се мести, докато находката чака --
        gap_days = (args.now - prev.get("last_seen", args.now)) / DAY
        if gap_days >= args.absent_days:
            f = {
                "type": "RETURNED",
                "mac": mac,
                "detail": "върна се след %d дни отсъствие" % int(gap_days),
            }
            findings.append(f)
            deferred[pending_key(f)] = {"last_seen": args.now}
        else:
            # Няма активна находка — базата се движи нормално, както досега.
            prev["last_seen"] = args.now

        old_names = set(prev.get("hostnames") or [])
        new_names = set(dev.get("hostnames") or [])
        # Само придобиване на непознато име е сигнал. Изчезването на име е
        # рутинно — DHCP лизингът изтича и hostname-ът просто липсва.
        if new_names and old_names and not (new_names & old_names):
            findings.append({
                "type": "HOSTNAME_CHANGED",
                "mac": mac,
                "detail": "беше %s, сега %s" % (
                    ",".join(sorted(old_names)), ",".join(sorted(new_names))),
            })

        # --- NEW_LISTENER: базата (ports/last_probe) не се мести, докато чака -
        # "ports" липсва, когато устройството не е било дължимо за препроверка
        # този цикъл (виж NET_REPROBE_HOURS в netscan.sh) — сравнение с нищо
        # би дало фалшив NEW_LISTENER на всеки цикъл без реална проверка.
        if "ports" in dev:
            old_ports = set(prev.get("ports") or [])
            new_ports = set(dev["ports"])
            opened = new_ports - old_ports
            if opened:
                f = {
                    "type": "NEW_LISTENER",
                    "mac": mac,
                    "detail": "нови отворени портове: %s" % (
                        ",".join(str(p) for p in sorted(opened))),
                }
                findings.append(f)
                deferred[pending_key(f)] = {
                    "ports": dev["ports"], "last_probe": args.now}
            else:
                # Истинска препроверка без нова информация — базата се движи
                # нормално И евентуален стар pending брояч правилно пада (viж
                # по-долу: not_probed_macs не включва този MAC, значи старият
                # му pending запис просто не се пренася напред).
                prev["ports"] = dev["ports"]
                prev["last_probe"] = args.now
        else:
            not_probed_macs.add(mac)

        prev["ips"] = dev.get("ips", prev.get("ips", []))
        # Празен списък имена значи „нямаме информация", НЕ „устройството няма
        # имена" — същата семантика като при "ports". `collect_arp` ВИНАГИ слага
        # "hostnames": [], значи фолбекът `prev.get(...)` е недостижим и един
        # цикъл без AdGuard (или просто изтекъл DHCP лизинг) изтриваше
        # сравнителната база: следващия път устройството може да се представи с
        # друго име и HOSTNAME_CHANGED мълчи. Загубата на име никога не е
        # положителна информация, затова не мести базата.
        if dev.get("hostnames"):
            prev["hostnames"] = dev["hostnames"]
        prev["randomized"] = rand

    # Един IP, отговарящ с два различни MAC-а в рамките на един цикъл, е
    # класически признак на ARP spoofing.
    by_ip = {}
    for dev in observed:
        for ip in dev.get("ips", []):
            by_ip.setdefault(ip, set()).add(dev["mac"].lower())
    for ip, macs in sorted(by_ip.items()):
        if len(macs) > 1:
            findings.append({
                "type": "MAC_COLLISION",
                "mac": ",".join(sorted(macs)),
                "detail": "адресът %s отговаря с %d различни MAC-а" % (ip, len(macs)),
            })

    prev_pending = load(args.pending, {}) or {}
    pending = {}
    emit = []
    for f in findings:
        key = pending_key(f)
        if f["type"] not in NEEDS_CONFIRM or args.confirm_runs <= 1:
            emit.append(f)
            # Излъчена веднага (или NEEDS_CONFIRM не важи тук) — базата, ако
            # беше отложена, се прилага СЕГА, в същия цикъл.
            upd = deferred.get(key)
            if upd:
                registry[f["mac"]].update(upd)
            continue
        seen = int(prev_pending.get(key, 0)) + 1
        if seen >= args.confirm_runs:
            emit.append(f)
            upd = deferred.get(key)
            if upd:
                registry[f["mac"]].update(upd)
        else:
            # Записва се само докато чака. Изчезне ли находката, ключът не се
            # пренася и броенето започва отначало — точно това прави
            # потвърждението смислено.
            pending[key] = seen

    # Устройства, непробвани този цикъл, не носят нова информация за портовете
    # им — предишният им NEW_LISTENER pending брояч се пренася НЕПРОМЕНЕН, не
    # се нулира само защото не сме проверили. (Устройство, което Е пробвано и
    # находката реално не се потвърди, вече е обработено по-горе — там ключът
    # просто не се появява в findings този цикъл и естествено отпада тук.)
    for mac in not_probed_macs:
        k = "NEW_LISTENER|%s" % mac
        if k in prev_pending and k not in pending:
            pending[k] = prev_pending[k]

    json.dump({
        "first_run": first_run,
        "findings": emit,
        "pending": pending,
        "registry": {"devices": sorted(registry.values(), key=lambda d: d["mac"])},
    }, sys.stdout, ensure_ascii=False, indent=1)
    print()


if __name__ == "__main__":
    main()
