#!/bin/bash
# Тестове за scripts/immich-fixdate.py — кой файл получава коя дата.
#
# Скриптът чете партидата от Postgres през `docker exec immich_postgres psql`. Тук
# `docker` е стъбнат в PATH и връща фикстура, така че живата база не се чете. Пуска се
# само dry run — без `--apply` скриптът не прави нито една HTTP заявка, значи и Immich
# не се докосва.
#
# Проверява се разграничението от CONTEXT.md: batch date (грешната, по която се
# селектира), capture date (истинската, която се пише) и „genuine" — снимка, чието ИМЕ
# носи batch датата и затова не се пипа.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FIXDATE="$REPO/scripts/immich-fixdate.py"
ROWS="$T/rows.tsv"

mkdir -p "$T/bin"
cat > "$T/bin/docker" <<EOF
#!/bin/bash
cat "$ROWS"
EOF
chmod +x "$T/bin/docker"

# row <id> <име>
row(){ printf '%s\t%s\n' "$1" "$2" >> "$ROWS"; }

# run <флагове...>  — партидата е винаги 2026-07-02, истинската дата 2020-10-10
run(){
  env PATH="$T/bin:$PATH" IMMICH_API_KEY=test IMMICH_TZ_OFFSET="+03:00" HOME="$T" \
      python3 "$FIXDATE" --batch 2026-07-02 --date 2020-10-10 "$@" 2>&1
}

echo "== времето от името бие всяко гадаене"
: > "$ROWS"; row id1 "20201010_143000.jpg"
out="$(run)"
has "точното време се вади от името"  "20201010_143000.jpg" "$out"
has "и се записва като такова"        "2020-10-10T14:30:00+03:00" "$out"
has "брои се отделно"                 "exact time from name  : 1" "$out"

echo "== без дата в името се дава времето по подразбиране"
: > "$ROWS"; row id1 "FB_IMG_random.jpg"
out="$(run)"
has "по подразбиране 18:00" "2020-10-10T18:00:00+03:00" "$out"
out="$(run --time 09:15:00)"
has "--time се спазва" "2020-10-10T09:15:00+03:00" "$out"

echo "== genuine: името носи batch датата → не се пипа"
: > "$ROWS"; row id1 "20260702_101500.jpg"; row id2 "FB_IMG_1.jpg"
out="$(run)"
has "снимка от самия ден се пропуска" "SKIPPED, really from 2026-07-02: 1" "$out"
has "и се назовава"                   "20260702_101500.jpg" "$out"
has "останалата се обновява"          "assets to update      : 1" "$out"

echo "== --spread дава на всяка снимка отделна минута"
: > "$ROWS"; row id1 "a.jpg"; row id2 "b.jpg"; row id3 "c.jpg"
out="$(run)"
has "без --spread всички са еднакви" "(all identical)" "$out"
out="$(run --spread)"
has "с --spread се казва"     "(spread one per minute)" "$out"
has "първата е 18:00"         "2020-10-10T18:00:00+03:00" "$out"
has "втората е 18:01"         "2020-10-10T18:01:00+03:00" "$out"
has "третата е 18:02"         "2020-10-10T18:02:00+03:00" "$out"

echo "== отказите"
: > "$ROWS"
out="$(run)"; rc=$?
[ "$rc" -ne 0 ] && ok "празна партида → ненулев изход" || bad "празна партида → ненулев изход" "rc=$rc"
has "и казва защо" "No assets found dated 2026-07-02" "$out"

: > "$ROWS"; row id1 "a.jpg"
out="$(env PATH="$T/bin:$PATH" IMMICH_API_KEY=test HOME="$T" python3 "$FIXDATE" \
       --batch 2026-07-02 --date 2020-13-45 2>&1)"; rc=$?
[ "$rc" -ne 0 ] && ok "невалидна дата → ненулев изход" || bad "невалидна дата → ненулев изход" "rc=$rc"
has "и го назовава" "bad --date/--time" "$out"

echo "== dry run"
: > "$ROWS"; row id1 "a.jpg"
out="$(run)"
has "казва, че нищо не е променено" "DRY RUN" "$out"

echo "== дълга партида се съкращава в изхода, но се брои цялата"
: > "$ROWS"; for i in $(seq 1 12); do row "id$i" "f$i.jpg"; done
out="$(run)"
has "показва първите 10 и казва колко са останалите" "and 2 more" "$out"
has "брои всичките 12" "assets to update      : 12" "$out"

summary
