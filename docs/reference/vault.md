# The personal vault (the other half)

Moved here from the README. The codebase half needs none of it.

Cortex began as a personal second brain, and that half still works — the rituals below manage a
markdown vault of your own notes, projects and daily logs.

It is **being extracted into its own private repo**, so that this one is purely the shippable
context manager. Everything from here down describes that half:

```bash
bash tools/cortex-vault-extract.sh --to ~/cortex-brain          # preview, changes nothing
bash tools/cortex-vault-extract.sh --to ~/cortex-brain --apply  # copy it out
```

This script is deprecated and is removed in 4.0.0. If your vault is still inside a Cortex clone,
move it before then.

An optional **personal vault** — notes, decisions, a daily log — is served by the same
rituals, and lives in its own private repo, never in this one. Those rituals ship in the same plugin
as the codebase ones. Their descriptions cost a codebase-only user about 720 tokens a session, and
[ADR 0020](../adr/0020-the-vault-rituals-stay-in-the-one-plugin.md) records why that is kept.

> One rule: capture first, organize later. Nothing lives only in your head.

Since v1.1.0 there is also an **optional** Node MCP server in `mcp/` that turns the vault into live
`recall`/`capture` tools for MCP-speaking agents. It is strictly additive: everything below works
without installing it, and nothing in the vault depends on it.

## Vault quick start (5 minutes)

**1. Get the vault** — its own folder, never the Cortex checkout
```bash
git clone https://github.com/marinvch/Cortex.git
mkdir ~/cortex-brain
cp -r Cortex/templates/vault/. ~/cortex-brain/       # the empty skeleton: folders, connections, voice
cp Cortex/templates/home.md ~/cortex-brain/home.md   # your personal map
```
The rituals come from the plugin (`/plugin install cortex`, in the [README](../../README.md#install-as-a-claude-plugin)), so they are available in the
vault folder without copying anything else in.

**2. Teach the brain who you are** — in Claude Code / Cowork, from the vault folder, run:
```
/personal-setup
```
It interviews you and fills `context/` (about you, priorities, how you work), `connections.md` and
`references/voice.md`. It copies in any part of the skeleton the vault is missing, and the vault's
`AGENTS.md` manual, so step 1's `cp -r` is a head start rather than a requirement.

**3. Use it daily**
```
/quick-note        # drop any thought into the inbox (anytime)
/daily-plan          # start today's note; see priorities + what's due (each morning)
/weekly-review  # empty the inbox, update projects, archive stale (Fridays)
```

**4. See your whole brain**
```bash
bash tools/cortex.sh                  # builds cortex.html and opens it
```
One page, four tabs: **Map** (an Obsidian-style force graph — click a node to read it),
**Notes** (rendered markdown; click `[[wikilinks]]` to navigate; 🗑 to remove a note),
**Repos** (your registered codebases), **Gaps** (orphan notes + dead links to fix).

## Connect the live brain (MCP)

The skills above work by editing plain files. If your agent speaks **MCP** (Claude Code, Cursor,
etc.), you can also wire the vault up as a live server so `recall`/`capture` become real tools —
available in **every project on this machine**, not just this repo. One-time, user scope:

```bash
# no install step — the server has no dependencies
claude mcp add --scope user cortex --env CORTEX_ROOT=/path/to/your-vault -- node /path/to/cortex/mcp/server.js
```

**Cursor / other MCP agents** — add to the agent's `mcpServers` config:
```json
{ "cortex": { "command": "node", "args": ["/path/to/cortex/mcp/server.js"], "env": { "CORTEX_ROOT": "/path/to/your-vault" } } }
```

`CORTEX_ROOT` (your vault's path) is the only configuration — nothing else to set. The tools then
appear as `mcp__cortex__recall`, `mcp__cortex__capture` and so on. Say "connect the brain" (or run
`/connect-mcp`) to have your agent do this for you.

**Already registered as `ai-os`, with `AI_OS_ROOT`?** That registration keeps working and needs
no change. `AI_OS_ROOT` is still read, with no warning and no removal date; its tools keep the
names `mcp__ai-os__…`. If both variables are set, `CORTEX_ROOT` is used, and when the two name
different paths the server says so in one line on stderr. To move to the new name, run
`claude mcp remove ai-os` and then the command above. Do not keep both registrations: they are two
servers over one vault, and every tool appears twice.

The commands in the README and in these reference pages that start with `cortex` need it on your PATH, and nothing puts it there
by itself. From a clone, run `npm link` once in `mcp/`. Without that, or from an installed plugin,
use `node <cortex>/mcp/cortex.js`. `tools/cortex-setup.mjs` tells you which applies on your machine.

The CLI is now `mcp/cortex.js`, its command is `cortex`, and the package is `cortex-mcp`. The file
`mcp/ai-os.js` and the `ai-os` and `ai-os-mcp` commands stay as aliases through 3.x and are removed
in 4.0.0, so a stamped workflow or a saved command keeps working until then.

## How it's organized

| Layer | Folder(s) | Job |
|---|---|---|
| **Capture** | `inbox/`, `daily/` | Nothing is lost |
| **Knowledge** | `notes/`, `projects/`, `areas/`, `resources/` | Ideas connect into a graph |
| **Context** | `context/`, `connections.md` | The brain knows you and your tools |
| **Cadence** | `skills/` | It runs without being asked |

Navigate by **Maps of Content** (a `templates/moc.md` index note per topic, linked from `home.md`),
not deep folders — folders fight `[[wikilinks]]`. How the brain thinks:
`references/operating-principles.md` (Notice → Decide → Build) and `references/vault-architecture.md`.

## No noise = no drift

`.cortexignore` is the single source of truth for what *isn't* knowledge (scaffolding, backups,
generated views, skills). Every generator reads it (via `tools/_cortex-lib.sh`), so the graph stays
clean and there's no per-script drift. `/audit-notes score` flags anything noisy that creeps in.
