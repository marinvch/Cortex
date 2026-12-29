# checks-hooks — the two scripts the loop's `checks` row stamps (ADR 0034).
#
# run-tests.sh is the TaskCompleted hook: it runs the repo's one-shot test command and keeps the task
# open (exit 2) when the command fails. check-on-stop.sh is the Stop hook: it runs the fast check, and
# only when the working tree changed since its last pass in this session, because Stop fires after
# every response and a turn that only answered a question must cost nothing.
#
# Both read their input without jq, which a stock Windows machine lacks; every case runs twice, once
# with jq taken away. The fixtures are real git repos, because "changed" is read from git.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

TESTS_SRC="$REPO_ROOT/templates/loop/run-tests.sh"
STOP_SRC="$REPO_ROOT/templates/loop/check-on-stop.sh"
F="$WORK/checks"
mkdir -p "$F"

# Render the way /setup-repo will: the command in place of its placeholder. Bash replacement rather
# than sed, so a command holding `|`, `#` or `&` arrives unchanged.
render() { # src placeholder command out
  local text
  text="$(cat "$1")"
  printf '%s\n' "${text//"{{$2}}"/$3}" > "$4"
}
# The same script with jq hidden, so the sed fallback is what reads the input.
nojq() { # in out
  sed 's/if command -v jq >\/dev\/null 2>&1; then/if false; then/' "$1" > "$2"
}

[ -f "$TESTS_SRC" ] || _fail "templates/loop/run-tests.sh exists"
[ -f "$STOP_SRC" ] || _fail "templates/loop/check-on-stop.sh exists"

# --- run-tests.sh -------------------------------------------------------------------------------------

P="$F/proj"
mkrepo "$P"
printf 'x\n' > "$P/marker"

render "$TESTS_SRC" TEST 'test -f marker' "$F/tests-pass.sh"
render "$TESTS_SRC" TEST 'echo "1 failing: adds numbers"; false' "$F/tests-fail.sh"
nojq "$F/tests-pass.sh" "$F/tests-pass-nojq.sh"
nojq "$F/tests-fail.sh" "$F/tests-fail-nojq.sh"

assert_eq "" "$(grep -n '{{' "$F/tests-pass.sh")" "run-tests: the rendered hook holds no placeholder"

task='{"session_id":"s1","hook_event_name":"TaskCompleted","task_id":"3","task_subject":"Add the totals row"}'
# tests_hook <script> <json> -> "<exit>|<stderr>"
tests_hook() {
  local err rc
  err="$(cd "$F" && printf '%s' "$2" | CLAUDE_PROJECT_DIR="$P" bash "$1" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

for mode in "" "-nojq"; do
  out="$(tests_hook "$F/tests-pass$mode.sh" "$task")"
  assert_eq "0" "${out%%|*}" "run-tests$mode: passing tests let the task close"
  out="$(tests_hook "$F/tests-fail$mode.sh" "$task")"
  assert_eq "2" "${out%%|*}" "run-tests$mode: failing tests keep the task open with exit 2"
  assert_contains "$out" "1 failing: adds numbers" "run-tests$mode: the test output reaches Claude on stderr"
  assert_contains "$out" "Add the totals row" "run-tests$mode: the message names the task that stays open"
  out="$(tests_hook "$F/tests-fail$mode.sh" '')"
  assert_eq "2" "${out%%|*}" "run-tests$mode: input it cannot read does not wave failing tests through"
done
# The command runs in the project, not wherever Claude Code started the hook.
out="$(tests_hook "$F/tests-pass.sh" "$task")"
assert_eq "0" "${out%%|*}" "run-tests: the command runs in CLAUDE_PROJECT_DIR"

# --- check-on-stop.sh ---------------------------------------------------------------------------------

S="$F/stop"
mkrepo "$S"
printf 'one\n' > "$S/app.js"
git -C "$S" add app.js && git -C "$S" commit -q -m "app"
COUNT="$F/runs"
RED="$F/red"   # outside the repo, so turning the check red is not itself a change to the tree
: > "$COUNT"

render "$STOP_SRC" FAST_CHECK "echo run >> \"$COUNT\"; if [ -f \"$RED\" ]; then echo \"app.js(1,1): error TS2304: Cannot find name 'x'.\"; exit 1; fi" "$F/stop.sh"
nojq "$F/stop.sh" "$F/stop-nojq.sh"
assert_eq "" "$(grep -n '{{' "$F/stop.sh")" "check-on-stop: the rendered hook holds no placeholder"

stop_json() { # session active
  printf '{"session_id":"%s","hook_event_name":"Stop","stop_hook_active":%s,"last_assistant_message":"done"}' "$1" "$2"
}
# stop_hook <script> <dir> <json> -> "<exit>|<stderr>"
stop_hook() {
  local err rc
  err="$(cd "$F" && printf '%s' "$3" | CLAUDE_PROJECT_DIR="$2" bash "$1" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}
runs() { wc -l < "$COUNT" | tr -d ' '; }

for mode in "" "-nojq"; do
  H="$F/stop$mode.sh"
  sess="a$mode"
  git -C "$S" checkout -q -- . && git -C "$S" clean -qfd
  rm -rf "$S/.git/cortex"   # both modes end on the same tree; the empty-input case shares one record
  rm -f "$RED"
  : > "$COUNT"

  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "0|0" "${out%%|*}|$(runs)" "check-on-stop$mode: a clean tree on the first turn runs nothing"

  printf 'two\n' > "$S/app.js"
  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "0|1" "${out%%|*}|$(runs)" "check-on-stop$mode: a changed tree runs the check, and a pass ends the turn"

  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "0|1" "${out%%|*}|$(runs)" "check-on-stop$mode: a turn that changed nothing runs nothing"

  touch "$RED"
  printf 'three\n' > "$S/app.js"
  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "2|2" "${out%%|*}|$(runs)" "check-on-stop$mode: a failing check sends Claude back with exit 2"
  assert_contains "$out" "TS2304" "check-on-stop$mode: the check's output reaches Claude on stderr"

  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" true)")"
  assert_eq "2|2" "${out%%|*}|$(runs)" "check-on-stop$mode: still red and unchanged while continuing, it blocks again without re-running"

  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "0|2" "${out%%|*}|$(runs)" "check-on-stop$mode: a new turn that changed nothing is not held to the old failure"

  rm -f "$RED"
  printf 'four\n' > "$S/app.js"
  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" true)")"
  assert_eq "0|3" "${out%%|*}|$(runs)" "check-on-stop$mode: a fix re-runs the check and lets the turn end"

  printf 'new\n' > "$S/util.js"
  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "0|4" "${out%%|*}|$(runs)" "check-on-stop$mode: a new untracked file counts as a change"

  printf 'newer\n' > "$S/util.js"
  out="$(stop_hook "$H" "$S" "$(stop_json "$sess" false)")"
  assert_eq "0|5" "${out%%|*}|$(runs)" "check-on-stop$mode: so does an edit to an untracked file"

  out="$(stop_hook "$H" "$S" "$(stop_json "other$mode" false)")"
  assert_eq "0|6" "${out%%|*}|$(runs)" "check-on-stop$mode: another session with a dirty tree checks once"

  out="$(stop_hook "$H" "$S" '')"
  assert_eq "0|7" "${out%%|*}|$(runs)" "check-on-stop$mode: input it cannot read still runs the check"
