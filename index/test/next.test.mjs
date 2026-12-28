import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { fileURLToPath } from "node:url";
import { LEGACY_ENGINES, contextLayer, readState, nextSteps, nextLine, nextLineOf, openMatterLines, openMatters } from "../lib/next.mjs";
import { adoptStamp, recordStamp, runningCortex, writeStamps } from "../lib/stamps.mjs";
import { SHIPPED_SECTIONS } from "../lib/shipped-sections.mjs";
import { sectionKeep } from "../lib/sections.mjs";
import { renderTemplate } from "../lib/placeholders.mjs";
import { bothLayouts, newLayoutOnly } from "../../core/test/memory-fixture.js";
import { GUARD_SCRIPT_REL, mergeGuards } from "../lib/guards.mjs";
import { insertSection, mergeSafeToRun, renderSection, ruleFor } from "../lib/safe-to-run.mjs";

// The loop reads this machine's CORTEX_PROFILE for its team-plugin row. These tests describe a repo,
// not a machine, so a developer on a work profile must get the same answers as CI. A test that is
// about the profile states it through `teamServed(root, env)`.
delete process.env.CORTEX_PROFILE;

function repo(build) {
  const root = mkdtempSync(join(tmpdir(), "cortex-next-"));
  const put = (rel, body = "x") => {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, body);
  };
  build({ root, put });
  return root;
}

const INDEX = JSON.stringify({ version: "1", files: [], edges: [], areas: [], layers: [] });

// The guards row (#729) applies to every repo, so a served fixture carries it: the hook script, and
// the deny entries and hook merged into whatever settings.json the fixture already has.
function putGuards(put, settings = null) {
  put(GUARD_SCRIPT_REL, "#!/usr/bin/env bash\n");
  put(".claude/settings.json", mergeGuards(settings).text);
}

// The safe-to-run row (#715) applies to a repo that defines a command, so a served fixture that does
// carries the list under its verification block and the allow entry for each command on it.
function withSafeToRun(claude, commands, settings = null) {
  return {
    claude: insertSection(claude, renderSection(commands.map((command) => ({ command })))),
    settings: mergeSafeToRun(settings, { allow: commands.map(ruleFor) }).text,
  };
}

test("a bare repo starts at step one", () => {
  const root = repo(() => {});
  const plan = nextSteps(root);
  assert.equal(plan.next.id, "index");
  assert.equal(plan.done, 0);
  // `/setup-repo`, not a sub-step. The sequence is what a user gets walking it one command at a
  // time; the front door exists so they do not have to, and one run of it satisfies index through
  // skills. Naming the sub-step here would send someone who asked "what now" back to the menu.
  assert.match(nextLine(root), /\/setup-repo\b/);
  assert.doesNotMatch(nextLine(root), /\/write-context-docs/);
  rmSync(root, { recursive: true, force: true });
});

test("done is a file on disk, never an inference", () => {
  const root = repo(({ put }) => put(".cortex/index/index.json", INDEX));
  const plan = nextSteps(root);
  const step = plan.steps.find((s) => s.id === "index");
  assert.equal(step.done, true);
  assert.equal(plan.next.id, "findings");
  rmSync(root, { recursive: true, force: true });
});

test("optional steps never become next and never block", () => {
  const root = repo(({ put }) => {
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
  });
  const plan = nextSteps(root);
  // `view` is optional and unfinished, and sits above scaffold in the list — it must be skipped.
  assert.equal(plan.steps.find((s) => s.id === "view").done, false);
  assert.equal(plan.next.id, "scaffold");
  rmSync(root, { recursive: true, force: true });
});

test("a retired engine jumps the queue no matter how far along the repo is", () => {
  const root = repo(({ put }) => {
    put(".ai-os/memory.json", "{}");
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
    put("AGENTS.md");
    put("CONTEXT.md");
  });
  const plan = nextSteps(root);
  assert.equal(plan.next.id, "migrate");
  assert.equal(plan.next.blocking, true);
  assert.match(plan.next.why, /\.ai-os/);
  rmSync(root, { recursive: true, force: true });
});

test("agent docs that predate the index are flagged for reconciling BEFORE scaffold", () => {
  const root = repo(({ put }) => {
    put("CLAUDE.md", "# hand-written");
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
  });
  const plan = nextSteps(root);
  const ids = plan.steps.map((s) => s.id);
  assert.ok(ids.includes("reconcile"), "reconcile step is present");
  assert.ok(ids.indexOf("reconcile") < ids.indexOf("scaffold"), "reconcile comes before scaffold");
  assert.equal(plan.next.id, "reconcile");
  rmSync(root, { recursive: true, force: true });
});

test("classifying a prior agent doc does not depend on write order or a filesystem clock", () => {
  // The first version compared mtimes against the index and passed on Windows while failing on
  // Linux, where both writes land in the same millisecond. Writing the doc AFTER the index — the
  // order that made the mtime check say "Cortex wrote this" — must still flag it.
  const root = repo(({ put }) => {
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
    put("CLAUDE.md", "# hand-written, saved last");
  });
  assert.equal(nextSteps(root).next.id, "reconcile");
  rmSync(root, { recursive: true, force: true });
});

test("once the context layer exists, an old AGENTS.md is Cortex's own and not a reconcile job", () => {
  const root = repo(({ put }) => {
    put("AGENTS.md");
    put("CONTEXT.md");
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
  });
  const plan = nextSteps(root);
  assert.ok(!plan.steps.some((s) => s.id === "reconcile"));
  rmSync(root, { recursive: true, force: true });
});

