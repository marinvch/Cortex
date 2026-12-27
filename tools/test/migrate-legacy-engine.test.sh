# /migrate-legacy-engine removes the engine's files and nothing of the team's.
#
# .github/agents, .github/instructions and .github/skills are where Copilot keeps a team's own files
# (ADR 0031). The ritual took the folder as proof of the engine and ran `rm -rf` on it. The property
# here is that a file the engine did not write is still there afterwards, whichever folder it shares.
# The backup and removal commands are run as the skill prints them, not as this test remembers them.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

SKILL="$REPO_ROOT/skills/migrate-legacy-engine/SKILL.md"
TOOL="$REPO_ROOT/skills/migrate-legacy-engine/engine-files.mjs"
R="$WORK/моят проект"
mkdir -p "$R/.github/agents" "$R/.github/skills/наш-skill" "$R/.github/instructions" "$R/.github/ai-os/memory" \
  "$R/.github/workflows" "$R/.vscode" "$R/.ai-os/mcp-server"

printf 'Explore the codebase.\n' > "$R/.github/agents/codebase-explorer.agent.md"
printf 'Break a feature into tasks.\r\n' > "$R/.github/instructions/tasks.instructions.md"
printf 'Changed by the team since.\n' > "$R/.github/agents/edited.agent.md"
printf 'Call get_session_context first.\n' > "$R/.github/agents/unlisted.agent.md"
printf 'Our own release agent.\n' > "$R/.github/agents/release.agent.md"
printf 'Our own copy of an engine text.\n' > "$R/.github/agents/copied.agent.md"
: > "$R/.github/agents/empty.agent.md"
printf 'Нашите правила за преглед.\n' > "$R/.github/skills/наш-skill/SKILL.md"
printf 'Our API rules.\n' > "$R/.github/instructions/api rules.instructions.md"
printf '{"title":"a fact"}\n' > "$R/.github/ai-os/memory/memory.jsonl"
printf 'someone put this here\n' > "$R/.github/ai-os/team-notes.md"
printf 'server\n' > "$R/.ai-os/mcp-server/index.js"
printf 'on: push\n' > "$R/.github/workflows/ci.yml"
printf '{}\n' > "$R/.vscode/settings.json"

h1="$(sha256sum < "$R/.github/agents/codebase-explorer.agent.md" | cut -d' ' -f1)"
h2="$(printf 'Break a feature into tasks.\n' | sha256sum | cut -d' ' -f1)"
h3="$(sha256sum < "$R/.github/agents/release.agent.md" | cut -d' ' -f1)"
h4="$(sha256sum < "$R/.github/agents/copied.agent.md" | cut -d' ' -f1)"
h5="$(sha256sum < /dev/null | cut -d' ' -f1)"
# Both kinds of key are the engine's own. It recorded what it WROTE under the absolute path of the
# machine it ran on. Then its sync step added every *.agent.md, *.prompt.md and *.instructions.md it
# FOUND under .github/, the team's included, under a repo-relative path.
cat > "$R/.github/ai-os/manifest.json" <<JSON
{ "files": [".github/agents/codebase-explorer.agent.md", ".github/agents/edited.agent.md", ".github/agents/release.agent.md"],
  "hashes": { "C:\\\\old\\\\.github\\\\agents\\\\codebase-explorer.agent.md": "$h1",
              "/home/dev/old/.github/instructions/tasks.instructions.md": "$h2",
              ".github/agents/release.agent.md": "$h3",
              "/home/dev/old/.github/agents/original.agent.md": "$h4",
              "/home/dev/old/.github/copilot/empty.prompt.md": "$h5" } }
JSON

before="$(cd "$R" && find . -type f | sort | cksum)"
report="$(node "$TOOL" "$R")"
list="$(node "$TOOL" "$R" --list)"
assert_eq "$before" "$(cd "$R" && find . -type f | sort | cksum)" "judging the files changes none of them"

assert_contains "$list" ".github/agents/codebase-explorer.agent.md" "a file unchanged since the engine wrote it is the engine's"
assert_contains "$list" ".github/instructions/tasks.instructions.md" "also when the checkout turned its line endings into CRLF"
assert_contains "$list" ".ai-os/mcp-server/index.js" "and so is the engine's own server"
for kept in edited.agent.md unlisted.agent.md release.agent.md copied.agent.md empty.agent.md "api rules" "наш-skill" team-notes.md ci.yml settings.json; do
  assert_not_contains "$list" "$kept" "$kept is never on the delete list"
