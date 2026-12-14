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
.claude/           the verifier or the agent team, hooks, deny rules, skills that fit the stack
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
  edits.json       COMMITTED — what Cortex added inside a file your team also writes
                   (.gitignore, .claude/settings.json, CLAUDE.md), so removal can take it out
```

## Checking and removing a delivery

`cortex check --target <checkout>` compares what Cortex stamped and merged with what the running
release delivers. It prints `matches`, or each file that differs and how, and writes nothing. Run it
on a clean clone to see that what was delivered is what the source produces.

`cortex remove --target <checkout>` prints what it would take out. Add `--write` to do it:

- a stamped file still exactly as Cortex wrote it is deleted;
- a shared file still exactly as Cortex last left it gets its bytes back, line endings included. A
  file Cortex created is deleted;
- the generated `.cortex/` directories and Cortex's records go.

Where nothing else changed, the repo is then byte-identical to before the install. A file your team
edited, and one adopted from an install older than the record, is reported and kept. A shared file
changed since is kept too, and the lines Cortex added are listed for you to take out. So is a hook
script a settings entry outside the record still runs, and `.cortex/memory/`. Run it again after
deciding: the records keep just what was kept. What a ritual's model wrote, such as `AGENTS.md`,
`CONTEXT.md` and skills, is in no record and is left for you.

## Guards

The `guards` row asks one question about each command an unattended session might run: if Claude
gets it wrong once, can you take it back? A force push, `git reset --hard`, `git clean -f` and
`rm -rf` cannot be undone, and a read of `.env` puts a secret into the transcript. On a yes,
`node index/cortex-guards.mjs . --write` merges these into `permissions.deny` in
`.claude/settings.json`, and keeps every other key:

```
Read(./.env)  Read(./.env.*)
Read(!./.env.example)  Read(!./.env.sample)  Read(!./.env.template)
Bash(git push --force *)  Bash(git push -f *)  Bash(git push --force-with-lease *)
Bash(git reset --hard *)  Bash(git clean -f*)
Bash(rm -rf /)  Bash(rm -rf /*)  Bash(rm -rf ~)  Bash(rm -rf ~/*)
Bash(rm -rf .)  Bash(rm -rf ..)  Bash(rm -rf .git)
```

The three `!` rules carve the committed templates back out of `Read(./.env.*)`, so Claude can read
`.env.example` before it edits it. A `!` rule carves only from the rules listed before it, so keep
them after it. A committed `.env` below the root, such as `apps/web/.env`, gets its own
`Read(./apps/web/.env)`, because `Read(./.env)` is anchored at the root.

`rm -rf` is denied only for targets nobody deletes on purpose. `rm -rf node_modules`, `dist` or
`build` still runs, and so does `rm -rf` of any other path, in any spelling. Only the hook, below,
judges the target.

A detected stack adds its own reset: `prisma migrate reset` where there is a Prisma schema or
dependency, `terraform destroy` beside a `.tf` file, `rails db:drop` and `db:reset` in a Rails app,
`manage.py flush` in a Django one. Claude Code evaluates deny rules before ask and allow rules, so no
allow rule lets one of these through. A settings file that does not parse is refused, and nothing
is written. A `Read` rule binds Claude's file tools and, in a Bash command Claude Code can analyze,
file commands such as `cat` and `head`. It is not a wall around the file.

A deny rule matches the command as written, so `git -C . push --force` or `sh -c 'rm -rf build'`
gets past it. The permissions page says so: a Bash rule "isn't a security boundary around the
program". The row offers a second layer as its own yes/no, unticked by default. With `--hook`, the
command also stamps `.claude/hooks/guard-irreversible.sh` and runs it before every Bash call. It
reads every word of the command and refuses the same actions however they are spelled, including
the stack resets on any repo. For `rm` with both recursive and force flags it judges each target.
It refuses `/`, `~`, `$HOME` or any variable, `.`, `..`, `*`, `.git`, and a path outside the repo.
It lets a named directory inside the repo through, such as `node_modules`. `git rm` is git's own
subcommand and is not judged as `rm`. The hook refuses input it cannot read. It has three costs:

- A command that only mentions one of these actions is refused too, for example an `echo`, or a
  commit message that names `git push --force`. The message says to run it yourself.
- **A `/ship` or `/steward` watch does not start in the repo while the hook is there.** Claude Code
  starts no watch where a project hook could approve shell commands. The deny rules do not have this
  cost, because a watch already refuses to force-push.
- It does not cover the PowerShell tool on Windows, or a script Claude writes first and then runs.
  The sandbox is the boundary for those.

To undo it, run `cortex remove` ([below](#checking-and-removing-a-delivery)), or remove the entries, and the
hook entry if you took it, from `.claude/settings.json` yourself.
`claude-setup/env-file-readable` in the findings report names any `.env` file that no `Read` deny
rule covers. It skips `.env.example`, `.env.sample` and `.env.template`. A gitignored `.env` below the
root is in neither the index nor the root listing, so it is not seen.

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