// --- /migrate-legacy-engine step 1 reads this state rather than scanning by hand (#548, item 13) ---------
//
// The ritual tells its reader to take `state.legacyEngine` as the answer for the engine's two
// directories and to scan by hand only for the rest. That is a promise about this module made in
// prose, so the prose is checked against the code (ADR 0016): the key it cites is the key returned,
// and every directory the code looks for is one the step names.

test("the state names each engine directory that exists, and nothing when there is none", () => {
  const none = repo(() => {});
  assert.deepEqual(readState(none).legacyEngine, [], "an empty list, never a missing key");
  // Written out, not read from the code: a directory dropped from the list must fail here.
  assert.deepEqual(LEGACY_ENGINES, [".ai-os", ".github/ai-os"]);
  for (const dir of LEGACY_ENGINES) {
    const root = repo(({ put }) => put(`${dir}/config.json`, "{}"));
    assert.deepEqual(readState(root).legacyEngine, [dir]);
    rmSync(root, { recursive: true, force: true });
  }
  const both = repo(({ put }) => LEGACY_ENGINES.forEach((d) => put(`${d}/config.json`, "{}")));
  assert.deepEqual(readState(both).legacyEngine, LEGACY_ENGINES);
  rmSync(none, { recursive: true, force: true });
  rmSync(both, { recursive: true, force: true });
});

test("/migrate-legacy-engine step 1 cites the key this state returns and every directory it looks for", () => {
  const skill = readFileSync(fileURLToPath(new URL("../../skills/migrate-legacy-engine/SKILL.md", import.meta.url)), "utf8");
  const step1 = skill.slice(skill.indexOf("## Step 1 "), skill.indexOf("## Step 2 "));
  assert.ok(step1.length > 200, "step 1 was found");
  assert.match(step1, /cortex-next\.mjs" \. --json/, "it runs the command that prints the state");
  assert.match(step1, /`state\.legacyEngine`/, "and reads the key by its real path");
  assert.ok("legacyEngine" in nextSteps(repo(() => {})).state, "which is where --json carries it");
  for (const dir of LEGACY_ENGINES) assert.ok(step1.includes(`\`${dir}\``), `step 1 names ${dir} as covered by the command`);
  // What the field does not look for must stay a scan, or an empty list would read as "no engine".
  assert.match(step1, /empty list is not "no engine"/);
  for (const byHand of [".mcp.json", ".github/agents/", ".github/COPILOT_CONTEXT.md", ".vscode/toolsets.json", "copilot-instructions.md"]) {
    assert.ok(step1.includes(byHand), `${byHand} is not in legacyEngine, so step 1 still scans for it`);
  }
});

// --- another tool's doc, hand-written, beside a context layer that exists (#548, item 13) ---------
//
// The field report: `.github/copilot-instructions.md` was stale and hand-written, `priorDocs`
// listed it, and no step offered anything, because `reconcile` is only for a repo with no layer yet.

const COPILOT = ".github/copilot-instructions.md";
const OWN_RULES = "# Copilot instructions\n\nUse the v1 API client.\nRun `npm run test:legacy` first.\nNever touch `lib/old`.\n";
const SHIM = "All project context and conventions live in AGENTS.md at the repo root. Follow it.\n";

/** A repo whose context layer is written, with whatever `more` adds. */
function served(more = () => {}) {
  return repo(({ put, root }) => {
    put("AGENTS.md");
    put("CONTEXT.md");
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
    more({ put, root });
  });
}

test("a hand-written copilot-instructions beside the context layer is offered for reconciling", () => {
  const root = served(({ put }) => put(COPILOT, OWN_RULES));
  const plan = nextSteps(root);
  const step = plan.steps.find((s) => s.id === "reconcile");
  assert.ok(step, "the step is there although CONTEXT.md exists");
  assert.equal(step.cmd, "/trim-agent-docs", "the ritual that never deletes prose without a yes");
  assert.equal(step.done, false);
  assert.match(step.why, /\.github\/copilot-instructions\.md/, "it names the file");
  assert.match(step.why, /AGENTS\.md/);
  assert.deepEqual(step.docs, [COPILOT]);
  assert.doesNotMatch(step.why, /BEFORE scaffold/, "the scaffold has run; that sentence belongs to the other case");
  rmSync(root, { recursive: true, force: true });
});

test("it is an offer: optional, never next, and it does not move the count", () => {
  // A team may keep its own Copilot rules on purpose. A required step over a choice never clears,
  // and a sequence that stays open trains the reader to ignore it.
  const withDoc = served(({ put }) => put(COPILOT, OWN_RULES));
  const without = served();
  const a = nextSteps(withDoc);
  const b = nextSteps(without);
  assert.equal(a.steps.find((s) => s.id === "reconcile").optional, true);
  assert.notEqual(a.next?.id, "reconcile");
  assert.equal(a.next?.id, b.next?.id, "the next command is the one it would be without the file");
  assert.equal(a.done, b.done);
  assert.equal(a.total, b.total);
  assert.equal(nextLine(withDoc), nextLine(without));
  rmSync(withDoc, { recursive: true, force: true });
  rmSync(without, { recursive: true, force: true });
});

test("the Cortex shim is not offered for reconciling", () => {
  const root = served(({ put }) => put(COPILOT, SHIM));
  assert.ok(!nextSteps(root).steps.some((s) => s.id === "reconcile"));
  rmSync(root, { recursive: true, force: true });
});

test("the offer sits where reconcile always sat, before the scaffold row", () => {
  const root = served(({ put }) => put(COPILOT, OWN_RULES));
  const ids = nextSteps(root).steps.map((s) => s.id);
  assert.ok(ids.indexOf("reconcile") < ids.indexOf("scaffold"));
  assert.equal(ids.filter((id) => id === "reconcile").length, 1, "one row, never two");
  rmSync(root, { recursive: true, force: true });
});

test("before the layer exists the step is the old one: required, and about the scaffold", () => {
  // No AGENTS.md and no CONTEXT.md. The hand-written file is a prior doc, as it always was.
  const root = repo(({ put }) => {
    put(COPILOT, OWN_RULES);
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
  });
  const plan = nextSteps(root);
  const rows = plan.steps.filter((s) => s.id === "reconcile");
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].optional, true);
  assert.match(rows[0].why, /BEFORE scaffold/);
  assert.equal(plan.next.id, "reconcile");
  rmSync(root, { recursive: true, force: true });
});

