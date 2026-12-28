# 0037. Every team role runs on the session's model until a split is measured

**Date:** 2026-12-28
**Status:** accepted, under the maintainer's delegated approval of 2026-12-28 · issue #725

## Context

`index/test/team-templates.test.mjs` refuses a `model:` key in every role of the agent team. The rule came with
the roles themselves on 2026-09-28 (`09582839`). Neither that commit, the design spec nor
[ADR 0019](0019-the-agent-team-is-written-into-the-repo-and-run-by-the-main-session.md) says why.

Anthropic's guidance now describes the split the rule prevents: the most capable model leads, and hands
well-scoped parts to a cheaper one. Our Implementer is such a part, since the plan names its files and a red test says
when it is done. A team pays the lead's price for every role today.

Nobody had measured whether a cheaper Implementer costs less here. It can cost more: two failed
attempts and a second round of review are paid as well.

## Decision

1. **The templates keep no `model:` key**, and the test stays. This is now the reason: a model name in a
   committed file goes stale with the next release, in every repository that has it, and the measured saving is
   not large enough to pay for that.
2. **A team that wants a split can make one**, by adding `model:` to its own copy in `.claude/agents/`. Cortex
   then sees an edited file and asks before it updates it, as for any other edit.
3. **Raise effort before changing the model.** A role that does badly is given more effort first.
4. **The question is decided by `node evals/harness/roles.mjs --run`**: two tasks, twice, with every role on the
   lead's model and with the Tester and the Implementer on a cheaper one. A command decides each result. The
   split is offered in `/setup-repo` only if it passes as many tasks and costs at least a quarter less.

## Measured

On 2026-12-28, with Claude Code 2.1.358, on the harness's small shop repository. The lead was `claude-opus-5-6`, the
cheaper model `claude-sonnet-5-6`, both at medium effort. All eight sessions counted, for $9.74 in all.

| Task | Every role on the lead's model | Tester and Implementer on the cheaper one |
|---|---|---|
| `cancel` | passed 2 of 2 · $1.48, $1.60 | passed 2 of 2 · $1.16, $1.03 |
| `revenue` | passed 2 of 2 · $1.26, $1.22 | passed 2 of 2 · $1.01, $0.98 |
| Mean of a session | $1.39 | $1.04 |

The split passed as many tasks and cost **24.9% less**. The line in decision 4 was written before the run and says a
quarter, so the split is not offered. It is close, and the result is worth having: a team that adds the two
`model:` lines by hand can expect a saving of about this size on tasks like these.

## Alternatives rejected

| Option | Why not |
|---|---|
| Stamp a split now | The saving is an assumption, and a wrong one is paid by every team that accepts the default. |
| Offer it as a question in `/setup-repo` | It asks someone to choose without the number that would let them. |
| Drop the test and say nothing | The key would then arrive by accident, and no one would know which roles it was meant for. |

## Consequences

- Teams that change nothing pay about a third more for a task like these than a split would cost them.
- Eight sessions on one small repository do not settle a difference this close to the line, and both tasks were
  easy enough that every session passed. Harder tasks, where a cheaper Implementer could fail, were not measured.
- `roles.mjs` names two models. Both have to be brought up to date before a later run.
