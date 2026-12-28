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
  edits.json       COMMITTED — what Cortex added inside a file your team also writes
                   (.gitignore, .claude/settings.json, CLAUDE.md), so removal can take it out
```

## Checking and removing a delivery

`cortex check --target <checkout>` compares what Cortex stamped and merged with what the running
release delivers. It prints `matches`, or each file that differs and how, and writes nothing. Run it
on a clean clone to see that what was delivered is what the source produces. A repo with
`.cortex/stamps.json` and no `.cortex/edits.json` never gets `matches`: an install older than the
edit record merged lines into shared files without recording them, and `check` says so.

`cortex remove --target <checkout>` prints what it would take out. Add `--write` to do it:

- a stamped file still exactly as Cortex wrote it is deleted;
- a shared file still exactly as Cortex last left it gets its bytes back, line endings included. A
  file Cortex created is deleted;
- the generated `.cortex/` directories and Cortex's records go.

Where nothing else changed since the CLIs wrote it, the repo is then byte-identical to before the
install. A file your team edited, and one adopted from an install older than the record, is
reported and kept. A shared file changed since is kept too, and the lines Cortex added are listed
for you to take out. So is a hook script that a file which stays still runs, and `.cortex/memory/`.
Run it again after deciding: the records keep just what was kept. What a ritual's model wrote, such
as `AGENTS.md`, `CONTEXT.md` and skills, is in no record and is left for you.

The hook blocks `/setup-repo` merges into `.claude/settings.json` (the hooks, the task tests and the
stop check) are merged by its model, not by a CLI, so they are **not recorded** either. After a full
install that includes them, `cortex check` reports `settings.json` as changed, and `cortex remove`
keeps that file whole, with the hook scripts it runs, and lists Cortex's recorded lines for you to
take out. That is the safe direction, but it is not byte-identical.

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
PowerShell(git push --force *)  PowerShell(git push -f *)  PowerShell(git push --force-with-lease *)
PowerShell(git reset --hard *)  PowerShell(git clean -f*)
PowerShell(Remove-Item <target> *)  PowerShell(Remove-Item * <target>)   for / ~ . .. and .git
mcp__*__delete_repository  mcp__*__delete_file
```

The three `!` rules carve the committed templates back out of `Read(./.env.*)`, so Claude can read
`.env.example` before it edits it. A `!` rule carves only from the rules listed before it, so keep
them after it. A committed `.env` below the root, such as `apps/web/.env`, gets its own
`Read(./apps/web/.env)`, because `Read(./.env)` is anchored at the root.

`rm -rf` and `Remove-Item` are denied only for targets nobody deletes on purpose. `rm -rf
node_modules`, `dist` or `build` still runs, and so does a delete of any other path, in any spelling.
Only the hook, below, judges the target.

**PowerShell.** A `Bash` rule does not cover the PowerShell tool. On Windows with Git Bash installed,
a scoped Bash deny rule on its own also makes Claude Code turn the PowerShell tool off for the
session, without a warning. Cortex 3.3.0 wrote Bash rules only, so it did that. The PowerShell rules
above refuse the same actions there, and a PowerShell rule in the settings is one of the documented
ways to keep the tool on. So on a machine where it is on by default, updating from 3.3.0 brings
PowerShell **back**. To keep it off, set `CLAUDE_CODE_USE_POWERSHELL_TOOL=0`. A rule for `Remove-Item` also matches its aliases (`rm`,
`ri`, `del`, `rd`). Claude Code itself refuses `Remove-Item` on a drive root, the home directory and a
trailing wildcard, in every mode.

A repo stamped by 3.3.0 shows the `guards` row as open again. `--write` adds the PowerShell rules and,
only where the hook was already taken, extends it to PowerShell and stamps its script again. It
leaves a script your team edited alone and says so.

**MCP tools.** A tool of an MCP server is neither Bash nor PowerShell, so none of the rules above and
not the hook below sees it: a session with a GitHub server can merge or delete without a shell command. The two `mcp__` rules
deny a repository or a file deleted through any server, whatever the server is called. That includes a
file server of your own with a `delete_file` tool; delete that line if you need it. Merging, pushing and
starting a workflow are ordinary work, so they are a yes/no of their own, unticked by default.
`--ask-mcp` adds these to `permissions.ask`:

```
mcp__*__merge_pull_request  mcp__*__push_files  mcp__*__create_or_update_file  mcp__*__actions_run_trigger
```