done
ask="$(printf '%s\n' "$report" | sed -n '/^Ask about/,/^The team/p')"
assert_contains "$ask" "edited.agent.md" "an engine file the team changed is a question"
assert_contains "$ask" "unlisted.agent.md" "and so is a file that only names the engine"
assert_contains "$ask" "team-notes.md" "and a file somebody put in the engine's directory"
assert_contains "$ask" "release.agent.md" "and a team's file the engine only listed, though the manifest holds its hash"

# The list is one path per line, so a name holding a line break would read as two paths, and the
# second could be the team's src/app.js. Windows cannot hold such a name, so there it is not tried.
nl="$WORK/newline/.ai-os/mcp-server/x
src"
if mkdir -p "$nl" 2>/dev/null && printf 'x\n' > "$nl/app.js" &&
  node -e 'process.exit(require("fs").readdirSync(process.argv[1]).some((n) => n.includes("\n")) ? 0 : 1)' "$WORK/newline/.ai-os/mcp-server"; then
  assert_eq "" "$(node "$TOOL" "$WORK/newline" --list)" "a path with a line break in it is never on the list"
fi

# No manifest: nothing in a shared folder can be proven, so nothing there is deletable unasked.
mkdir -p "$WORK/bare/.github/agents"
printf 'Our agent.\n' > "$WORK/bare/.github/agents/a.agent.md"
printf 'Runs .ai-os/mcp-server.\n' > "$WORK/bare/.github/agents/b.agent.md"
assert_eq "" "$(node "$TOOL" "$WORK/bare" --list)" "with no manifest, no file in a shared folder is deletable without asking"
assert_exit 1 "an unknown option is refused" -- node "$TOOL" "$R" --delete

# --- the commands in the skill, as printed ----------------------------------------------------------

skill="$(cat "$SKILL")"
assert_not_contains "$skill" "rm -rf" "the ritual removes no folder whole"
assert_contains "$skill" "**Wait for an explicit yes" "and waits for a yes before it deletes"

block() { # $1 = the marker comment that opens the block
  awk -v m="$1" '/^```/{ if (on) exit; next } index($0, m) { on = 1 } on' "$SKILL" | tr -d '\r'
}
backup="$(block '# back up')"
remove="$(block '# remove')"
assert_contains "$backup" "tar -czf" "the backup block was found"
assert_contains "$remove" "rm -f --" "the removal block was found"

( cd "$R" && export CLAUDE_PLUGIN_ROOT="$REPO_ROOT" && eval "$backup" && eval "$remove" ) > "$WORK/run.log" 2>&1
assert_eq "0" "$?" "both blocks run ($(tail -c 200 "$WORK/run.log"))"
left="$(cd "$R" && find . -type f | sort)"
for kept in edited.agent.md unlisted.agent.md release.agent.md copied.agent.md empty.agent.md "api rules" "наш-skill/SKILL.md" team-notes.md ci.yml settings.json; do
  assert_contains "$left" "$kept" "$kept survives the removal"
done
assert_not_contains "$left" "codebase-explorer" "the engine's agent is gone"
assert_not_contains "$left" "memory.jsonl" "and its memory store"
if [ -d "$R/.ai-os" ]; then _fail "an emptied engine directory is removed"; else _pass "an emptied engine directory is removed"; fi
archive="$(ls "$WORK"/*.tar.gz 2>/dev/null | head -1)"
assert_contains "$(cd "$WORK" && tar -tzf "$(basename "$archive")" 2>/dev/null)" "memory.jsonl" "and the backup beside the repo holds what was deleted"

# --- and a failed backup stops it -------------------------------------------------------------------

mkdir -p "$WORK/fail/.ai-os/mcp-server"
printf 'x\n' > "$WORK/fail/.ai-os/mcp-server/index.js"
( cd "$WORK/fail" && export CLAUDE_PLUGIN_ROOT="$REPO_ROOT" && tar() { return 1; } && eval "$backup"; eval "$remove" ) > /dev/null 2>&1
if [ -f "$WORK/fail/.ai-os/mcp-server/index.js" ]; then
  _pass "nothing is deleted when the backup fails"
else
  _fail "nothing is deleted when the backup fails"
fi
