# Cortex — Agent Brief

The single source of truth for any AI agent working in **this repository**. Claude reads
`CLAUDE.md`, Gemini reads `GEMINI.md` — both are shims importing this file. Other tools read it
natively.

## What this is

**Cortex is a project: a context manager for new and legacy codebases**, shipped as a Claude plugin
and as a clone-and-run repo. People point it at *their* codebases — personal repos, and team repos
at work where several developers share one committed context layer (`AGENTS.md`, scoped briefs,
`CONTEXT.md`, `docs/adr/`, `.cortex/memory/`). The rituals below are its interface; `core/`,
`index/` and `mcp/` are its implementation.

Treat this repository the way its users treat theirs — as source code with contributors, tests, CI
and releases. It is not anybody's second brain.

## The one rule (data-free)

**This repository holds the product and nothing else.** No user's content lives here — committed
or untracked — because the product is cloned, forked and read by strangers, and gitignore is not a
security boundary. That covers personal notes, employer or client names, work tickets, colleague
names, and any team's internal architecture. Examples in docs and fixtures stay generic.

A **vault** — the optional personal second brain the capture rituals serve — lives in its own
private repository and is reached through `CORTEX_ROOT`. Its operating manual, including the
firewall that keeps a `home` vault and a `work` vault apart, is
[`templates/vault-AGENTS.md`](templates/vault-AGENTS.md); a vault carries a copy as its own
`AGENTS.md`. When a ritual says "the firewall", that file holds the rule and
[ADR 0015](docs/adr/0015-a-profile-is-the-world-an-install-serves.md) the reasoning.

The product's history is its git log and `CHANGELOG.md`; `archives/` is kept only for a vault and
is ignored in full here.

**Vague prompts go through `/clarify-request` first.** In this checkout a `UserPromptSubmit` hook
scores them. The plugin ships no hook, so anywhere else the ritual is reached by its description,
and an agent applies the rules in `skills/clarify-request/SKILL.md` by judgment.

## The rituals

Each is a plain-markdown `SKILL.md` under `skills/`, the canonical copy an installed plugin loads. To
run this checkout's own copy, `claude --plugin-dir .`; `/update-plugin` has the other ways.

Names from before 3.0.0 are in [`docs/renamed-rituals.md`](docs/renamed-rituals.md).

| Ritual | When | Does |
|---|---|---|
| `/setup-repo` | **per repo — start here** | index, report, and set up the whole loop after one confirmation; or a report only |
| `/personal-setup` | once | interview the user; fill `context/`, `home.md`, `connections.md` |
| `/quick-note` | anytime | one-line drop to `inbox/` or today's daily note |
| `/daily-plan` | each day | open today's note; surface priorities + due items |
| `/weekly-review` | weekly | empty `inbox/`, update `projects/`, restamp `current-focus` |
| `/retrospective` | biweekly | Notice→Decide→Build interview; ship one artifact |
| `/audit-notes` | periodic | vault health: fix orphans, dead links, misplaced files, privacy leaks; `score`; `graph` |
| `/resume-work` | work in flight, or lost | committed, uncommitted, diverged, what is left, and the one command to run now |
| `/merge-work` | work is finished | judge it against the docs, one PR at a time, merge in an order that strands nothing |
| `/sync-website` | after a release | refresh the public site's facts, redraft changed pages, PR after approval |
| `/update-plugin` | a skill edit had no effect | make the Cortex this session runs the one you edited |
| `/repo-map` | after install | render the index as one offline HTML page |
| `/write-context-docs` | on request | write the context layer — root `AGENTS.md`, shims, `CONTEXT.md`, `docs/adr/` |
| `/summarize-files` | on request | add summaries, roles and tags on top of the index. Costs tokens; optional |
| `/write-area-brief` | per critical area | write scoped `AGENTS.md` leaves + wire the root routing table |
| `/suggest-skills` | after scaffold | propose + write skills that fit the detected stack |
| `/change-impact` | before a change | who depends on these files, and what no test covers; `--against` another session; `--size` |
| `/ask-another-repo` | a question leaves this repo | answer from the team's cross-repository map: screen, endpoint, service, handler |
| `/review-change` | before committing | judge a change against the repo's docs, and spot the ones it made wrong |
| `/debug-issue` | on a hard bug | a loop that goes red first, then causes ranked against the repo's invariants |
| `/set-profile` | per machine | show or set which world this install serves — home · work · lab |
| `/end-of-day-summary` | end of day | consolidate the day into the repo's committed `.cortex/memory/` |
| `/handover-notes` | leaving work mid-flight | compact this conversation to the OS temp dir for the next agent |
| `/trim-agent-docs` | per repo | audit and slim agent context files; judge a skill collection by use |
| `/write-agent-docs` | writing any agent-facing doc | the authoring discipline, and the steps that create and wire a new skill |
| `/define-terms` | per repo, ongoing | sharpen the glossary: write its `CONTEXT.md` and ADRs |
| `/design-spec` | per risky feature | brainstorm → design spec → plan. **No code.** |
| `/migrate-legacy-engine` | per repo, once | move off the retired `.ai-os/` engine |
| `/resolve-conflicts` | on conflict | resolve a stuck merge/rebase by intent, hunk by hunk. Never `--abort` |
| `/register-projects` | anytime | register personal repos into `projects/` — metadata only |
| `/connect-mcp` | once per machine | install the Core plugin bundle; register `mcp/server.js` at user scope |
| `/create-team` | leader, once | create + seed the shared team-brain repo |
| `/join-team` | per product repo | clone the team-brain; drop `.cortex/connector.json` |
| `/whats-changed` | after time away | brain notes and git history: what changed and why |
| `/story-map` | a PM's status | each epic traced to the code, open asks, risk. Never estimates |
| `/challenge-plan` | before committing to a plan | interview in rounds until the design tree has no unresolved branch |
| `/architecture-review` | on request | find modules worth deepening, report them as HTML, work one |
| `/clarify-request` | on a vague prompt | score the prompt and sharpen it before work starts |

