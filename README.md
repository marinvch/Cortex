# 🧠 Cortex — a context manager for new and legacy codebases

**v3.3.0** · installable as a Claude plugin · docs at [marinvch.github.io/cortex-site](https://marinvch.github.io/cortex-site/) · see [CHANGELOG.md](CHANGELOG.md)

Point Cortex at a repository — new or legacy, yours alone or one a whole team shares — and it
builds real knowledge of it: what is there, how it is wired, where it is changing, and what is
missing. Then it writes the context layer every developer's agent reads. It changes nothing in your
repo until you pick what to act on.

![Cortex View — the Overview of this repository: vitals, the import graph as a particle cloud, next steps and timeline](docs/images/cortex-view.png)

## Who it is for

- A developer handed a codebase they did not write, who wants an agent that knows it from the
  first prompt.
- A team whose developers use different agents, and want all of them to read one map.
- A product owner or business analyst who needs a plain status traced to the code.

**No build step, no engine** — plain markdown and a little Node, readable by any editor and by any
AI agent (Claude, Gemini, Copilot, Cursor).

Use it alone on your own repos, or on a team: the context layer is committed with the code, so
every developer's agent reads the same map and `.cortex/memory/` carries what one person learned to
the rest.

## Install as a Claude plugin

```
/plugin marketplace add marinvch/Cortex
/plugin install cortex
/setup-repo
```

Run the first two once per machine. Run `/setup-repo` inside each repo you want Cortex to serve — a
working project or an empty one.

Then turn on auto-update once — Claude Code leaves it off for third-party marketplaces like this
one, so without it no release reaches you: **`/plugin` → Marketplaces → select `cortex` → Enable
auto-update**. [Keep it current](docs/reference/install.md#keep-it-current) has the manual update
and what changes on a team.

**Used Cortex before 3.0.0?** Every ritual now has a plain name: `/cortex` is `/setup-repo`, and
`/cortex-review` is `/review-change`. Cortex's old `/ship` is now `/merge-work`. On current Claude
Code, typing `/ship` runs Claude Code's own command, which does a different job
([below](#merge-work-is-not-claude-codes-ship)).
[docs/renamed-rituals.md](docs/renamed-rituals.md) lists every old name and its new one.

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
      test: npm test · lint: npm run lint — detected, so the block can name real commands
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
  shims so Claude, Gemini, Copilot and Cursor all read the same file.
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

**That is 5 of 37.** The complete table — every ritual, when to run it, and the notes on which
pairs are *not* interchangeable — lives in [`AGENTS.md`](AGENTS.md#the-rituals) and is the single
source of truth. When you do not know which ritual you want, that is `/resume-work`.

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
`AGENTS.md` plus shims, so every agent reads the same file. The lead runs `/create-team` once; each
product repo runs `/join-team`. When `/setup-repo` sees Copilot or Gemini CLI in a repo, it offers
its `other-agents` row, which registers the Cortex server in each agent's own config
([how it decides](docs/reference/team.md#using-cortex-with-copilot-gemini-cli-or-codex)).
`tools/cortex-setup.mjs --agents copilot,gemini,codex` prints the same plan by hand, and `--write`
applies it.
[Cortex on a team](docs/reference/team.md) covers asks, trackers, endpoint contracts and which
Copilot surfaces read `AGENTS.md`.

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
| [The setup sequence](docs/reference/sequence.md) | The order of the setup rituals, what to run per change, using Cortex on other projects, how the rituals are exposed |
| [What lands in your repo](docs/reference/what-lands.md) | The tree `/setup-repo` writes, the agent team, and `cortex check` / `cortex remove` to compare a delivery and take it out |
| [The repo map and the CLIs](docs/reference/repo-map.md) | `/repo-map`, the `index/` command-line tools, the `graph` tool, the parser add-on |
| [Cortex on a team](docs/reference/team.md) | Asking another role, asks in GitHub, ServiceNow or Jira, endpoint contracts, Copilot, Gemini CLI and Codex, who installs what |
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