Claude Code auto-approves a call an ask rule matches in no mode, `auto` and `bypassPermissions` included. So
a session nobody is watching waits there until you answer, or is refused at once if your own settings
set `permissions.denyInsteadOfPrompting`. A `claude -p` run with nothing to answer for it is refused the
call. The names are those of [GitHub's MCP server](https://github.com/github/github-mcp-server). Any other
tool that changes something for good, on that server or another, is **not covered**: add a rule for it, or
give the server a token that cannot do it. The rules were checked against the permissions docs and not
tried in a live session.

A detected stack adds its own reset: `prisma migrate reset` where there is a Prisma schema or
dependency, `terraform destroy` beside a `.tf` file, `rails db:drop` and `db:reset` in a Rails app,
`manage.py flush` in a Django one, each for both tools. Claude Code evaluates deny rules before ask and allow rules, so no
allow rule lets one of these through. A settings file that does not parse is refused, and nothing
is written. A `Read` rule binds Claude's file tools and, in a Bash command Claude Code can analyze,
file commands such as `cat` and `head`. The page names no PowerShell command there, so do not count on
the rule for `Get-Content .env`. It is not a wall around the file.

A deny rule matches the command as written, so `git -C . push --force` or `sh -c 'rm -rf build'`
gets past it. The permissions page says so: a Bash rule "isn't a security boundary around the
program". The row offers a second layer as its own yes/no, unticked by default. With `--hook`, the
command also stamps `.claude/hooks/guard-irreversible.sh` and runs it before every Bash and PowerShell call. It
reads every word of the command and refuses the same actions however they are spelled, including
the stack resets on any repo. For `rm` with both recursive and force flags it judges each target.
It refuses `/`, `~`, `$HOME` or any variable, `.`, `..`, `*`, `.git`, everything inside `.git` or the
repo (`.git/*`), and a path outside the repo.
It lets a named directory inside the repo through, such as `node_modules`. `git rm` is git's own
subcommand and is not judged as `rm`. `Remove-Item` with `-Recurse`, under any of its names, is judged
the same way, and so is `cmd /c rd /s`. The hook refuses input it cannot read, and a crash, a missing
script or, from Claude Code 2.1.295, a timeout blocks the call too. It has these costs and gaps:

- A command that only mentions one of these actions is refused too, for example an `echo`, or a
  commit message that names `git push --force`. The message says to run it yourself.
- **A `/ship` or `/steward` watch does not start in the repo while the hook is there.** Claude Code
  starts no watch where a project hook could approve shell commands. The deny rules do not have this
  cost, because a watch already refuses to force-push.
- **On Windows it needs Git Bash**, on the machine of everyone who opens the repo
  ([below](#hooks-on-windows)). Without it every shell call is blocked. The deny rules need no Git Bash.
- It does not see an MCP tool, as above.
- It does not cover a script Claude writes first and then runs, a delete that walks the tree another
  way, such as `find . -delete` or `gci -Recurse | Remove-Item`, or a delete made without a delete
  command, such as .NET's `[IO.Directory]::Delete`. The sandbox is the boundary for those on macOS,
  Linux and WSL2. It does not run on native Windows: use WSL2, a container or a VM there.

### Hooks on Windows

Every hook `/setup-repo` stamps is a Bash script, and the settings that run it are committed, so they
reach each teammate. Claude Code no longer needs Git for Windows to start. Without it, it runs a hook in
PowerShell, where a Bash command fails, and this is what each one does:

| Hook | Windows without Git Bash |
|---|---|
| the guard (`guard-irreversible.sh`) | every Bash and PowerShell call is blocked |
| protected paths, and the Tester's fence | every edit is blocked |
| tests at task completion, the check at the end of a turn | not run, and nothing is blocked |
| formatting, the refusal log | not run |

**So Git for Windows is a requirement for every Windows developer of a repo that takes these hooks.** Say
it in the repo's README. The guards block rather than wave the call through because a guard that is
silently off is worse than one that stops you: you find out at the first command, not after the force
push. Four things keep it from being a puzzle:

- On a Windows machine where Cortex finds no Git Bash, the loop holds the hook rows back and
  `cortex-guards.mjs --hook` refuses (exit 4). Cortex cannot see a teammate's machine, so it says the
  requirement in the offer. A plain `--write` from such a machine adds the deny rules and leaves a hook 3.3.0
  wired on Bash alone as it is.
- The guard commands end in a comment naming Git for Windows. Claude Code prints the command of a hook that
  fails.
- The findings report lists any other Bash hook in the repo that has this effect without saying so
  (`claude-setup/bash-hook-no-git-bash`).
- Two ways out for a blocked teammate: install [Git for Windows](https://git-scm.com/downloads/win) and
  start a new session, or, if it is installed somewhere unusual, set `CLAUDE_CODE_GIT_BASH_PATH` to its
  `bash.exe`. To open the repo without its hooks once, put `"disableAllHooks": true` in
  `.claude/settings.local.json`, which git should ignore.

A Node version of the scripts would need no Bash, but it would need Node on every machine, and a Python or
Go team may have neither. The commands were run in PowerShell 5.1 and 7 with no `bash` on the path, and
both fail with exit code 1, which blocks. That was not repeated inside a live Claude Code session.

### Where the guards hold

Deny rules and hooks live in `.claude/settings.json`, so they hold only in a session that reads that
file. What the Claude Code and Claude Tag docs say, read in December 2026:

| Where the session runs | Deny rules | Hooks (the guard, protected paths, checks) |
|---|---|---|
| Your machine, macOS, Linux or WSL2 | yes | yes, once you trust the folder; `claude -p` counts as trusted |
| Native Windows with Git Bash | yes, Bash and PowerShell | yes |
| Native Windows without Git Bash | yes; there is only PowerShell | cannot run; the blocking ones stop every matching call |
| Claude Desktop session in its own worktree | from the folder you opened, not from the worktree's branch | the same |
| Cloud session started with one repo, none added since | yes | yes |
| Cloud session with several repos, Anthropic-hosted | **no** | **no** |
| Cloud thread in a Claude project | **no** | **no** |
| Claude Tag | **no** | **no** |
| `allowManagedPermissionRulesOnly` set by your organisation | only managed rules | not affected |
| `allowManagedHooksOnly` set by your organisation, or `disableAllHooks` | not affected | **no**, only managed ones |
| `claude --bare` | yes | **no** |

**Test a new hook where it is.** A Claude Desktop session in a worktree reads settings and hooks from the
main checkout, so one you stamped on that worktree's branch does not run there, and a test of it passes or
fails for the wrong reason. Open a session on the checkout that holds the change, or merge it first.

PR Steward sessions and Approvals classifier runs load less of the file too. So these rules catch
mistakes in local work; they are not the last line. **Put a limit that must always
hold on the git host**, where it does not matter which session, tool or person is pushing: branch
protection or a ruleset on the default branch that refuses force pushes and deletions and requires a
pull request, and required checks for the tests. Claude Tag's own guide says the same: enforce what
Claude must not do "with controls like repository permissions, branch protection rules, and required
checks". Keep production credentials out of the sessions altogether. An organisation can put the same
rules in managed settings.

To undo it, run `cortex remove` ([above](#checking-and-removing-a-delivery)), or remove the entries, and the
hook entry if you took it, from `.claude/settings.json` yourself.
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

`node index/cortex-safe-to-run.mjs .` prints that list, with what each command runs, and writes nothing. You strike what you do not
want, and `--write --drop "<command>,..."` writes the rest twice, from the same list:

- a `### Safe to run` subsection at the end of the `## Verifying your work` block in `CLAUDE.md`,
  one bullet per command. The block itself names none: it sends Claude to the commands in
  `AGENTS.md` § Running it. This list says which commands run without a prompt.
- two `permissions.allow` entries per command in `.claude/settings.json`, such as `Bash(npm test)` and
  `PowerShell(npm test)`, because each tool has its own rules. Every other key stays as it was. A
  deny or ask rule that reaches the command only in PowerShell costs it the PowerShell entry alone.

Each entry names one exact command, with no wildcard. The permissions page says a rule with no `*`
"matches one exact command", so `npm test -- --watch` or `make test deploy` still asks. The CLI
refuses `Bash(*)`, `Bash(npm *)`, any `*`, a shell operator, and a command that starts with a shell,
an interpreter, or a runner such as `npx`. Claude Code does not strip a runner before it matches a
rule, so a rule starting with one would approve whatever follows.

In auto mode the list can also be switched off: with `autoMode.classifyAllShell` set, by you or your
organisation, Claude Code suspends every Bash and PowerShell allow rule while auto mode is on, and each
command waits for the classifier. The deny rules still hold.

Allow rules need a trusted folder, so an Anthropic-hosted cloud session, and `claude -p` in a folder
nobody trusted, ignore this list and the commands ask there.

Deny still wins. Claude Code evaluates "deny, then ask, then allow", so an allow entry never
carves an exception out of a deny rule, the guards row's included. A command that a deny or ask rule
already matches, in the file or in the guards row's list, is left off the list and named. The merge
never touches `deny` or `ask`.

### What a command runs

An allow entry approves a name, and `npm run lint` runs whatever the `lint` script says. No deny
rule sees inside the script, so you approve the body, not the name. The dry run and `--json` print
each command with the script or Makefile recipe it runs. They also print what else it sets off: a
`pre`/`post` script npm runs around it, a script it calls by name, or a prerequisite target. A
toolchain's own command, such as `cargo test`, runs no script of the repo's, and the output says so.

A body is **flagged** when a deny rule would match any part of it, split at `&&`, `||`, `;`, `|`
and line breaks. That covers the file's deny rules and the guards row's, so `git push --force …`
inside `npm run build` is caught. A body is also flagged when it pipes into a shell, runs `curl` or
`wget`, `rm -rf`, `push`, `--force` or `sudo`. A flagged command is printed with its body and why,
and is not written unless you keep it with `--write --keep "<command>,..."`. Its bullet then ends
`(kept, although its body was flagged: …)`, which is how a later run knows. The check is
deliberately broad: a false flag costs one `--keep`.

A later edit to a listed script is still a change to what Claude may run unprompted. In
`acceptEdits` mode, or any mode that lets an agent edit files without asking, an agent could rewrite
a script body behind a name that is already allowed, and the allow entry would approve the new body
on its next call. Cortex re-reads the bodies on every run. A newly flagged command that is still
allowed holds the row open, and `--write` removes its entry. Between runs nothing checks, so review
changes to `package.json` scripts and Makefile targets as you would changes to `.claude/settings.json`.

### Changing the list

Once the subsection exists, it is the list. A later run reads the commands back from it. Take a
command off by deleting its bullet, or with `--write --drop "<command>"`. That turns its bullet into
a struck line, `` - ~~`npm run build`~~ struck: … ``, a one-line edit that leaves every other byte in
place. Either way the next `--write` removes that command's `Bash(<command>)` and
`PowerShell(<command>)` entries from `permissions.allow`, and the row is not served while either is
there. Only those exact entries are removed, for a command the repo defines. Any other allow entry you wrote stays, and so do `deny` and
`ask`. An entry identical to one Cortex writes, for a command the repo defines, counts as the list's.

A struck line keeps the command refused even if someone adds its bullet back. It stays refused until
the struck line itself is deleted. A bullet the repo does not define, such as a hand-added
`git push`, is named in the output and gets no allow entry. `CLAUDE.md` is not a protected file, and
editing it must not widen what Claude may run. The CLI refuses a `CLAUDE.md` with no verification
block, or with two, and a settings file that does not parse. It writes nothing then. Its writes are
recorded, removals included, so `cortex remove` ([above](#checking-and-removing-a-delivery)) undoes
them all; by hand, remove the subsection and its entries in `permissions.allow`.

### The refusal log

The row offers a log of refusals as its own yes/no, unticked by default. With `--log`, the command
also stamps `.claude/hooks/log-refusal.sh`, wires it as a `PermissionDenied` hook on Bash and
PowerShell, and adds `.cortex/refusals.log` to `.gitignore`. It does so even when no command is
left to list. Each refusal appends one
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

## The pull request review

`.github/workflows/cortex-review.yml` reads each pull request against the repo's own documents. It cites the
lines that name what the change touched, and it passes. Two repository variables change that (Settings →
Secrets and variables → Actions → Variables):

- `CORTEX_REVIEW_BLOCKING` set to `true` fails a pull request that leaves a document naming a path git
  recorded as moved.
- `CORTEX_REVIEW_MONTHLY` set to `true` also reads the whole repo on the first of each month, for the documents
  that go stale without a pull request. It lists each broken citation by file and line, changes nothing, and
  fails when it finds one, so that GitHub tells someone. Without the variable that run is skipped.

Both are deterministic, with no model and no API key. On another CI, or by hand, the monthly half is
`node <cortex>/index/cortex-review.mjs --citations` after `cortex-index.mjs`; it exits 1 on the same findings.

## The committed memory

An entry is written by `/end-of-day-summary`, or when you ask for one. With the opt-in `memory-prompt` row of `/setup-repo`, Claude
also asks once in a session that committed work and wrote nothing down. It saves only on your yes.

`.cortex/memory/` is shared once it is committed. An entry is written to the working tree and stays there until
someone commits it, so **commit it before a worktree is removed**. A new entry is an untracked file, and when a
pull request Claude opened in that session merges, Claude Desktop can delete the worktree and such files
[without asking](https://code.claude.com/docs/en/desktop#keep-uncommitted-changes-when-a-session-is-archived).
Files git ignores, the refusal log among them, go the same way. `/end-of-day-summary` writes the day's entry; the commit is yours.

## The verifier and the agent evals

`.claude/agents/verifier.md` checks work it did not write, with no editing tool. The first word of its
reply is `PASS`, `FAIL` or `BLOCKED`, so a script or another agent can read it; a check that could not
run is `BLOCKED`. Claude Code's own `/verify` runs the app in the session that made the change, and
only you can start it.

`agent-evals.yml` runs each case in `evals/cases/` as a job of its own when the files that steer the
agent change, and each night. It spends money, so its `env` block holds the limits: the model by full
name, the most turns and the most estimated dollars per run. A case is at most three runs. The API
key is in the environment of the steps that run Claude only. `accept.sh`, which a pull request can
change, runs in steps without it, but in the same job: this keeps the key out of the script's
environment and is not a wall against someone who can push a branch.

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
