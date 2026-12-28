# Site pages and the Cortex source each one is written from

The one copy of this mapping (#415, #416). `/sync-website` reads it to decide which pages a change
touches; the site's own README points here rather than keeping a second table. Paths on the left are
routes in the site repo; paths on the right are in this repository.

**Rendered, not written.** Rows marked *facts* render from the committed `site-facts.json`. They
cannot drift in prose — refreshing that file is the whole update. Every other row is prose a person
reads, and is drafted from its sources.

**Captured, not written.** Rows marked *captured* show real output: `site-demo.json` is what
`tools/cortex-site-demo.mjs` recorded from a `/setup-repo` run on three small repos, and
`public/cortex-view-demo.html` is `index/cortex-view.mjs` run on this repository. Both are
regenerated on every sync.

| Route | Kind | Written from |
|---|---|---|
| `/` | prose + facts + captured | `README.md` intro, "Who it is for", "Install as a Claude plugin", "Your first 10 minutes" and "Where to start, by role"; version, install block and counts from `site-facts.json`; the walkthrough from `site-demo.json` |
| `/install` | prose + facts | `README.md` install section, its note on the 3.0.0 renames and "`/merge-work` is not Claude Code's `/ship`"; `docs/reference/install.md` "Running from your organisation's fork" and "A private copy"; `docs/reference/team.md` "Using Cortex with Copilot, Gemini CLI or Codex"; `docs/reference/install.md` "Keep it current" (turning on auto-update, which is off by default for a third-party marketplace; the two update commands; `/reload-plugins`; what an older plugin on a team is told; the shared-plugin settings a team's repo is offered, and that each teammate still installs once); `skills/setup-repo/SKILL.md` (consent gate) and `RUNS.md` (running unattended); `.claude-plugin/plugin.json`; `node` from `site-facts.json` |
| `/sequence` | prose | `docs/reference/sequence.md` "The order" table and the per-change table under it (`/change-impact --size`); `skills/resume-work/SKILL.md`; `skills/setup-repo/SKILL.md` (the second round: `/setup-repo evals`, `/setup-repo bands`) |
| `/what-lands` | prose | `docs/reference/what-lands.md` tree and "The agent team" (the roles, their tools, the single-or-team question, the debate, existing agents, the fence's limits, removal); `skills/setup-repo/APPLY.md` (the loop artifacts table); `skills/setup-repo/TEAM.md`; `templates/team/README.md`; `skills/review-change/SKILL.md` (the PR review workflow); `docs/adr/0002-committed-repo-memory.md`; `docs/adr/0019-the-agent-team-is-written-into-the-repo-and-run-by-the-main-session.md`; `README.md` "License" (MIT-0 for stamped files) |
| `/for-developers`, `/for-architects`, `/for-team-leads`, `/for-project-managers`, `/for-qa`, `/for-product-owners`, `/for-business-analysts` | prose + facts | one page per job in `core/job.js`: what that job installs (`docs/reference/team.md` "Who installs what"; the plugin's install block from `site-facts.json`, or the role pack from `tools/cortex-pack.mjs`'s README), the rituals `JOB_SKILLS` offers it first, and `CONTEXT.md` (Job, Role pack). A change to `JOB_SKILLS` or to a pack's install steps touches every row it names |
| `/index-and-findings` | prose | `CONTEXT.md` (Index, Findings, Enrichment, Symbol, Confidence); `index/AGENTS.md`; `docs/reference/repo-map.md` "Which function calls which (optional add-on)"; `docs/adr/0029-code-parsers-are-an-add-on-the-user-installs.md` |
| `/cortex-view` | prose + captured | the embedded view from `public/cortex-view-demo.html`; `docs/reference/repo-map.md` "See the repo, don't read about it"; `skills/repo-map/SKILL.md`; the header comments of `index/lib/view.mjs`, `index/lib/view-html.mjs` and `index/cortex-view.mjs` |
| `/context-layer` | prose | `CONTEXT.md` (Brief, Routing table); `skills/write-context-docs`, `skills/write-area-brief`, `skills/suggest-skills`, `skills/define-terms`, `skills/trim-agent-docs` |
| `/team-memory` | prose | `CONTEXT.md` (Memory, The gate); `docs/reference/team.md` "Asking another role", "Asks in GitHub, ServiceNow or Jira" and "Who serves this endpoint, and who calls it"; `skills/end-of-day-summary`, `skills/handover-notes`, `skills/whats-changed`, `skills/resume-work`, `skills/create-team`, `skills/join-team` |
| `/rituals` | facts | `site-facts.json` only |
| `/mcp` | prose + facts | `mcp/AGENTS.md`; the tool table from `site-facts.json` |
| `/cli` | prose | the CLI block in `docs/reference/repo-map.md`, and the "Tools" table in `docs/reference/tools.md` **copied row for row**, with the rule above it about what is listed. The site keeps no list of its own. `tools/test/tools-table.test.sh` pins that table to `tools/`. Usage detail comes from `tools/README.md` |
| `/principles` | prose | ADRs 0004, 0005, 0006, 0007, 0010, 0016, 0017, 0018, 0019, 0021, 0029; the "code layers" section of `AGENTS.md` |
| `/vault` | prose | `docs/reference/vault.md` |
| `/privacy` | prose | `docs/reference/privacy.md`, its firewall and approved-destinations sections; ADR 0015. The page carries **every** bullet of "What Cortex runs, sends and fetches": the `index/` scripts and the three that write outside `.cortex/`; who fetches an update (Claude Code, never Cortex); the MCP server's `git` use against a team brain; the parser add-on, the one command that downloads code; the rituals' network steps; the stamped CI workflows and marketplace entry; and "No telemetry". Also ADRs 0026 (the employer denylist), 0027 (personal data) and 0028 (the stamped CI digest), `docs/erasure.md` and `SECURITY.md` |
| `/contributing` | prose | `docs/changing-cortex.md`; `tools/test/run.sh` |
| `/migrate` | prose | `skills/migrate-legacy-engine/SKILL.md` |

**Not on the site yet.** `docs/reference/fleet.md`, `administrators.md`, `cross-repo-map.md`,
`agent-guarantees.md` and `review-quality.md` have no route. A change to one touches no page.

**Never on the site.** `docs/specs/` and `docs/plans/` are design records. They say what was decided
and in what order, for whoever builds it, and no route is written from them. Once a spec ships, the
page is drafted from the README, reference page, skill or ADR that the shipped work changed, not from the spec.

A route not in this table is one the ritual cannot keep true. Add its row when the site gains a page,
in the same PR.
