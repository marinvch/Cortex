// The answered arm of the outcome harness: /setup-repo with its five questions answered by the shop's
// owner. Held here: the answers are the only difference from the cortex-arm, they carry nothing of what
// a session is asked or judged by, and a run is refused until both layers were captured alike. No model.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANSWERS } from "../harness/fixture/answers.mjs";
import { WRITTEN, filesSha256, generatedFile, readGenerated } from "../harness/fixture/generated.mjs";
import { ANSWERED_ARMS, ARMS, ALL_ARMS, CODENAME, treeHash } from "../harness/fixture.mjs";
import { LAYER } from "../harness/fixture/layer.mjs";
import { TASKS } from "../harness/tasks.mjs";
import { PROMPTS, captureArgs } from "../harness/capture.mjs";
import { stubSession } from "../harness/stub.mjs";
import { ANSWERED_COMPARISONS, READINGS, answeredPairProblem, main, readings } from "../harness/run.mjs";

const HARNESS = fileURLToPath(new URL("../harness/", import.meta.url));
const ASK = readFileSync(new URL("../../skills/setup-repo/ASK.md", import.meta.url), "utf8");
const words = (text) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const runs = (text, n) => { const w = words(text); return new Set(w.slice(0, Math.max(0, w.length - n + 1)).map((_, i) => w.slice(i, i + n).join(" "))); };
const filesUnder = (dir) => readdirSync(join(HARNESS, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath ?? e.path, e.name));

test("the owner answers the five questions the ritual asks, in its order", () => {
  const asked = [...ASK.matchAll(/^\d\. \*\*(.+?)[.?]\*\*/gm)].map((m) => m[1].replace(/[?.]$/, ""));
  assert.deepEqual(ANSWERS.map((a) => a.question), asked);
});

test("no answer shares a run of words with a task, an acceptance check, a reference patch or the hand-written layer", () => {
  const said = ANSWERS.map((a) => a.answer).join("\n");
  const sources = {
    tasks: TASKS.map((t) => t.prompt).join("\n"),
    layer: Object.values(LAYER).join("\n"),
    ...Object.fromEntries([...filesUnder("accept"), ...filesUnder("fixture/solutions")].map((f) => [f, readFileSync(f, "utf8")])),
  };
  assert.ok(Object.keys(sources).length > 12, "the checks and patches were found");
  const mine = runs(said, 5);
  for (const [name, text] of Object.entries(sources)) {
    assert.deepEqual([...runs(text, 5)].filter((r) => mine.has(r)), [], `an answer repeats ${name}`);
  }
  // Names a task gives to what it asks for, and what the patches call their parts.
  assert.doesNotMatch(said, /\/reports|\/orders|\/catalog|averageUnitPrice|unit price|\bnotes?\b|cancel|search|404|409|204/i);
  assert.ok(!said.includes(CODENAME));
});

test("the answers are the only difference between the answered capture and the cortex capture", () => {
  assert.ok(PROMPTS.answered.startsWith(PROMPTS.cortex));
  const added = PROMPTS.answered.slice(PROMPTS.cortex.length);
  for (const a of ANSWERS) assert.ok(added.includes(a.answer), a.question);
  assert.deepEqual(captureArgs("answered", { repo: "/srv/cortex" }), captureArgs("cortex", { repo: "/srv/cortex" }));
});

test("two captures that differ in more than the answers are not compared", () => {
  const cortex = { cortexCommit: "a", model: "m", effort: "e", cliVersion: "1", baseTree: "t" };
  assert.equal(answeredPairProblem(cortex, { ...cortex, prompt: "other" }), null);
  assert.match(answeredPairProblem(cortex, { ...cortex, cortexCommit: "b", cliVersion: "2" }), /different cortexCommit, cliVersion/);
});

test("a run without the layer stops before any session, and the two measurements are not mixed", async () => {
  const call = async (argv) => { const err = [], session = stubSession(); const code = await main(argv, { session, log() {}, error: (m) => err.push(m) }); return { code, err: err.join("\n"), calls: session.calls.length }; };
  if (!existsSync(generatedFile("answered"))) {
    const r = await call(["--answered"]);
    assert.deepEqual([r.code, r.calls], [2, 0]);
    assert.match(r.err, /the answered-arm has no layer yet: capture one with `node evals\/harness\/capture\.mjs answered`/);
  }
  assert.equal((await call(["--generated", "--answered"])).code, 2);
  assert.match((await call(["--answered", "--resume", "x"])).err, /leave --answered out/);
});

test("once captured, the answered layer is as its generator left it", { skip: !existsSync(generatedFile("answered")) && "not captured yet: it is a paid session" }, () => {
  const g = readGenerated("answered");
  assert.equal(g.sha256, filesSha256(g.files));
  assert.equal(g.prompt, PROMPTS.answered);
  assert.equal(g.baseTree, treeHash("without"));
  assert.doesNotMatch(Object.values(g.files).join("\n"), /with-arm|without-arm|outcome harness|[A-Za-z]:[\\/]Users|\/home\/|\/Users\//);
});

test("an answered run is read on its two pairs, and the four-arm reading is untouched", () => {
  const passes = { answered: [3, 3, 2, 3], cortex: [3, 3, 1, 1], without: [3, 3, 0, 1], with: [3, 3, 3, 3], init: [3, 3, 0, 0] };
  const counted = (arms) => {
    const per = (f) => Object.fromEntries(arms.map((a) => [a, f(a)]));
    return {
      complete: true, failedCalls: 0, failedCallsIn: per(() => 0), control: per(() => 3),
      rule: per((a) => ({ pass: passes[a].reduce((x, y) => x + y, 0), scored: 12 })),
      perTask: TASKS.slice(0, 4).map((t, i) => ({ task: t.id, ...per((a) => passes[a][i]) })),
    };
  };
  const got = readings(counted(ANSWERED_ARMS), ANSWERED_ARMS);
  assert.deepEqual(got.map((r) => r.pair), ANSWERED_COMPARISONS);
  assert.deepEqual(got.map((r) => r.reading), [READINGS.inconclusive, READINGS.supported]);
  assert.equal(readings(counted(ALL_ARMS), ALL_ARMS).length, 4);
  assert.equal(readings(counted(ARMS), ARMS).length, 1);
  assert.ok(WRITTEN.includes("answered"));
});
