# 0034. Tests run at task completion, and Stop runs only the fast check

**Date:** 2026-12-05
**Status:** accepted · design: [the delivery-loop checks spec](../specs/2026-12-04-delivery-loop-checks-design.md)

## Context

Until now the hooks `/setup-repo` stamps ran no tests. Two comments said so, and no ADR did:

- `templates/loop/settings.hooks.json`: "These run on every matching edit, so each looks only at
  the file that changed; the full test suite belongs at commit or PR time."
- `index/lib/loop.mjs`, on `hooksHaveWork`: "a test command is not hook work, because no template
  acts on one."

The reason was cost. `PreToolUse` and `PostToolUse` fire on every edit, and a test run per edit
would make every session wait.

That left the "done" line in `## Verifying your work` resting on the model remembering to run the
tests. Anthropic's best-practices page names a hook as one way to make a check hold, and two other
events fire far less often than an edit:

- `TaskCompleted` fires "when any agent explicitly marks a task as completed through the TaskUpdate
  tool, or when an agent team teammate finishes its turn with in-progress tasks" (rule
  `hook.task-completed.fires-on`). Exit 2 keeps the task open (`hook.task-completed.exit-2`).
- `Stop` "Runs when the main Claude Code agent has finished responding" (`hook.stop.every-turn`).
  That is every turn, a question answered included, not once per session. Exit 2 sends Claude back
  with stderr as the reason (`hook.stop.exit-2-continues`). After eight continuations in a row
  Claude Code ends the turn anyway (`hook.stop.block-cap`).

## Decision

1. **Per-edit hooks still run no tests.** The reason in `settings.hooks.json` stands for
   `PreToolUse` and `PostToolUse`.
2. **`TaskCompleted` runs the repo's one-shot test command** and exits 2 when it fails. Only a
   command `loop.mjs` detects as one-shot qualifies, because a watch script never returns.
3. **`Stop` runs the fast check, never the test suite.** The fast check is the typecheck, else the
   linter. It runs only when the working tree changed since its last pass in this session, so a
   turn that only answered a question costs nothing.
4. **Both live in a loop row of their own, `checks`,** stamped after the developer's one
   confirmation and offered pre-selected wherever a command was detected. No command detected, no
   row and no hook.

## Alternatives rejected

| Option | Why not |
|---|---|
| Keep running no tests from hooks | "Done" stays a request to the model. The docs give a hook as the way to make it hold, and the two events above do not carry the per-edit cost that the old reason was about. |
| Run the full suite on `Stop` | `Stop` fires after every response. A suite per answer is the per-edit cost again at a slightly lower rate, and a long suite reaches the 600-second hook timeout (`hook.timeout.default-seconds`). |
| Run the fast check on every `Stop`, changed or not | A turn that read code or answered a question would pay for a typecheck it cannot have broken. |
| Run tests in `PostToolUse` | It cannot block (`hook.post-tool-use.cannot-block`), so a failure would be a note Claude may ignore, at the per-edit cost. |
| Add the checks to the existing `hooks` row | That row promises what its two scripts do. One row per promise lets a developer take the guard and refuse the test runs, and lets the stamp record say which was taken. |
| Offer the row unselected | The developer already sees the row and its cost before the one confirmation. A row left unselected is one most people never turn on. |

## Consequences

- **The comments change with the code.** When the `checks` row lands, the `settings.hooks.json`
  comment and the `hooksHaveWork` comment say that tests run from `checks`, not that no template
  runs them.
- **`TaskCompleted` does not cover a Cortex agent team on its own.** A team role is a subagent under
  the main session, and a subagent finishing does not fire it. It fires when the main session marks
  its own task complete. A session that never uses the task tools is held only by the `Stop` check.
  The row has to say so instead of promising more.
- **A red check that was red before the session starts sends every changing turn back** until the
  cap ends it. `/setup-repo` runs the fast check once and offers the row only when it passes.
- **A fast check that cannot start does not hold the turn** (#777). `/setup-repo` tries the command on
  one machine, and the hook then runs on every teammate's. Exit 127 means a command is missing there,
  which no edit fixes, so the turn ends and the person is told that nothing was checked.
- **A slow suite makes task completion slow.** That cost is accepted: it is paid once per task, and
  a repo can narrow the command or raise the entry's `timeout`.
- **The cost is a test run per task and a fast check per changing turn**, on every machine the
  repo's settings reach. It replaces trusting the model's report of what it ran.