test("reading the state leaves the hand-written file exactly as it was", () => {
  const root = served(({ put }) => put(COPILOT, OWN_RULES));
  nextSteps(root);
  assert.equal(readFileSync(join(root, COPILOT), "utf8"), OWN_RULES);
  rmSync(root, { recursive: true, force: true });
});

test("scoped briefs are counted from the index, not from a filesystem sweep", () => {
  const root = repo(({ put }) => put(".cortex/index/index.json", INDEX));
  const index = {
    files: [{ path: "src/auth/AGENTS.md" }, { path: "AGENTS.md" }, { path: "src/app.js" }],
  };
  const state = readState(root, index);
  assert.deepEqual(state.briefs, ["src/auth/AGENTS.md"], "root AGENTS.md is not a scoped brief");
  rmSync(root, { recursive: true, force: true });
});

// What "finished" means changed, and the fixture is where that is visible. A context layer used to
// be the end of the sequence; it is now the middle of it. A repo with AGENTS.md and no artifact
// chain has somewhere for an agent to read context and nowhere for a decision to land, which is
// exactly the half-served state the loop row was added to stop reporting as done.
//
// The rows added below are the ones that APPLY to this fixture. The rest — evals, bands, the
// verifier — are blocked on a CI system and a declared test command it does not have, and blocked
// rows deliberately do not hold `complete` open: a repo with no CI is legitimately finished without
// an eval suite, and reporting it incomplete forever would train the reader to ignore the number.
test("a finished repo reports complete and names the per-change rituals", () => {
  const root = repo(({ put }) => {
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
    put("AGENTS.md");
    put("CLAUDE.md");
    put("CONTEXT.md");
    put("REVIEW.md");
    put("intent/README.md");
    put("src/auth/AGENTS.md");
  put(".claude/rules/areas/src/auth.md", "@../../../../src/auth/AGENTS.md\n");
    put(".claude/skills/plan-feature/SKILL.md");
    putGuards(put);
  });
  const plan = nextSteps(root);
  assert.equal(plan.complete, true);
  assert.equal(plan.next, null);
  assert.match(nextLine(root), /review-change/);
  rmSync(root, { recursive: true, force: true });
});

test("every step carries a command and a reason", () => {
  const root = repo(() => {});
  for (const s of nextSteps(root).steps) {
    assert.ok(s.cmd && s.cmd.length, `${s.id} has a command`);
    assert.ok(s.why && s.why.length, `${s.id} says why`);
    assert.ok(s.title && s.title.length, `${s.id} has a title`);
  }
  rmSync(root, { recursive: true, force: true });
});

// --- the shared memory reports its currency, not just its count ---------------------------------
//
// `done: s.memory.length > 0` is correct and stays: "was the shared memory ever started" is settled
// by a file existing, which is the rule this module is built on. What was missing is the other
// half. The evidence read `4 digests in .cortex/memory/ (committed)` and stopped there, so a repo
// whose newest digest was 27 days old and one written this morning printed the same green tick and
// the same sentence. That is the shape of the enrichment bug this package just fixed one layer up —
// `absent`, `stale` and `ok` arriving as one silent value — and memory is where it bites hardest,
// because memory is a CADENCE step. Enrichment is run once on an unfamiliar repo; a digest is
// supposed to land at the end of a working day, so "started" and "current" are different questions
// and only one of them was being answered.
//
// The fix has to name the date rather than compute an age. A clock in here would mean the same tree
// answers differently tomorrow, which the determinism rule in `index/AGENTS.md` forbids. So the
// sequence states the fact and the reader supplies today — the same division readEnrichment makes,
// where the reader owns the fact and the caller owns the policy.

test("a started memory names its newest digest, so currency is visible", () => {
  const root = repo(({ put }) => {
    put(".cortex/memory/2026-08-15.md");
    put(".cortex/memory/2026-08-23.md");
    put(".cortex/memory/2026-08-17.md");
  });
  const step = nextSteps(root).steps.find((s) => s.id === "memory");

  assert.equal(step.done, true, "three digests exist, so the step is started");
  assert.match(step.why, /2026-08-23/, "the evidence names the newest digest");
  assert.equal(readState(root).memoryLatest, "2026-08-23", "and the fact is on state for callers");
  rmSync(root, { recursive: true, force: true });
});

// A test asserting the maximum against sort order was written here and removed. `filesIn` sorts
// and ISO dates sort lexically, so `at(-1)` and the maximum are the same value for every input that
// can reach `readState` — it passed under both implementations, pinned nothing, and would have read
// as coverage. The date filter below is the half that does carry weight.

