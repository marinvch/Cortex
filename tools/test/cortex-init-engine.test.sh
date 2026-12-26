# cortex-init.sh tells the retired engine's MCP entry from Cortex's own (#552).
#
# The retired engine registered a server named `ai-os` that ran out of the repo's `.ai-os/`
# directory. Cortex's own server was documented under that same name, with AI_OS_ROOT, until #552.
# The installer matched the NAME, so a repo whose `.mcp.json` held a working Cortex registration
# was told it carried an old engine and sent to /migrate-legacy-engine, whose Step 5 removes the entry.
#
# What marks the engine is where the entry points: `.ai-os/`. The name marks nothing.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

INIT="$REPO_ROOT/tools/cortex-init.sh"

# init_in <dir> — run the installer there, unattended, with $HOME pointed away from the real one.
init_in() {
  mkdir -p "$WORK/home"
  out="$(cd "$1" 2>/dev/null && HOME="$WORK/home" USERPROFILE="$WORK/home" bash "$INIT" --yes --no-plugins 2>&1)"
}

proj() { # name → a fresh directory under $WORK
  mkdir -p "$WORK/$1/.vscode"
  printf '{ "name": "%s" }\n' "$1" > "$WORK/$1/package.json"
}

# --- Cortex's own server, registered under the older name ---

proj current-old-name
cat > "$WORK/current-old-name/.mcp.json" <<'JSON'
{ "mcpServers": { "ai-os": { "command": "node", "args": ["/opt/cortex/mcp/server.js"], "env": { "AI_OS_ROOT": "/home/dev/vault" } } } }
JSON
init_in "$WORK/current-old-name"
assert_contains "$out" "cortex-init" "the installer ran"
assert_not_contains "$out" "old engine-based" "a Cortex server registered as ai-os with AI_OS_ROOT is not the old engine"
assert_not_contains "$out" "migrate-legacy-engine" "and the repo is not sent to /migrate-legacy-engine"

# --- Cortex's own server, registered under the current name ---

proj current-new-name
cat > "$WORK/current-new-name/.mcp.json" <<'JSON'
{ "mcpServers": { "cortex": { "command": "node", "args": ["/opt/cortex/mcp/server.js"], "env": { "CORTEX_ROOT": "/home/dev/vault" } } } }
JSON
init_in "$WORK/current-new-name"
assert_not_contains "$out" "old engine-based" "a server registered as cortex with CORTEX_ROOT is not the old engine"

# --- the retired engine's entry ---

proj engine-entry
cat > "$WORK/engine-entry/.mcp.json" <<'JSON'
{ "mcpServers": { "ai-os": { "command": "node", "args": [".ai-os/mcp-server/dist/index.js"] } } }
JSON
init_in "$WORK/engine-entry"
assert_contains "$out" "old engine-based" "an entry that runs out of .ai-os/ is the old engine"
assert_contains "$out" "MCP entry" "and the list names the MCP entry"
assert_contains "$out" "/migrate-legacy-engine" "and points at the ritual that harvests it"

proj engine-vscode
cat > "$WORK/engine-vscode/.vscode/mcp.json" <<'JSON'
{ "servers": { "ai-os": { "command": "node", "args": ["${workspaceFolder}\\.ai-os\\mcp-server\\dist\\index.js"] } } }
JSON
init_in "$WORK/engine-vscode"
assert_contains "$out" "MCP entry" "the same entry in .vscode/mcp.json, with Windows separators, is found"

# --- the engine under another server name is still the engine ---

proj engine-renamed
cat > "$WORK/engine-renamed/.mcp.json" <<'JSON'
{ "mcpServers": { "context": { "command": "node", "args": ["./.ai-os/mcp-server/dist/index.js"] } } }
JSON
init_in "$WORK/engine-renamed"
assert_contains "$out" "MCP entry" "what marks the engine is the .ai-os/ path, whatever the server is called"

# --- no MCP config at all ---

proj plain
init_in "$WORK/plain"
assert_not_contains "$out" "old engine-based" "a repo with no MCP config reports no engine"

# --- a team's own Copilot agents are not the engine ---

