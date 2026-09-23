#!/bin/bash
# Тестове за scripts/immich-sidecar.py — XMP sidecar за external библиотека.
#
# За external библиотека файлът на диска е източникът на истината: дата, сменена през
# API, НЕ се задържа (виж CONTEXT.md). Затова тук се пише sidecar до оригинала —
# необратимо действие върху масива. Проверява се, че dry run наистина не стига дотам.
#
# `docker exec … psql` е стъбнат. Пътищата във фикстурата нарочно не съдържат
# `/external/`, така че преобразуването контейнер → хост ги оставя както са и сочат към
# временна директория, а не към живата библиотека.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

SIDECAR="$REPO/scripts/immich-sidecar.py"
STAGING="$(grep -oE '^STAGING = "[^"]+"' "$SIDECAR" | cut -d'"' -f2)"

T="$(mktemp -d)"
cleanup(){ rm -rf "$T"; [ -n "$STAGING" ] && rm -f "$STAGING"/hl-test-*.xmp; }
trap cleanup EXIT

ROWS="$T/rows.tsv"
LIB="$T/lib"; mkdir -p "$LIB" "$T/bin"
cat > "$T/bin/docker" <<EOF
#!/bin/bash
cat "$ROWS"
EOF
chmod +x "$T/bin/docker"

# photo <име> — създава файл в библиотеката и ред във фикстурата
photo(){ : > "$LIB/$1"; printf '%s\t%s\n' "$LIB/$1" "$1" >> "$ROWS"; }

run(){
  env PATH="$T/bin:$PATH" IMMICH_TZ_OFFSET="+03:00" HOME="$T" \
      python3 "$SIDECAR" --batch 2026-07-02 --date 2020-10-10 "$@" 2>&1
}

[ -n "$STAGING" ] && ok "намирам staging директорията в скрипта" \
                  || bad "намирам staging директорията в скрипта" "STAGING не се чете от $SIDECAR"

echo "== генериране"
: > "$ROWS"; photo "hl-test-a.jpg"
out="$(run)"
has "казва колко sidecar-а е направил" "sidecars generated                : 1" "$out"
[ -f "$STAGING/hl-test-a.jpg.xmp" ] && ok "файлът наистина е в staging" \
                                    || bad "файлът наистина е в staging" "няма $STAGING/hl-test-a.jpg.xmp"
xmp="$(cat "$STAGING/hl-test-a.jpg.xmp" 2>/dev/null)"
has "съдържа DateTimeOriginal"  "<exif:DateTimeOriginal>2020-10-10T18:00:00+03:00</exif:DateTimeOriginal>" "$xmp"
has "и CreateDate"              "<xmp:CreateDate>2020-10-10T18:00:00+03:00</xmp:CreateDate>" "$xmp"
has "и photoshop:DateCreated"   "<photoshop:DateCreated>2020-10-10T18:00:00+03:00</photoshop:DateCreated>" "$xmp"

echo "== dry run не пипа библиотеката"
[ ! -e "$LIB/hl-test-a.jpg.xmp" ] && ok "до оригинала няма нищо" \
                                  || bad "до оригинала няма нищо" "инсталира sidecar без --apply"
has "и го казва" "DRY RUN" "$out"
eq "оригиналът остава празен файл" "0" "$(stat -c %s "$LIB/hl-test-a.jpg")"

echo "== времето от името бие подразбирането"
: > "$ROWS"; rm -f "$STAGING"/hl-test-*.xmp; photo "hl-test-20201010_143000.jpg"
run >/dev/null
has "точното време влиза в sidecar-а" "2020-10-10T14:30:00+03:00" \
    "$(cat "$STAGING/hl-test-20201010_143000.jpg.xmp" 2>/dev/null)"

echo "== genuine се пропуска"
: > "$ROWS"; rm -f "$STAGING"/hl-test-*.xmp
photo "hl-test-20260702_101500.jpg"; photo "hl-test-b.jpg"
out="$(run)"
has "снимка от самия ден се пропуска" "skipped, really from 2026-07-02: 1" "$out"
has "останалата получава sidecar"     "sidecars generated                : 1" "$out"
[ ! -e "$STAGING/hl-test-20260702_101500.jpg.xmp" ] && ok "за пропуснатата няма sidecar" \
    || bad "за пропуснатата няма sidecar" "направи sidecar за genuine снимка"

echo "== --spread"
: > "$ROWS"; rm -f "$STAGING"/hl-test-*.xmp
photo "hl-test-1.jpg"; photo "hl-test-2.jpg"
run --spread >/dev/null
has "първата е 18:00" "2020-10-10T18:00:00+03:00" "$(cat "$STAGING/hl-test-1.jpg.xmp" 2>/dev/null)"
has "втората е 18:01" "2020-10-10T18:01:00+03:00" "$(cat "$STAGING/hl-test-2.jpg.xmp" 2>/dev/null)"

echo "== отказите"
: > "$ROWS"
out="$(run)"; rc=$?
[ "$rc" -ne 0 ] && ok "празна партида → ненулев изход" || bad "празна партида → ненулев изход" "rc=$rc"
has "и казва защо" "No assets dated 2026-07-02" "$out"

# Ред в базата, чийто файл го няма на диска: скриптът спира ПРЕДИ да напише каквото и да е.
: > "$ROWS"; rm -f "$STAGING"/hl-test-*.xmp
printf '%s\t%s\n' "$LIB/hl-test-nqma.jpg" "hl-test-nqma.jpg" >> "$ROWS"
out="$(run)"; rc=$?
[ "$rc" -ne 0 ] && ok "липсващ файл → ненулев изход" || bad "липсващ файл → ненулев изход" "rc=$rc"
has "и назовава първия липсващ" "hl-test-nqma.jpg" "$out"
[ ! -e "$STAGING/hl-test-nqma.jpg.xmp" ] && ok "не пише нищо, щом един файл липсва" \
    || bad "не пише нищо, щом един файл липсва" "написа sidecar въпреки липсващ оригинал"

summary
