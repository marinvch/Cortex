#!/bin/bash
# Тестове за scripts/cortex-navigator.sh. Фикстура: мъничък мозък (git репо) и стъб на
# генератора — без истинския мозък, без Tailscale.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

SCRIPT="$REPO/scripts/cortex-navigator.sh"

setup(){
  T="$(mktemp -d)"
  mkdir -p "$T/brain/notes" "$T/www" "$T/rt"
  printf -- '---\ntitle: A\n---\nвръзка към [[b]]\n' > "$T/brain/notes/a.md"
  printf -- '---\ntitle: B\n---\nтекст\n' > "$T/brain/notes/b.md"
  git -C "$T/brain" init -q && git -C "$T/brain" -c user.email=t@t -c user.name=t add -A \
    && git -C "$T/brain" -c user.email=t@t -c user.name=t commit -qm init
  # Стъб: пише cortex.html в корена на подадената папка, както истинският генератор.
  printf '#!/bin/bash\nls "$1"/notes > "$1/cortex.html"\necho "✓ wrote $1/cortex.html  (2 notes · 1 links · 0 dead)"\n' > "$T/gen"
  printf '#!/bin/bash\necho boom >&2; exit 3\n' > "$T/gen-fail"
}
run(){ CORTEX_BRAIN="$T/brain" CORTEX_TOOL="${TOOL_STUB:-$T/gen}" CORTEX_WWW="$T/www" \
       HOMELAB_RUNTIME="$T/rt" CORTEX_IGNORE_WINDOW="${IGN-1}" bash "$SCRIPT"; }
teardown(){ rm -rf "$T"; }

echo "cortex-navigator"

setup
run; eq "успех → изход 0" 0 "$?"
has "публикува index.html с бележките" "a.md" "$(cat "$T/www/index.html" 2>/dev/null)"
[ -e "$T/brain/cortex.html" ] && bad "мозъкът остава непипнат" "cortex.html в мозъка" || ok "мозъкът остава непипнат"
eq "git статусът на мозъка е чист" "" "$(git -C "$T/brain" status --porcelain)"
has "логва броя бележки" "2 notes" "$(cat "$T/rt/logs/cortex-navigator.log")"
eq "страницата е четима за сървъра (644)" "644" "$(stat -c %a "$T/www/index.html")"
teardown

setup
echo "СТАРА" > "$T/www/index.html"
TOOL_STUB="$T/gen-fail" run; eq "провал на генератора → изход 1" 1 "$?"
eq "старата страница остава" "СТАРА" "$(cat "$T/www/index.html")"
has "провалът се логва" "ПРОВАЛ" "$(cat "$T/rt/logs/cortex-navigator.log")"
teardown

setup
printf 'конфликт\n' > "$T/brain/notes/a.sync-conflict-20260930.md"
run
case "$(cat "$T/www/index.html")" in *sync-conflict*) bad "Syncthing конфликтите не влизат" "влязоха" ;; *) ok "Syncthing конфликтите не влизат" ;; esac
teardown

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
