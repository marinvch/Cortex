# 0038. A path-scoped rule may import a scoped brief

**Date:** 2026-12-28
**Status:** accepted, under the maintainer's delegated approval of 2026-12-28 · amends [ADR 0031](0031-one-instruction-file-and-a-skills-copy-for-agents-that-need-it.md) · issue #767

## Context

ADR 0031 keeps every rule in `AGENTS.md` and writes no `.claude/rules/`. It names the cost: under the `CLAUDE.md`
shim, Claude Code reaches `<area>/AGENTS.md` only by following the routing table.

A file in `.claude/rules/` with `paths:` loads when Claude reads or edits a matching file. On 2026-12-28 we asked
whether such a file can import the brief, and what that changes. A small repository had one rule in
`src/billing/AGENTS.md`, and each session was asked for a change in that directory (Claude Sonnet 5.6, low effort,
21 sessions, two versions of the task):

| The repository has | Kept the brief's rule | Opened the brief itself |
|---|---|---|
| no rule file | 7 of 7 | 7 of 7 |
| a rule that says to read the brief | 7 of 7 | 7 of 7 |
| a rule that imports the brief | 7 of 7 | 0 of 7 |

The import works: the brief was followed in sessions that never opened it. In three of the seven, the code already
there hinted at the rule; in the other four nothing but the brief stated it. Two more
sessions, with the file as the command writes it, kept the rule without opening the brief. **No session missed the brief without
the rule**, so this trial shows no error the rule prevents. The repository was small and its routing table had one
or two rows.

## Decision

1. **`AGENTS.md` stays the only place a rule is written.** A file Cortex writes in `.claude/rules/` imports one
   scoped brief and holds no rule of its own.
2. **`/setup-repo` and `/write-area-brief` offer one for each scoped brief Claude Code does not load by itself**, at
   `.claude/rules/areas/<area>.md`. A repository without a `CLAUDE.md` needs none. Any rule that already imports
   the brief counts, whoever wrote it.
3. **A yes writes it.** It is a stamp, so it is recorded, updated and removed like the other files, and one
   Cortex did not write is never replaced.
4. **The findings report names a rule that no longer works**: its import names no file, or its `paths` match none.

## Alternatives rejected

| Option | Why not |
|---|---|
| A rule that says to read the brief | It costs the same extra step as the routing table, and changed nothing in the trial. |
| Copy the brief into the rule | Two copies drift, which is what ADR 0031 prevents. |
| Drop the `CLAUDE.md` shim | ADR 0021 keeps it, and the verification block lives in that file. |
| Write rules for kinds of files, such as every test | Only Claude Code would read them, and nothing here says what such a rule should hold. |

## Consequences

- Loading the brief no longer depends on the agent following a table. What that is worth in a large repository is
  not measured.
- A repository that had finished the setup and has scoped briefs is offered this one row again.
- The whole brief enters the context on the first matching file, needed or not. A long brief is worth trimming first.
  Cortex's own briefs are long, so this repository has not added the rules to itself.
- A change made with a shell command such as `sed -i` does not load the rule. The routing table still covers it.
- Other agents are unaffected: they read the brief as before.
