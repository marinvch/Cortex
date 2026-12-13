# Design: checks the harness enforces, and a model per role

- **Date:** 2026-12-04
- **Status:** Approved 2026-12-05, with both open decisions taken as recommended (9 and 10 below).
- **Area:** the loop `/setup-repo` stamps (`index/lib/loop.mjs`, `templates/loop/`) and the agent
  team (`templates/team/`, [ADR 0019](../adr/0019-the-agent-team-is-written-into-the-repo-and-run-by-the-main-session.md)).
  This document changes no code.
- **Where the idea came from:** a summary of a talk by an engineer on the Claude Code team, in six
  steps, compared on 2026-12-04 with what Cortex stamps. The talk is the motivation, not the
  evidence. Every rule below is quoted from Anthropic's documentation, as
  [ADR 0017](../adr/0017-anthropic-docs-are-the-authoring-source.md) requires. The talk itself was not
  found. Notes about it, and an older 65-minute course by the same engineer, were read. The course
  agrees on three points: put verification in the loop, trim `CLAUDE.md`, and pick a model per
  agent for its job.

## Destination

A repo that `/setup-repo` served has two things it lacks today:

1. **The harness runs the repo's checks.** When a task is marked complete, Claude Code runs the
   repo's tests and keeps the task open if they fail. Before a turn that changed code ends, it
   runs the repo's fast check and sends Claude back if it fails. Neither depends on the model
   remembering an instruction.
2. **Each role in the agent team can run on a model chosen for its job.** The developer chooses.
   Cortex names no model of its own.

## Context

Most of the six steps already have a counterpart in the loop:

| Step | In Cortex today |
|---|---|
| Keep `CLAUDE.md` to what the code cannot say | `/trim-agent-docs`, and the `claude-setup/*` findings (`claude-md.prune-test`, `claude-md.emphasis-not-the-fix`) |
| Say what "done" means | the `## Verifying your work` block, `templates/loop/verification.md` |
| A hook that blocks exits 2 | `protected-paths.sh`, stamped as `… \|\| exit 2` in `templates/loop/settings.hooks.json` |
| A reviewer that did not write the change | `templates/loop/verifier.md`, `templates/team/reviewer.md`, `REVIEW.md`, `cortex-review.yml` |
| One session coordinates and edits nothing | ADR 0019, decision 2: "The session passes work between the agents and edits nothing itself" |

The gaps are what the harness enforces, and which model each agent runs on.

**Today's hooks deliberately run no tests.** `settings.hooks.json` says "the full test suite
belongs at commit or PR time", and `loop.mjs` says "a test command is not hook work, because no
template acts on one". The reason is cost: those hooks run on every edit. The two hooks below run
at other points. Whether that reason still applies is the first decision.

**The documentation, checked 2026-12-04:**

- `Stop` "Runs when the main Claude Code agent has finished responding." That is every turn,
  including one that only answered a question. It does not mean once, at the end of a session.
- "A hook that blocks by exiting 2 routes the same way as `reason`: Claude receives the stderr
  message as the explanation for why it should continue."
- "Claude Code applies an 8-consecutive-continuation cap: after stop hooks have continued the turn
  eight times in a row, Claude Code overrides the next block and ends the turn."
- "The `stop_hook_active` field is `true` when Claude Code is already continuing as a result of a
  stop hook."
- `TaskCompleted` "Runs when a task is being marked as completed. This fires in two situations:
  when any agent explicitly marks a task as completed through the TaskUpdate tool, or when an
  agent team teammate finishes its turn with in-progress tasks." With exit 2, "the task is not
  marked as completed and the stderr message is fed back to the model as feedback."
- The best-practices page lists a `Stop` hook as one way to enforce a check, and gives a
  typecheck as the example: `pnpm tsc --noEmit 1>&2 || exit 2`.
- A subagent's `model` field takes "`sonnet`, `opus`, `haiku`, `fable`, a full model ID such as
  `claude-opus-5-5`, or `inherit`".
- The default hook timeout is 600 seconds for a `command` hook (`hook.timeout.default-seconds`,
  already in `core/claude-code.js`).

## Decisions locked

