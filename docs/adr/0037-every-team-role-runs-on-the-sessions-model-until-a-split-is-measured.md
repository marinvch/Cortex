# 0037. Every team role runs on the session's model until a split is measured

**Date:** 2026-12-28
**Status:** proposed · issue #725. The measurement it asks for has not been run.

## Context

`index/test/team-templates.test.mjs` refuses a `model:` key in every role of the agent team. The rule came with
the roles themselves on 2026-09-28 (`09582839`). Neither that commit, the design spec nor
[ADR 0019](0019-the-agent-team-is-written-into-the-repo-and-run-by-the-main-session.md) says why.

Anthropic's guidance now describes the split the rule prevents: the most capable model leads, and hands
well-scoped parts to a cheaper one. Our Implementer is such a part, since the plan names its files and a red test says
when it is done. A team pays the lead's price for every role today.

Nobody has measured whether a cheaper Implementer costs less here. It can cost more: two failed
attempts and a second round of review are paid as well.

## Decision

1. **The templates keep no `model:` key**, and the test stays. This is now the reason: a model name in a
   committed file goes stale with the next release, in every repository that has it, and no measurement says the
   split helps.
2. **A team that wants a split can make one**, by adding `model:` to its own copy in `.claude/agents/`. Cortex
   then sees an edited file and asks before it updates it, as for any other edit.
3. **Raise effort before changing the model.** A role that does badly is given more effort first.
4. **The question is decided by `node evals/harness/roles.mjs --run`**: two tasks, twice, with every role on the
   lead's model and with the Tester and the Implementer on a cheaper one. A command decides each result. The
   split is offered in `/setup-repo` only if it passes as many tasks and costs at least a quarter less.

## Measured

Not yet. A run is eight paid sessions, each stopped at 8 dollars, and is started by a person.

## Alternatives rejected

| Option | Why not |
|---|---|
| Stamp a split now | The saving is an assumption, and a wrong one is paid by every team that accepts the default. |
| Offer it as a question in `/setup-repo` | It asks someone to choose without the number that would let them. |
| Drop the test and say nothing | The key would then arrive by accident, and no one would know which roles it was meant for. |

## Consequences

- Teams go on paying the lead's price for every role until the run is done.
- Eight sessions on one small repository can show a large difference and not a small one.
- `roles.mjs` names two models. Both have to be brought up to date before a later run.
