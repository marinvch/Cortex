# 0039. A hook may ask for a memory entry, and never writes one

**Date:** 2026-12-28
**Status:** accepted, under the maintainer's delegated approval of 2026-12-28 · issue #771

## Context

`.cortex/memory/` is written when somebody runs `/end-of-day-summary` or asks for a note. On a day nobody does,
the reasons behind the work are lost.

Recording every session by itself would close that gap. But the folder is committed ([ADR 0002](0002-committed-repo-memory.md)):
each entry reaches the whole team and is read by every later session. An automatic record fills it with what the diff already
says, and can publish what a person said in passing.

## Decision

1. **`/setup-repo` offers an opt-in hook, `propose-memory.sh`**, as a row of its own. The plugin itself still installs no hook.
2. **It asks once a session, at `Stop`**, when four things hold: a commit by this person since the session started, no
   tracked file still being edited, no memory file written since, and not asked before.
3. **It never writes.** Claude shows the entry and saves it on a yes, through the same checks as any other entry. When there
   is nothing worth keeping, Claude says nothing.
4. **It fails silent.** Unlike the checks of [ADR 0034](0034-tests-run-at-task-completion-and-stop-runs-only-the-fast-check.md),
   a reminder that breaks must not stop anyone's work. It does nothing in CI.
5. **The row never holds the setup sequence open.** It is optional, like `bands`.

## Alternatives rejected

| Option | Why not |
|---|---|
| Write the entry without asking | It is published to the team. The developer decides what is. |
| Ask at `SessionEnd` | The session is over, so nobody can answer. |
| Ask at every `Stop` | It fires after every response. |
| Read the transcript to judge the work | It holds what a person said in passing, and git already says whether work was done. |

## Consequences

- One extra turn in a session that committed work, and a few git calls after each response in the others.
- "Tree clean after a commit" is a guess at the end of work. A session that goes on afterwards was asked early and is not asked again.
- Commits made by another tool under the same git identity count as this session's.