test("an unstarted memory has no newest digest and still invites the first one", () => {
  // Absence is not staleness. Enrichment's reader charges nothing for `absent` and neither does
  // this: a repo that never dreamt gets the invitation it always got, and `memoryLatest` is null
  // rather than a placeholder date a caller could subtract from.
  const root = repo(() => {});
  const step = nextSteps(root).steps.find((s) => s.id === "memory");

  assert.equal(step.done, false);
  assert.equal(readState(root).memoryLatest, null);
  assert.doesNotMatch(step.why, /\d{4}-\d{2}-\d{2}/, "no date is invented for a memory that has none");
  rmSync(root, { recursive: true, force: true });
});

test("a digest whose name is not a date does not become the newest one", () => {
  // Nothing stops a stray README landing in `.cortex/memory/`, and a non-date sorting above every
  // real digest would pin the evidence to a file that is not a digest.
  const root = repo(({ put }) => {
    put(".cortex/memory/README.md");
    put(".cortex/memory/2026-08-23.md");
  });
  assert.equal(readState(root).memoryLatest, "2026-08-23");
  rmSync(root, { recursive: true, force: true });
});

// --- both memory layouts (plan step 4.1) ----------------------------------------------------------
//
// The step used to count `*.md` directly in `.cortex/memory/` and match `<date>.md` for the newest.
// A repo whose every digest is `<date>/<author>.md` has no such file, so it was told its memory had
// never been started. core/memory.js owns the layout now, and the sequence asks it.

test("a repo that only ever wrote one file per author has started its memory", () => {
  const root = repo(({ root: r }) => newLayoutOnly(join(r, ".cortex")));
  const step = nextSteps(root).steps.find((s) => s.id === "memory");
  assert.equal(step.done, true, "a digest in a day directory is a digest");
  assert.match(step.why, /^1 digest in \.cortex\/memory\/ \(committed\), newest 2026-08-16$/);
  const state = readState(root);
  assert.equal(state.memoryLatest, "2026-08-16");
  assert.deepEqual(state.memory, ["2026-08-16/dev-a.md"]);
  rmSync(root, { recursive: true, force: true });
});

test("with both layouts on one date, every digest is counted once and no stray file is", () => {
  const root = repo(({ root: r }) => bothLayouts(join(r, ".cortex")));
  const state = readState(root);
  // Oldest first, as before; within a day the old day file, then authors by slug.
  assert.deepEqual(state.memory, ["2026-08-14.md", "2026-08-15.md", "2026-08-15/dev-a.md", "2026-08-15/dev-b.md"]);
  assert.equal(state.memoryLatest, "2026-08-15");
  const step = nextSteps(root).steps.find((s) => s.id === "memory");
  assert.match(step.why, /^4 digests in .* newest 2026-08-15$/, "the count is of files, and a README is not one");
  rmSync(root, { recursive: true, force: true });
});

test("the newest digest is the newest day, whichever layout holds it", () => {
  const root = repo(({ put }) => {
    put(".cortex/memory/2026-08-23.md");
    put(".cortex/memory/2026-08-24/dev-a.md");
    put(".cortex/memory/2026-08-09/dev-a.md");
  });
  assert.equal(readState(root).memoryLatest, "2026-08-24");
  rmSync(root, { recursive: true, force: true });

  const older = repo(({ put }) => {
    put(".cortex/memory/2026-08-25.md");
    put(".cortex/memory/2026-08-24/dev-a.md");
  });
  assert.equal(readState(older).memoryLatest, "2026-08-25");
  rmSync(older, { recursive: true, force: true });
});

test("a memory directory holding only a stray file has not been started", () => {
  const root = repo(({ put }) => {
    put(".cortex/memory/README.md");
    put(".cortex/memory/2026-08-15/README.md");
  });
  const step = nextSteps(root).steps.find((s) => s.id === "memory");
  assert.equal(step.done, false, "nothing here is a digest");
  assert.equal(readState(root).memoryLatest, null);
  rmSync(root, { recursive: true, force: true });
});

// --- the second round: what one /setup-repo pass cannot close -----------------------------------------
//
// evals and bands are blocked until /setup-repo writes CLAUDE.md and REVIEW.md, so they only become
// `missing` AFTER the pass that could have written them — and then each waits on history a second
// pass cannot invent. The loop row used to answer that with "Next → /setup-repo", again and forever, on
// a real install (pmndrs/zustand) whose owner had rightly deferred bands for want of a metric.

const TASK_TESTS_SETTINGS = JSON.stringify({
  hooks: { TaskCompleted: [{ hooks: [{ type: "command", command: 'bash "${CLAUDE_PROJECT_DIR}/.claude/hooks/run-tests.sh" || exit 2' }] }] },
});

function servedFirstPass({ put }) {
  put(".cortex/index/index.json", INDEX);
  put(".cortex/findings/2026-01-01.md");
  put("package.json", JSON.stringify({ scripts: { test: "vitest run" } }));
  put("AGENTS.md");
  const safe = withSafeToRun("@AGENTS.md\n\n## Verifying your work\n\n| Test | `npm test` |\n", ["npm test"], TASK_TESTS_SETTINGS);
  put("CLAUDE.md", safe.claude);
  put("CONTEXT.md");
  put("REVIEW.md");
  put("intent/README.md");
  put("src/auth/AGENTS.md");
  put(".claude/rules/areas/src/auth.md", "@../../../../src/auth/AGENTS.md\n");
  put(".claude/skills/add-test/SKILL.md");
  put(".claude/agents/verifier.md");
  // The task-tests row (ADR 0034): the repo declares a one-shot test script, so a served pass stamped it.
  put(".claude/hooks/run-tests.sh");
  putGuards(put, safe.settings);
  put(".github/workflows/ci.yml", "name: ci\n");
  put(".github/pull_request_template.md", "## How this change was made\n");
  put(".github/workflows/cortex-review.yml", "name: cortex-review\njobs:\n  review:\n    steps:\n      - run: node \"$CORTEX/index/cortex-review.mjs\" --since \"$BASE\"\n");
}

