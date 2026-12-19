#!/usr/bin/env bash
# Appends one line to .cortex/refusals.log each time auto mode refuses a Bash or PowerShell call, so a
# pilot can count what the agent tried outside the commands it may run. It runs from the
# PermissionDenied hook /setup-repo merged into .claude/settings.json when the developer said yes to
# the refusal log. The log is gitignored: it is this machine's record, not the repo's.
#
# What it sees is what the event sees. The hooks page: PermissionDenied "Runs when the auto mode
# classifier denies a tool call", and "The hook doesn't run when you deny a permission dialog, when a
# `PreToolUse` hook blocks a call, or when a `deny` rule matches."
# (https://code.claude.com/docs/en/hooks#permissiondenied). So a deny rule's refusals are not here.
#
# One line per refusal, tab-separated: the UTC time, the tool, the command with its tabs and line
# breaks turned into spaces, and the reason auto mode gave.
#
# It never changes a decision. It always exits 0 and prints nothing to stdout, so it can never send
# `retry`, and input it cannot read, or a call that is not Bash or PowerShell, writes no line.
set -u

input=$(cat 2>/dev/null) || exit 0
[ -n "$input" ] || exit 0

if command -v jq >/dev/null 2>&1; then
  event=$(printf '%s' "$input" | jq -r '.hook_event_name // empty | strings' 2>/dev/null) || exit 0
  tool=$(printf '%s' "$input" | jq -r '.tool_name // empty | strings' 2>/dev/null) || exit 0
  cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty | strings' 2>/dev/null) || exit 0
  reason=$(printf '%s' "$input" | jq -r '.reason // empty | strings' 2>/dev/null) || exit 0
  # A Windows jq ends its output with CRLF, and $(...) strips only the LF.
  event=${event%$'\r'} tool=${tool%$'\r'} cmd=${cmd%$'\r'} reason=${reason%$'\r'}
else
  # The first value of a string field, escaped quotes included, then the JSON escapes undone. The
  # first, not the last: tool_input comes before anything else that may carry the same key.
  field() {
    local v
    v=$(printf '%s' "$input" | tr '\n' ' ' \
      | grep -oE '"'"$1"'"[[:space:]]*:[[:space:]]*"([^"\\]|\\.)*"' | head -n 1 \
      | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*"//; s/"$//')
    v=${v//\\\\/$'\001'}
    v=${v//\\n/ }
    v=${v//\\t/ }
    v=${v//\\\"/\"}
    v=${v//$'\001'/\\}
    printf '%s' "$v"
  }
  event=$(field hook_event_name)
  tool=$(field tool_name)
  cmd=$(field command)
  reason=$(field reason)
fi

[ "$event" = "PermissionDenied" ] || exit 0
case "$tool" in
  Bash | PowerShell) ;;
  *) exit 0 ;;
esac
[ -n "$cmd" ] || exit 0

flat() { printf '%s' "$1" | tr '\t\r\n' '   '; }
dir="${CLAUDE_PROJECT_DIR:-.}/.cortex"
mkdir -p "$dir" 2>/dev/null || exit 0
printf '%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$tool" "$(flat "$cmd")" "$(flat "$reason")" \
  >>"$dir/refusals.log" 2>/dev/null
exit 0
