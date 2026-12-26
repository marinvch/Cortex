// The routing check, without a model: the cases it generates, the command it starts, and how it reads
// the result. `result()` answers a document in the shape Claude Code 2.1.358 wrote for a real run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EVAL_DIR, MAX_TURNS, NotMeasured, RUNS, casesFor, evalArgs, main, readResult } from "../router.mjs";
import { readRituals } from "../triggers.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const TURN_CAP = "exit 1: Reached maximum number of turns (2)";

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "cortex-router-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (rel, text) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), text); };
  for (const [name, extra] of [["ship", ""], ["review", ""], ["typed-only", "disable-model-invocation: true\n"]]) {
    put(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Do the ${name} job.\n${extra}---\n\n# ${name}\n`);
  }
  put("evals/triggers/ship.json", JSON.stringify({ reach: ["land this branch", "качи го"], elsewhere: [{ prompt: "is this diff right", owner: "review" }] }));
  put("evals/triggers/review.json", JSON.stringify({ reach: ["look at my change"], elsewhere: [] }));
  return root;
}

/** A result for `cases`; `verdict(case, grader, run)` decides each grader and `error(case, run)` each run. */
function result(cases, { verdict = () => true, error = () => TURN_CAP, ...top } = {}) {
  return {
    schemaVersion: 1, claudeVersion: "2.1.358", durationSeconds: 5, costUsd: 0.5, partial: false,
    cases: cases.map((c) => ({
      name: c.name, runsPerCase: 3,
      arms: { with: Array.from({ length: RUNS }, (_, run) => ({
        score: 1, turns: 3, error: error(c, run), skippedPaidGraders: false, aFieldFromALaterVersion: {},
        graders: Object.keys(c.files).filter((f) => f.includes("/graders/")).map((f) => /([\w-]+)\.md$/.exec(f)[1])
          .map((name) => ({ name, passed: verdict(c, name, run), weight: 1, scored: true })),
      })) },
    })),
    ...top,
  };
}

/** Collects output, and answers the call with a document built from the cases on disk. */
function harness(root, document) {
  const out = [], err = [], calls = [];
  const cases = ["ship", "review"].flatMap((r) => casesFor(r, JSON.parse(readFileSync(join(root, `evals/triggers/${r}.json`), "utf8"))).map((c) => ({ ritual: r, ...c })));
  const call = async (given) => {
    calls.push(given);
    const mine = cases.filter((c) => existsSync(join(root, EVAL_DIR, c.name)));
    const doc = document(mine);
    if (doc) writeFileSync(join(root, EVAL_DIR, "result.json"), JSON.stringify(doc));
    return { code: 1, stdout: "", stderr: "said on stderr" };
  };
  return { out, err, calls, deps: { root, call, log: (m) => out.push(m), error: (m) => err.push(m), now: () => new Date("2026-12-26T10:00:00Z") } };
}

// main() refuses in CI, and these tests run there. The stub is not a model run, so they clear it.
async function outsideCi(fn) {
  const { CI } = process.env;
  delete process.env.CI;
  try { return await fn(); } finally { if (CI !== undefined) process.env.CI = CI; }
}

test("a reach prompt becomes one case with a firing grader, exactly", () => {
  const [c] = casesFor("ship", { reach: ["качи го"], elsewhere: [] });
  assert.deepEqual(c, {
    name: "ship--reach-1", kind: "reach", prompt: "качи го",
    files: {
      "ship--reach-1/prompt.md": "---\nmax_turns: 2\nallowed_tools: [Read, Glob, Grep, Skill]\n---\n\nкачи го\n",
      "ship--reach-1/graders/fired.md": "---\ntype: tool_used\ntool: Skill\ninput_match: '\"skill\"\\s*:\\s*\"(?:[\\w-]+:)?ship\"'\n---\n",
    },
  });
});

