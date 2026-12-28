# 🧠 Cortex — a context manager for new and legacy codebases

**v3.5.1** · installable as a Claude plugin · docs at [marinvch.github.io/cortex-site](https://marinvch.github.io/cortex-site/) · see [CHANGELOG.md](CHANGELOG.md)

Point Cortex at a repository — new or legacy, yours alone or one a whole team shares — and it
builds real knowledge of it: what is there, how it is wired, where it is changing, and what is
missing. Then it writes the context layer your team and its agents work from. It changes nothing in
your repo until you pick what to act on.

![Cortex View — the Overview of this repository: vitals, the import graph as a particle cloud, next steps and timeline](docs/images/cortex-view.png)

## Who it is for

- A developer handed a codebase they did not write, who wants an agent that knows it from the
  first prompt.
- A team whose developers use different agents, and want one map for all of them
  ([what each agent reads](docs/reference/team.md#which-agent-reads-what)).
- A product owner or business analyst who needs a plain status traced to the code.

**No build step, no engine** — plain markdown and a little Node. The rituals are built for and
tested in Claude Code. The files they write are plain markdown, so other agents and any editor can
read them.

Use it alone on your own repos, or on a team: the context layer is committed with the code, so
everyone works from the same map and `.cortex/memory/` carries what one person learned to the rest.

## Install as a Claude plugin

You need [Claude Code](https://code.claude.com/docs/en/setup), `git`, and
[Node.js](https://nodejs.org) 20 or later on your `PATH`. The steps are the same on Windows, macOS and
Linux. **On Windows, install [Git for Windows](https://git-scm.com/downloads/win)**: some rituals run a
`bash` script, and it brings one. If your team takes the hooks `/setup-repo` offers, everyone who opens that
repo on Windows needs it too. Without it Claude Code cannot run a Bash hook, and the ones that guard
[block every edit or shell command](docs/reference/what-lands.md#hooks-on-windows).

**What has been run where:** Cortex is developed on Windows, and its tests run on Windows, macOS and Linux for
every change. Nobody has reported using it on a Mac day to day. If something fails there, please
[open an issue](https://github.com/marinvch/Cortex/issues).

Start Claude Code in your repository by running `claude`, then type these at its prompt, one at a time:

```
/plugin install cortex --marketplace marinvch/Cortex
/cortex:setup-repo
```

Run the first once per machine. If it opens the plugin's details, choose **Install for you**. If
Claude Code asks you to reload, run `/reload-plugins`. Run the second inside each repo you want Cortex
to serve — a working project or an empty one.

An installed plugin's commands carry its name: `/cortex:setup-repo`, `/cortex:resume-work`. These docs
write the short form, `/setup-repo`. Type `/cortex` to see them all, or ask in your own words.

The one-line install needs Claude Code 2.1.275 or later. On an older one, use two commands:

```
/plugin marketplace add marinvch/Cortex
/plugin install cortex@cortex
```

**It did not work?** Run `node --version` and `git --version` in the same terminal; both must answer.
Then `/plugin` lists what is installed and shows load errors, and `/mcp` shows whether the `cortex`
server started. Behind a company proxy, or with a company certificate, see
[these settings](docs/reference/install.md#behind-a-company-proxy). If your organisation restricts plugins or MCP servers, your administrator needs
[this page](docs/reference/administrators.md). To take the plugin off the machine, run
`/plugin uninstall cortex@cortex`. Your repos stay as they are: to clean one, first
[take out what Cortex added to it](docs/reference/what-lands.md#checking-and-removing-a-delivery).

Then turn on auto-update once — Claude Code leaves it off for third-party marketplaces like this
one, so without it no release reaches you: **`/plugin` → Marketplaces → select `cortex` → Enable
auto-update**. [Keep it current](docs/reference/install.md#keep-it-current) has the manual update
and what changes on a team.

**Used Cortex before 3.0.0?** Every ritual now has a plain name: `/cortex` is `/setup-repo`, and
`/cortex-review` is `/review-change`. Cortex's old `/ship` is now `/merge-work`. On current Claude
Code, typing `/ship` runs Claude Code's own command, which does a different job
([below](#merge-work-is-not-claude-codes-ship)).
[docs/renamed-rituals.md](docs/renamed-rituals.md) lists every old name and its new one.

## What it runs, reads, writes and sends

- **Runs.** While the plugin is on, Claude Code starts one local server per session,
  `node mcp/server.js`, which gives Claude the memory and recall tools. The rituals run this
  repository's Node and shell scripts, `git`, and `gh` when you work with pull requests. The plugin
  installs no hook and no mod, and has no dependencies to download.
- **Reads.** The files in the repo you run it in that git does not ignore, and the repo's history.
  Outside it: Claude Code's list of installed plugins, your own settings in `~/.cortex/`, and, only
  when you ask which skills are used, the skill names in Claude Code's session records. A ritual you
  point at `~/.claude`, such as `/trim-agent-docs`, reads what you point it at.
- **Writes.** Indexing and reporting write under `.cortex/`, plus three lines in `.gitignore`.
  Everything else in your repo is written after you pick it. The files and lines Cortex's scripts add
  are recorded, so [`cortex remove`](docs/reference/what-lands.md#checking-and-removing-a-delivery)
  can take them out again. A brief Claude wrote, such as `AGENTS.md`, is yours to keep or delete.
  A memory entry is filed under a short form of your git `user.name`, or of `CORTEX_AUTHOR` if you set it.
  A name outside plain ASCII gets a short code at the end; `CORTEX_AUTHOR` chooses a readable one.
  Outside the repo, only when you run the ritual or command that does it: a handover note in the temp
  folder, your Claude Code or Codex configuration, and the parser add-on in `~/.cortex/`.
- **Sends.** No telemetry, and nothing to the author. With no team set up, the server makes no network
  call. If you connect a **team brain**, notes, questions and answers are pushed to that git repository,
  and to GitHub, ServiceNow or Jira if your team chose one, with the credential in your environment
  (`GITHUB_TOKEN` or `GH_TOKEN`, `SERVICENOW_*`, `JIRA_*`). A secret scan runs before each of those
  writes. It catches known formats, not every secret. The CI workflows `/setup-repo` offers run in
  your own GitHub Actions, and one of them calls the Anthropic API with a key you add.
- **Downloads.** Nothing by itself. The optional [parser add-on](docs/reference/repo-map.md) is
  fetched from npm only when you run its install command, and `/connect-mcp` installs a few other
  Claude Code plugins when you run it.

Claude itself reads your files under your agreement with Anthropic, as it does without Cortex.
[Privacy](docs/reference/privacy.md) has every script, file and destination.

## Your first 10 minutes

`/setup-repo` indexes the codebase, writes **one findings report** — issues, gaps, recommendations,
ranked — works out which parts of the development loop the repo is missing (a verification block in
`CLAUDE.md`, a verifier subagent, `REVIEW.md`, a PR review workflow, hooks,
[deny rules for actions that cannot be undone](docs/reference/what-lands.md#guards),
[an approved list of commands](docs/reference/what-lands.md#safe-to-run), an `intent/` home,
evals, control bands, [an agent team](docs/reference/what-lands.md#the-agent-team)), and then **stops and
asks once**. Nothing in your repo is modified until you pick what to act on.
Indexing and reporting write only under `.cortex/` — plus three `.gitignore` lines on the first
run, after you agree — and a different skill applies changes.

Here is what its read half printed on a small Express service with one test, CI and no agent files.
It is the `legacy` repo that `tools/cortex-site-demo.mjs` builds for the public site's walkthrough.
The lines are the CLIs' own output; absolute paths are shortened and some loop rows are cut.

```
Indexed 7 files (50 lines), 3 imports, 1 tests
Languages: javascript 4, yaml 1, json 1, markdown 1
Areas: 4
Layers: 3 (depth 0 = foundation)
Routes: 0 calls, 0 gateway routes, 1 handlers — resolve them with node index/cortex-routes.mjs
Wrote .cortex/index/index.json
Created .cortex/ — generated artifacts live here; .cortex/memory/ is committed on purpose.
Added to .gitignore: .cortex/index/, .cortex/findings/, .cortex/view/

5 findings (1 high, 1 medium, 3 low)
Wrote .cortex/findings/2026-12-13.md

0 of 9 artifacts in place. Every ✓ is a file on disk, not a guess.

Build     spec.md becomes plan.md, then a diff
  → The root brief — what a new joiner would need on day one
      Express — read from package.json
      AGENTS.md  CLAUDE.md  GEMINI.md
Test      the diff proves itself
  → The verification block — how Claude checks its own work
      test: npm test · lint: npm run lint — detected, so there are real commands for the block to send Claude to
      CLAUDE.md#Verifying your work
  · evals/ — regression tests for the agent's own configuration
      .github/workflows is present — CLAUDE.md, skills and hooks steer the agent, so they deserve the regression testing code gets
      needs: CLAUDE.md or AGENTS.md — the configuration an eval regresses against
      evals/  .github/workflows/agent-evals.yml
```

The five findings, highest first: no agent context file, no `CONTEXT.md` glossary, no architecture
decision records, no committed memory store, and the hot spots. A row marked `·` waits on an earlier
one and is listed, not dropped.

You answer once. What lands in your repo is what you picked:

- **A findings report** — issues, gaps and recommendations, ranked. Nothing changes until you pick.
- **A small root `AGENTS.md`** with a routing table, scoped briefs where an area earns one, and
  one-line files that point Claude Code and Gemini CLI at it.
- **A domain glossary and decision records** — `CONTEXT.md` and `docs/adr/`.
- **A committed team memory** — `.cortex/memory/`, so what one developer learned reaches the rest.

**Every conclusion is a proposal.** Indexing and reporting cannot modify your repository; a
separate, explicitly invoked skill applies what you choose. The user decides, not the AI.

If you stop halfway, `/resume-work` reads the repo off disk and names the one command to run next.
`/repo-map` draws the repo as one offline page. [What lands in your repo](docs/reference/what-lands.md)
has the full tree.

## The rituals you will use most

| Ritual | When | What it does |
|---|---|---|
| `/setup-repo` | per repo — start here | Index, report, and set up the whole development loop in one pass, after one confirmation |
| `/resume-work` | whenever you are lost | Reads this repo off disk and names the **one** command to run now |
| `/change-impact` | before touching files | Which files depend on the ones you are changing, and which of them no test covers |
| `/review-change` | before committing | Checks a change against the repo's own docs, and finds the docs it made wrong |
| `/merge-work` | work is finished | Judges it against the repo's docs, merges pull requests in an order that strands none, cleans up |

**That is 5 of 38.** The complete table — every ritual and when to run it — lives in
[`AGENTS.md`](AGENTS.md#the-rituals) and is the single source of truth. Which pairs are *not*
interchangeable is in [`references/choosing-a-ritual.md`](references/choosing-a-ritual.md). When you do not know which ritual you want, that is `/resume-work`.

### `/merge-work` is not Claude Code's `/ship`

Claude Code bundles its own `/ship` and `/steward` where they are available
([its /ship page](https://code.claude.com/docs/en/ship-command), as read in December 2026).
Neither is part of Cortex, and neither does what `/merge-work` does:

- **Claude Code's `/ship`** gets the current branch onto a pull request (pushing it, and on the
  default branch creating a new one first), reviews it, then tends it — CI failures, conflicts,
  review comments — until it is merged or closed. It is blocked from merging on its own and leaves
  the merge to you.
- **Claude Code's `/steward`** tends the open pull request of the current branch the same way,
  without reviewing it first, and leaves the merge to you as well.
- **Cortex's `/merge-work`** judges finished work against the repo's own docs, works out the order
  several pull requests can merge in without stranding any, says that order and why, merges them one
  at a time, and deletes the branches that are merged.

Use `/ship` to get one branch to a reviewed pull request. Use `/merge-work` when there is finished
work to land and clean up.

## Where to start, by role

**A solo developer with a legacy repo.** Run `/setup-repo` and read the findings before you pick.
If the repo already has an `AGENTS.md` or `CLAUDE.md`, run `/trim-agent-docs` before
`/write-context-docs` so you end with one file. If it has a retired `.ai-os/` engine, run
`/migrate-legacy-engine` first. Then [the setup sequence](docs/reference/sequence.md) and
[the repo map](docs/reference/repo-map.md).

**A team with mixed agents — Claude, Copilot, Gemini CLI, Codex.** The context layer is plain
`AGENTS.md`, with a one-line pointer for the agents that look for another name. Most agents read it;
some Copilot chat and in-editor review surfaces do not, and Cortex is tested with Claude Code only, so
check [what each agent reads](docs/reference/team.md#which-agent-reads-what) and [what each one guarantees](docs/reference/agent-guarantees.md) before you rely on it.
The lead runs `/create-team` once; each product repo runs `/join-team`. When `/setup-repo` sees Copilot or Gemini CLI in a repo, it offers
its `other-agents` row, which registers the Cortex server in each agent's own config
([how it decides](docs/reference/team.md#using-cortex-with-copilot-gemini-cli-or-codex)).
`tools/cortex-setup.mjs --agents copilot,gemini,codex` prints the same plan by hand, and `--write`
applies it.
[Cortex on a team](docs/reference/team.md) covers asks, trackers and endpoint contracts.

**A private copy for an organisation or a homelab.** Host Cortex in a private repository you
control, keep this repository as an `upstream` remote, and point Cortex at your copy as its source.
A GitHub fork of a public repository cannot be made private, so start from an empty private
repository instead. [A private copy](docs/reference/install.md#a-private-copy) has the commands and
what changes for CI.

**A product owner or business analyst.** You do not need Claude Code. Install the `po` or `ba`
role pack in Claude Desktop, claude.ai or another assistant. `/story-map` gives a plain status of
the epics traced to the code, and `/define-terms` and `/challenge-plan` work on the words and the
plan. [Who installs what](docs/reference/team.md#who-installs-what) lists each job's pack.

## Reference

| Page | What it covers |
|---|---|
| [Installing and updating](docs/reference/install.md) | Keep it current, team-wide auto-update, running from your organisation's fork, a private copy |
| [For administrators](docs/reference/administrators.md) | Deploying Cortex to an organisation: a reviewed copy, a pinned version, managed settings, and what still works when MCP servers are blocked |
| [One setup in many repositories](docs/reference/fleet.md) | Delivering the same rules, skills, agents and hooks to several repositories by pull request |
| [A map across repositories](docs/reference/cross-repo-map.md) | Which screen calls which endpoint in which service, refreshed by pull request |
| [The setup sequence](docs/reference/sequence.md) | The order of the setup rituals, what to run per change, using Cortex on other projects, how the rituals are exposed |
| [What lands in your repo](docs/reference/what-lands.md) | The tree `/setup-repo` writes, the agent team, and `cortex check` / `cortex remove` to compare a delivery and take it out |
| [The repo map and the CLIs](docs/reference/repo-map.md) | `/repo-map`, the `index/` command-line tools, the `graph` tool, the parser add-on |
| [Cortex on a team](docs/reference/team.md) | Asking another role, asks in GitHub, ServiceNow or Jira, endpoint contracts, Copilot, Gemini CLI and Codex, who installs what |
| [What each agent guarantees](docs/reference/agent-guarantees.md) | Claude Code, Copilot, Cursor, Codex and Gemini CLI: hooks, approved commands, protected files, each with its source |
| [Measure your AI review](docs/reference/review-quality.md) | An opt-in kit of planted violations, and a score of what your review found |
| [Privacy](docs/reference/privacy.md) | What Cortex runs, sends and fetches, the vault firewall, approved destinations on `work` |
| [The personal vault](docs/reference/vault.md) | The optional notes vault, its quick start, and connecting the live brain over MCP |
| [Scripts](docs/reference/tools.md) | Every script in `tools/` |
| [Renamed rituals](docs/renamed-rituals.md) | Each pre-3.0.0 ritual name and its new one |

## License

MIT — see [LICENSE](LICENSE). Your notes are yours.

**Files Cortex stamps into your repository are yours too**: they are granted to you under MIT-0, so
no attribution and no notice is required, and Cortex adds no licence header to them. The short
quotations of Anthropic's documentation in `core/claude-code.js` (© Anthropic, not covered by
Cortex's licence) are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
