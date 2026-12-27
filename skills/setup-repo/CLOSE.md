# /setup-repo step 8 — close

`/setup-repo` reads this at the start of step 8, once everything confirmed in step 6 is written
([APPLY.md](APPLY.md)) and before it tells the user what was written.

## Report what landed

State what was written, as the same list of paths from step 6, so the promise and the result can be
read side by side — **read back from disk, not from what you meant to write**. Rerun
`cortex-loop.mjs . --json`: a confirmed row still in `missing` was not written, whatever your tool
calls looked like. If it carries a non-empty `protectedWrites`, Claude Code refused it — see
[RUNS.md](RUNS.md#running-unattended). Then state what was marked **later**, by name — a
deferred offer that goes unmentioned is a decision the user made and Cortex quietly dropped.

## Check the open questions, then offer the first big task

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/setup-repo/close.mjs" . --brief AGENTS.md   # --answered 1,3 for the ones answered
```

Leave out `--brief` when this pass wrote no root brief, and name `AGENTS.generated.md` when it wrote
that. **Exit 1 means the install is not finished**: a question of [ASK.md](ASK.md) is neither answered nor
under *Open questions*. Add the lines it prints and run it again. Count a question as answered only when
the user, the prompt or a file of the repo you can cite answered it.

It then prints *First big task*. Put that step near the end of your report, with the install command as
printed, and suggest one real task for it: something from the findings or an intent, a size above what
they would usually hand over. It is a suggestion. Start nothing and write nothing for it.

## The last line

```bash
node "${CLAUDE_PLUGIN_ROOT}/index/cortex-loop.mjs" . --line
```

**End with that one line, not a menu.** It says what the loop is still missing or that it is closed,
and it is the last thing the user reads. A list of eleven commands sorted by nothing is where an
install stops being useful — they leave holding options instead of a step. If the line names
`evals/` or `bands.yaml`, add one sentence saying what each is waiting for: task history, or a
metric with a history. Do not present it as work this pass left undone.

Then: suggest committing what was written so the team shares it, `.cortex/stamps.json` included (it
is how the next release's re-run tells the team's edits from Cortex's own), and mention `/end-of-day-summary` at the end of
a working day, because `.cortex/memory/` is the only part of the loop that nothing on disk will
remind them about.

## Gotchas

- **Re-running is the supported path, and it is cheap.** Satisfied rows come back as `present` and
  are not asked again; deferred ones come back as `missing`. What an earlier pass wrote is kept, so a
  re-run looks again at whether a skill is still true (`skill-drift`), and whether a stamped file or
  a section in `CLAUDE.md` is behind this release (the stamp record, `cortex-section.mjs`), in step 5 of [SKILL.md](SKILL.md).
- **`.cortex/index/` and `.cortex/findings/` are generated** and gitignored. `.cortex/memory/` and
  `.cortex/stamps.json` are **committed** — that asymmetry is deliberate and worth explaining once.
- **A hook that asks a human belongs at the release gate, not the build.** A prompt mid-build puts
  a person on the critical path of every parallel session, the bottleneck this loop removes.
- **The indexer resolves imports by convention**, so dynamically loaded files look like orphans.
  Present orphans as "worth checking", never "safe to delete".
- **Test a new hook in a session opened on the checkout that holds it.** A worktree session started from
  the desktop app reads settings and hooks from the main checkout, so it runs the old ones
  ([worktrees](https://code.claude.com/docs/en/worktrees#worktree-sessions-from-the-desktop-app)).
- **On a monorepo**, offer to run against one package when the tree is very large. Commands are
  detected at the root, so manifests one level down report none — say so rather than invent them.

## Where the shape came from

The loop, the artifact chain and the six stages are Anthropic's AI-native SDLC playbook. The plays
Cortex stamps here are: capture as `intent.md`, requirements and design, plan mode, `CLAUDE.md`,
skills as institutional knowledge, the feedback loop, continuous evals, AI in the PR review loop,
hooks as approval gates, and closing the loop on metrics.

Two plays are deliberately **not** stamped, because they are decisions an install cannot make:
parallel sessions (how many streams one person can review is theirs to find) and CI/CD deployment
through MCP (which needs credentials and an environment Cortex must not touch).
