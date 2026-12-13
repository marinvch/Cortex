# 🧠 Cortex — a context manager for new and legacy codebases

**v3.2.0** · installable as a Claude plugin · docs at [marinvch.github.io/cortex-site](https://marinvch.github.io/cortex-site/) · see [CHANGELOG.md](CHANGELOG.md)

Point Cortex at a repository — new or legacy, yours alone or one a whole team shares — and it
builds real knowledge of it: what is there, how it is wired, where it is changing, and what is
missing. Then it writes the context layer every developer's agent reads.

![Cortex View — the Overview of this repository: vitals, the import graph as a particle cloud, next steps and timeline](docs/images/cortex-view.png)

**Three steps:**

```
/plugin marketplace add marinvch/Cortex
/plugin install cortex
/setup-repo          # inside the repo you want it to serve
```

Then turn on auto-update once — Claude Code leaves it off for third-party marketplaces like this
one, so without it no release reaches you. [Keep it current](#keep-it-current) has the two clicks.

**Used Cortex before 3.0.0?** Every ritual now has a plain name: `/cortex` is `/setup-repo`,
`/cortex-review` is `/review-change`, `/ship` is `/merge-work`.
[docs/renamed-rituals.md](docs/renamed-rituals.md) lists every old name and its new one.

**What lands in your repo:**

- **A findings report** — issues, gaps and recommendations, ranked. Nothing changes until you pick.
- **A small root `AGENTS.md`** with a routing table, scoped briefs where an area earns one, and
  shims so Claude, Gemini, Copilot and Cursor all read the same file.
- **A domain glossary and decision records** — `CONTEXT.md` and `docs/adr/`.
- **A committed team memory** — `.cortex/memory/`, so what one developer learned reaches the rest.

**Every conclusion is a proposal.** Indexing and reporting cannot modify your repository; a
separate, explicitly invoked skill applies what you choose. The user decides, not the AI.

**No build step, no engine** — plain markdown and a little Node, readable by any editor and by any
AI agent (Claude, Gemini, Copilot, Cursor).

Use it alone on your own repos, or on a team: the context layer is committed with the code, so
every developer's agent reads the same map and `.cortex/memory/` carries what one person learned to
the rest.

---

## Install as a Claude plugin ⭐

Cortex is a **context manager for new and legacy codebases**. Install it once, run it in any repo:

```
/plugin marketplace add marinvch/Cortex
/plugin install cortex
```

Then, inside the repo you want it to serve — a working project or an empty one:

```
/setup-repo
```

It indexes the codebase, writes **one findings report** — issues, gaps, recommendations, ranked —
works out which parts of the development loop the repo is missing (a verification block in
`CLAUDE.md`, a verifier subagent, `REVIEW.md`, a PR review workflow, hooks, an `intent/` home, evals,
control bands, [an agent team](#the-agent-team)), and then **stops and asks once**. Nothing in your repo is modified until you pick what to act on.
Indexing and reporting write only under `.cortex/` — plus three `.gitignore` lines on the first
run, after you agree — and a different skill applies changes.

### Keep it current

Claude Code does not update Cortex for you unless you turn that on. Its plugin docs
([install.md](https://code.claude.com/docs/en/plugins/install.md), as fetched on 2026-09-28) list
where auto-update is "Off by default: every other marketplace, including the community marketplace,
third-party marketplaces, and local development marketplaces." Cortex's marketplace is one of
those. Turn it on once: **`/plugin` → Marketplaces → select `cortex` → Enable auto-update**.

To update by hand, run both, in this order. The first refreshes the marketplace's copy, the second
installs from it; the first alone leaves the old version installed.

```
claude plugin marketplace update cortex
claude plugin update cortex@cortex
```

A session already running keeps the version it loaded and says *Run /reload-plugins to apply* — run
`/reload-plugins` or start a new session. `claude plugin list` shows the version you now have.

On a team this is not housekeeping. The loop files `/setup-repo` stamps are shared through
`.cortex/stamps.json`, and the plugin is per machine. When that record was written by a newer Cortex
than yours, `/setup-repo`, `/resume-work` and `cortex-stamps.mjs` say so with these two commands, and
an older plugin refuses to rewrite any file a newer one stamped — it would put its own older
template back.

On a team's repo — your profile is `work`, or `/join-team` connected it to a team brain — `/setup-repo`
also offers to add Cortex to the repo's committed `.claude/settings.json`: the `cortex` marketplace
under `extraKnownMarketplaces` and `cortex@cortex` under `enabledPlugins`. It merges the two entries
in and changes nothing else. Once a teammate trusts the folder, Claude Code registers the marketplace
for them. It does not install the plugin: the docs still have each teammate run
`claude plugin install cortex@cortex --scope project` once.

Auto-update for the whole team is asked separately and is off unless you pick it
(`cortex-shared-plugin.mjs . --write --auto-update`). It writes `"autoUpdate": true` on the
committed `cortex` entry. The settings reference documents that key as "an optional `autoUpdate`
Boolean", and says it makes "Claude Code refresh that marketplace and update its installed plugins in
the background after startup". So every teammate's Claude Code pulls new Cortex releases on its own.
Whether a marketplace auto-updates "follows the first of these that is set", and an `autoUpdate` in
a settings file is first ([plugins/loading](https://code.claude.com/docs/en/plugins/loading.md)).
So the committed value comes before each teammate's own `/plugin` toggle. Cortex writes the key only
on a `cortex` entry it is adding. An entry already in the file keeps its `autoUpdate`, whether it is
`true`, `false` or unset, and the script's output says so.

### Running from your organisation's fork

Many organisations allow plugins only from a repository they host and review. Fork or mirror
Cortex into your organisation, then tell Cortex where it comes from. The source is a GitHub
`owner/repo`, a git URL (`https://`, `ssh://` or `git@host:path`), or an absolute path to a local
marketplace. Cortex refuses a URL carrying a password or a token.

- **For a team:** `/create-team --source acme/cortex` writes it to `team.json` in the team-brain.
  Every `/join-team` copies it into that repo's `.cortex/connector.json`, so members pass no flag.
- **For one machine or one run:** set `CORTEX_SOURCE=acme/cortex`, or pass
  `cortex-shared-plugin.mjs . --write --source acme/cortex`.

The order is `--source`, then `CORTEX_SOURCE`, then the connector, then `marinvch/Cortex`. With
none set, everything Cortex writes is what it always was. The source decides two things. The
`cortex` entry `/setup-repo` adds to `.claude/settings.json` points at your fork. A stamped
`cortex-review.yml` clones your fork at the release tag that stamped it, and `.cortex/stamps.json`
records that URL. A `cortex` entry already in the file is left as it is, whichever source it names.
A local path cannot be cloned by a CI runner, so on a directory source `/setup-repo` does not stamp the
workflow.

To take an upstream release, bring its tag into the fork. The CI clone needs the tag, and the
marketplace reads your default branch:

```bash
git remote add upstream https://github.com/marinvch/Cortex.git   # once
git fetch upstream --tags
git merge vX.Y.Z                     # the release tag, after your review
git push origin HEAD vX.Y.Z
```

`autoUpdate` follows the fork, not upstream. Teammates get a release when you push it, never
before. The stamp record's "older plugin" check compares against the `VERSION` of the plugin that
is running, which is your fork's.

### Asking another role

On a team, an agent can send a question to a role or a project instead of to a person. The
team-brain's `team.json` lists each member's handle, roles and projects; `/join-team` asks for yours
and runs `cortex team member --roles backend --job developer`. Your handle is your memory author
name: `CORTEX_AUTHOR`, or your git `user.name` as a slug.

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

### Asks in GitHub, ServiceNow or Jira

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

### Who serves this endpoint, and who calls it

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

### The order, and how to stop guessing at it

A list of commands is a menu, not an answer. **`/resume-work` reads the repo you are standing in
and tells you the one command to run now** — every ✓ traced to a file on disk, never to something
a model thinks it did last session:

```
/resume-work
```

```
  ✓ Index the codebase              .cortex/index/index.json is present
  ✓ Read the ranked findings        .cortex/findings/2026-08-23.md
  · See the repo as a graph         (optional)  see below
  → Write the context layer         root AGENTS.md, the shims, CONTEXT.md, docs/adr/
                                    /write-context-docs
    Give critical areas a brief     /write-area-brief <dir>
    Add skills that fit this stack  /suggest-skills
```

Every CLI prints that same `Next →` line when it finishes, so the sequence is never something you
have to come back here to look up. The full sequence, in order:

| # | Command | Does | Skip it when |
|---|---|---|---|
| 0 | `/migrate-legacy-engine` | harvest a retired `.ai-os/` engine's memory first | there is no `.ai-os/` |
| 1 | `/setup-repo` | index → findings → the loop → one confirmation → everything below, in one pass | never — this is the entry point |
| 2 | `/repo-map` | the repo as one offline HTML page: overview, map, structure, files, areas, gaps | you would rather read the report |
| 3 | `/trim-agent-docs` | slim the `AGENTS.md`/`CLAUDE.md`/`.cursorrules` that were already here | the repo had none |
| 4 | `/write-context-docs` | write the context layer you picked | — |
| 5 | `/write-area-brief <dir>` | a scoped `AGENTS.md` leaf per area that earns one | no area holds real invariants |
| 6 | `/suggest-skills` | skills proposed from what the index detected | — |
| 7 | `/summarize-files` | semantic summaries on top of the index (costs tokens) | you already know the repo |
| — | `/setup-repo`, report only | step 1 without the writing: index, report, offer the context layer | you want the whole pass |
| 8 | `/end-of-day-summary` | end-of-day digest into the repo's committed `.cortex/memory/` | — |

**Step 3 goes before step 4, not after.** `/write-context-docs` is brownfield-safe and will not
clobber a curated `AGENTS.md` — which means you end up with your file *plus* an
`AGENTS.generated.md` and a merge to do by hand. Slimming first leaves one file.

And per change, which is a lookup rather than a sequence:

| When | Run |
|---|---|
| starting a risky feature | `/design-spec` |
| before touching files | `/change-impact <files>` |
| one agent or the team? | `/change-impact <files> --size` |
| before committing | `/review-change` |
| chasing a bug you cannot explain | `/debug-issue` |
| back after time away | `/whats-changed` |

What lands in the target repo:

```
AGENTS.md          small root brief + a routing table
CLAUDE.md GEMINI.md   shims — CLAUDE.md also carries "Verifying your work"
CONTEXT.md         the domain glossary
docs/adr/          decisions, created lazily (adr/ when docs/ is a published site)
<area>/AGENTS.md   scoped leaves, only where you accepted one
REVIEW.md          what a review of this repo checks
intent/            where a change starts: intent → spec → plan
.claude/           the verifier or the agent team, hooks, skills that fit the stack
.github/workflows/ cortex-review.yml (advisory PR review) · agent-evals.yml
.cortex/
  index/           generated, gitignored
  findings/        generated, gitignored
  view/            generated, gitignored — the HTML graph
  memory/          COMMITTED — shared context, secrets refused at the gate
  stamps.json      COMMITTED — which loop files Cortex stamped, from which release, so a re-run
                   updates the untouched ones and asks about the ones your team edited
  sections.json    COMMITTED — a CLAUDE.md section your team edited and chose to keep, so it
                   is asked about once, and again only when a release changes its text
  agents.json      COMMITTED — what you answered about an agent already in the repo (which
                   role it plays, or none), so it is asked once
```

### The agent team

`/setup-repo` also offers a small team of agents, written into `.claude/agents/` and committed with the
code. Each one does one job, carries only the tools that job needs, and is filled in from this
repo's own commands, briefs and ADRs. Every claim one makes about the repo cites a `path:line`, an
ADR or a command's output.

| Agent | Its one job | Can edit |
|---|---|---|
| `architect` | turn a request into a plan: files, blast radius, the rules each must keep | no |
| `tester` | write the failing test first, then confirm it passes | test files only, fenced by a hook |
| `implementer` | make the agreed change, inside the planned files | yes |
| `reviewer` | check the change independently: run it, exercise what sits next to it, read the diff against `REVIEW.md` and the docs | no |
| `project-manager` | acceptance criteria and the task list, offered only where a plan folder exists | plan folders, by instruction; no hook enforces it |

You pick each role. An agent the repo already has is graded, matched to a role and offered concrete
edits, one agent at a time with the diff. A role it covers is never offered again. A repo with the
verifier is offered the upgrade to the Reviewer, and keeps the verifier if it says no.

A short section in `CLAUDE.md` puts the team to work. For each new task, your session runs
`/change-impact --size` on the files the task will touch, tells you whether it recommends one agent
or the team and why, and **asks you**. On "team" it loads the `team` skill. The Architect plans, and
the Tester and Reviewer object. An objection with no citation is dropped. After at most two rounds
(a setting, from 1 to 5), whatever is still open comes to you side by side, and you decide. Then comes a failing test, the
change and an independent review. Nothing is committed, pushed or merged unless you ask.

Claude Code's experimental agent teams can run the same agents as teammates. Cortex never turns that
mode on; the `team` skill says how. The fence has limits. It does not run until the folder is
trusted, or under `claude -p`. Bash can go around it. A teammate is not documented to carry it.
[ADR 0019](docs/adr/0019-the-agent-team-is-written-into-the-repo-and-run-by-the-main-session.md)
has the reasoning.

To remove the team, delete that section of `CLAUDE.md`, `.claude/skills/team/` and the agents.

### See the repo, don't read about it

```
/repo-map
```

That is the whole command, in any repo where the plugin is installed. It is a skill rather than a
node line because `${CLAUDE_PLUGIN_ROOT}` is only set *inside* a skill — typed in your own terminal
it expands to nothing, and the real path underneath it is pinned to the installed version, so it
breaks on the next update. From a clone of this repo, `node index/cortex-view.mjs .` is the same
thing.

One self-contained page — no server, no CDN, no runtime. The data is inlined, so it works offline
and copies anywhere. Seven tabs:

- **Overview** — the state of the repo on one screen: whether the index is fresh, which profile is
  serving, how far team memory trails the code; files, import edges, test coverage, 30-day churn and
  findings by severity; the import graph as a slowly turning cloud (click a point to open the file);
  the next commands to run, one click to copy; and a timeline of memory entries and commits. A fact
  that could not be read says *not available* and why — never a zero.
- **Map** — every code file as a dot, grouped into one box per cluster across the full width, so a
  feature's files sit together. Box titles name each cluster's hub, the most-imported files are
  named, and tests never are. Imports inside a box are drawn lightly. Imports between two boxes
  are one line, thicker for more, with their count on it. Point at a file to light exactly its
  imports and importers, and click to keep them lit. The bar switches the grouping to areas or to
  import depth. The legend sits beside the Map and folds away; click a row to hide that box. A
  red ring means no test was found. Markdown and config stay out of the Map on purpose: they have
  no imports to draw, and on this repo 171 of them buried the 98 files that do.
- **Structure** — what an agent is handed: root `AGENTS.md`, the docs beside it, every code area
  with its scoped brief, busiest files and tests, and what Cortex generates. Missing pieces are
  drawn dashed, with the command that writes them.
- **Files** — every file with who imports it and what it imports, both clickable.
- **Areas** — the top-level shape, which areas already have a scoped brief, the clusters, and the
  graph report: the most-linked files, the imports between clusters that look least expected, one
  shortest loop per import cycle, and the clusters with no test found.
- **Gaps** — orphans, import cycles, and the busiest code with no test found, ranked by commits.
- **Next steps** — the sequence above, with your repo's position marked.

It follows your OS theme, with a button to override it, and every word on it clears 7:1 contrast
at 13px or larger — computed in the tests, not tuned by eye.

Orphans are stated as questions, never as a delete list: import resolution is regex-based
(ADR 0004 — a plugin install runs no build, so the import graph needs no parser), which makes
dynamic imports invisible. Same for coverage — a file exercised only through a subprocess reads as untested, which
is the safe direction to be wrong in.

Run `/summarize-files` first and each file card also carries what that file *does*.

The indexer is deterministic and offline — it asks git what belongs to the repo, resolves imports,
finds hot spots from history. **From a clone of this repo** you can run the CLIs directly — inside a
skill, prefix each with `${CLAUDE_PLUGIN_ROOT}/`:

```bash
node index/cortex-next.mjs .       # where this repo is; writes nothing at all
node index/cortex-index.mjs .      # writes .cortex/index/index.json
node index/cortex-findings.mjs .   # writes .cortex/findings/<date>.md
node index/cortex-view.mjs .       # writes .cortex/view/repo.html and opens it
node index/cortex-graph.mjs .      # hubs, bridges between clusters, cycles, untested clusters; writes nothing
node index/cortex-enrich.mjs plan . # optional: plan the semantic enrichment pass
node index/cortex-routes.mjs . --workspace  # which back-end handler serves each front-end call
node index/cortex-contract.mjs .   # what this repo serves, calls and emits, as JSON; writes nothing without --out
node index/cortex-stamps.mjs .     # which files /setup-repo stamped are out of date; writes nothing
node index/cortex-section.mjs .    # whether CLAUDE.md's team section is an older release's text; writes nothing
node index/cortex-loop.mjs . --team architect,tester  # the team files, values and roster for those picks; writes nothing
node index/cortex-impact.mjs src/a.ts --size  # one agent or the team for a task on these files, and why
node index/cortex-shared-plugin.mjs .  # on a team repo: what --write would add to .claude/settings.json
```

An agent can ask the import graph the same questions without a script. The `graph` MCP tool, in
repo mode, and `node mcp/cortex.js graph <op>` answer `stats`, `node`, `neighbors`, `cluster`,
`hubs`, `bridges` and `path` from the stored index, and `callers`, `callees` and `defines` with
the parser add-on below. The hubs and bridges are the ones
`cortex-graph.mjs --json` prints. Both refuse a missing or stale index and name the command that
rebuilds it.

### Which function calls which (optional add-on)

The import graph says which files depend on each other. To see which functions call which, install
the parser add-on once per machine:

```bash
node tools/cortex-parsers.mjs install   # downloads about 8.3 MB from registry.npmjs.org
node tools/cortex-parsers.mjs status    # what is installed, against index/parsers.lock.json
node tools/cortex-parsers.mjs remove    # deletes it again
```

It is optional, and nothing installs it for you. It fetches seven MIT-licensed npm packages pinned
in [`index/parsers.lock.json`](index/parsers.lock.json): the WebAssembly build of the tree-sitter
parser and its grammars for JavaScript, TypeScript and TSX, Python, Go, Java and Rust. Each tarball's sha512 is
checked against the lock before anything is unpacked, then each file's sha256, and the files go to
`~/.cortex/parsers/<lock digest>/`. Nothing lands in the plugin or in any repo, and no install
script runs. On a `work` profile, `npm: registry.npmjs.org` must be on the
[approved list](#approved-destinations-on-work); `--registry <url>` fetches the same paths from your
company's mirror instead.

With the add-on, `cortex-index.mjs` also writes `index.symbols`: the functions, classes and methods
each file defines (`src/cart.ts#total`, `src/cart.ts#Cart.add`), and the calls between them. Each
call carries a confidence. **extracted** means it is stated in the code: the same file, or a name an
import binds. **inferred** means one candidate was found by name. **ambiguous** means several were,
and all are kept. Calls that resolve to nothing are counted by reason, not listed. Clusters then
weigh calls between files too, and `index.parser` names the parser that built the index. Without
the add-on the index is exactly what it was, with `parser: "regex"`. Parsed files are cached in
`.cortex/index/symbols/` by content, so an unchanged file is not parsed twice.

Three ways to ask about them:

```bash
node index/cortex-impact.mjs --symbol src/cart.ts#total   # who calls it, and which callers no test covers
node mcp/cortex.js graph callers src/cart.ts#total         # the same callers, through the graph tool
node mcp/cortex.js graph callees src/cart.ts#Cart.add      # what it calls
node mcp/cortex.js graph defines src/cart.ts               # what a file defines
```

The `graph` MCP tool has the same `callers`, `callees` and `defines` ops. The count of callers is
a floor of **extracted** calls; inferred and ambiguous ones are listed apart and not counted.
Without the add-on these refuse and print the install command, rather than answering "no callers".

---

---

## The personal vault (the other half)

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
[ADR 0020](docs/adr/0020-the-vault-rituals-stay-in-the-one-plugin.md) records why that is kept.

> One rule: capture first, organize later. Nothing lives only in your head.

Since v1.1.0 there is also an **optional** Node MCP server in `mcp/` that turns the vault into live
`recall`/`capture` tools for MCP-speaking agents. It is strictly additive: everything below works
without installing it, and nothing in the vault depends on it.

### Vault quick start (5 minutes)

**1. Get the vault** — its own folder, never the Cortex checkout
```bash
git clone https://github.com/marinvch/Cortex.git
mkdir ~/cortex-brain
cp -r Cortex/templates/vault/. ~/cortex-brain/       # the empty skeleton: folders, connections, voice
cp Cortex/templates/home.md ~/cortex-brain/home.md   # your personal map
```
The rituals come from the plugin (`/plugin install cortex`, above), so they are available in the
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

---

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

The commands in this README that start with `cortex` need it on your PATH, and nothing puts it there
by itself. From a clone, run `npm link` once in `mcp/`. Without that, or from an installed plugin,
use `node <cortex>/mcp/cortex.js`. `tools/cortex-setup.mjs` tells you which applies on your machine.

The CLI is now `mcp/cortex.js`, its command is `cortex`, and the package is `cortex-mcp`. The file
`mcp/ai-os.js` and the `ai-os` and `ai-os-mcp` commands stay as aliases through 3.x and are removed
in 4.0.0, so a stamped workflow or a saved command keeps working until then.

### Using Cortex with Copilot, Gemini CLI or Codex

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

### Who installs what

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

---

## Use it on your other projects ⭐

This is the part that makes any AI coding agent faster and safer on a specific codebase.

**Step 1 — open the project repo** (in Claude Code / Cowork, or a terminal).

**Step 2 — give it a brain.** Two options:

- **Deep (recommended), AI-driven** — in Claude Code / Cowork, run:
  ```
  /setup-repo
  ```
  It indexes the code, asks once, and writes a real `AGENTS.md` (stack, architecture, conventions,
  gotchas), the agent shims and the rest of the loop. `/suggest-skills` adds skills that fit the stack.

- **Fast, deterministic** — from a terminal inside the repo:
  ```bash
  bash /path/to/cortex/tools/cortex-init.sh
  ```
  Detects the stack (package manager, framework, language, scripts, tsconfig, lint/CI, source dirs),
  scaffolds `AGENTS.md` + shims + skills, and **suggests relevant skills** for your stack.

**Step 3 — if the repo has an OLD engine** (`.ai-os/`, `.github/ai-os/`): both paths detect it and
tell you to run **`/migrate-legacy-engine`** first — it harvests the old memory into `AGENTS.md`, then
removes the cruft, so no knowledge is lost. An MCP server registered as `ai-os` whose command is
Cortex's own `mcp/server.js` is not that engine, and neither path treats it as one.

**Step 4 — register it with your vault** (optional, metadata only — no code leaves the repo):
```bash
bash /path/to/cortex/tools/cortex-init.sh --register-to-vault /path/to/your-vault
```
Now the repo shows up in the **Repos** tab of `cortex.html`.

**Step 5 — commit the brain** (`AGENTS.md` + shims) so your whole team's agents share it.

**Working in a critical area?** Run `/write-area-brief <dir>` to give it a deep, scoped `AGENTS.md` leaf
(auth, billing, a pipeline) so agents load narrow context — faster and less drift. Starting a risky
feature? `/design-spec` runs a brainstorm → spec → plan grounded by the brain.

> **Brownfield-safe:** a curated `AGENTS.md`/`CLAUDE.md` is never clobbered (you get
> `AGENTS.generated.md` to diff), existing files back up to `*.bak`, and it warns if a generated
> file is gitignored. Run `bash tools/cortex-init.sh --help` for all flags.

---

## The rituals (skills)

Plain `SKILL.md` files in `skills/`. Say "run my personal-setup skill" in Cowork/Claude Code, or run
`bash tools/cortex-sync-skills.sh` to expose them as `/slash` commands. Use the script rather than
`cp -r`: the mirror is gitignored, so nothing keeps it current, and a copy never removes anything
or refreshes a skill that changed. `--check` reports the drift without writing.

| Ritual | When | What it does |
|---|---|---|
| `/resume-work` | whenever you are lost | Reads this repo off disk and names the **one** command to run now |
| `/setup-repo` | per repo — start here | Index, report, and set up the whole development loop in one pass, after one confirmation |
| `/repo-map` | after install | Render the index as one offline HTML page — map, files, areas, gaps |
| `/personal-setup` | once | Interview you; fill `context/`, seed `home.md`, `connections.md` |
| `/quick-note` | anytime | One-line drop to the inbox |
| `/daily-plan` | each morning | Today's note + priorities + due items |

**That is 6 of 37.** The complete table — every ritual, when to run it, and the notes on which
pairs are *not* interchangeable — lives in [`AGENTS.md`](AGENTS.md#the-rituals) and is the single
source of truth. This README used to carry a second table of 20 rows that read as the list. Ten
skills were missing from it and nothing caught that, because a partial copy and a complete one look
identical until you count them. A subset that says it is a subset cannot drift that way; one that
does not, always does.

When you do not know which ritual you want, that is `/resume-work`. Each ritual's old name, from
before 3.0.0, is in [docs/renamed-rituals.md](docs/renamed-rituals.md).

---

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

## Privacy

This repository is **data-free**: it holds the product and nothing else, because it is cloned,
forked and read by strangers. A vault (`context/`, `inbox/`, `daily/`, `notes/`, `projects/`,
`areas/`, `resources/`, `decisions/`, `archives/`) lives in **its own private repo** — move one out
with `tools/cortex-vault-extract.sh` — and the paths stay gitignored here as a backstop, not as the
boundary. **Archiving is not sanitizing.** The product's own history is its git log and
`CHANGELOG.md`.

On a team, what is shared is the target repo's context layer — `AGENTS.md`, `.cortex/memory/` —
committed with that code. `core/scrub.js` refuses any memory write carrying a credential. On a
`work` profile it also refuses personal data, and nothing is pushed or posted except to a
destination on your company's [approved list](#approved-destinations-on-work).

### What Cortex runs, sends and fetches

- **The indexer, findings, View and every `index/` script** read the repo on disk and write only
  under its `.cortex/` (the first index run also appends three lines to `.gitignore`). They make no
  network calls and install nothing — Cortex has no runtime dependencies. Four things there are
  meant to be committed: `.cortex/memory/`; `.cortex/stamps.json`, the record of which files
  Cortex stamped into the repo and from which release; `.cortex/sections.json`, which
  `CLAUDE.md` sections your team edited and kept; and `.cortex/agents.json`, what you answered
  about the agents the repo already had. Three scripts write outside `.cortex/`, and
  `/setup-repo` runs each only on what you confirmed:
  - `cortex-stamps.mjs stamp` writes one file you confirmed, from a template, and records it. It
    refuses to write over a file it did not record, or one edited since, unless you said to.
  - `cortex-stamps.mjs update` rewrites only a file Cortex stamped that nobody has touched since,
    and never when `.cortex/stamps.json` names a newer Cortex than the one running. That check
    compares the record with the plugin's own `VERSION` file; nothing is fetched to make it.
  - `cortex-shared-plugin.mjs --write` adds two entries to `.claude/settings.json`, creating the
    file if there is none, and leaves every other key as it was. It refuses a file that does not
    parse as JSON. `--auto-update`, a separate choice, also writes `"autoUpdate": true` on a
    `cortex` entry it adds, and never changes one already there.
  - `cortex-section.mjs --append CLAUDE.md --from <file>` adds a block to the end of a markdown
    file in the repo, in that file's own line endings, and changes nothing already in it.
  - `cortex-section.mjs --replace team` rewrites the `## Working as a team` section of `CLAUDE.md`,
    and only when it is an earlier release's text that nobody has changed. Every other line of the
    file stays as it was, and a section the team edited is never replaced.
- **`node tools/cortex-parsers.mjs install` is the one Cortex command that downloads code**, and
  only when you run it. It fetches the parser packages pinned in `index/parsers.lock.json` from
  registry.npmjs.org (or the mirror you name), refuses any tarball whose sha512 differs from the
  lock, and writes only under `~/.cortex/parsers/`. On `work` the registry must be an approved
  destination. Indexing never fetches anything, with the add-on or without it.
  [ADR 0029](docs/adr/0029-code-parsers-are-an-add-on-the-user-installs.md).
- **Updates are Claude Code's, not Cortex's.** Cortex never checks for a newer release. With
  auto-update turned on, Claude Code fetches the marketplace itself; the manual update is the two
  `claude plugin` commands under [Keep it current](#keep-it-current).
- **The MCP server** (`mcp/server.js`, started as `node ${CLAUDE_PLUGIN_ROOT}/mcp/server.js`) runs
  `git` and nothing else that reaches a network, and only against a **team-brain** repository the
  user set up with `/create-team` or `/join-team`: it clones that repository once, `git pull`s it
  before a catch-up and an `inbox`, and on a team `capture`, `ask` and `answer` commit and
  `git push` there. In a product repo the clone is `.cortex/team/<team>/`, and Cortex adds that
  directory to the repo's `.gitignore` before it clones. With no
  team brain connected it makes no network call at all. The one exception is a team that selected
  a tracker in `team.json`: then `ask`, `answer` and `inbox` also call that tracker's REST API —
  GitHub, the team's ServiceNow instance or its Jira site — with the credential from your
  environment, and never on the `lab` profile. The note passes the secret gate before it
  is written, and the `home`/`work` profile decides which captures may leave the machine.
- **On a `work` profile, every one of those calls goes only to an approved destination.** Each
  push, pull, clone and tracker request is checked first against `~/.cortex/allowed-destinations`
  (or the file in `CORTEX_DESTINATIONS`). See [Approved destinations](#approved-destinations-on-work).
- **On a server you run, `tools/server/cortex-cron.sh`** pulls the team brain, writes a daily
  digest or weekly audit, and pushes it. With `ANTHROPIC_API_KEY` set it also sends the day's
  changes to the Anthropic API for a summary. Both the changes and the digest pass
  `tools/cortex-scrub.mjs` first, and a finding stops the run with nothing sent or pushed. Without
  a key, or without the scrubber, it calls no API and writes a plain digest from git. On `work` it
  also checks the API URL and the brain's remote with `tools/cortex-destinations.mjs`: an
  unapproved API means a plain digest, and an unapproved remote means the digest is committed
  locally and not pushed (exit 4). Without the checker, a `work` or `lab` server sends nothing.
- **The rituals** are instructions Claude follows, and say before each step that touches the
  network — `gh` for pull requests, `git clone` of a public repo you name — so it runs only when
  you ask for it.
- **Stamped into your repo, not run by the plugin:** `/setup-repo` can write GitHub Actions workflows.
  `cortex-review.yml` clones this repository, or your fork when a source is set, at a pinned
  release tag inside your CI to review each PR, and refuses to run it unless its code matches the
  digest recorded when the file was stamped, so a moved tag cannot change what runs
  ([ADR 0028](docs/adr/0028-stamped-ci-verifies-cortex-by-content-digest.md)); `agent-evals.yml`
  installs a pinned version of Claude Code from npm in your CI to run your eval cases. Both are
  files you read and commit. On a team's repo it can also add the
  `cortex` marketplace to `.claude/settings.json`. Then Claude Code, not Cortex, clones
  `github.com/marinvch/Cortex`, or your fork, on each teammate's machine once they trust the
  folder. The agent team is instructions too: agent files and
  a skill your own sessions follow. They run your repo's own commands. The one network step they
  name is the Project manager reading an issue with `gh issue view` when a task names one.
- **No telemetry.** Nothing is sent to the author or to any service Cortex runs.

### The vault firewall

**One vault holds exactly one world** — `home`, `work` or `lab`, set with `CORTEX_PROFILE`. A `home`
vault stores personal projects and knowledge only — never employer or client names, day-job
tickets, colleagues, or internal architecture. Even role-level detail counts ("back-end at a
regional bank"): the aggregate is the leak. A `work` vault is the same rule from the other side.

Work knowledge a team shares belongs in the **work repo's own context layer**, which stays inside that
repo. Every ritual enforces this: `/quick-note` and `/daily-plan` refuse the write, `/audit-notes`
treats a breach as a critical finding, `/register-projects` skips repos under a work
directory.

**What code enforces on `home`, and what is still a floor.** Code refuses a published write —
`capture`, `remember`, `ask`, `answer`, a project file, a contract — whose text matches a line of
your **employer denylist**: a file outside every repository, `~/.cortex/employer-denylist` or the
path in `CORTEX_DENYLIST`, one `org:`, `domain:`, `owner:`, `ticket:` (a regex such as `EXC-\d+`)
or `pattern:` per line. The refusal names the line, never the text. With no file nothing is checked,
and `tools/cortex-preflight.mjs` says so. Code also refuses an employer-shaped link in a project
file. Anything you did not list — a client named in passing, a colleague, a work repo on a public
forge — passes the code, and only the rituals' judgment stops it.
[ADR 0026](docs/adr/0026-the-employer-firewall-checks-the-names-you-give-it.md).

**Personal data.** The same gate looks for email addresses, phone numbers, IBANs and card numbers
in anything it publishes. On `home` and `lab` it warns and writes; on `work` it refuses. Set
`CORTEX_PII` to `warn`, `refuse` or `off` to override the profile. Committed memory is append-only, so removing personal data later
means rewriting git history and replacing every clone: [`docs/erasure.md`](docs/erasure.md) has the
procedure, and `CORTEX_AUTHOR=<pseudonym>` keeps your real name out of memory paths.
[ADR 0027](docs/adr/0027-personal-data-in-committed-memory-is-warned-about-and-erasable.md).

Full rule: [`templates/vault-AGENTS.md`](templates/vault-AGENTS.md) — the manual a vault carries as
its own `AGENTS.md`.

### Approved destinations on work

A machine that never set a profile runs as `home`, and `home` may send to any destination. The list
below applies only once `CORTEX_PROFILE=work` is set, so every work machine has to set it.

On a `work` profile, company material leaves the machine only for a destination your company
approved. The list is a file outside every repository, so IT can deploy it:
`~/.cortex/allowed-destinations`, or the path in `CORTEX_DESTINATIONS`. One line per destination:

```
# approved by IT. git: a host, optionally with an owner or group; https: a tracker or an API
git: github.com/your-org
git: gitlab.your-org.internal
https: your-org.service-now.com
# GitHub issues, if the team syncs asks there, and cortex-cron's summary
https: api.github.com
https: api.anthropic.com
npm: registry.npmjs.org
```

- Every push, pull, clone and tracker request checks it first. A host matches exactly, never by
  suffix, and an owner matches whole path segments, so `github.com/your-org` does not approve
  `github.com/your-org-evil`.
- **No list means nothing is approved.** An existing work install stops pushing until the file
  exists; captures and asks are still committed locally, and the result says why they were not
  pushed. `node tools/cortex-destinations.mjs status` and `tools/cortex-preflight.mjs` say how to
  fix it.
- Paths on this machine and `localhost` are always allowed. `home` allows any destination, and
  `lab` sends nothing anywhere.
- `node tools/cortex-destinations.mjs check git <url>` tells you whether a remote would be allowed.

[ADR 0030](docs/adr/0030-on-a-work-profile-nothing-leaves-except-to-an-approved-destination.md).

## No noise = no drift

`.cortexignore` is the single source of truth for what *isn't* knowledge (scaffolding, backups,
generated views, skills). Every generator reads it (via `tools/_cortex-lib.sh`), so the graph stays
clean and there's no per-script drift. `/audit-notes score` flags anything noisy that creeps in.

## Tools (`tools/`)

Every script here runs on a stock machine — no `npm install`,
no lockfile, no runtime dependency at all ([ADR 0004](docs/adr/0004-no-runtime-dependencies.md)).
That is the promise; "all bash" was the old shorthand for it, and it stopped being true the moment
`core/` and `index/` shipped.

**What is listed:** every script in `tools/` that a person, a ritual or cron runs directly. A file
that is only sourced by other scripts is a library, not a tool, and its name starts with `_`. `_cortex-lib.sh` holds the slug
rule, the clock, `knowledge_files()` and the root guard for `cortex.sh`, `cortex-rm.sh`,
`cortex-scan-projects.sh` and `cortex-sync-skills.sh`. `tools/test/` is the test harness, run through `bash tools/test/run.sh`.
`tools/test/tools-table.test.sh` fails when a script is missing from this table or a row names
none.

| Script | Does |
|---|---|
| `cortex-init.sh` | Install a codebase brain into any repo, with no Node and no clone needed |
| `cortex.sh` | Build/open `cortex.html` — the vault viewer |
| `cortex-rm.sh` | Remove a note safely (archive + de-link + refresh) |
| `cortex-scan-projects.sh` | Register your local git repos into the vault's `projects/`, metadata only |
| `cortex-sync-skills.sh` | Mirror `skills/` into `.claude/skills/`; `--check` reports drift |
| `cortex-vault-extract.sh` | Lift the personal-vault half out into its own repo; a dry run unless `--apply`. Deprecated, removed in 4.0.0 |
| `cortex-capability.mjs` | What each ritual needs from the setup running it |
| `cortex-frontmatter.mjs` | Is every ritual's frontmatter readable by a router; `--check` fails on the first bad line, strictly |
| `cortex-version.mjs` | `--set X.Y.Z` — stamp the version at all seven sites, refuse without a changelog entry |
| `cortex-release-notes.mjs` | `X.Y.Z` — that version's section of the changelog, for a release's notes; exit 1 if the section cannot be bounded exactly |
| `cortex-release-plan.mjs` | `--before <sha>` — what one push to master releases: nothing, a tag that already exists, or a new release and whether it takes Latest. The release workflow acts on it; it creates nothing itself |
| `cortex-preflight.mjs` | Root, profile, employer denylist and index freshness — what every ritual asks before it writes |
| `cortex-scrub.mjs` | The publish gate for shell scripts: credentials, the employer denylist on `home`, personal data; `--check` exits 2 on a refusal and names only kinds |
| `cortex-destinations.mjs` | Where this install may send things: `status` shows the profile and the approved-destinations list, `check <git\|https\|npm> <url>` exits 2 when the destination is refused |
| `cortex-parsers.mjs` | The optional parser add-on: `install` fetches the packages pinned in `index/parsers.lock.json` and checks their integrity, `status` compares what is installed with the lock, `remove` deletes it; exit 2 on a refused download |
| `cortex-setup.mjs` | `--agents copilot,gemini,codex` — register the Cortex MCP server in each agent's own config, project scope where it can be committed; a dry run unless `--write` |
| `cortex-pack.mjs` | `<job>` or `--all` — build the role pack for a job: its skills that work outside Claude Code, as folders and zips, plus the MCP config. Generated, never committed; each release attaches them. `--list` and `--check` write nothing |
| `cortex-plugin-check.mjs` | Which Cortex this session is actually running, and whether it is the one you edited |
| `cortex-skill-graph.mjs` | Which ritual reaches which; `--check` fails on one stranded in both directions |
| `cortex-skill-links.mjs` | Whether every link from a ritual to a file or a heading resolves; `--check` fails on a dead one |
| `cortex-skill-usage.mjs` | Which rituals your sessions have actually reached |
| `cortex-placeholders.mjs` | Did a file Cortex stamped keep a placeholder from its template; exit 1 if so |
| `cortex-claude-docs.mjs` | Are the Claude Code rules Cortex ships still stated on Anthropic's pages, and has Anthropic published a page Cortex has not seen (the Claude Code docs, the blog, and three sections of the platform docs); `--check` exits 1 on a stale rule, 3 on a new page |
| `cortex-site-facts.mjs` | The facts the public site states, read from source; `--check` names each one that drifted |
| `cortex-site-demo.mjs` | What a `/setup-repo` run prints on a new repo, a working project and a team's repo, captured for the site's walkthrough |
| `server/server-setup.sh` | Set up a team brain: the bare repo on a server, a clone on each machine, the cron lines |
| `server/cortex-cron.sh` | Run by cron on the server: pull the team brain, write a daily digest or weekly audit, push it |

Node also runs the codebase half (`core/`, `index/`), the optional MCP brain (`mcp/`), and the
prompt-gate hook in `.claude/hooks/`.

## License

MIT — see [LICENSE](LICENSE). Your notes are yours.

**Files Cortex stamps into your repository are yours too**: they are granted to you under MIT-0, so
no attribution and no notice is required, and Cortex adds no licence header to them. The short
quotations of Anthropic's documentation in `core/claude-code.js` (© Anthropic, not covered by
Cortex's licence) are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
