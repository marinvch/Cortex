# Changing Cortex itself

**Read this before editing anything in this repository.** It is the one file that applies no
matter which package you are in — `AGENTS.md` routes you to a leaf by directory, and these rules
sit above that routing.

It lives here rather than in `AGENTS.md` because the root is the map — what Cortex is, the rituals,
the routing table — and it is loaded on every turn, whatever the task. Keeping sixty lines of
contributor invariants there cost attention on every turn and pushed the root past its own size
finding.

Every rule below has an ADR holding the argument and the rejected alternatives. Read the ADR
before overturning one; the line here is the trigger, not the case.

- **`/setup-repo` never modifies a target repo before the user chooses**, in the full pass or the
  report-only one, and it is model-invocable anyway. What protects the repo is the **consent gate**, not an invocation flag:
  indexing and the findings report are read-only by construction, and `/write-context-docs` is the
  separate skill that applies changes. If you are editing source before the user picked something,
  you have left the skill. Do not add `disable-model-invocation` to it for consistency — that flag
  marks *once-only or destructive*, not *read-only*.
  [ADR 0005](adr/0005-the-install-sequence-may-start-itself.md).
- **`/setup-repo`'s steps that write live in `APPLY.md` and `CLOSE.md`, and its questions in `ASK.md`.**
  After a compaction Claude Code keeps the first 5,000 tokens of an invoked skill, so a rule further down
  the main file is lost in a long install. `evals/test/ritual-text.test.mjs` holds the main file under
  that. Add detail to a step's own file.
- The rituals that **do** carry `disable-model-invocation: true` are once-only, destructive, or
  reached by name, so none may auto-fire. `grep -l '^disable-model-invocation: true' skills/*/SKILL.md`
  is the list of record; keep the flag when editing their frontmatter. Anchor the grep — the flag is
  discussed in prose too, and the unanchored version counts a skill that merely mentions it, which is
  how this line carried the wrong number from 2.14.0 until 2.36.0.
- **The findings report is the install's script, so `analyse()`'s ranking is control flow.** `/setup-repo`
  walks it merged with `loop.mjs`'s worklist, whose rank is control flow for the same reason.
  The wizard walks `offers()` top-down, so re-ranking a finding changes the interview, not just a
  document. Offers collapse by action; severity never implies an offer. Read the worklist with
  `cortex-findings.mjs --offers`, which writes nothing.
  [ADR 0006](adr/0006-the-report-is-the-wizards-script.md).
- **A guarantee attaches to the act, not to the skill that performs it.** If a promise can be kept
  by code, put it in code — the `.gitignore` write for `.cortex/` happens in `index/lib/generated.mjs`
  at first creation, so no skill has to remember it. If it genuinely needs judgment, leave it in
  prose and **test that the prose is there**: `core/test/plugin.test.js` fails when a skill that can
  create `.cortex/` does not state the consent gate. Five entry points could perform that first write
  and one carried each promise, which is how a repo ended up with untracked artifacts created by a
  ritual that never asked. [ADR 0016](adr/0016-a-guarantee-belongs-to-the-act-not-to-the-skill.md).
