#!/usr/bin/env bash
# Runs this repo's tests when a task is marked complete, and keeps the task open if they fail.
# ADR 0034 holds the reasoning; the command is the one-shot test script the index found, because a
# watch script never returns and would hold the task until the hook timed out.
#
# TaskCompleted fires when an agent marks a task completed through the TaskUpdate tool, or when an
# agent-team teammate ends its turn with tasks in progress. A Cortex team role is a subagent, and a
# subagent finishing does not fire it, so this holds the main session's own tasks only. The Stop
# hook, check-on-stop.sh, covers a session that never uses the task tools.
#
# Exit 2 keeps the task open and hands stderr to Claude as the reason. Any other failure here would
# let the task close, so input this cannot read is not a reason to skip the tests: they run anyway.
set -uo pipefail

input=$(cat)
if command -v jq >/dev/null 2>&1; then
  subject=$(printf '%s' "$input" | jq -r '.task_subject // empty' 2>/dev/null)
else
  subject=$(printf '%s' "$input" | sed -n 's/.*"task_subject"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
fi
[ -n "${subject:-}" ] || subject="this task"

cd "${CLAUDE_PROJECT_DIR:-.}" || {
  echo "run-tests: cannot enter the project directory, so \"$subject\" stays open." >&2
  exit 2
}

run_tests() {
{{TEST}}
}

if out=$(run_tests 2>&1); then
  exit 0
fi
# The tail is what names the failures; a whole suite's log would bury them.
printf '%s\n' "$out" | tail -n 120 >&2
echo "run-tests: the tests failed, so \"$subject\" stays open. Fix them, then mark it complete again." >&2
exit 2