test("after the first pass, next names /setup-repo evals — not /setup-repo again", () => {
  const root = repo(servedFirstPass);
  const plan = nextSteps(root);
  const loop = plan.steps.find((s) => s.id === "loop");
  assert.equal(loop.done, true, "everything one pass can write is written");
  assert.match(loop.why, /wait on history/);
  assert.equal(plan.next.id, "evals");
  assert.equal(plan.next.cmd, "/setup-repo evals");
  assert.match(plan.next.why, /task history/, "it says what it is waiting for");
  assert.match(nextLine(root), /^Next → \/setup-repo evals /);
  const bands = plan.steps.find((s) => s.id === "bands");
  assert.equal(bands.cmd, "/setup-repo bands");
  assert.equal(bands.optional, true, "a repo with no production metric is finished without bands");
  rmSync(root, { recursive: true, force: true });
});

test("a repo whose hooks would have no work finishes the first pass without them", () => {
  // No generated path, no lockfile, no formatter: both hook templates would stamp as no-ops, so the
  // hooks row does not apply. The pass is done without it — and a leftover PreToolUse block from an
  // earlier release is not what made it done. The TaskCompleted entry is the task-tests row's own.
  for (const leftover of [false, true]) {
    const root = repo(({ put }) => {
      servedFirstPass({ put });
      if (leftover) {
        const settings = JSON.parse(withSafeToRun("## Verifying your work\n", ["npm test"], TASK_TESTS_SETTINGS).settings);
        settings.hooks.PreToolUse = [];
        putGuards(put, JSON.stringify(settings));
      }
    });
    const plan = nextSteps(root);
    const loop = plan.steps.find((s) => s.id === "loop");
    assert.equal(loop.done, true, `leftover hooks block ${leftover ? "present" : "absent"}: one pass has nothing left to write`);
    assert.equal(plan.next.id, "evals");
    assert.equal(nextLine(root), nextLine(root), "deterministic");
    rmSync(root, { recursive: true, force: true });
  }
});

test("on a repo with code, the agent team is a loop row like the others — open until the playbook lands", () => {
  // The team row is a loop artifact, so the sequence shows it through the loop row and its count,
  // not as a list of its own. It asks for code: the fixtures above index an empty tree (greenfield),
  // where the row waits and holds nothing open.
  const withCode = JSON.stringify({ version: "1", files: [{ path: "src/a.js" }], stats: { files: 1 }, edges: [], areas: [], layers: [] });
  const open = repo(({ put }) => {
    servedFirstPass({ put });
    put(".cortex/index/index.json", withCode);
  });
  const loop = nextSteps(open, JSON.parse(withCode)).steps.find((s) => s.id === "loop");
  assert.equal(loop.done, false, "the team is still to be offered");
  assert.equal(readState(open, JSON.parse(withCode)).loopMissing.includes("team"), true);
  rmSync(open, { recursive: true, force: true });

  const closed = repo(({ put }) => {
    servedFirstPass({ put });
    put(".cortex/index/index.json", withCode);
    put("CLAUDE.md", withSafeToRun("@AGENTS.md\n\n## Verifying your work\n\n| Test | `npm test` |\n\n## Working as a team\n\nAgents: `tester`.\n", ["npm test"]).claude);
  });
  assert.equal(nextSteps(closed, JSON.parse(withCode)).steps.find((s) => s.id === "loop").done, true, "the playbook in CLAUDE.md closes it");
  rmSync(closed, { recursive: true, force: true });
});

