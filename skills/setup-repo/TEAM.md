# The agent team — asking, and writing

`/setup-repo` reads this when the `team` row is in the worklist. The design is
[the agent-team spec](../../docs/specs/2026-09-28-agent-team-design.md) (T4, T6, T9); the templates
and their placeholders are in `${CLAUDE_PLUGIN_ROOT}/templates/team/README.md`.

## Contents

- [The facts](#the-facts): what `state.agentTeam` carries, field by field
- [The questions](#the-questions): mapping, each role, the upgrade, each agent's proposals
- [Writing](#writing): the `--team` call and the order the files are written in
- [A re-run](#a-re-run-the-section-in-claudemd): the section in `CLAUDE.md`

## The facts

`cortex-loop.mjs . --json` carries the row's facts in `state.agentTeam`:

| Field | What it is | What you do |
|---|---|---|
| `offer` | roles no agent here plays, each with its file and its `needs` | one yes/no **per role** (T4) |
| `withheld` | roles not offered, with `why`: an agent plays it, no plan folder for the Project manager, or another agent already has the role's file or name | name each once; never offer it |
| `covered` | role → the agents playing it | confirm each mapping (below) |
| `unmapped` | agents the mapper would not guess about, and nobody has answered for | ask what role each plays, if any |
| `answered` | agents a developer already placed, in this run or an earlier one | never ask again; name them once ("5 agents were answered as not a role") |
| `upgrade` | the verifier, offered the Reviewer's template (T9) | one yes/no |
| `proposals` | per existing agent, edits provable from its file | one question per agent, with the diff |
| `rounds` | the debate's round limit: `value`, and `changed` when it differs from the one in Cortex's team skill | say the limit once in the playback ("debate: at most 2 rounds"). Ask nothing unless the user wants another |
| `stamped` | the roles Cortex wrote here before, each with `changed`: the values that differ today from the ones the file was rendered with | a role with `changed` goes in the *Update* row, named with what changed ("architect: the scoped brief list"). On yes, pick it again (below) |

## The questions

1. **Confirm the mapping first.** "`code-reviewer` plays the reviewer — right?" A mapping is the
   mapper's guess from words and tools; the developer's answer wins. For a no, or for an unmapped
   agent they place, re-read with `--as <agent path>=<role>` or `--as <agent path>=none`, repeated
   per agent. Then the offer is recomputed, so a role freed by a no is offered. Add `--remember` to
   that call: it writes the answers to `.cortex/agents.json`, which is committed, so no later run
   and no teammate is asked the same question. Without it the answer lasts for one call. Several
   unmapped agents are one question in the playback ("these five play no role in the team — right?"),
   not one each. To take an answer back, `--as <agent path>=ask --remember`.
2. **Each role on `offer` is its own line in the playback** — `[x] architect  [ ] implementer …`.
   `[a]ll` ticks them all; a user can untick any. Say that the Project manager is offered only where
   a plan folder exists, when it is withheld for that reason.
3. **The upgrade.** "Replace the verifier with the Reviewer? It keeps the verifier's rule of changing
   nothing and adds the review against `REVIEW.md` and the docs. No keeps the verifier, and it stays
   the reviewer." If `cortex-stamps.mjs . --json` says the verifier is `edited` or `conflict`, show
   that diff first: the upgrade replaces the team's edits. On a first pass that offers both the
   verifier row and the Reviewer, write the Reviewer only — two agents doing one check is what T9
   rejects.
4. **The question itself, off by default.** "Every code task will stop at *Single agent or team?*. Skip
   the question when `/change-impact --size` is confident, and say which was chosen? It still asks when
   the evidence is unclear." Ask it once, as its own unticked line, and not when `CLAUDE.md` already has
   the section "Choosing single or team without asking".
5. **Each agent's proposals** are asked per agent and never covered by `[a]ll`: the file is the
   team's, not Cortex's. Show each proposal as a diff — its `line`, `current`, and the `text` that
   replaces it (`replace`), goes before it (`insert-before`), ends the sentence on it (`extend`) or
   follows it (`append`) — with its `why`. Apply only what they accept, by hand, and keep every other
   line. These files are never recorded in `stamps.json`.

## Writing

```bash
node "${CLAUDE_PLUGIN_ROOT}/index/cortex-loop.mjs" . --team architect,tester [--as <path>=<role> ...]
```

Add `--rounds <1-5>` only when the user asked for a debate limit other than the one in place. The
default is 2, and a limit already stamped is kept without the flag. With a new limit, `files` holds
`.claude/skills/team/SKILL.md` with `refresh: true`: stamp it like any `write` file.

`--team none` when no role was picked but the existing agents are the team. It writes nothing and
prints `{ files, values, needs, conflicts, upgrade }`, or refuses a pick that is not on offer, naming why.

**Run it after every scoped brief of this pass is written**, whatever the worklist order says. The
Architect's brief list is read off disk at the moment of this call, with no reindex needed, so a
brief written afterwards is missing from the file.

**A role in `stamped` can be picked again.** Its files come back with `refresh: true`: the same
template rendered over the file Cortex wrote, with today's values. An answer given on the first pass
is taken from the record and not asked again. Use it when a value changed after the role was
written, such as a new scoped brief or a test command detected since. An agent the team wrote
itself is in no record and is still refused.

1. Put each of `conflicts` to the user first, before anything is written. One is a
   `.claude/skills/team/SKILL.md` Cortex did not write, which the playbook would load in place of the
   team protocol; it is never overwritten. The other is a `refresh` file the team edited since it was
   stamped, a role or the team skill under a new round limit: show `cortex-stamps.mjs diff . <path>` and ask, and on a no leave the file alone and
   apply the changed value by hand.
2. Put `values` in the values file. Ask each of `needs` — its `question` is written for the user —
   and add the answer under its `placeholder`. Never invent one: an agent told to run a command the
   repo never declared fails the first time it runs.
3. Walk `files` in order:
   - `write` — stamp as in [Stamp each whole-file row](APPLY.md#stamp-each-whole-file-row), from `team/<template>`. A
     `refresh` file the user agreed to replace in step 1 takes `--force`. The
     Tester's `test-paths.sh` comes with `tester.md` and never alone; the hook runs it through `bash`,
     so no executable bit is needed.
   - `append` — render `team/playbook.md` to a file outside the repo and append it with
     `cortex-section.mjs . --append CLAUDE.md --from <that file>`, like the verification block.
   - `roster` — the block is already there: replace its roster line with the new `ROSTER`, nothing else.
4. On a yes to question 4, append `team/team-choice.md` the same way, after the playbook. It has nothing
   to fill, and deleting the section takes it back.
5. When `upgrade` is set, delete `upgrade.remove` and drop it from the record:
   `node "${CLAUDE_PLUGIN_ROOT}/index/cortex-stamps.mjs" forget . .claude/agents/verifier.md`.
6. Format, then `record` again any `write` file the formatter changed ([APPLY.md](APPLY.md#record-what-the-formatter-changed-and-apply-the-updates)). The playbook
   is not recorded.

Everything here lands under `.claude/`, so an unattended run needs `--permission-mode auto`
([Running unattended](RUNS.md#running-unattended)).

## A re-run: the section in `CLAUDE.md`

The playbook is a section of a file the team also writes, so `.cortex/stamps.json` cannot hold it.
`cortex-section.mjs . --json` compares it with every playbook Cortex has shipped instead, each filled
with the roster the section already names. Its `state` decides the row:

| `state` | Row |
|---|---|
| `current` | nothing |
| `outdated` | an earlier release's text, untouched. It goes in the *Update* row of the one confirmation, with its `diff` shown; the roster is kept. On yes: `node "${CLAUDE_PLUGIN_ROOT}/index/cortex-section.mjs" . --replace team`. With `unfilled` non-empty the CLI refuses it: name it and offer nothing |
| `edited` | the team changed it. Show the `diff` under *Ask each* and ask whether they want any of the new text. It is never replaced: a line they want, they take by hand. Once they have answered, whatever the answer, record it: `node "${CLAUDE_PLUGIN_ROOT}/index/cortex-section.mjs" . --keep team`. That writes `.cortex/sections.json` only, and the section reads `kept` until a release changes the playbook. A `why` that says the team kept it against an earlier text means that has happened: say so when you show the diff |
| `kept` | nothing. The team edited it and kept it, and this release's playbook is the one they kept it against |
| `duplicate` | say its `why`, and offer nothing until one section is left |

The replace changes the section and not one byte around it, and refuses anything but `outdated`.
The keep refuses anything but `edited`.
Never rewrite the section yourself. A roster change in the same pass works in either order, because
the roster is read from the section.
