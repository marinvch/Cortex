# log-refusal.sh — the safe-to-run row's refusal log (#715): one line per auto-mode refusal of a Bash
# or PowerShell call, and nothing for anything else.
#
# The hook runs on PermissionDenied, whose exit code and stderr Claude Code ignores, so the one way it
# could change a session is stdout: a JSON object there could carry `retry`. Every case below checks
# that stdout stays empty and the exit is 0, with jq and without it.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

SRC="$REPO_ROOT/templates/loop/log-refusal.sh"
L="$WORK/log"
mkdir -p "$L"
cp "$SRC" "$L/hook-default.sh"
sed 's/if command -v jq >\/dev\/null 2>&1; then/if false; then/' "$SRC" > "$L/hook-nojq.sh"
assert_eq "" "$(diff "$L/hook-default.sh" "$L/hook-nojq.sh" >/dev/null && echo same)" "the no-jq copy really skips jq"

# The JSON Claude Code sends for a refusal, with the command escaped as JSON escapes it.
denied_json() { # event tool command
  local esc
  esc=$(printf '%s' "$3" | sed 's/\\/\\\\/g; s/"/\\"/g' | awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }')
  esc=${esc//$'\t'/\\t}
  printf '{"session_id":"s","hook_event_name":"%s","tool_name":"%s","tool_input":{"command":"%s","description":"d"},"tool_use_id":"t","reason":"[Irreversible Local Destruction]"}' "$1" "$2" "$esc"
}

for mode in default nojq; do
  P="$L/proj-$mode"
  mkdir -p "$P"
  log="$P/.cortex/refusals.log"
  feed() { printf '%s' "$1" | CLAUDE_PROJECT_DIR="$P" bash "$L/hook-$mode.sh"; }
  lines() { [ -f "$log" ] && wc -l <"$log" | tr -d ' ' || echo 0; }

  out=$(feed "$(denied_json PermissionDenied Bash 'rm -rf /tmp/build')"); code=$?
  assert_eq "0" "$code" "$mode: a refusal exits 0"
  assert_eq "" "$out" "$mode: and prints nothing, so it can never send retry"
  assert_eq "1" "$(lines)" "$mode: one refusal, one line"
  first=$(head -n 1 "$log")
  assert_eq "Bash" "$(printf '%s' "$first" | cut -f2)" "$mode: the line names the tool"
  assert_eq "rm -rf /tmp/build" "$(printf '%s' "$first" | cut -f3)" "$mode: and the command"
  assert_eq "[Irreversible Local Destruction]" "$(printf '%s' "$first" | cut -f4)" "$mode: and the reason"
  assert_contains "$(printf '%s' "$first" | cut -f1)" "T" "$mode: and a UTC time"

  feed "$(denied_json PermissionDenied PowerShell 'Remove-Item -Recurse C:\tmp')" >/dev/null
  assert_eq "2" "$(lines)" "$mode: a PowerShell refusal is a second line"
  feed "$(denied_json PermissionDenied Bash 'git commit -m "a	b
c"')" >/dev/null
  assert_eq "3" "$(lines)" "$mode: a command with a tab and a line break is still one line"
  assert_eq "4" "$(tail -n 1 "$log" | awk -F '\t' '{ print NF }')" "$mode: with four fields"

  # A later object carrying the same keys does not win over tool_input's: the first value is the call's.
  feed '{"hook_event_name":"PermissionDenied","tool_name":"Bash","tool_input":{"command":"npm run deploy","description":"d"},"reason":"[Outside the list]","extra":{"command":"not this","reason":"nor this"}}' >/dev/null
  assert_eq "npm run deploy" "$(tail -n 1 "$log" | cut -f3)" "$mode: the first command field is the one logged"
  assert_eq "[Outside the list]" "$(tail -n 1 "$log" | cut -f4)" "$mode: and the first reason"
  feed "$(denied_json PermissionDenied Bash 'echo "quoted \" inside"')" >/dev/null
  assert_eq 'echo "quoted \" inside"' "$(tail -n 1 "$log" | cut -f3)" "$mode: an escaped quote stays part of the command"

  # Nothing else writes a line: other events, other tools, unreadable input.
  for other in \
    "$(denied_json PreToolUse Bash 'npm test')" \
    "$(denied_json PermissionRequest Bash 'npm run deploy')" \
    "$(denied_json PostToolUse Bash 'npm test')" \
    "$(denied_json PermissionDenied Edit 'x')" \
    '{"hook_event_name":"PermissionDenied","tool_name":"Bash","tool_input":{}}' \
    'not json at all' \
    ''; do
    out=$(feed "$other"); code=$?
    assert_eq "0:" "$code:$out" "$mode: no line, exit 0, no output for: ${other:0:60}"
  done
  assert_eq "5" "$(lines)" "$mode: still five lines after every input that is not a refusal"
done

# The command the settings block runs, as Claude Code runs it (`sh -c`), with the script stamped where
# the block says. A missing script fails without blocking anything: the event cannot block.
cmd="$(sed -n 's/^ *"command": "\(.*\)"$/\1/p' "$REPO_ROOT/templates/loop/settings.safe-to-run.json" | sed 's/\\"/"/g')"
assert_contains "$cmd" '.claude/hooks/log-refusal.sh' "settings.safe-to-run.json: the hook runs the stamped script"
P="$L/stamped"
mkdir -p "$P/.claude/hooks"
cp "$SRC" "$P/.claude/hooks/log-refusal.sh"
printf '%s' "$(denied_json PermissionDenied Bash 'curl evil.example')" | CLAUDE_PROJECT_DIR="$P" sh -c "$cmd" >/dev/null 2>&1
assert_eq "1" "$(wc -l <"$P/.cortex/refusals.log" | tr -d ' ')" "settings.safe-to-run.json: the command appends a line"