1. **The checks are new loop rows, not part of the `hooks` row.** The `hooks` row promises what its
   two scripts do and nothing else (see its comment in `loop.mjs`). A row of its own can be offered,
   refused and recorded on its own. *Refined 2026-12-05 in step 4:* two rows, `task-tests` and
   `stop-check`, each with its own script and settings block. A row's whole-file stamps are a fixed
   list, and a repo with tests but no typecheck or linter (any Maven repo) would otherwise get a
   settings block naming a script it was never given.
2. **`TaskCompleted` runs the tests.** It runs the one-shot test command `loop.mjs` already
   detects (`ONE_SHOT_TEST_SCRIPTS`; a watch script would hang the hook) and exits 2 on failure.
   This is the documentation's own example for this event.
3. **`Stop` runs the fast check, never the full suite.** The fast check is the typecheck, else the
   linter, whichever `loop.mjs` detected. A full suite on every turn costs a test run per answer,
   and on a large repo it hits the 600-second timeout. The commit and PR checks still run the
   full suite, as today.
4. **The `Stop` check runs only when code changed during the turn.** A turn that answered a
   question runs nothing. "Changed" is read from git: the hook compares the working tree with the
   state it recorded after its last pass, keyed by `session_id`.
5. **No command detected, no hook stamped.** A hook that calls a command the repo does not have
   fails on its first run. That is the rule `verification.md` already states for its placeholders.
6. **The hooks are stamped into the target repo after the user's yes, never shipped by the
   plugin** ([ADR 0021](../adr/0021-cortex-ships-no-mod-and-keeps-the-claude-md-shim.md),
   [ADR 0005](../adr/0005-the-install-sequence-may-start-itself.md)). Each script ships with a test
   that runs it, because a template that says something is refused must ship what refuses it
   (`docs/changing-cortex.md`).
7. **A role's model is a stamped value, `inherit` by default.** It works like the debate round
   limit (ADR 0019, amended 2026-10-12). It is recorded in `.cortex/stamps.json`, set through
   `cortex-loop.mjs --team … --model <role>=<value>`, and accepts only the values the `model` field
   documents. `inherit` changes nothing for an existing repo. Cortex suggests no model name,
   because names change with each release and a stamped name would go stale in the repo.
8. **Seven new rules go into `core/claude-code.js`**, each with the sentence above as evidence:
   `hook.stop.every-turn`, `hook.stop.exit-2-continues`, `hook.stop.block-cap`,
   `hook.stop.active-flag`, `hook.task-completed.fires-on`, `hook.task-completed.exit-2` and
   `subagent.model.values`. The loop and its tests read the rules by id, never by copying the
   text.

9. **The `checks` row is offered pre-selected**, like the other loop rows, wherever a command was
   detected. The developer still sees the row and its cost line before the one confirmation.
   Rejected: offering it unselected because it runs commands automatically. The confirmation
   already covers that, and an unselected row is one most people never turn on.
10. **ADR 0019 is amended for decision 7 only**, as step 7 of the plan. The rest of ADR 0019 stands,
    including that the main session edits nothing and that an orchestrator subagent and agent
    teams stay rejected.

## Architecture

- **`templates/loop/settings.checks.json`**, merged into `.claude/settings.json` the way
  `settings.hooks.json` is. It adds a `TaskCompleted` entry and a `Stop` entry, each calling a
  script and ending in `|| exit 2`, so a crashing script blocks rather than being (2026-12-13: not
  a missing one — for `Stop` and `TaskCompleted` exit 2 with a `No such file` error is
  non-blocking, rule `hook.stop.missing-script-non-blocking`; the `hook-script-missing` finding
  catches a deleted script)
  skipped silently. That is the reason already given in `settings.hooks.json`.
- **`templates/loop/run-tests.sh`** (TaskCompleted). It runs `{{TEST}}`, sends its output to
  stderr, and exits 2 on failure with one line saying which task stayed open and why.
- **`templates/loop/check-on-stop.sh`** (Stop). It reads the hook input, and if no file changed
  since its last pass for this `session_id` it exits 0. Otherwise it runs `{{FAST_CHECK}}`. On a
  pass it records the tree state; on a failure it sends the output to stderr and exits 2. The
  8-block cap ends a check that cannot pass, so the script does not count blocks itself.
