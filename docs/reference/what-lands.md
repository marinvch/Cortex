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
.claude/           the verifier or the agent team, hooks, deny and allow rules, skills that fit the stack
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

To undo it, remove the entries, and the hook entry if you took it, from `.claude/settings.json`.
`claude-setup/env-file-readable` in the findings report names any `.env` file that no `Read` deny
rule covers. It skips `.env.example`, `.env.sample` and `.env.template`. A gitignored `.env` below the
root is in neither the index nor the root listing, so it is not seen.

## Safe to run

The `safe-to-run` row makes the list of commands Claude may run without asking explicit, reviewed,
and kept in the repo. It applies only to a repo that defines at least one command. The list holds only
commands the repo itself defines:

- `package.json` scripts for test, lint, build, typecheck and format, run with the repo's package
  manager. A script that starts a watcher is left out, because an approved command that never exits
  hangs the session.
- Makefile targets: `test`, `lint`, `build`, `typecheck`, `format`, `fmt` and `check`.
- `tox`, `nox`, `pytest` and `ruff check`, each where its own config file declares it.
- `cargo build` and `cargo test` beside a `Cargo.toml`.
- `go build ./...`, `go test ./...` and `go vet ./...` beside a `go.mod`.
- The Maven or Gradle lifecycle, through the wrapper when it is committed.

`node index/cortex-safe-to-run.mjs .` prints that list and writes nothing. You strike what you do not
want, and `--write --drop "<command>,..."` writes the rest twice, from the same list:

- a `### Safe to run` subsection at the end of the `## Verifying your work` block in `CLAUDE.md`,
  one bullet per command. There is no third copy of the commands. The verification table says how
  to check your work, and this list says which of those commands run without a prompt.
- one `permissions.allow` entry per command in `.claude/settings.json`, such as `Bash(npm test)`.
  Every other key stays as it was.

Each entry names one exact command, with no wildcard. The permissions page says a rule with no `*`
"matches one exact command", so `npm test -- --watch` or `make test deploy` still asks. The CLI
refuses `Bash(*)`, `Bash(npm *)`, any `*`, a shell operator, and a command that starts with a shell,
an interpreter, or a runner such as `npx`. Claude Code does not strip a runner before it matches a
rule, so a rule starting with one would approve whatever follows.

Deny still wins. Claude Code evaluates "deny, then ask, then allow", so an allow entry never
carves an exception out of a deny rule, the guards row's included. A command that a deny or ask rule
already matches, in the file or in the guards row's list, is left off the list and named. The merge
only appends to `allow` and never touches `deny` or `ask`. One limit: `npm run lint` runs whatever
the `lint` script says, and no deny rule sees inside it. A change to a listed script is a change to
what Claude may run unprompted.

Once the subsection exists, it is the list. A later run reads the commands back from it, so a
command you struck stays struck. A bullet the repo does not define, such as a hand-added
`git push`, is named in the output and gets no allow entry: `CLAUDE.md` is not a protected file,
and editing it must not widen what Claude may run. The CLI refuses a
`CLAUDE.md` with no verification block, or with two, and a settings file that does not parse. It
writes nothing then. To undo it, remove the subsection and its entries in `permissions.allow`.

### The refusal log

The row offers a log of refusals as its own yes/no, unticked by default. With `--log`, the command
also stamps `.claude/hooks/log-refusal.sh`, wires it as a `PermissionDenied` hook on Bash and
PowerShell, and adds `.cortex/refusals.log` to `.gitignore`. Each refusal appends one
tab-separated line: the UTC time, the tool, the command, and the reason auto mode gave. A pilot
counts refusals with `wc -l .cortex/refusals.log`.

The hooks page says to "Use PermissionDenied to log denials". It also says the event fires only for
auto mode: "The hook doesn't run when you deny a permission dialog, when a `PreToolUse` hook blocks
a call, or when a `deny` rule matches." So the log counts auto mode's refusals, and nothing for a
deny rule, the guards hook, or a prompt you answered no. The hooks page names no event that reports
those outcomes. The script always exits 0 and prints nothing, so it never changes a decision. Input it
cannot read writes no line.

The log hook is not a `PreToolUse` or `PermissionRequest` hook, and a `PermissionDenied` hook
cannot approve a call. That is why Cortex expects it not to stop a `/ship` or `/steward` watch. This is
Cortex's reading: the troubleshooting page names only `PreToolUse` and `PermissionRequest` hooks on
shell commands as examples of what stops a watch.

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