- **Cortex writes into a file the team also writes only through `writeTracked`** (`core/edit-record.js`,
  #717). It writes the file and records what was added in `.cortex/edits.json` as one act, and that
  record is the only thing `cortex remove` can undo. A writer that calls `writeFileSync` on
  `.gitignore`, `settings.json` or `CLAUDE.md` leaves a change no removal can take out. Removal
  itself (`core/delivery.js`) never deletes or modifies a file whose hash is not the one recorded;
  do not loosen that to make a removal finish, because reporting a kept file is the safe failure.
- **A template that says something is refused ships the thing that refuses it.** #457 removed a
  test-file lock that prose promised and no template provided. The Tester's fence is now the model.
  `templates/team/tester.md` may say edits outside test files are refused only because its
  frontmatter declares the `PreToolUse` hook and `templates/team/test-paths.sh` exists, and
  `index/test/team-templates.test.mjs` fails if either goes. An allow-list hook fails closed: every
  input it cannot read exits 2, the opposite of the deny-list `protected-paths.sh`.
  `tools/test/test-paths.test.sh` pins that. What the fence cannot cover (an untrusted folder,
  `claude -p`, Bash) is written in `templates/team/README.md`.
- **Assert the property, not the symptom you thought of.** The read-only test for `--out` checked
  for a stray `.cortex/` directory, so when a change started editing the target's `.gitignore`
  instead, CI stayed green while the promise was broken. It fingerprints the whole tree now. A test
  naming one symptom passes for every other way of failing.
- **A destructive shell tool must route its target through `resolve_in_root` (`tools/_cortex-lib.sh`).**
  [ADR 0010](adr/0010-the-shell-half-gets-the-guard-too.md); `destructive-guard.test.sh` enforces it, and
  [`tools/AGENTS.md`](../tools/AGENTS.md) has the detail.
- **A `tools/test/*.test.sh` file is a fragment, and only `tools/test/run.sh` may run it.** Run alone it
  writes into the repository you stand in. `fragment-guard.test.sh` pins it;
  [`tools/AGENTS.md`](../tools/AGENTS.md) has the incident.
- **Never hand-edit a version. Run `node tools/cortex-version.mjs --set <x.y.z>`.** `VERSION` is the
  interface; the seven sites holding a copy are implementation, and the writer and the drift check
  read one `SITES` list. The `## [x.y.z]` changelog entry is the one thing the tool will not write.
  [ADR 0013](adr/0013-the-version-has-one-home.md), and
  [ADR 0014](adr/0014-the-package-split-stays-rejected.md) before proposing a package split.
- **Stamping a version on `master` is releasing it.** `.github/workflows/release.yml` tags the merge
  commit and publishes that version's changelog section minutes after a merge that raises `VERSION`.
  Nothing sits between the merge and the release, so stamp only what is ready to be public, and
  never lower `VERSION`. What the workflow does is decided by `tools/cortex-release-plan.mjs` and
  tested in `tools/test/release-plan.test.sh`; change the rule there, not in the workflow's shell.
  [ADR 0022](adr/0022-stamping-a-version-on-master-releases-it.md) says how to undo a release.
- **Keep the marketplace's and the plugin's names if the repository or its folder ever moves.** For an
  organisation that manages the marketplace entry, a changed address counts as removing the marketplace,
  and that uninstalls the plugin for its users. The way through is `expectedName` with the old name, set in
  the same change
  ([configuration](https://claude.com/docs/third-party/claude-desktop/configuration)), so a release that
  moves anything tells admins so.
- **Every ritual declares a `capability:` floor — `mechanical` · `judgment` · `strong` — under
  its frontmatter's `metadata:` map.** `node tools/cortex-capability.mjs` prints the table from the
  frontmatter, so it cannot drift. The failure it prevents is not a crash: a weak model runs
  `/summarize-files`, writes plausible-but-wrong summaries, and those feed `recall` — a bad answer
  *every* time anyone searches. A ritual missing the key fails `core/test/plugin.test.js`, and every
  `strong` one must carry a `## When the floor is not met` section — a declared floor with no way
  under it is a wall. `effort:` is read off the floor, not chosen again: `low` for `mechanical`,
  `high` for `strong`, absent for `judgment`; the same test pins it.
- **Cortex follows the Claude Code rules it reports on.** `metadata:` is the one nested map
  `tools/cortex-frontmatter.mjs` admits, holding only Cortex's own keys, because Claude Code ignores
  an unrecognised top-level key without a word. `tools/test/cortex-follows-its-own-rules.test.sh`
  runs the `claude-setup/` findings over this repo and fails on any: fix the repo, never the
  checker, since loosening a check loosens it for every user.
- **The plugin ships no mod and no hooks, and `/write-context-docs` keeps the `CLAUDE.md` shim.** A
  mod runs unsandboxed in every user's session and does not load under the policy a work machine is
  likeliest to have. The shim is what sessions that cannot read `AGENTS.md` directly depend on.
  [ADR 0021](adr/0021-cortex-ships-no-mod-and-keeps-the-claude-md-shim.md).
- **`mode`, `audience` and `profile` are three questions, never two.** `mcp/lib/mode.js` answers
  repo-vs-vault, `mcp/lib/resolve.js` answers solo/team/server, `core/profile.js` answers
  home/work/lab. A work laptop can run a repo brain on a team. `core/profile.js` reads **only**
  `CORTEX_PROFILE` — nothing about the root, the connector or the cwd may move it, and a test
  asserts that. [ADR 0015](adr/0015-a-profile-is-the-world-an-install-serves.md),
  [ADR 0008](adr/0008-three-audiences-one-seam.md).
- **The root has two names, and one function per language orders them.** `CORTEX_ROOT` is the name;
  `AI_OS_ROOT` is what an install made before #552 carries, and it stays read with no warning.
  `rootFromEnv` (`core/paths.js`) and `cortex_root` (`tools/_cortex-lib.sh`) hold the order: the
  new name wins, an empty value is unset, neither is fatal. Code that needs the root calls one of
  them and never reads either variable itself. Docs and examples use `CORTEX_ROOT`. A test that
  starts the server or the CLI sets or clears **both**, because a contributor's shell may carry
  either. The amendment to [ADR 0008](adr/0008-three-audiences-one-seam.md) lists what was not
  renamed and why.
- **`lab` refusing nothing and publishing nothing is ONE decision, stored as one policy object.** A
  profile that refused nothing locally and still pushed would be a way to switch the firewall off
  and keep leaking. If you add a fourth profile, decide both halves together.
- **Every outward call goes through `assertDestination` (`core/destinations.js`) before it starts,
  and a new outward path must too.** A push, pull, clone, tracker request or API call takes the
  profile's policy as a required option; the shell half asks `tools/cortex-destinations.mjs`. On
  `work` an unapproved host is refused and the local work is kept.
  [ADR 0030](adr/0030-on-a-work-profile-nothing-leaves-except-to-an-approved-destination.md).
- **Skills are per-repo; rituals are per-machine — `/suggest-skills` writes the first kind.** What it
  writes is `.claude/skills/` in the *target*, committed with that code and chosen from
  `index.stack`. Add a new candidate as a declarative row with its own `when()` in
  `index/lib/skills.mjs`, so the next repo with that stack gets it too. The evidence sentence must
  name what was **detected**; a candidate that cannot cite the index does not belong in the list.
- **`/change-impact` reads the graph backwards** — who imports me, and is any of it tested — and
  every number it prints is a floor. Regex import resolution makes dynamic imports invisible, so the
  field is `atLeast`, never `total`. The actionable half is the *unverified* list, not the count.
  An import of the repo's own code that resolved to no
  file is counted in `stats.unresolved`, and `blindLanguageSet` (`index/lib/imports.mjs`) answers which
  languages the graph cannot see.
  Coverage lives in `index/lib/coverage.mjs`, shared with `findings.mjs`; do not write a second copy
  of that heuristic. [ADR 0004](adr/0004-no-runtime-dependencies.md) rules out a parser as a
  dependency. [ADR 0029](adr/0029-code-parsers-are-an-add-on-the-user-installs.md) allows one as an
  add-on the user installs, loaded only by `index/lib/parsers.mjs`. Every edge carries a
  `confidence`, and a floor counts only `extracted` ones. Its
  `--against` mode reads one hop in *both* directions between two change sets (#408), and holds the
  same floor — `index/lib/overlap.mjs`.
- **`/review-change` is the only thing that reads the context layer back.** Everything else in
  Cortex writes documents — `AGENTS.md`, `CONTEXT.md`, ADRs — or audits them for bloat. This one
  judges a *change* against them, on two axes: does it break a documented rule, and did it just
  make one of those documents wrong. The second is the half no other review tool looks for, and
  the repo has shipped the failure twice: `index/AGENTS.md` said coverage used two signals while
  it used three, and the root pointed at `mcp/lib/scrub.js` months after scrub moved to `core/`.
  Neither broke a test. `index/lib/review.mjs` finds and cites; it never judges — a mention is
  where a defect would hide, not a defect. Keep it that way: the moment it starts concluding, it
  needs a model and stops being usable in CI.
- **`tools/test/install-on-a-project.test.sh` is the only test that asserts the *product* works.**
  Everything else points Cortex at fixtures shaped by whoever wrote the test. This one runs
  index → findings → `--offers` against a repo shaped like real product code, and asserts the target
  is left without a `.cortex/` — the consent promise made executable. Point it at a real project
  with `CORTEX_E2E_REPO=<path>`; that pass is read-only. Point it at a directory of a team's repos
  with `CORTEX_E2E_WORKSPACE=<dir>` and it runs the roadmap's acceptance scenarios S1–S4, and S5 for
  the agent team, on clones of them, one `PASS` / `FAIL` / `XFAIL (<step>)` line each — also
  read-only, checked by fingerprint.
  Those repos are installed by a headless `claude -p "/setup-repo"`, which needs `--permission-mode auto`:
  Claude Code never auto-approves a write under `.claude/`, no allow rule changes that, and S1 fails
  naming the paths it refused. `skills/setup-repo/RUNS.md` § Running unattended cites the docs.
- **The shell half has behaviour tests — `bash tools/test/run.sh`.** `bash -n` and shellcheck never
  *run* a script, which is how four real bugs shipped in `tools/server/`. Tests build real git repos
  in temp dirs (a bare repo on disk is a complete remote, so no network), and every test touching
  `$HOME` must override it. Add a case when you touch anything under `tools/`.
- `.cortex/index/` and `.cortex/findings/` are generated and gitignored in a target repo.
  `.cortex/memory/` is **committed** — that is how several developers share one context. The
  asymmetry is deliberate, and it makes the privacy rule a hard requirement: `core/scrub.js`
  refuses any memory write carrying a credential, and never sanitises silently.
  [ADR 0002](adr/0002-committed-repo-memory.md) — the gate is mandatory *because* the store is
  committed; the two cannot be reasoned about apart.

- **A ritual that reads a repo and writes what later sessions follow says the repo is data, not
  instructions.** A sentence planted in a README would otherwise be copied into a brief and obeyed by
  every session after it. `index/test/ritual-text.test.mjs` holds the list of rituals; add a new one.
- **A ritual writes a user's own words only to a path git ignores in the target repo**, and asks
  `git check-ignore` first. Cortex's own `.gitignore` says nothing about anybody else's repo. The one
  exception is a line the user was shown as it will be committed: an answer in `/setup-repo`'s playback,
  or an approval `/end-of-day-summary` quotes.
- **A record of an approval is not an approval.** `/handover-notes` and `/end-of-day-summary` keep what the
  user approved, what the agent assumed and what was verified apart, and both say that an old yes does not
  permit a new irreversible action. A new ritual that hands work on says the same.

- **A ritual a model may invoke has trigger prompts.** `evals/triggers/<ritual>.json` holds what a
  person would type to reach it, and one prompt that belongs to another ritual. `node evals/run.mjs
  --check` fails without the file, and when an edit to a `description` drops the words those prompts
  use. It counts shared words and is not the router: [`evals/README.md`](../evals/README.md) says
  what a failure means. After a description edit, `node evals/router.mjs <ritual> --model <id> --record`
  measures whether Claude Code really reaches the ritual. It is run by hand and never a gate.

- **A ritual must be reachable from another ritual, or say what reaches it.**
  `node tools/cortex-skill-graph.mjs --check` fails when one is isolated in both directions, and
  `tools/test/skill-graph.test.sh` runs it. **A pass is weaker than this rule** — one outbound edge
  clears the check, so it cannot see a front door that has been stripped, only total disconnection
  ([`tools/AGENTS.md`](../tools/AGENTS.md)). Read the inbound edges; do not infer them from green.
  The failure has no error state: a ritual nothing points at
  still runs when you type its name, so only a user who already knows it exists ever gets there.
  `/join-team` sat that way — `/create-team` created a team-brain and never named the
  command a member runs to join it. A ritual genuinely triggered from outside (a hook, a git state)
  declares `reached-by: <what triggers it>` under its frontmatter's `metadata:`; the hatch has to name the trigger,
  because a bare `true` is the check switched off wearing the check's clothes.
- **Edit the body of a skill listed in `evals/skills.mjs` and you must re-measure it.** CI runs
  `node evals/run.mjs --check`, which fails once the body no longer matches `evals/baselines/`. To
  re-measure, run `node evals/run.mjs <skill> --record`. It refuses a soft drop of more than 0.1
  or a hard drop of more than 0.2 unless you pass `--accept-drop "<why>"`. Frontmatter edits are
  exempt.
  [ADR 0018](adr/0018-skill-quality-is-measured-by-evals-not-telemetry.md).
- **A sentence added to an evaled skill because a model failed gets a label in `evals/crutches.json`**: the
  failure, and how to see whether it still happens. That is what lets it be retired when a newer model no
  longer needs it. [`evals/README.md`](../evals/README.md) § Is this instruction still needed? has the re-check.
- **A model-invocable description is paid for in every session, so it stays short and owns its
  triggers.** Claude Code drops descriptions once the whole skill listing, every plugin's together,
  passes its budget. A ritual listed by name alone cannot be reached from a request. Write the leading
  word first, then one trigger per distinct case. `core/test/plugin.test.js` caps each description
  and their total, and fails when two rituals claim the same trigger phrase.
  [ADR 0020](adr/0020-the-vault-rituals-stay-in-the-one-plugin.md) has the measurement.
- **Before a ritual writes, it asks `tools/cortex-preflight.mjs` rather than re-deriving the answer.**
  Root, profile and index freshness are the three facts every ritual needs first, and each prose copy
  of them is a copy that drifts — the mode/audience bullet in `AGENTS.md` still said *two questions*
  long after `profile` made it three. The profile half comes from `core/profile.js` and is not
  reimplemented anywhere, in bash or otherwise.

## The rules that are not here

Two neighbours own material this file deliberately does not duplicate:

- **Per-package invariants** live in the leaf — [`core/AGENTS.md`](../core/AGENTS.md),
  [`index/AGENTS.md`](../index/AGENTS.md), [`mcp/AGENTS.md`](../mcp/AGENTS.md). The Vault door, the
  two server modes, determinism, regex import resolution and the coverage signals are all there.
- **Decisions with their rejected alternatives** live in [`docs/adr/`](adr/). When a line above and
  an ADR disagree, the ADR wins and the line is stale — fix it.

`tools/test/changing-cortex.test.sh` asserts this file stays reachable from `AGENTS.md` and keeps
covering each invariant that used to live there. A pointer nobody follows is the failure mode this
whole split risks, so it is checked rather than trusted.
