// Labels on instructions that cover a model failure (#723), and the comparison with and without one. No model.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERDICTS, labelProblems, latest, main, verdictOf, withoutText } from "../crutch.mjs";

const FILE = new URL("../crutches.json", import.meta.url);
const labels = () => JSON.parse(readFileSync(FILE, "utf8"));
const run = async (argv, deps = {}) => { const out = [], err = []; const code = await main(argv, { log: (m) => out.push(m), error: (m) => err.push(m), ...deps }); return { code, out: out.join("\n"), err: err.join("\n") }; };

test("every labelled instruction names its failure and how to observe it, and is still in its file", () => {
  assert.ok(labels().length >= 1);
  assert.deepEqual(labelProblems(labels()), []);
});

test("a label with no failure, no observation, or whose text was reworded is reported", () => {
  const [good] = labels();
  for (const [change, says] of [
    [{ failure: undefined }, /`failure` does not say the model failure it covers/],
    [{ failure: "" }, /`failure`/],
    [{ observe: "" }, /`observe` does not say how to see/],
    [{ observe: "unknown" }, /`observe`/],
    [{ documented: "" }, /`documented`/],
    [{ text: "This sentence is nowhere in the file." }, /0 times, not once/],
    [{ eval: "no-such-skill" }, /no skill in skills\.mjs/],
    [{ file: "README.md" }, /not the text the review-change eval measures/],
  ]) {
    const got = labelProblems([{ ...good, ...change }]);
    assert.equal(got.length, 1, JSON.stringify(change));
    assert.match(got[0], says);
  }
  assert.match(labelProblems([good, good])[0], /an id of its own/);
});

test("a dry run on one label prints the with and without comparison from the recorded result", async () => {
  const r = await run(["adr-line-is-history"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /covers: .*ADR line/);
  assert.match(r.out, /with +hard 0\.929 +soft 0\.992/);
  assert.match(r.out, /without +hard 0\.643 +soft 0\.927/);
  assert.match(r.out, /still needed: without it, hard fell 0\.286/);
  // A new model has no result yet, and the old model's is not passed off as its own.
  const other = await run(["adr-line-is-history", "--model", "claude-next"]);
  assert.match(other.out, /recorded: nothing for claude-next/);
  assert.match(other.out, /unknown: no recorded result/);
  assert.doesNotMatch(other.out, /0\.929/);
});

test("the verdict is still needed, no longer needed or unknown, and never guessed", () => {
  const of = (w, wo) => verdictOf({ n: 14, with: { hard: w[0], soft: w[1] }, without: { hard: wo[0], soft: wo[1] } }).verdict;
  assert.equal(of([1, 1], [0.714, 0.97]), VERDICTS.needed);
  assert.equal(of([1, 1], [0.929, 0.88]), VERDICTS.needed, "soft alone can say so");
  assert.equal(of([1, 1], [0.929, 0.99]), VERDICTS.unneeded, "one task is noise");
  assert.equal(of([0.929, 0.99], [1, 1]), VERDICTS.unneeded);
  assert.equal(of([1, 1], [0.857, 0.95]), VERDICTS.unknown);
  assert.equal(of([0.5, 0.8], [0.5, 0.8]), VERDICTS.unknown, "a skill that fails either way shows nothing");
  assert.equal(verdictOf(null).verdict, VERDICTS.unknown);
});

test("removing the text removes it across its line wraps and nothing else", () => {
  assert.equal(withoutText("Keep. Drop this\n  sentence. Keep too.", "Drop this sentence."), "Keep.  Keep too.");
  assert.throws(() => withoutText("Twice. Twice.", "Twice."), /2 times/);
});

test("a run measures both texts, records only when asked, and refuses CI, a missing model and a failed call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cortex-crutch-"));
  const file = join(dir, "crutches.json");
  const { CI } = process.env;
  try {
    writeFileSync(file, readFileSync(FILE));
    const label = labels()[0];
    const seen = new Set();
    const call = async ({ system }) => { seen.add(system); return "STALE: none"; };
    const deps = { file, call, now: () => new Date("2027-01-02T00:00:00Z") };
    assert.equal((await run([label.id, "--model", "m", "--run"], deps)).code, 0);
    assert.equal(readFileSync(file, "utf8"), readFileSync(FILE, "utf8"), "not recorded unless asked");
    assert.deepEqual([...seen].map((s) => /present-tense ADR/.test(s)), [false, true]);
    assert.equal((await run([label.id, "--model", "m", "--run", "--record"], deps)).code, 0);
    const got = latest(JSON.parse(readFileSync(file, "utf8"))[0], "m");
    assert.deepEqual([got.date, got.n, got.with], ["2027-01-02", 14, got.without]);

    const failing = await run([label.id, "--model", "m", "--run", "--record"], { ...deps, call: async () => { throw new Error("rate limit"); } });
    assert.equal(failing.code, 1);
    assert.match(failing.err, /not a measurement/);
    assert.equal((await run([label.id, "--run"], deps)).code, 2, "no default model");
    assert.equal((await run([label.id, "--record"], deps)).code, 2, "a result is never typed");
    process.env.CI = "true";
    assert.match((await run([label.id, "--model", "m", "--run"], { file })).err, /never happens in CI/);
  } finally {
    if (CI === undefined) delete process.env.CI; else process.env.CI = CI;
    rmSync(dir, { recursive: true, force: true });
  }
});