test("an elsewhere prompt asks that its owner was invoked and the ritual was not", () => {
  const [c] = casesFor("ship", { elsewhere: [{ prompt: "is this diff right", owner: "review" }] });
  assert.equal(c.owner, "review");
  assert.match(c.files["ship--elsewhere-1/graders/owner-fired.md"], /\?review"'\n---\n$/);
  assert.match(c.files["ship--elsewhere-1/graders/not-fired.md"], /\?ship"'\nmin: 0\nmax: 0\n---\n$/);
});

test("the grader matches the ritual by either name, and no ritual whose name holds it", () => {
  const pattern = (ritual) => new RegExp(/input_match: '(.*)'/.exec(casesFor(ritual, { reach: ["x"] })[0].files[`${ritual}--reach-1/graders/fired.md`])[1]);
  assert.match('{"skill":"ship"}', pattern("ship"));
  assert.match('{"skill": "cortex:ship", "args": ""}', pattern("ship"));
  assert.doesNotMatch('{"skill":"cortex:ship-it"}', pattern("ship"));
  assert.doesNotMatch('{"skill":"cortex:reship"}', pattern("ship"));
  assert.doesNotMatch('{"skill":"axb"}', pattern("a.b"), "a regex character in a name is a character");
});

test("every ritual a model may invoke yields one case per prompt, each with a grader", () => {
  const names = new Set();
  let prompts = 0;
  for (const { name } of readRituals(REPO)) {
    const set = JSON.parse(readFileSync(join(REPO, "evals", "triggers", `${name}.json`), "utf8"));
    prompts += set.reach.length + set.elsewhere.length;
    for (const c of casesFor(name, set)) {
      names.add(c.name);
      assert.match(c.name, /^[\w-]+$/);
      assert.ok(Object.keys(c.files).some((f) => f.includes("/graders/")), c.name);
      assert.ok(c.files[`${c.name}/prompt.md`].endsWith(`\n\n${c.prompt}\n`), c.name);
    }
  }
  assert.ok(prompts > 50);
  assert.equal(names.size, prompts);
});

test("the command is one arm on the named model, published nowhere, and granted no tool", () => {
  assert.deepEqual(evalArgs({ model: "m", json: "evals/router/result.json" }), [
    "plugin", "eval", ".", "--eval-dir", "evals/router", "--ablation", "none", "--runs", "3", "-j", "3",
    "--model", "m", "--no-publish", "--trust-plugin", "--json", "evals/router/result.json",
  ]);
  assert.equal(MAX_TURNS, 2);
  // An absolute path, or one holding `..`, is refused by `--eval-dir`.
  assert.match(EVAL_DIR, /^[\w-]+(\/[\w-]+)*$/);
});

test("a run cut at the turn limit is counted; fired and not fired are told apart", () => {
  const cases = casesFor("ship", { reach: ["a", "b"], elsewhere: [{ prompt: "c", owner: "review" }] }).map((c) => ({ ritual: "ship", ...c }));
  const { rows, claudeVersion } = readResult(result(cases, {
    verdict: (c, grader, run) => (c.name === "ship--reach-2" ? run === 0 : grader === "not-fired" ? run !== 2 : true),
    error: (c, run) => (run === 1 ? null : TURN_CAP),
  }), cases);
  assert.deepEqual(rows, [
    { ritual: "ship", kind: "reach", prompt: "a", runs: 3, fired: 3 },
    { ritual: "ship", kind: "reach", prompt: "b", runs: 3, fired: 1 },
    { ritual: "ship", kind: "elsewhere", prompt: "c", runs: 3, owner: "review", ownerFired: 3, fired: 1 },
  ]);
  assert.equal(claudeVersion, "2.1.358");
});

test("what is not a measurement is refused, with the run named", () => {
  const cases = casesFor("ship", { reach: ["a"] }).map((c) => ({ ritual: "ship", ...c }));
  const refused = (doc, says) => assert.throws(() => readResult(doc, cases), (e) => e instanceof NotMeasured && says.test(e.message));
  refused(result(cases, { partial: true, partialReason: "cost_ceiling" }), /cost_ceiling/);
  // An API error scores 0 without grading, so it would read as a ritual that stopped firing.
  refused(result(cases, { verdict: () => false, error: (c, run) => (run === 1 ? "API Error: 429 rate limited" : null) }), /ship--reach-1, run 2: API Error: 429/);
  refused(result(cases, { error: () => "timed out after 300s" }), /run 1: timed out/);
  refused({ ...result(cases), schemaVersion: 2 }, /schemaVersion 2/);
  refused({ ...result(cases), cases: [] }, /0 run\(s\)/);
  refused(result(cases, { verdict: () => undefined }), /no verdict from fired/);
});

test("a run writes only its own rituals' cases, prints the counts, and records nothing unasked", async (t) => {
  const root = repo(t);
  mkdirSync(join(root, EVAL_DIR, "left-over"), { recursive: true });
  const h = harness(root, (cases) => result(cases));
  assert.equal(await outsideCi(() => main(["ship", "--model", "m"], h.deps)), 0, h.err.join("\n"));
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].args, evalArgs({ model: "m", json: `${EVAL_DIR}/result.json` }));
  assert.equal(h.calls[0].cwd, root);
  assert.ok(existsSync(join(root, EVAL_DIR, "ship--reach-2", "prompt.md")));
  assert.ok(!existsSync(join(root, EVAL_DIR, "left-over")), "an old case would be run and paid for");
  assert.ok(!existsSync(join(root, EVAL_DIR, "review--reach-1")));
  assert.match(h.out.join("\n"), /9 sessions of at most 2 turns on m/);
  assert.match(h.out.join("\n"), /3\/3 {2}reached it +land this branch/);
  assert.ok(!existsSync(join(root, "evals/baselines/router.json")));
});