- **`loop.mjs`**: a `checks` row with `when` (a test command or a fast check was detected),
  `present`, `why` that names the commands, and `needs` that says what is missing when neither
  was found. The comment "a test command is not hook work" changes to say which row runs tests.
- **`templates/team/*.md`**: each role's frontmatter gains `model: {{MODEL_<ROLE>}}`, with
  `VALUE_DEFAULTS` in `index/lib/stamps.mjs` filling `inherit`, so a repo stamped before this
  updates cleanly.

**Invariants this must not break:**

- Nothing is written to a target repo before the user's choice (ADR 0005).
- A stamp that has nothing to do is not stamped, the rule `hooksHaveWork` in `loop.mjs` already
  applies to the `hooks` row.
- The index stays deterministic. The new detection reads the same files `loop.mjs` reads now.
- Cortex never enables agent teams and never sets `agent:` (ADR 0019).

## Risks & edges

- **Where `TaskCompleted` never fires.** It fires on `TaskUpdate` or for an agent-team teammate. A
  Cortex team role is a subagent under the main session, and a subagent ending does not fire it.
  It fires only when the main session marks its own task complete. If the session never uses the
  task tools, the `Stop` check is the only enforcement. The row's `why` must say so, because a row
  that promises more than its template does is the failure `hooksHaveWork` was written to stop.
- **A slow test suite.** `TaskCompleted` waits for it, up to 600 seconds. A repo whose suite takes
  longer needs a `timeout` on the entry, or a narrower command.
- **Windows.** The scripts run under the bash Claude Code uses, like `protected-paths.sh`. Reading
  the hook input must not need `jq`, which a stock Windows machine lacks.
- **A check that is already red.** If the typecheck fails before the session starts, every turn
  that changes code is sent back until the cap. `/setup-repo` runs the fast check once before
  offering the row, and offers it only when it passes.
- **Unattended runs.** A `claude -p` run loads the same project settings, so these hooks would
  send it back the same way. Whether a folder that was never trusted runs project hooks at all is
  not checked yet; step 6 of the plan checks it before `skills/setup-repo/RUNS.md` gets its line.
- **Rollback.** Both entries live in `.claude/settings.json` and two scripts under
  `.claude/hooks/`. Removing them is the same edit as removing any stamped hook, and the stamp
  record names them.

## Not yet specified

- **Running only the tests that matter at task completion.** The talk runs "tests in an area".
  `/change-impact` already lists the tests worth running for the files a change touched. Using it
  inside a hook would bring the area in. What is unclear is how long it takes on a large repo, and
  whether a hook should call a Cortex script at all, since the plugin path differs per machine.
- **How "changed during the turn" is stored.** *Settled 2026-12-05 in step 3:* a record per
  `session_id` under the repo's git dir (`git rev-parse --git-path cortex/checks`), holding a
  fingerprint of HEAD, the diff against it and every untracked file, and whether the last check
  passed. The hooks page does not say whether `/clear` keeps the session id. Either way is safe: a
  new id costs one extra check, never a missed one. The git dir keeps the record out of the working
  tree, so it never counts as a change itself.

## Out of scope

- **Plans whose tasks each carry their own tests.** Already required. `/design-spec` step 4 says
  each step "names the files it touches and how it's verified", `/plan-feature` follows
  `DEV-CYCLE.md`, and the team playbook runs "a failing test, the change and an independent
  review". Enforcing it is decision 2 above, not a third change.
- **A coordinator that starts a separate session per task.** In Claude Code that is agent teams,
  which ADR 0019 decided Cortex never turns on (decision 4). Cloud sessions belong to the harness,
  not to a plugin.
- **Choosing the main session's model.** That is the developer's `/model`. Setting `agent:` to
  steer it is rejected in ADR 0019.
- **`/doctor prompt-audit`, and the risk-tiered human review (docs need none, normal changes one
  reviewer, risky changes two).** Neither was found in Anthropic's documentation. They come back
  only when a page states them.
