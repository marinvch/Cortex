#!/usr/bin/env bash
# Asks once in a session for a memory entry, when work was committed and nothing was written to
# .cortex/memory/. ADR 0039 holds the reasoning.
#
# It proposes and never writes: the folder is committed, so every teammate and every agent reads it, and
# what goes in is the developer's to say. Two events run it. SessionStart notes the time. Stop, which
# fires after every response, looks for commits this person made since then, and stays silent unless all
# of these hold: a commit, no tracked file still being edited, no memory file written since the start, and
# not asked before in this session.
#
# It must never hold a session up. Anything it cannot read, and a run in CI, ends in silence with exit 0.
# Exit 2 on Stop is the one way to hand Claude a message, and it is used at most once.
set -uo pipefail

[ -n "${CI:-}" ] && exit 0
input=$(cat)
field() { printf '%s' "$input" | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1; }
event=$(field hook_event_name)
# The id names a file, so only a safe spelling of it is used.
session=$(field session_id | tr -cd 'A-Za-z0-9_-')
[ -n "$session" ] || exit 0

cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null || exit 0
[ -d .cortex ] || exit 0
dir=$(git rev-parse --git-path cortex/memory 2>/dev/null) || exit 0
mkdir -p "$dir" 2>/dev/null || exit 0
start="$dir/$session"

# A resumed or compacted session keeps its id, and its first start is the one that counts.
if [ "$event" = SessionStart ]; then
  [ -f "$start" ] || date +%s > "$start"
  exit 0
fi

[ "$event" = Stop ] || exit 0
[ -f "$start" ] || exit 0
[ -f "$start.asked" ] && exit 0
printf '%s' "$input" | grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true' && exit 0

since=$(cat "$start")
case "$since" in ''|*[!0-9]*) exit 0 ;; esac
me=$(git config user.email) || exit 0
# The committer, so a teammate's commits that a pull brought in are not taken for this session's work.
commits=$(git log --no-merges --fixed-strings --since="@$since" --committer="<$me>" --format=%h 2>/dev/null | grep -c .)
[ "$commits" -gt 0 ] || exit 0
[ -z "$(git status --porcelain --untracked-files=no 2>/dev/null)" ] || exit 0
[ -z "$(find .cortex/memory -type f -newer "$start" 2>/dev/null | head -n 1)" ] || exit 0

: > "$start.asked" 2>/dev/null || exit 0
{
  echo "propose-memory: $commits commit(s) were made in this session, and .cortex/memory/ has no entry for them."
  echo "Is there something here the next person could not learn from the diff: a decision and its reason, a trap, an approach that failed?"
  echo "If so, show the user the entry in one to three lines and ask whether to save it. Save it only on a yes, with the cortex"
  echo "remember tool or /end-of-day-summary. If there is nothing, say nothing about this and end. You will not be asked again in this session."
} >&2
exit 2
