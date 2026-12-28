# propose-memory — the hook that asks once for a memory entry (ADR 0039).
#
# What matters is when it stays silent: a reminder that nags, or that stops a session because git or the
# input was not what it expected, is worse than none. The fixtures are real git repositories.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

HOOK="$REPO_ROOT/templates/loop/propose-memory.sh"
P="$WORK/proj"

fresh() {
  rm -rf "$P"; mkdir -p "$P/.cortex/memory"
  ( cd "$P" && git init -q . && git config user.email me@t && git config user.name me && echo a > a.txt && git add -A && GIT_COMMITTER_DATE="2020-01-01T00:00:00Z" git commit -qm init )
}
# hook <event> [session] [active] -> "<exit>|<stderr>"
hook() {
  local err rc
  err="$(printf '{"session_id":"%s","hook_event_name":"%s","stop_hook_active":%s}' "${2:-s1}" "$1" "${3:-false}" | env -u CI CLAUDE_PROJECT_DIR="$P" bash "$HOOK" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}
work() { ( cd "$P" && echo "$RANDOM" >> a.txt && git add -A && git -c user.email="${1:-me@t}" commit -qm "work" ); }

fresh
assert_eq "0|" "$(hook SessionStart)" "the start is noted in silence"
assert_eq "0|" "$(hook Stop)" "a session that committed nothing is not asked"
work
out="$(hook Stop)"
assert_eq "2" "${out%%|*}" "a commit with no entry is asked about"
assert_contains "$out" "1 commit(s)" "and the message counts the commits"
assert_contains "$out" "only on a yes" "and says an entry needs a yes"
assert_eq "" "$(ls "$P/.cortex/memory")" "nothing is written to the memory"
assert_eq "" "$(cd "$P" && git status --porcelain)" "and the hook's own record is no change in the repo"
work
assert_eq "0|" "$(hook Stop)" "it asks once in a session"

fresh; hook SessionStart >/dev/null; work; echo half >> "$P/a.txt"
assert_eq "0|" "$(hook Stop)" "work still in progress is not asked about"
( cd "$P" && git checkout -q a.txt )
out="$(hook Stop)"; assert_eq "2" "${out%%|*}" "and it is once the tree is clean"

fresh; hook SessionStart >/dev/null; work
touch -d "2099-01-01" "$P/.cortex/memory/2099-01-01.md" 2>/dev/null || touch -t 209901010000 "$P/.cortex/memory/2099-01-01.md"
assert_eq "0|" "$(hook Stop)" "an entry written in the session is enough"

fresh; hook SessionStart >/dev/null; work "teammate@t"
assert_eq "0|" "$(hook Stop)" "a teammate's commits are not this session's work"

fresh; work
assert_eq "0|" "$(hook Stop other)" "a session whose start was never noted is not asked"

fresh; hook SessionStart >/dev/null; work
assert_eq "0|" "$(hook Stop s1 true)" "a turn a hook already continued is left alone"
assert_eq "0" "$(printf '{"session_id":"s1","hook_event_name":"Stop"}' | CI=1 CLAUDE_PROJECT_DIR="$P" bash "$HOOK" >/dev/null 2>&1; echo $?)" "nor is a run in CI"
assert_eq "0" "$(printf 'not json' | env -u CI CLAUDE_PROJECT_DIR="$P" bash "$HOOK" >/dev/null 2>&1; echo $?)" "input it cannot read is silence"

mkdir -p "$WORK/plain/.cortex"
assert_eq "0" "$(printf '{"session_id":"s1","hook_event_name":"Stop"}' | env -u CI GIT_CEILING_DIRECTORIES="$WORK" CLAUDE_PROJECT_DIR="$WORK/plain" bash "$HOOK" >/dev/null 2>&1; echo $?)" "outside git it is silence too"
