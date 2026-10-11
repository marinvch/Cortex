#!/bin/bash
# Тестове за monitor/cortex-release-check.sh. Фикстура: bare „upstream“ репо и негов
# клонинг — без мрежа, без истинския ~/ai-os, без MQTT (notify е стъб).
set -uo pipefail
. "$(dirname "$0")/lib.sh"

SCRIPT="$REPO/monitor/cortex-release-check.sh"
G=(git -c user.email=t@t -c user.name=t -c init.defaultBranch=master)

setup(){ # $1 = версия в upstream при клонирането
  T="$(mktemp -d)"
  "${G[@]}" init -q --bare "$T/up.git"
  "${G[@]}" clone -q "$T/up.git" "$T/work" 2>/dev/null
  echo "$1" > "$T/work/VERSION"
  "${G[@]}" -C "$T/work" add VERSION && "${G[@]}" -C "$T/work" commit -qm v
  "${G[@]}" -C "$T/work" push -q origin HEAD:master
  "${G[@]}" clone -q "$T/up.git" "$T/local"
  printf '#!/bin/bash\necho "$@" >> "%s/notified"\n' "$T" > "$T/notify"; chmod +x "$T/notify"
}
bump(){ # публикува нова версия в upstream
  echo "$1" > "$T/work/VERSION"
  "${G[@]}" -C "$T/work" commit -qam "v$1" && "${G[@]}" -C "$T/work" push -q origin HEAD:master
}
run(){ CORTEX_REPO="$T/local" CORTEX_NOTIFY="$T/notify" HOMELAB_RUNTIME="$T/rt" \
       CORTEX_IGNORE_WINDOW=1 bash "$SCRIPT"; }
teardown(){ rm -rf "$T"; }

echo "cortex-release-check"

setup 2.41.1
run; eq "еднаква версия → изход 0" 0 "$?"
[ -e "$T/notified" ] && bad "еднаква версия мълчи" "$(cat "$T/notified")" || ok "еднаква версия мълчи"
has "еднаква версия се логва" "актуално" "$(cat "$T/rt/logs/cortex-release.log")"
teardown

setup 2.41.1; bump 2.42.0
run
has "нова версия → известие с новата" "2.42.0" "$(cat "$T/notified" 2>/dev/null)"
has "известието казва и текущата" "2.41.1" "$(cat "$T/notified" 2>/dev/null)"
has "известието е ISSUE_FOUND" "ISSUE_FOUND" "$(cat "$T/notified" 2>/dev/null)"
has "известието носи етикет cortex-release" "cortex-release" "$(cat "$T/notified" 2>/dev/null)"
has "и брой commit-и назад" "1 commit" "$(cat "$T/notified" 2>/dev/null)"
eq "работното дърво не е пипнато" "2.41.1" "$(cat "$T/local/VERSION")"
teardown

setup 2.41.1; bump 2.40.0   # upstream назад (напр. revert) — не е новина
run
[ -e "$T/notified" ] && bad "по-стар upstream мълчи" "$(cat "$T/notified")" || ok "по-стар upstream мълчи"
teardown

setup 2.9.0; bump 2.10.0    # sort -V, не лексикографско сравнение
run
has "2.10.0 > 2.9.0" "2.10.0" "$(cat "$T/notified" 2>/dev/null)"
teardown

setup 2.41.1
git -C "$T/local" remote set-url origin "$T/няма-такова.git"
run; eq "провален fetch → изход 0" 0 "$?"
[ -e "$T/notified" ] && bad "провален fetch не буди" "$(cat "$T/notified")" || ok "провален fetch не буди"
has "провален fetch се логва" "ПРОВАЛ: git fetch" "$(cat "$T/rt/logs/cortex-release.log")"
teardown

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
