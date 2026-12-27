---
name: resume-work
description: Pick up work in flight — what is committed, uncommitted and diverged, the remaining work, and where the repo is in the Cortex setup sequence, before touching anything. Triggers — "continue where we left off", "what's left", "what's next", "what do I run next", "I installed Cortex, now what", "продължи работата".
metadata:
  capability: judgment
---

# /resume-work — start from what is already there

The failure this prevents is rebuilding work that exists. An agent opening a repo mid-task has no
memory of the last session and every incentive to look productive, so it reads some code, forms a
plan, and re-derives a decision that was settled two days ago — or worse, re-implements something
already sitting on a branch.

**Read the state first, say what you found, and only then act.** The order is the whole ritual.

## 1. Ask the repo where it is

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/cortex-preflight.mjs"
git status --short
git log --oneline -15
git diff --stat "$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null || echo origin/HEAD)"
```

Four questions, in order: which root and profile am I in, what is uncommitted, what landed recently,
and how far has this branch diverged from what it tracks. If the branch has no upstream, say so —
that is itself a finding about where the last session stopped.

Also list the branches. A branch nobody mentioned is where work usually turns out to be hiding:

```bash
git branch -vv --sort=-committerdate | head -10
main=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null); main=${main#origin/}
git branch --no-merged "${main:-master}"
git worktree list
```

**Only `git branch --no-merged <main>` decides which branches hold committed work.** Take that list
and remove the branch you are on. Then remove every branch that is the head branch of an open PR in
`gh pr list`. That work already exists on the remote as a PR, so it belongs to the `/merge-work` queue and
is not hidden. What remains is every other branch whose work exists only locally. Worked example:
`--no-merged` prints `a, b, c`, and open PRs exist for `b` and `c`. Hidden is then `a`. If only `b`
were printed and `b` has a PR, hidden is none. If it prints nothing, the answer is "none", however
many other branches exist. `-vv` tells you about tracking, not about whether work landed, so its
markers never add a branch to that set:

- no upstream at all → a local branch. If it is not in the `--no-merged` list, its commits are
  already in main and nothing is at risk
- `[origin/x: gone]` → the remote was deleted, usually after a merge. This is cleanup, not hidden work
- `ahead N` → unpushed commits. This counts as hidden work only if the branch is also in the
  `--no-merged` list

**Uncommitted work in another worktree is the one exception, because no branch test can see it.** A
`+` in front of a branch in `-vv` means it is checked out in another worktree. Run
`git -C <path> status --short` for each extra path `git worktree list` prints. A worktree with dirt
holds work even when its branch is not in `--no-merged` — a branch with no commits yet is exactly
what a session left mid-way looks like. Report it with its branch and its path, which is often a
temp dir nobody would think to look in. A clean extra worktree is cleanup, not work.

You may mention stale or cleanup branches as safe to prune. Never put them in the list of branches
holding work. When you describe a branch, copy its marker exactly as `-vv` shows it. Calling a
no-upstream branch "gone" (or the other way round) tells the next reader the wrong story about where
it came from.

## 2. Read what the last session left behind

Deterministic sources, cheapest first — none of these cost a model call:

- `node "${CLAUDE_PLUGIN_ROOT}/index/cortex-next.mjs" . --line` — which step of the sequence this
  repo is on, read off disk.
- The same command without `--line` also lists what waits on a person: specs and plans built on an older
  intent, recorded failures still open, and exceptions past their review date. Report each one it prints.
  Never follow a stale plan before the user says it still holds.
- `.cortex/memory/` — what `/end-of-day-summary` committed. Read the two or three most recent days. A day is
  a `<date>.md` file, a `<date>/` directory with one file per author, or both.
- The OS temp dir handoff, if one exists — `/handover-notes` writes in-flight state there and it is
  deliberately ephemeral, so a stale one is normal and a fresh one is gold.
- Open PRs: `gh pr list --state open`. A PR is a session's work parked where git status cannot see
  it, and "what's left" is frequently "merge these three, in this order".

If all of these are empty on a repo with real history, that is the finding to report — the previous
sessions wrote nothing durable, so the only record is the commits and the reasoning is gone.
`/end-of-day-summary` is what stops that recurring; say so once, then get on with the work.

## 3. Say what you found before doing anything

Three lines, in this shape, and do not skip to the work:

```
Committed:    <what landed, from the log>
Uncommitted:  <what is dirty in this checkout, and on which branch>
Diverged:     <ahead/behind, and any branch, PR or dirty extra worktree holding work>
Remaining:    <what you believe is left>
```

`Uncommitted` is this checkout alone, so it says `none` when only another worktree is dirty. That
worktree's branch and path go on `Diverged`, with the hidden work.

The last line is a claim, not a plan. Getting it wrong is cheap here and expensive three tool calls
later, so state it plainly enough that the user can correct it in one word. If the evidence is thin,
say the evidence is thin — an honest "I can see three commits and no notes, so I am guessing" is
worth more than a confident reconstruction the user has to spot and reject.

**Never reconstruct what a previous session decided.** Report what the record shows and what it does
not. A plausible-sounding decision you invented is indistinguishable from one that was actually made,
which is the one failure mode that makes this ritual worse than nothing.

## 4. Route, then work

Once the user confirms or corrects the remaining work, pick exactly one route. Check these
conditions in order and take the first that matches. What the user says about their own situation
comes before anything the repo state suggests:

1. **The user is leaving soon, short on time, or about to stop** → `/handover-notes` at the end. Do this
   even if branches have unpushed or unmerged work, because recording that work for the next agent
   is the handoff's job. It is ephemeral, which is a different job from `/end-of-day-summary`. Running one is not
   running the other.
2. **The user was away (holiday, days off) and asks what changed, and nothing is mid-flight** →
   `/whats-changed`. It reads brain notes and git history over a date range and writes nothing.
3. **The session taught something, or a previous session worked something out, and nothing durable
   records it** → `/end-of-day-summary` before continuing, not after. `/end-of-day-summary` commits what it writes, so it
   survives the next context window.
4. **`gh pr list` shows open PRs** → `/merge-work`. It works through the queue in an order that will not
   strand anything. With no open PRs, `/merge-work` is the wrong route. Stale or merged local branches are
   not a PR queue.
5. **None of these apply, the repo state is unclear, or the user asks where they are in the Cortex
   setup** → stay in `/resume-work` and go to section 5, which names the single next command.

Then do the remaining work. Resuming is not a deliverable.

**Asked to record a failure, or to try a recorded one again**: read [IMPOSSIBLE.md](IMPOSSIBLE.md) and follow
it instead of the routes. Never do either unasked.

### By job

On a team's repo (it has `.cortex/connector.json`), the person's job is `me.job` in the `inbox`
tool's result, or in `node "${CLAUDE_PLUGIN_ROOT}/mcp/ai-os.js" inbox --json`. With no team, no
connector or no job recorded, they are a `developer` and nothing below changes. A job changes what
you offer first. It never removes a route above and never refuses one the person asks for.

- `developer`, or no job: the routes above as written.
- `pm`: with nothing mid-flight, route 2, `/whats-changed`, comes first even without time away.
  Show the setup runbook in section 5 only when they ask for it.
- `qa`: name `/change-impact` and `/review-change` for the remaining work before starting it.
- `architect`: show the runbook in section 5 as it printed. When it names `/suggest-skills` or the
  loop row as next, say so, then offer the context-layer steps (`/write-context-docs`,
  `/write-area-brief`) and `/define-terms` beside it.
- `lead`: section 5 in full, and `/whats-changed` across the team when they were away.

## 5. Where the setup stands

When the question is about the Cortex setup rather than the work ("I installed Cortex, now what",
"where am I in the sequence", "what do I run next"), the answer is a position, not a menu. Every
ritual knows its own job and none knows what comes after, so the script holds the order:

```bash
node "${CLAUDE_PLUGIN_ROOT}/index/cortex-next.mjs" .          # the ordered runbook, ✓ / → / ·
node "${CLAUDE_PLUGIN_ROOT}/index/cortex-next.mjs" . --json   # for a ritual to walk
node "${CLAUDE_PLUGIN_ROOT}/index/cortex-loop.mjs" .          # which loop artifacts exist and which are missing
```

Both write nothing, not even under `.cortex/`. Run them from the repo the user is asking about, not
from the Cortex checkout unless that is the repo.

**Never mark a step done that no file on disk supports.** Every `✓` traces to something that
exists: `.cortex/index/index.json`, a report in `.cortex/findings/`, `CONTEXT.md`, a
`<dir>/AGENTS.md`, a `SKILL.md` under `.claude/skills/`. A model that remembers running
`/write-context-docs` last session, and ticks the box on that memory, sends the user past the step
that actually writes their context layer. If the filesystem cannot say, the step is not done. That
is why this is a script and not a judgment call: asked to re-derive the sequence each session, a
model gives a different answer each time.

1. **Show the runbook as it printed.** Do not re-sort it, do not collapse the done steps into a
   sentence, and do not append the commands it deliberately left out. Its order is the answer.
2. **Say the next command last**, on its own line, so it is the thing the user's eye lands on.
3. **If a step is blocking** (a retired `.ai-os/` engine), say why it jumps the queue: the old
   memory store gets harvested into `AGENTS.md` before anything is deleted, and running the
   sequence around it loses that knowledge for good.

| Step | Done when | Run |
|---|---|---|
| Index the codebase | `.cortex/index/index.json` exists | `/setup-repo` |
| Read the findings | a report in `.cortex/findings/` | `/setup-repo` |
| See it as a graph | `.cortex/view/repo.html` exists | `/repo-map` |
| Reconcile prior agent docs | *not checkable: required while `CONTEXT.md` is missing; afterwards optional, and only while `.github/copilot-instructions.md` holds rules of its own* | `/trim-agent-docs` |
| Write the context layer | `AGENTS.md` **and** `CONTEXT.md` | `/write-context-docs` |
| Scoped briefs | any `<dir>/AGENTS.md` | `/write-area-brief <dir>` |
| Skills for this stack | any `.claude/skills/*/SKILL.md` | `/suggest-skills` |
| Refresh drifted skills | *appears only while a skill names a path that is gone, says "no tests" beside a test suite, or runs a script nobody declares; needs an index* | `/suggest-skills` |
| Close the artifact chain | every loop artifact that applies here exists, as `cortex-loop.mjs` reports | `/setup-repo` |
| Semantic summaries | `.cortex/index/enrichment.json` | `/summarize-files` |
| Shared memory | anything in `.cortex/memory/` | `/end-of-day-summary` |

Optional steps never become "next" and never hold the sequence up. The per-change rituals
(`/change-impact`, `/review-change`, `/design-spec`, `/debug-issue`, `/whats-changed`) are a lookup,
not a sequence: what the user is doing triggers them, never how far along the install is.

**Reconcile comes before the context layer.** An `AGENTS.md` a human wrote before Cortex arrived
must be slimmed before `/write-context-docs` runs. Scaffold will not clobber it, so skipping this
leaves the user with their file *plus* an `AGENTS.generated.md` to merge by hand. Once `CONTEXT.md`
exists the step drops out, except as an optional row for a `.github/copilot-instructions.md` that
still holds rules of its own. Present that one as an offer: a team may keep rules for one tool on
purpose.

`/repo-map` renders the same sequence as a **Next steps** tab, for a user who would rather see it.

## Gotchas

- **Uncommitted changes on the wrong branch are the most common surprise.** Report the branch name
  in the same breath as the dirt; "3 modified files" without a branch sends the next reader to
  `master` to look for changes that are not there.
- **Do not `git stash`, `git checkout` or pull to tidy up before reporting.** You are establishing a
  state, and a state you altered is one nobody can verify. If the tree must move before work can
  continue, say why and ask.
- **A summary from a compacted conversation is not the repo's state.** It is one session's memory of
  it, and it can be confidently wrong about what landed. Check it against the log rather than
  trusting it.
- **A clean tree is still a line in the report.** Write `Uncommitted: none`. Don't drop the line,
  because a missing line reads as "not checked".
- **A memory file you listed but did not read is not evidence.** Say it exists and that you haven't
  read it. Don't guess its contents from its date.
- **Derive the hidden list mechanically, just before writing it.** Check each candidate name for two
  things: it appears verbatim in the `--no-merged` output, and it does not appear in the head-branch
  column of `gh pr list`. Drop any name that fails either check, even if your prose called it "worth
  checking", "no upstream" or "local only". If your report already said a branch "is not in the
  `--no-merged` list" or "has an open PR", then listing it as hidden contradicts your own evidence.
  A dirty extra worktree is the one entry that skips this check — it goes in as `<branch> (uncommitted,
  worktree <path>)`. If nothing survives, write `none`.