done

assert_eq "" "$(git -C "$S" status --porcelain --untracked-files=all | grep -v -e 'app.js' -e 'util.js')" \
  "check-on-stop: what it records lives under the git dir, never in the working tree"

# A check that writes into the tree (an emitted file, a cache nobody ignored) must not set itself off:
# the record is taken after the check ran, so the next turn that changed nothing runs nothing.
render "$STOP_SRC" FAST_CHECK "echo run >> \"$COUNT\"; date +%s%N > \"\$CLAUDE_PROJECT_DIR/emitted.txt\"" "$F/stop-writes.sh"
git -C "$S" checkout -q -- . && git -C "$S" clean -qfd
: > "$COUNT"
printf 'six\n' > "$S/app.js"
out="$(stop_hook "$F/stop-writes.sh" "$S" "$(stop_json w false)")"
assert_eq "0|1" "${out%%|*}|$(runs)" "check-on-stop: a changed tree runs a check that writes a file"
out="$(stop_hook "$F/stop-writes.sh" "$S" "$(stop_json w false)")"
assert_eq "0|1" "${out%%|*}|$(runs)" "check-on-stop: what the check itself wrote is not a change on the next turn"

# A turn that commits its change leaves a clean tree; the commit is still a change to check.
git -C "$S" checkout -q -- . && git -C "$S" clean -qfd
rm -f "$RED"
: > "$COUNT"
out="$(stop_hook "$F/stop.sh" "$S" "$(stop_json c false)")"
assert_eq "0|0" "${out%%|*}|$(runs)" "check-on-stop: a clean tree records the session's starting point"
printf 'five\n' > "$S/app.js"
git -C "$S" add app.js && git -C "$S" commit -q -m "five"
out="$(stop_hook "$F/stop.sh" "$S" "$(stop_json c false)")"
assert_eq "0|1" "${out%%|*}|$(runs)" "check-on-stop: a commit made during the turn counts as a change"

# A command this machine does not have is not a failure of the code: the turn ends, the person is told,
# and an unchanged tree does not repeat it (#777).
render "$STOP_SRC" FAST_CHECK "echo run >> \"$COUNT\"; no-such-runner-xyz run lint" "$F/stop-absent.sh"
: > "$COUNT"
printf 'absent\n' > "$S/app.js"
out="$(cd "$F" && printf '%s' "$(stop_json absent false)" | CLAUDE_PROJECT_DIR="$S" bash "$F/stop-absent.sh" 2>/dev/null)"; rc=$?
assert_eq "0|1" "$rc|$(runs)" "check-on-stop: a command that is not installed does not send Claude back"
said="$(printf '%s' "$out" | node -e 'let t="";process.stdin.on("data",(d)=>t+=d).on("end",()=>console.log(JSON.parse(t).systemMessage))')"
assert_contains "$said" "did not run" "check-on-stop: the person is told that nothing was checked"
out="$(stop_hook "$F/stop-absent.sh" "$S" "$(stop_json absent false)")"
assert_eq "0|1" "${out%%|*}|$(runs)" "check-on-stop: an unchanged tree does not say it twice"
printf 'absent again\n' > "$S/app.js"
out="$(stop_hook "$F/stop.sh" "$S" "$(stop_json absent false)")"
assert_eq "0|2" "${out%%|*}|$(runs)" "check-on-stop: once the command is there, the next change is checked"

# Outside a git repo nothing says what changed, so the check runs every time rather than never.
N="$F/nogit"
mkdir -p "$N"
: > "$COUNT"
out="$(stop_hook "$F/stop.sh" "$N" "$(stop_json n false)")"
out="$(stop_hook "$F/stop.sh" "$N" "$(stop_json n false)")"
assert_eq "0|2" "${out%%|*}|$(runs)" "check-on-stop: outside a git repo it checks on every turn"