test("a team section an earlier release wrote is a required row; one the team edited is shown, never next (#505)", () => {
  const tpl = (rel) => readFileSync(new URL(`../../templates/${rel}`, import.meta.url), "utf8");
  const OLD = SHIPPED_SECTIONS["team/playbook.md"].earlier[0].text;
  const roster = { ROSTER: "`architect`, `tester`" };
  const withSection = (section) => repo(({ put }) => put("CLAUDE.md", `@AGENTS.md\n\n${section}`));
  const row = (root) => nextSteps(root).steps.find((s) => s.id === "sections");

  const outdated = withSection(renderTemplate(OLD, roster));
  const r = row(outdated);
  assert.ok(r, "an outdated section is a row");
  assert.equal(r.optional, false, "required: a /setup-repo pass has a decision to make");
  assert.equal(r.cmd, "/setup-repo");
  assert.match(r.why, /CLAUDE\.md § Working as a team is Cortex 2\.41\.0's text/);
  assert.match(r.why, /cortex-section\.mjs \./);

  const edited = withSection(renderTemplate(tpl("team/playbook.md"), roster).replace("The developer decides", "The lead decides"));
  const e = row(edited);
  assert.equal(e.optional, true, "edited: shown with where to see the diff, but never next — it is theirs");
  assert.match(e.why, /edited here/);
  assert.notEqual(nextSteps(edited).next?.id, "sections");
  sectionKeep(edited, "team");
  assert.equal(row(edited), undefined, "kept: the team answered, and nothing asks again until the playbook changes");

  assert.equal(row(withSection(renderTemplate(tpl("team/playbook.md"), roster))), undefined, "a current section has no row");
  assert.equal(row(repo(({ put }) => put("CLAUDE.md", "@AGENTS.md\n"))), undefined, "nor does a repo without one");
  for (const root of [outdated, edited]) rmSync(root, { recursive: true, force: true });
});

test("with a real eval case written and bands deferred, the sequence ends", () => {
  const root = repo(({ put }) => {
    servedFirstPass({ put });
    put("evals/cases/login-bug/prompt.md");
  });
  const plan = nextSteps(root);
  assert.equal(plan.complete, true, "deferring bands must not hold the sequence open forever");
  assert.equal(plan.next, null);
  assert.ok(plan.steps.some((s) => s.id === "bands" && !s.done), "bands is still visible, with its command");
  rmSync(root, { recursive: true, force: true });
});

test("before the first pass, the second-round rows do not appear — /setup-repo reaches them itself", () => {
  const root = repo(({ put }) => {
    put(".cortex/index/index.json", INDEX);
    put(".cortex/findings/2026-01-01.md");
    put("AGENTS.md");
    put("CONTEXT.md");
    put(".github/workflows/ci.yml", "name: ci\n");
  });
  const plan = nextSteps(root);
  assert.equal(plan.steps.find((s) => s.id === "loop").done, false);
  assert.ok(!plan.steps.some((s) => s.id === "evals" || s.id === "bands"));
  rmSync(root, { recursive: true, force: true });
});

// #462: a re-run upgraded the loop and left two skills telling agents the repo had no tests. The
// skills row stays a file fact — the skill exists — and the drift is a row of its own, present only
// when a line is provably wrong, so every repo without drift reads exactly as it did before.
test("a skill the repo contradicts gets its own row, and a clean one adds nothing", () => {
  const index = {
    version: "1",
    files: [{ path: "src/a.ts" }, { path: "src/a.test.ts", isTest: true }, { path: ".claude/skills/t/SKILL.md" }],
    stats: { tests: 1 },
  };
  const root = repo(({ put }) => {
    put("src/a.ts");
    put("src/a.test.ts");
    put(".claude/skills/t/SKILL.md", "---\nname: t\ndescription: x\n---\n\nThere are no tests here. Start at `src/gone.ts`.\n");
  });
  const row = nextSteps(root, index).steps.find((s) => s.id === "skill-drift");
  assert.ok(row, "the drifted skill surfaces");
  assert.equal(row.done, false);
  assert.equal(row.cmd, "/suggest-skills");
  assert.match(row.why, /^t \(2\) — 2 lines/);
  assert.deepEqual(row.drift[0].findings.map((f) => [f.line, f.kind]), [[6, "path"], [6, "tests"]]);
  assert.equal(nextSteps(root, index).steps.find((s) => s.id === "skills").done, true, "the skill still exists");

  // Without an index nothing is provable, so there is no row — never a guess from prose alone.
  assert.ok(!nextSteps(root).steps.some((s) => s.id === "skill-drift"));
  assert.equal(readState(root).skillDrift, null);

  writeFileSync(join(root, ".claude/skills/t/SKILL.md"), "---\nname: t\ndescription: x\n---\n\nStart at `src/a.ts`.\n");
  assert.ok(!nextSteps(root, index).steps.some((s) => s.id === "skill-drift"), "fixing the lines clears the row");
  assert.deepEqual(readState(root, index).skillDrift, []);
  rmSync(root, { recursive: true, force: true });
});

// --- the stamp record (spec S4) ----------------------------------------------------------------------

const REVIEW_TEMPLATE = readFileSync(new URL("../../templates/loop/REVIEW.md", import.meta.url), "utf8");
const stampsRow = (root) => nextSteps(root).steps.find((s) => s.id === "stamps");

// The release this checkout is. A fixture recorded by it is never "a newer Cortex" by accident; one
// recorded by AHEAD always is, whatever VERSION says on the day the test runs.
const RUNNING = runningCortex();
const AHEAD = `${Number(RUNNING.split(".")[0]) + 1}.0.0`;
const esc = (v) => v.replace(/\./g, "\\.");

/** A REVIEW.md on disk, recorded from `templateText` — the real template, or an older one. */
function stampedReview({ put, root }, templateText, fileText = templateText, version = RUNNING) {
  put("REVIEW.md", fileText);
  writeStamps(root, recordStamp(null, { path: "REVIEW.md", template: "loop/REVIEW.md", version, templateText, fileText }));
}

test("a repo with no record and no loop files reads exactly as it did before the record existed", () => {
  const root = repo(({ put }) => put("src/app.ts"));
  assert.equal(stampsRow(root), undefined);
  assert.deepEqual(readState(root).stamps, null);
  assert.deepEqual(readState(root).stampsAdopt, []);
  assert.equal(readState(root).stampsOlderPlugin, null, "a fact stated as null, not left undefined");
  rmSync(root, { recursive: true, force: true });
});

test("a stamped file behind this release's template is a required row, and it clears once current", () => {
  const root = repo((r) => stampedReview(r, "# an older REVIEW.md template\n"));
  const row = stampsRow(root);
  assert.ok(row, "the out-of-date file surfaces");
  assert.equal(row.done, false);
  assert.ok(!row.optional, "an update is a fix not applied — it holds the sequence open");
  assert.equal(row.cmd, "/setup-repo");
  assert.match(row.why, /1 to update/);
  assert.match(row.why, /cortex-stamps\.mjs \./);

  // Re-stamped from this release's template: current, and the row is gone.
  const root2 = repo((r) => stampedReview(r, REVIEW_TEMPLATE));
  assert.equal(stampsRow(root2), undefined);
  rmSync(root, { recursive: true, force: true });
  rmSync(root2, { recursive: true, force: true });
});

test("a file only the team edited is theirs, and raises no row", () => {
  const root = repo((r) => stampedReview(r, REVIEW_TEMPLATE));
  writeFileSync(join(root, "REVIEW.md"), REVIEW_TEMPLATE + "\nOur own rule.\n");
  assert.equal(readState(root).stamps[0].state, "edited");
  assert.equal(stampsRow(root), undefined);
  rmSync(root, { recursive: true, force: true });
});

test("a conflict is a required row; a missing file alone is an optional one", () => {
  const conflict = repo((r) => stampedReview(r, "# older\n"));
  writeFileSync(join(conflict, "REVIEW.md"), "# older\n\nOur own rule.\n");
  assert.match(stampsRow(conflict).why, /1 to decide file by file/);
  assert.ok(!stampsRow(conflict).optional);

  const missing = repo((r) => stampedReview(r, REVIEW_TEMPLATE));
  rmSync(join(missing, "REVIEW.md"));
  assert.match(stampsRow(missing).why, /1 missing/);
  assert.equal(stampsRow(missing).optional, true, "a file someone deleted on purpose must not block the sequence");
  rmSync(conflict, { recursive: true, force: true });
  rmSync(missing, { recursive: true, force: true });
});

test("loop files from before the record are offered for adoption, never as a blocking step", () => {
  const root = repo(({ put }) => {
    put("REVIEW.md", "# review\n");
    put(".claude/agents/verifier.md", "# verifier\n");
  });
  const row = stampsRow(root);
  assert.ok(row, "an older install's files surface");
  assert.equal(row.optional, true, "declining adoption leaves no trace, so it must not hold the sequence open forever");
  assert.match(row.title, /adopt/i);
  assert.match(row.why, /2 loop files/);
  assert.match(row.why, /REVIEW\.md/);
  rmSync(root, { recursive: true, force: true });
});

test("a record a newer Cortex wrote asks for the plugin update first, with both commands", () => {
  // Stamped from an older template by a newer release: to this plugin the file reads as update, which
  // is exactly the row an older plugin must not offer — it would put its own older template back.
  const root = repo((r) => stampedReview(r, "# an older REVIEW.md template\n", undefined, AHEAD));
  const row = stampsRow(root);
  assert.ok(row);
  assert.ok(!row.optional, "a teammate a release behind must update before anything else here");
  assert.equal(row.blocking, true, "every stamp answer below it is measured against the wrong templates");
  assert.equal(nextSteps(root).next.id, "stamps", "so it is the one command to run now");
  assert.match(row.title, /update the Cortex plugin/i);
  assert.match(row.why, new RegExp(`stamped by Cortex ${esc(AHEAD)} and this is Cortex ${esc(RUNNING)}`));
  assert.match(row.why, /`claude plugin marketplace update cortex`, then `claude plugin update cortex@cortex`, then `\/reload-plugins` or a new session/);
  assert.doesNotMatch(row.why, /to update/, "no count of files to update — that count is the older plugin's misreading");
  assert.equal(row.cmd, "claude plugin marketplace update cortex && claude plugin update cortex@cortex");
  // An ignored record is still said, as its own sentence after the update.
  const ignored = nextSteps(root, null, { stampsIgnored: { source: ".gitignore", line: 3 } }).steps.find((s) => s.id === "stamps");
  assert.match(ignored.why, /a new session\. Also, \.cortex\/stamps\.json is ignored by \.gitignore:3, so the team does not share it\.$/);
  rmSync(root, { recursive: true, force: true });
});

test("the same release, or a record no known release wrote, raises no plugin warning", () => {
  const same = repo((r) => stampedReview(r, REVIEW_TEMPLATE));
  assert.equal(stampsRow(same), undefined, "equal versions: current, and nothing to say");
  const adopted = repo(({ put, root }) => {
    put("REVIEW.md", "# ours\n");
    writeStamps(root, adoptStamp(null, { path: "REVIEW.md", template: "loop/REVIEW.md" }));
  });
  const row = stampsRow(adopted);
  assert.doesNotMatch(row.why, /older plugin/, "cortex: null is no release at all");
  assert.ok(!row.blocking);
  rmSync(same, { recursive: true, force: true });
  rmSync(adopted, { recursive: true, force: true });
});

test("a damaged record is a required row naming the file, never a silent pass", () => {
  const root = repo(({ put }) => put(".cortex/stamps.json", "{ not json"));
  const row = stampsRow(root);
  assert.ok(row);
  assert.ok(!row.optional);
  assert.match(row.why, /stamps\.json/);
  rmSync(root, { recursive: true, force: true });
});

test("a record the repo's own .gitignore hides is read as ignored, from git and not from a guess", () => {
  const root = repo((r) => {
    r.put("src/app.ts");
    r.put(".gitignore", ".cortex/\n");
    stampedReview(r, "# Review\n");
  });
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  const ignored = readState(root).stampsIgnored;
  assert.equal(ignored.source, ".gitignore");
  assert.equal(ignored.line, 1);
  rmSync(root, { recursive: true, force: true });
});

// --- one read per command ------------------------------------------------------------------------

test("nextLineOf gives the line from a sequence already read, and reads nothing itself", () => {
  const root = repo(({ put }) => put("src/app.ts"));
  const seq = nextSteps(root);
  assert.equal(nextLineOf(seq), nextLine(root));
  assert.equal(nextLineOf(seq), "Next → " + seq.next.cmd + "   (" + seq.next.title.toLowerCase() + ")");
  assert.match(nextLineOf({ next: null }), /^Next → sequence complete\./);
  assert.equal(nextLineOf({ next: { cmd: "/x", title: "Do The Thing" } }), "Next → /x   (do the thing)");
  rmSync(root, { recursive: true, force: true });
});

test("contextLayer is the same six facts readState holds, without the rest of the state", () => {
  const root = repo(({ put }) => {
    put("AGENTS.md", "# brief");
    put(".cursorrules", "rules");
    put("docs/adr/0001-first.md", "# 1");
  });
  const layer = contextLayer(root);
  assert.deepEqual(Object.keys(layer).sort(), ["adrDir", "adrWhy", "adrs", "glossary", "priorDocs", "rootBrief"]);
  assert.equal(layer.rootBrief, true);
  assert.equal(layer.glossary, false);
  assert.deepEqual(layer.adrs, ["0001-first.md"]);
  assert.equal(layer.adrDir, "docs/adr");
  assert.ok(layer.priorDocs.includes(".cursorrules"));
  const state = readState(root);
  for (const k of Object.keys(layer)) assert.deepEqual(state[k], layer[k], `readState and contextLayer disagree on ${k}`);
  rmSync(root, { recursive: true, force: true });
});

test("the state's keys keep their order, because the state is printed as JSON", () => {
  const root = repo(({ put }) => put("src/app.ts"));
  const keys = Object.keys(readState(root));
  const at = (k) => keys.indexOf(k);
  assert.deepEqual(keys.slice(0, 6), ["root", "legacyEngine", "indexed", "findings", "view", "enriched"]);
  assert.ok(at("rootBrief") < at("glossary") && at("glossary") < at("adrs") && at("adrWhy") < at("briefs"));
  assert.ok(at("memoryLatest") < at("priorDocs") && at("priorDocs") < at("standaloneDocs"));
  rmSync(root, { recursive: true, force: true });
});

test("a command that holds its plan prints the last line from it, and findings reads only the context layer", () => {
  const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  for (const cli of ["../cortex-next.mjs", "../cortex-view.mjs"]) {
    assert.doesNotMatch(src(cli), /\bnextLine\(/, `${cli} reads the repo again for its last line`);
    assert.match(src(cli), /\bnextLineOf\(/);
  }
  assert.doesNotMatch(src("../lib/findings.mjs"), /\breadState\(/, "findings.mjs reads the whole state for the context layer");
  // cortex-loop reads again only when the plan holds answers that are not on disk.
  const loop = src("../cortex-loop.mjs");
  assert.equal((loop.match(/\bloopLine\(/g) ?? []).length, 1, "cortex-loop has one reading call, behind lastLine");
  assert.match(loop, /asOnDisk \? loopLineOf\(plan\) : loopLine\(root, index\)/);
});

// ---------------------------------------------------------------------------
// what waits on a person, beside the sequence (#714, #722, #738)
// ---------------------------------------------------------------------------

test("an exception past its review date is listed, oldest first, and one still in date is not", () => {
  const e = (item, owner, review) => ({ item, reason: "own version", owner, review });
  const root = repo(({ put }) => put(".cortex/exceptions.json", JSON.stringify({ format: 1, exceptions: [
    e("REVIEW.md", "team-a", "2026-03-01"), e(".claude/rules", "team-b", "2026-01-01"), e("docs/x.md", "team-c", "2026-06-01"),
  ] })));
  const open = openMatters(root, { today: "2026-06-01" });
  assert.deepEqual(open.exceptions.map((x) => [x.item, x.review]), [[".claude/rules", "2026-01-01"], ["REVIEW.md", "2026-03-01"]]);
  assert.equal(openMatterLines(open)[0].lines[0], "2026-01-01  .claude/rules — own version (team-b)");
  rmSync(root, { recursive: true, force: true });
});

test("a recorded failure is listed, and a store that does not read is said, never read as empty", () => {
  const entry = { id: "2026-02-02-parser", date: "2026-02-02", status: "open", task: "the parser test", model: "m1", diagnosis: "model-limit", runs: [] };
  const root = repo(({ put }) => {
    put(".cortex/exceptions.json", "{ not json");
    put(".cortex/impossible/2026-02-02-parser.json", JSON.stringify(entry));
  });
  const groups = openMatterLines(openMatters(root, { today: "2026-06-01" }));
  assert.deepEqual(groups[0].lines, ["2026-02-02  2026-02-02-parser  the parser test (model-limit, m1)"]);
  assert.match(groups[1].lines[0], /^\.cortex\/exceptions\.json could not be read/);
  rmSync(root, { recursive: true, force: true });
  const bad = repo(({ put }) => put(".cortex/impossible/2026-02-02-x.json", "{}"));
  assert.match(openMatters(bad, { today: "2026-06-01" }).problems.join(), /2026-02-02-x\.json is not a recorded failure/);
  rmSync(bad, { recursive: true, force: true });
});

test("a repo with none of them prints no extra block", () => {
  const root = repo(() => {});
  assert.deepEqual(openMatterLines(openMatters(root, { today: "2026-06-01" })), []);
  rmSync(root, { recursive: true, force: true });
});
