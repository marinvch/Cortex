# What lands in your repo

The files `/setup-repo` can write into a target repo, and the agent team it offers. Each one is
offered, and written only after you pick it.

What lands in the target repo:

```
AGENTS.md          small root brief + a routing table
CLAUDE.md GEMINI.md   shims — CLAUDE.md also carries "Verifying your work"
CONTEXT.md         the domain glossary
docs/adr/          decisions, created lazily (adr/ when docs/ is a published site)
<area>/AGENTS.md   scoped leaves, only where you accepted one
REVIEW.md          what a review of this repo checks
intent/            where a change starts: intent → spec → plan
.claude/           the verifier or the agent team, hooks, skills that fit the stack
.github/workflows/ cortex-review.yml (advisory PR review) · agent-evals.yml
.cortex/
  index/           generated, gitignored
  findings/        generated, gitignored
  view/            generated, gitignored — the HTML graph
  memory/          COMMITTED — shared context, secrets refused at the gate
  stamps.json      COMMITTED — which loop files Cortex stamped, from which release, so a re-run
                   updates the untouched ones and asks about the ones your team edited
  sections.json    COMMITTED — a CLAUDE.md section your team edited and chose to keep, so it
                   is asked about once, and again only when a release changes its text
  agents.json      COMMITTED — what you answered about an agent already in the repo (which
                   role it plays, or none), so it is asked once
```

## The agent team

`/setup-repo` also offers a small team of agents, written into `.claude/agents/` and committed with the
code. Each one does one job, carries only the tools that job needs, and is filled in from this
repo's own commands, briefs and ADRs. Every claim one makes about the repo cites a `path:line`, an
ADR or a command's output.

| Agent | Its one job | Can edit |
|---|---|---|
| `architect` | turn a request into a plan: files, blast radius, the rules each must keep | no |
| `tester` | write the failing test first, then confirm it passes | test files only, fenced by a hook |
| `implementer` | make the agreed change, inside the planned files | yes |
| `reviewer` | check the change independently: run it, exercise what sits next to it, read the diff against `REVIEW.md` and the docs | no |
| `project-manager` | acceptance criteria and the task list, offered only where a plan folder exists | plan folders, by instruction; no hook enforces it |

You pick each role. An agent the repo already has is graded, matched to a role and offered concrete
edits, one agent at a time with the diff. A role it covers is never offered again. A repo with the
verifier is offered the upgrade to the Reviewer, and keeps the verifier if it says no.

A short section in `CLAUDE.md` puts the team to work. For each new task, your session runs
`/change-impact --size` on the files the task will touch, tells you whether it recommends one agent
or the team and why, and **asks you**. On "team" it loads the `team` skill. The Architect plans, and
the Tester and Reviewer object. An objection with no citation is dropped. After at most two rounds
(a setting, from 1 to 5), whatever is still open comes to you side by side, and you decide. Then comes a failing test, the
change and an independent review. Nothing is committed, pushed or merged unless you ask.

Claude Code's experimental agent teams can run the same agents as teammates. Cortex never turns that
mode on; the `team` skill says how. The fence has limits. It does not run until the folder is
trusted, or under `claude -p`. Bash can go around it. A teammate is not documented to carry it.
[ADR 0019](../adr/0019-the-agent-team-is-written-into-the-repo-and-run-by-the-main-session.md)
has the reasoning.

To remove the team, delete that section of `CLAUDE.md`, `.claude/skills/team/` and the agents.
