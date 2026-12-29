#!/usr/bin/env bash
# Runs this repo's fast check (the typecheck, else the linter) before Claude ends a turn that changed
# code, and sends Claude back if it fails. ADR 0034 holds the reasoning.
#
# Stop fires after every response, a question answered included, so this must cost nothing on a turn
# that changed nothing. It fingerprints the working tree from git and runs the check only when the
# fingerprint differs from the one it last recorded for this session. The record lives under the git
# dir, keyed by session_id, so it never shows up as a change itself and survives /clear and a resumed
# session; a new session id costs one extra check, never a missed one.
#
# It never runs the test suite: that is run-tests.sh, at task completion. Exit 2 sends Claude back
# with stderr as the reason; after eight continuations in a row Claude Code ends the turn anyway, so
# a check that cannot pass does not loop forever and this does not count blocks itself.
#
# A command that is not installed on this machine (exit 127) is not a failure of the code, and Claude
# cannot fix it by editing. The turn ends, and the person is told that nothing was checked.
set -uo pipefail

input=$(cat)
if command -v jq >/dev/null 2>&1; then
  session=$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)
  active=$(printf '%s' "$input" | jq -r '.stop_hook_active // false' 2>/dev/null)
else
  session=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
  if printf '%s' "$input" | grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then active=true; else active=false; fi
fi
# The id names a file, so only a safe spelling of it is used.
session=$(printf '%s' "${session:-}" | tr -cd 'A-Za-z0-9_-')
[ -n "$session" ] || session=unknown

cd "${CLAUDE_PROJECT_DIR:-.}" || {
  echo "check-on-stop: cannot enter the project directory, so the fast check could not run." >&2
  exit 2
}

run_check() {
{{FAST_CHECK}}
}

# The record takes the fingerprint AFTER the check ran: a check that writes into the tree (a build
# cache, emitted files) would otherwise change it itself, and every later turn would run it again.
check() { # record-file
  local out rc
  out=$(run_check 2>&1)
  rc=$?
  if [ "$rc" -eq 0 ]; then
    [ -n "$1" ] && printf '%s pass\n' "$(fingerprint)" > "$1"
    return 0
  fi
  if [ "$rc" -eq 127 ]; then
    [ -n "$1" ] && printf '%s skip\n' "$(fingerprint)" > "$1"
    printf '%s\n' "$out" | tail -n 20 >&2
    printf '%s\n' '{"systemMessage":"The fast check did not run: a command it needs is not installed on this machine (exit 127), so this turn was not checked. Install it, or change the command in .claude/hooks/check-on-stop.sh."}'
    return 0
  fi
  [ -n "$1" ] && printf '%s fail\n' "$(fingerprint)" > "$1"
  printf '%s\n' "$out" | tail -n 120 >&2
  echo "check-on-stop: the fast check failed on the code this turn changed. Fix it before ending the turn." >&2
  return 2
}

# Outside a git repo nothing says what changed, so the check runs on every turn rather than never.
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  check ""
  exit $?
fi

# HEAD, the diff against it, and every untracked file by name and content: a commit, an edit and a
# new file all move the fingerprint, and an unchanged tree keeps it.
fingerprint() {
  {
    git rev-parse --verify -q HEAD
    git diff HEAD --binary 2>/dev/null || git diff --binary
    git ls-files --others --exclude-standard
    git ls-files --others --exclude-standard -z | xargs -0 git hash-object -- 2>/dev/null
  } | git hash-object --stdin
}

dir=$(git rev-parse --git-path cortex/checks)
mkdir -p "$dir" 2>/dev/null
record="$dir/$session"
now=$(fingerprint)

if [ -f "$record" ]; then
  read -r was result < "$record"
  if [ "$was" = "$now" ]; then
    # Nothing changed since the last check. A failure Claude is still continuing from stays a
    # failure; a new turn that changed nothing is not held to it.
    if [ "$result" = fail ] && [ "$active" = true ]; then
      echo "check-on-stop: the fast check is still failing and nothing changed since it failed." >&2
      exit 2
    fi
    exit 0
  fi
else
  # The first turn this session has seen: a tree that matches HEAD has nothing of this session's in it.
  if [ -z "$(git status --porcelain --untracked-files=all 2>/dev/null)" ]; then
    printf '%s pass\n' "$now" > "$record"
    exit 0
  fi
fi

check "$record"
exit $?
