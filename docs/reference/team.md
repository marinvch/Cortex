# Cortex on a team

What a team gets beyond one developer's setup: questions sent to a role instead of a person, asks
synced to a tracker, a contract of which repo serves and calls which endpoint, the same brain from
Copilot, Gemini CLI and Codex, and what each job installs. A team starts with `/create-team`, run
once by its lead, and each product repo joins with `/join-team`.

The commands below that start with `cortex` need it on your PATH; [the vault page](vault.md#connect-the-live-brain-mcp)
says how.

## Asking another role

On a team, an agent can send a question to a role or a project instead of to a person. The
team-brain's `team.json` lists each member's handle, roles and projects; `/join-team` asks for yours
and runs `cortex team member --roles backend --job developer`. Your handle is your memory author
name: `CORTEX_AUTHOR`, or your git `user.name` as a slug. A name outside plain ASCII gets a short code
at the end, so set `CORTEX_AUTHOR` to choose a readable one.

Your **job** is one of `developer`, `architect`, `lead`, `pm`, `qa`, `po` (product owner) or `ba`
(business analyst). It changes what
`/setup-repo`, `/resume-work` and `/join-team` offer you first, never what you may run. A member
with no job is a developer, so a roster written before the field existed keeps working.

- `ask` (or `cortex ask --to backend --title … --body …`) writes `asks/<id>.md` to the team-brain,
  commits and pushes it. A `to` that no member holds and no project matches is refused, with the
  list of roles and projects that exist.
- `inbox` pulls the brain, then returns the open asks for your roles and projects and the answers
  to the asks you sent. The MCP server's start-up instructions say how many asks are open for you,
  so an agent sees them at the start of a session.
- `answer` appends a reply and sets the status: `answered`, `decided` or `wontfix`. A `decided` thread
  reaches the whole team: `/whats-changed`, `catch_me_up` and `/story-map` list it across every repo.
  Only a handle on the team's roster can record one. That catches a wrong name and is not
  authentication: a handle is whatever `CORTEX_AUTHOR` says, and access to the team-brain is decided by
  the repository that hosts it.

The asks travel by `git` alone. A credential in an ask is refused before anything is written.

## Asks in GitHub, ServiceNow or Jira

A team that plans in a tracker can have each ask filed there too. Pick none, one or several when
you create the brain, or later:

```bash
cortex team init --name acme --repo <git-url> --integrations github,servicenow \
  --servicenow-instance https://acme.service-now.com --servicenow-groups backend="Backend Team"
cortex integrations add jira --jira-site https://acme.atlassian.net --jira-project ACME
cortex integrations list        # what is selected, the primary, and whether each credential is set
cortex integrations remove jira # stops syncing it; its links stay in every ask
```

- A new ask becomes one item per tracker: a GitHub issue in the repo of the ask's project, a
  ServiceNow story, a Jira issue. Answers and comments go both ways, and status comes back from the
  **primary** tracker, which is the agile tracker when one is selected. `--route backend=servicenow`
  sends a role's asks to only some trackers.
- Credentials come from the environment and never from `team.json`, which refuses one:
  `GITHUB_TOKEN` or `GH_TOKEN`; `SERVICENOW_TOKEN`, or `SERVICENOW_USER` and `SERVICENOW_PASSWORD`;
  `JIRA_EMAIL` and `JIRA_API_TOKEN`. A missing one leaves the link `pending` and names the variable.
- Sync runs on every `ask`, `answer` and `inbox`, and on demand with `cortex sync` (`--dry-run`
  prints the plan, `--status` lists what is stuck). Each run that changes anything is one commit.
  `cortex integrations workflow --write` commits a scheduled GitHub Actions sync to the brain, so
  status moves when nobody has an agent open; it reads the credentials from the repo's secrets.

With no tracker selected, nothing but `git` touches the network. On the `lab` profile no tracker is
called.

## Who serves this endpoint, and who calls it

Each repo can publish a **contract** to the team-brain: the endpoints it serves, the ones it calls,
and the events it publishes or consumes. `node index/cortex-contract.mjs . --out .cortex/index/contract.json`
extracts it — from an OpenAPI or Swagger file when the repo has one, else from route handlers
(Spring, Express-style routers, NestJS, FastAPI, Flask) — and
`cortex contract publish --file .cortex/index/contract.json` writes `projects/<slug>/contract.json`
to the brain and pushes it when it changed. `/join-team` offers both.

- `contract` with `project` returns what that project serves, calls and emits; with `calls`
  (`"/items"`, `"GET /items/{id}"`) it returns who calls the endpoint and who serves it. The CLI
  has `cortex contract show`, `who-calls` and `list`.
- `catch_me_up` reports each project's contract drift since the date: endpoints added, removed or
  changed.

A router mounted under a prefix in another file gets that prefix: `app.use("/api", router)`,
`include_router(items.router, prefix="/items")` and `register_blueprint(bp, url_prefix="/admin")`
are followed through the imports the index resolves, and mounts compose. A FastAPI prefix written
as `settings.API_V1_STR` takes that setting's one string default in the repo, marked `inferred`
with the file and line it came from, because the environment can override it.

Every list is a floor: a URL built at runtime, or a mount prefix that is neither a literal nor a
setting with one default, is not read, and the contract's `unread` says so. It carries no code, no line numbers and no
environment values, and the whole text passes the secret gate before it is written.

## Using Cortex with Copilot, Gemini CLI or Codex

A team's developers rarely share one agent. The brain is the MCP server plus the `cortex` CLI, and
both work the same from any agent. `/setup-repo` offers this as its `other-agents` row when the repo
shows Copilot or Gemini CLI (their folders, or an instruction file with text of its own, not only a
pointer at `AGENTS.md`), and names Codex and Cursor there when it sees them. Codex or Cursor alone
gets no row. Codex is configured per user, so the row's command leaves it out and gives the line each
developer runs on their own machine. To run it yourself, from the repo, with a clone of Cortex:

```bash
node /path/to/cortex/tools/cortex-setup.mjs --agents copilot,gemini,codex          # the plan; writes nothing
node /path/to/cortex/tools/cortex-setup.mjs --agents copilot,gemini,codex --write  # write it
```

| Agent | Where the server goes | Scope |
|---|---|---|
| GitHub Copilot in VS Code | `.vscode/mcp.json` | project — commit it |
| Gemini CLI | `.gemini/settings.json` | project — commit it |
| OpenAI Codex | `~/.codex/config.toml` (or `$CODEX_HOME`) | user — Codex expands no variables, so a committed file would hold your machine's path |
| Claude Code | nothing: the Cortex plugin starts the server | plugin |

The committed files start `${CORTEX_HOME}/mcp/server.js`, so each developer sets `CORTEX_HOME` once
to their Cortex checkout; the plan says whether it is set. An entry named `cortex` already in a
file is left as it is, and a file that does not parse, such as one with comments, is refused. The
Copilot cloud coding agent reads MCP servers from the repository's settings on github.com, not
from a file. The setup also adds `.github/copilot-instructions.md` and `GEMINI.md` when they are
missing, and on a team's repo one line in `AGENTS.md` telling any agent to call `inbox` at the
start of a task. Every team command is also a CLI command: `node mcp/cortex.js help` lists `ask`,
`inbox`, `answer`, `contract` and the `team` commands.

## Which agent reads what

Cortex writes one brief, `AGENTS.md`, and nested ones beside the code they describe. This is how each
agent reaches it, from the vendors' own docs as read on 2026-10-26
([ADR 0031](../adr/0031-one-instruction-file-and-a-skills-copy-for-agents-that-need-it.md)):

| Agent | How it gets the brief | Nested briefs |
|---|---|---|
| Claude Code | `CLAUDE.md`, one line that imports `AGENTS.md` | through the routing table in the root brief |
| Gemini CLI | `GEMINI.md`, one line that imports `AGENTS.md` | only if `context.fileName` in its settings lists `AGENTS.md` |
| Codex, Cursor | reads `AGENTS.md` itself | yes |
| GitHub Copilot | depends on the surface, below | nearest one, where `AGENTS.md` is read |

**What has been tested is Claude Code.** The rituals (`/setup-repo` and the rest) are a Claude Code
plugin and run nowhere else; other agents get the files, and the `cortex` server if you configure it.
No Cortex test starts Copilot, Gemini CLI, Codex or Cursor, so the rest of the table is what their
docs say. To check yours, ask it a question only `AGENTS.md` answers. Whether each one enforces hooks, approved
commands and protected files is in [What each agent guarantees](agent-guarantees.md).

Copilot is several products, and they do not all read the same file. This is
[GitHub's support table](https://docs.github.com/en/copilot/reference/custom-instructions-support)
as of 2026-11-22:

| Copilot surface | Reads `AGENTS.md` |
|---|---|
| Cloud agent, Copilot CLI | yes |
| Code review on github.com | yes, and `REVIEW.md` |
| Chat in VS Code | yes |
| Chat on github.com, in Visual Studio, JetBrains, Eclipse and Xcode | no |
| Code review inside an IDE | no |

The last two rows read `.github/copilot-instructions.md`, and Cortex puts only a pointer there. No
GitHub page says those surfaces open the file it points at, and nobody has measured it, so do not
assume your rules reach them. Copilot code review also cannot call Cortex's MCP tools, because it
accepts only tools that declare `readOnlyHint` and Cortex's do not.

## Who installs what

Each person installs the part their job needs. The team shares one team-brain either way.

| Job | Works in | Installs |
|---|---|---|
| Developer, team lead, tester | Claude Code, in the repo | the plugin (`/plugin install cortex`) |
| Architect | Claude Code, or Claude Desktop | the plugin in Claude Code; elsewhere the `architect` pack |
| Project manager | Claude Desktop, claude.ai, another assistant | the `pm` pack |
| Product owner | Claude Desktop, claude.ai, another assistant | the `po` pack |
| Business analyst | Claude Desktop, claude.ai, another assistant | the `ba` pack |

A **role pack** is one job's skills that work without Claude Code, in the Agent Skills format, as
folders and as zips to upload to claude.ai or Claude Desktop, plus the MCP entry for Claude
Desktop, Copilot, Gemini CLI and Codex. Each release has one zip per job attached. To build one
from a checkout:

```bash
node tools/cortex-pack.mjs pm --list        # what the pm pack holds, and what needs Claude Code
node tools/cortex-pack.mjs pm               # writes cortex-packs/cortex-pack-pm/ and its zip
```

A skill goes in a pack only when it needs nothing Claude Code provides: no `${CLAUDE_PLUGIN_ROOT}`,
no Cortex script to run. The rest are listed in the pack's README with the reason, so someone
outside the repo knows what to ask a developer for. A pack holds no credential and no path on the machine
that built it.
