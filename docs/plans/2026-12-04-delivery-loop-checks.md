# Plan: checks the harness enforces, and a model per role

Spec: [`docs/specs/2026-12-04-delivery-loop-checks-design.md`](../specs/2026-12-04-delivery-loop-checks-design.md).
The spec was approved on 2026-12-05. The `checks` row is offered pre-selected, and ADR 0019 is
amended for the per-role model only.

Each step is one PR, merged before the next starts. Every step ends with the suites CI runs green
(`node --test core/test/*.test.js`, `node --test index/test/*.test.mjs`, and
`bash tools/test/run.sh <name>` for the shell tests it touches; there is no root `package.json`)
and the checks `docs/changing-cortex.md` names clean.

## Part A: the rules first

1. **Seven rules in `core/claude-code.js`.** Add `hook.stop.every-turn`,
   `hook.stop.exit-2-continues`, `hook.stop.block-cap`, `hook.stop.active-flag`,
   `hook.task-completed.fires-on`, `hook.task-completed.exit-2` and `subagent.model.values`, each
   with its sentence quoted exactly and `CHECKED: 2026-12-04`.
   - Files: `core/claude-code.js`, its test.
   - Verified by: the existing rule tests (exact sentence, page, date), plus the docs-drift check
     against the fetched pages.

## Part B: the checks row

2. **The ADR.** Record that tests may now run from a hook, at `TaskCompleted` and on `Stop` with
   the fast check, and why the per-edit hooks still do not run them. Done 2026-12-05 as a new
   record, [ADR 0034](../adr/0034-tests-run-at-task-completion-and-stop-runs-only-the-fast-check.md):
   no ADR owned the old rule, only two code comments did.
   - Files: `docs/adr/`.
   - Verified by: `/review-change` on the ADR against ADR 0017 and 0021.
3. **The two scripts and their tests, before any row stamps them.** Done 2026-12-05.
   `templates/loop/run-tests.sh` and `templates/loop/check-on-stop.sh`, with tests that run them
   against a scratch git repo: a passing command exits 0; a failing one exits 2 with the output on
   stderr; an unchanged tree skips the check; input is read without `jq`.
   - Files: `templates/loop/*.sh`, `index/test/` (next to the existing hook-script tests).
   - Verified by: the new tests, red first (script missing), then green.
4. **`settings.checks.json` and the `checks` row in `loop.mjs`.** Done 2026-12-05 as two rows,
   `task-tests` and `stop-check`, with `settings.task-tests.json` and `settings.stop-check.json`
   (spec decision 1). The typecheck detection did not exist and was added. Detection reuses
   `ONE_SHOT_TEST_SCRIPTS` and the typecheck and lint detection already there. No command means no
   row. The `why` line names the commands and says where `TaskCompleted` does not fire.
   - Files: `templates/loop/settings.checks.json`, `index/lib/loop.mjs`, `index/test/loop.test.mjs`.
   - Verified by: loop tests for a repo with a test command only, a typecheck only, both, and
     neither; a watch-only test script stamps no `TaskCompleted` entry.
5. **`/setup-repo` runs the fast check once before offering the row**, done 2026-12-12 in the same PR as step 4 so the row never ships without it, and offers it only when it
   passes (spec, Risks: "a check that is already red").
   - Files: `skills/setup-repo/SKILL.md`, the loop's offer code.
   - Verified by: a loop test with a red fast check; one run against a Harbor test repo.
6. **Docs.** `index/AGENTS.md` (the comment "a test command is not hook work" and the brief line
   "the full suite belongs at the commit"), `skills/setup-repo/RUNS.md` (one line on these hooks under `claude -p`),
   README, CHANGELOG `[Unreleased]`.
   - Verified by: `node tools/cortex-skill-graph.mjs` and the docs checks.

## Part C: a model per role

7. **ADR 0019 amendment** for decision 7 of the spec only.
   - Verified by: `/review-change` against ADR 0019's rejected alternatives (T7, `agent:`).
8. **The stamped value.** `model: {{MODEL_<ROLE>}}` in each `templates/team/<role>.md`,
   `VALUE_DEFAULTS` filling `inherit`, `--model <role>=<value>` in `index/cortex-loop.mjs` (needs
   `--team`, like `--rounds`), validated against `subagent.model.values`.
   - Files: `templates/team/*.md`, `index/lib/stamps.mjs`, `index/cortex-loop.mjs`, their tests.
   - Verified by: a repo stamped before this change re-stamps to `inherit` with no diff in
     behaviour; an unknown value is refused with the list of accepted ones.
9. **Docs.** `templates/team/README.md`, `skills/setup-repo/SKILL.md` (where the team is offered),
   CHANGELOG.

## Part D: release

10. **Release** with `node tools/cortex-version.mjs --set <next>`, then `/sync-website` for the
    loop and team pages.

## Not in this plan

The items under "Not yet specified" in the spec (scoped tests at task completion, where the
changed-tree state lives) are decided before step 3. If step 3 cannot settle the second one, it
stops and the spec gets updated first.
