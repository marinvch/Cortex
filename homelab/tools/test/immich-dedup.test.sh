#!/bin/bash
# Тестове за scripts/immich-dedup.py — правилото „кое копие се пази".
#
# Скриптът мести снимки в кошчето на Immich (обратимо 30 дни, но обратимо ръчно), затова
# грешка в избора е скъпа. Тук се проверява точно изборът, срещу фалшив Immich на
# 127.0.0.1 — живият сървър не се докосва, `--apply` не се пуска никога.
#
# Фалшивият Immich записва всяка променяща заявка. Празният лог след dry run е
# отделна проверка: „нищо не се промени" е обещание на скрипта, не предположение.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

T="$(mktemp -d)"; trap 'rm -rf "$T"; [ -n "${STUB_PID:-}" ] && kill "$STUB_PID" 2>/dev/null' EXIT
DEDUP="$REPO/scripts/immich-dedup.py"
DUPES="$T/dupes.json"
REQLOG="$T/requests.log"
: > "$REQLOG"

exec 3< <(python3 "$REPO/tools/test/fixtures/immich-stub.py" "$DUPES" "$REQLOG")
STUB_PID=$!
read -r PORT <&3
[ -n "$PORT" ] || { echo "стъбът не тръгна"; exit 2; }

# asset <id> <име> <байтове>
asset(){ printf '{"id":"%s","originalFileName":"%s","exifInfo":{"fileSizeInByte":%s}}' "$1" "$2" "$3"; }
# group <asset>...
group(){ local IFS=,; echo "{\"assets\":[$*]}"; }

# run <groups_json> [флагове...]
run(){
  local g=$1; shift
  echo "$g" > "$DUPES"
  env IMMICH_URL="http://127.0.0.1:$PORT" IMMICH_API_KEY=test HOME="$T" \
      python3 "$DEDUP" "$@" 2>&1
}

echo "== изборът на оригинал"

out="$(run "[$(group "$(asset a IMG_1234.JPG 5000000)" "$(asset b 'facebook-copy.jpg' 400000)")]")"
has "камерното име се пази"        "KEEP   IMG_1234.JPG" "$out"
has "другото отива в кошчето"      "trash  facebook-copy.jpg" "$out"
has "и се брои"                    "assets to trash      : 1" "$out"

out="$(run "[$(group "$(asset a PA108550.JPG 5000000)" "$(asset b 'download.jpg' 400000)")]")"
has "PA-форматът се разпознава" "KEEP   PA108550.JPG" "$out"

out="$(run "[$(group "$(asset a 20201010_181500.jpg 5000000)" "$(asset b 'x.jpg' 400000)")]")"
has "дата-час име се разпознава" "KEEP   20201010_181500.jpg" "$out"

echo "== групите, които правилото НЕ решава"

out="$(run "[$(group "$(asset a 'copy1.jpg' 5000000)" "$(asset b 'copy2.jpg' 400000)")]")"
has "без камерно име групата се пропуска" "skipped, no original : 1" "$out"
has "и нищо не се планира"                "assets to trash      : 0" "$out"

out="$(run "[$(group "$(asset a IMG_1.JPG 5000000)" "$(asset b IMG_2.JPG 4000000)")]")"
has "две камерни имена се пропускат"   "skipped, several     : 1" "$out"
has "и се подсказва --include-ties"    "--include-ties" "$out"

out="$(run "[$(group "$(asset a IMG_1.JPG 5000000)" "$(asset b IMG_2.JPG 4000000)")]" --include-ties)"
has "--include-ties пази по-голямото" "KEEP   IMG_1.JPG" "$out"
has "и трие по-малкото"               "trash  IMG_2.JPG" "$out"

echo "== предпазителят срещу смалено „оригинално\" копие"

# Пазеното е 4 пъти по-малко от това, което щеше да отиде в кошчето → групата се пропуска.
out="$(run "[$(group "$(asset a IMG_1.JPG 1000000)" "$(asset b 'edited.jpg' 4000000)")]")"
has "подозрителна група се пропуска" "skipped, suspicious  : 1" "$out"
hasnt "и нищо не се трие"            "trash  edited.jpg" "$out"

# Точно на границата (3x) още не е подозрително.
out="$(run "[$(group "$(asset a IMG_1.JPG 1000000)" "$(asset b 'edited.jpg' 3000000)")]")"
has "на самата граница не се пропуска" "trash  edited.jpg" "$out"

echo "== --limit и групи с един елемент"

two="$(group "$(asset a IMG_1.JPG 5000000)" "$(asset b x1.jpg 100)")"
three="$(group "$(asset c IMG_2.JPG 5000000)" "$(asset d x2.jpg 100)")"
out="$(run "[$two,$three]" --limit 1)"
has "--limit спира след първата група" "groups resolved      : 1" "$out"

out="$(run "[$(group "$(asset a IMG_1.JPG 5000000)")]")"
has "група от един елемент се игнорира" "assets to trash      : 0" "$out"

echo "== dry run наистина не пипа нищо"

run "[$(group "$(asset a IMG_1234.JPG 5000000)" "$(asset b 'copy.jpg' 400000)")]" >/dev/null
eq "нито една променяща заявка при dry run" "0" "$(wc -l < "$REQLOG")"
has "и го казва" "DRY RUN" "$(run "[$(group "$(asset a IMG_1234.JPG 5000000)" "$(asset b 'copy.jpg' 400000)")]")"

summary