`node tools/cortex-capability.mjs` prints what each needs from the setup running it, and
`node tools/cortex-skill-graph.mjs` how they hand off to each other.

Two rituals that look alike, or an order that matters: read
[`references/choosing-a-ritual.md`](references/choosing-a-ritual.md) before picking. On a repo that has
never seen Cortex it is `/setup-repo`; in the middle of anything it is `/resume-work`.

**Changing Cortex itself**: read [`docs/changing-cortex.md`](docs/changing-cortex.md) before editing
anything here, whichever package you are in. Each of its rules exists because the mistake it prevents
has been made once already.

## The code layers

```
      core/          shared kernel — depends on nothing else in this repo
     /     \         paths (the root guard) · scrub (the secret gate) · memory · date
 index/    mcp/      leaves — depend on core, never on each other
```

### Where to look

Read this file, match your work to a row, then open **one** leaf. Do not read all three.

First, though: [`docs/changing-cortex.md`](docs/changing-cortex.md) holds the invariants that apply
to **every** row below — how versions are stamped, what a destructive shell tool must route
through, what a ritual must declare. Read it once before your first change here.

| Working in | Read first |
|---|---|
| `core/` — paths, scrub, memory, date | [`core/AGENTS.md`](core/AGENTS.md) |
| `index/` — indexer, findings, enrichment | [`index/AGENTS.md`](index/AGENTS.md) |
| `mcp/` — the live brain, the `cortex` CLI | [`mcp/AGENTS.md`](mcp/AGENTS.md) |
| `tools/` — the scripts a person runs, and the repo's self-checks | [`tools/AGENTS.md`](tools/AGENTS.md) |
| `evals/` — scored tasks for skills, training them with SkillOpt, and the outcome harness | [`evals/AGENTS.md`](evals/AGENTS.md), then [`evals/README.md`](evals/README.md) for how to run them |
| `skills/`, `templates/`, `references/` | this file is enough |

Domain terms are defined once in [`CONTEXT.md`](CONTEXT.md); decisions and their rejected
alternatives are in [`docs/adr/`](docs/adr/).

`core/test/architecture.test.js` enforces the layering: it fails if `core/` reaches upward, or if either
leaf imports the other. It exists because the rule was already broken once — `index/` was pulling
the secret scanner and a date helper straight out of `mcp/lib/`. Shared code goes in `core/`;
convenience imports across leaves are how two packages get welded into one.
- **Leaf-internal invariants live in the leaf, not here.** `mcp/AGENTS.md` owns the Vault door, the
  two server modes and the mode/audience seam; `index/AGENTS.md` owns determinism, regex import
  resolution, the three coverage signals, and why the walker asks git rather than `.cortexignore`.
  Copies of them here drifted once already; read the leaf before changing behaviour it governs, and
  write the detail there.
- [[codebase-design]] is vocabulary, not a ritual — the words for *how code is shaped* (module,
  interface, depth, seam, adapter). [[operating-principles]] decides what to build; that decides
  what it looks like. `/design-spec` and `/write-area-brief` should both speak it.

Two subagents live in **`agents/`** — `cortex-auditor` (dispatched by `/audit-notes`) and
`cortex-role-reviewer` (dispatched by `/review-change`, once per angle: security, performance,
accessibility, data-integrity, operability, dx). A role reviewer grounds itself in the target repo's
index and must cite `path:line` — an ungrounded persona gives advice true everywhere and actionable
nowhere. Both live in `agents/` because an installed plugin loads subagents from there;
`.claude/agents/` would work in this checkout and ship to nobody.

## Tests

Nothing to install or build: Node 20 or later and bash. The one linter is `shellcheck -S warning`, which
CI runs on `tools/*.sh` and `tools/server/*.sh`. Run what covers your change.

| Changed | Run |
|---|---|
| `core/`, or a skill's frontmatter | `node --test core/test/*.test.js` |
| `index/`, or what a ritual says | `node --test index/test/*.test.mjs` |
| `mcp/` | `cd mcp && npm test` |
| `evals/`, or a `description:` | `node --test evals/test/*.test.mjs`, then `node evals/run.mjs --check` |
| `tools/`, any `.sh`, this file | `bash tools/test/run.sh <filter>`. Without a filter it runs everything, for many minutes. Never run a `*.test.sh` file directly |