test("--record keeps the model, the version, the date and what was measured, one entry per ritual", async (t) => {
  const root = repo(t);
  const h = harness(root, (cases) => result(cases, { verdict: (c, g) => g !== "fired" || c.name === "ship--reach-1" }));
  assert.equal(await outsideCi(() => main(["ship", "--model", "m", "--record"], h.deps)), 0, h.err.join("\n"));
  assert.equal(await outsideCi(() => main(["review", "--model", "m2", "--record"], h.deps)), 0, h.err.join("\n"));
  const all = JSON.parse(readFileSync(join(root, "evals/baselines/router.json"), "utf8"));
  assert.deepEqual(Object.keys(all), ["review", "ship"]);
  assert.equal(all.review.model, "m2");
  const { prompts, descriptionSha256, ...rest } = all.ship;
  assert.deepEqual(rest, { model: "m", claudeVersion: "2.1.358", recordedAt: "2026-12-26T10:00:00.000Z" });
  assert.match(descriptionSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(prompts.map((p) => [p.prompt, p.fired, p.runs]), [["land this branch", 3, 3], ["качи го", 0, 3], ["is this diff right", 0, 3]]);
  // A number earned by a description that has since changed says so.
  writeFileSync(join(root, "skills/ship/SKILL.md"), "---\nname: ship\ndescription: Another job.\n---\n");
  h.out.length = 0;
  assert.equal(await main(["--show"], h.deps), 0);
  assert.match(h.out.join("\n"), /\/ship .*its description has changed since/);
  assert.doesNotMatch(h.out.join("\n"), /\/review .*changed since/);
});

test("a suite that was not measured is never recorded, and no result at all says why", async (t) => {
  const root = repo(t);
  for (const document of [(c) => result(c, { partial: true, partialReason: "auth_failed" }), () => null]) {
    const h = harness(root, document);
    assert.equal(await outsideCi(() => main(["ship", "--model", "m", "--record"], h.deps)), 1);
    assert.match(h.err.join("\n"), /not a measurement: .*(auth_failed|said on stderr)/s);
    assert.ok(!existsSync(join(root, "evals/baselines/router.json")));
  }
});

test("no session starts in CI, without a model, or for a name that is no model-invocable ritual", async (t) => {
  const root = repo(t);
  const h = harness(root, () => null);
  const { CI } = process.env;
  process.env.CI = "true";
  try {
    assert.equal(await main(["ship", "--model", "m"], h.deps), 2);
  } finally { if (CI === undefined) delete process.env.CI; else process.env.CI = CI; }
  assert.match(h.err.join("\n"), /never happens in CI/);
  assert.equal(await main(["ship"], h.deps), 2);
  assert.match(h.err.at(-1), /name the model/);
  for (const argv of [["typed-only", "--model", "m"], ["nothing", "--model", "m"], ["--model", "m"], ["ship", "--model"], ["ship", "--plugin", "x", "--model", "m"]]) {
    assert.equal(await main(argv, h.deps), 2, argv.join(" "));
  }
  assert.equal(h.calls.length, 0);
  assert.ok(!existsSync(join(root, EVAL_DIR)), "and nothing was written");
});

test("the generated cases are ignored by git, and importing the module writes none", () => {
  const ignored = spawnSync("git", ["check-ignore", "-q", "evals/router/x--reach-1/prompt.md"], { cwd: REPO });
  assert.equal(ignored.status, 0);
  assert.equal(spawnSync("git", ["check-ignore", "-q", "evals/router.mjs"], { cwd: REPO }).status, 1, "the module itself is not");
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { existsSync } from "node:fs";
    const before = existsSync("evals/router");
    await import("./evals/router.mjs");
    process.exit(existsSync("evals/router") === before ? 0 : 1);`], { cwd: REPO });
  assert.equal(probe.status, 0);
});