# .github/agents/ is where Copilot keeps custom agents, and the folder alone used to be reported as
# "engine-generated agents", which sent the repo to a ritual that deletes them.
proj copilot-team
mkdir -p "$WORK/copilot-team/.github/agents"
printf 'Our own release agent.\n' > "$WORK/copilot-team/.github/agents/release.agent.md"
init_in "$WORK/copilot-team"
assert_not_contains "$out" "old engine-based" "a team's own .github/agents/ is not the old engine"

proj engine-agents
mkdir -p "$WORK/engine-agents/.github/agents"
printf 'Call get_session_context first.\n' > "$WORK/engine-agents/.github/agents/explorer.agent.md"
init_in "$WORK/engine-agents"
assert_contains "$out" ".github/agents/" "an agent file that calls the engine's tools is"

# --- decisions have one home, docs/adr/ ---

if [ -e "$WORK/plain/docs/decisions.md" ]; then
  _fail "the installer starts no docs/decisions.md" "decisions go in docs/adr/"
else
  _pass "the installer starts no docs/decisions.md"
fi
assert_contains "$(cat "$WORK/plain/AGENTS.md")" "docs/adr/" "and the brief says where decisions go"

# --- a repo that is not JavaScript is not told it is ---

# LANG and the package manager defaulted to JavaScript and npm, so a Python or a Go repo got a brief
# that told every later session to run `npm install`.
mkdir -p "$WORK/py" "$WORK/unknown"
printf '[project]\nname = "svc"\n' > "$WORK/py/pyproject.toml"
printf 'Проект за складови наличности.\n' > "$WORK/unknown/README.md"
for repo in py unknown; do
  init_in "$WORK/$repo"
  brief="$(cat "$WORK/$repo/AGENTS.md")"
  assert_not_contains "$brief" "npm" "$repo: the brief names no npm command"
  assert_not_contains "$brief" "JavaScript" "$repo: and does not call it JavaScript"
done
assert_contains "$(cat "$WORK/py/AGENTS.md")" "Python" "py: the language comes from its manifest"
assert_contains "$(cat "$WORK/unknown/AGENTS.md")" "Проект за складови наличности." "a Cyrillic README line reaches the brief intact"

# --- the Core tier, and registering in a vault ---

mkdir -p "$WORK/plugins-repo"
printf '{ "name": "plugins-repo" }\n' > "$WORK/plugins-repo/package.json"
out="$(cd "$WORK/plugins-repo" && HOME="$WORK/home" USERPROFILE="$WORK/home" bash "$INIT" --yes 2>&1)"
settings="$(cat "$WORK/plugins-repo/.claude/settings.json")"
for gone in claude-md-management feature-dev code-review code-simplifier; do
  assert_not_contains "$settings$out" "$gone" "the Core tier no longer stamps or announces $gone"
done
assert_contains "$settings" "context7@claude-plugins-official" "and still stamps what the manifest holds"

register() { # dir → registered in $WORK/vault
  out="$(cd "$WORK/$1" && HOME="$WORK/home" USERPROFILE="$WORK/home" bash "$INIT" --yes --no-plugins --register-to-vault "$WORK/vault" 2>&1)"
}
mkdir -p "$WORK/vault" "$WORK/mixed" "$WORK/mixed-two"
printf '{ "name": "Mixed Име" }\n' > "$WORK/mixed/package.json"
printf '{ "name": "Друго Mixed" }\n' > "$WORK/mixed-two/package.json"
register mixed
if [ -e "$WORK/vault/projects/mixed.md" ]; then
  _fail "a name outside ASCII is not cut down to another project's name" "wrote projects/mixed.md"
else
  _pass "a name outside ASCII is not cut down to another project's name"
fi
assert_contains "$(cat "$WORK/vault/projects/project.md" 2>/dev/null)" "Mixed Име" "it is registered under the fallback name, with its title whole"
printf 'my own notes\n' >> "$WORK/vault/projects/project.md"
register mixed-two
assert_contains "$(cat "$WORK/vault/projects/project.md")" "my own notes" "a project note that is already there is never overwritten"
assert_contains "$out" "already there" "and the installer says so"
register plain
assert_contains "$(ls "$WORK/vault/projects")" "plain.md" "an ASCII name still gets its own file"
