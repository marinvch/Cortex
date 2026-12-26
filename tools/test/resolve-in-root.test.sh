# resolve_in_root (tools/_cortex-lib.sh) on the paths its walk up used to answer wrongly.
#
# The walk to the deepest folder that exists carried the missing part along unread, so a `..` behind a
# missing folder and a link to a target that does not exist were both judged by the folder in front of
# them. cortex-rm.test.sh holds the ordinary escapes; core/test/paths.test.js the JS twin's.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there
. "$REPO_ROOT/tools/_cortex-lib.sh"

R="$WORK/guard/root"
mkdir -p "$R/notes" "$WORK/guard/outside"
printf 'x\n' > "$R/notes/a.md"

for p in "nope/../../x" "nope/../../outside/secret.md" "nope/deep/../../../outside/s" "nope/.." ".." "notes/.." "notes/a.md/../../../outside/s"; do
  assert_exit 1 "refused: $p" -- resolve_in_root "$R" "$p"
done
assert_eq "$(cd "$R" && pwd -P)/notes/a.md" "$(resolve_in_root "$R" "notes/../notes/a.md")" "a .. through a folder that exists is still resolved"
assert_eq "$(cd "$R" && pwd -P)/new/deep/n.md" "$(resolve_in_root "$R" "new/deep/n.md")" "and a new file in new folders still resolves"
assert_eq "$(cd "$R" && pwd -P)/a..b/..c.md" "$(resolve_in_root "$R" "a..b/..c.md")" "two dots inside a name are a name"

# Git Bash makes a real dangling link only when asked to; elsewhere the variable means nothing.
MSYS=winsymlinks:lnk ln -s "$WORK/guard/not-there" "$R/dangling" 2>/dev/null || true
if [ -L "$R/dangling" ]; then
  assert_exit 1 "a path through a link to nothing is refused, not judged by the folder the link is in" -- \
    resolve_in_root "$R" "dangling/x.md"
  assert_exit 1 "at any depth" -- resolve_in_root "$R" "dangling/a/b/x.md"
  assert_eq "$(cd "$R" && pwd -P)/dangling" "$(resolve_in_root "$R" "dangling")" "the link itself is inside the root, so it can be removed"
else
  echo "  skip  dangling link cases (this host made no link)"
fi
