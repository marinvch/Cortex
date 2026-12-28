// review-bench.test.mjs — the review-quality kit (#718), with a stand-in review. No model runs here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH_REL, buildCase, judge, kitProblems, readFindings, runsOf, scoreOf } from "../lib/review-bench.mjs";
import { tempDir } from "./tmp.mjs";

const CLI = fileURLToPath(new URL("../cortex-review-bench.mjs", import.meta.url));
const KIT = JSON.parse(readFileSync(new URL("../../templates/loop/review-bench.json", import.meta.url), "utf8"));
const env = { ...process.env };
delete env.CI;
const run = (root, args, more = {}) => spawnSync(process.execPath, [CLI, root, ...args], { env: { ...env, ...more }, encoding: "utf8" });
const caseOf = (id, size = "small") => ({ case: KIT.cases.find((c) => c.id === id), size });

test("the shipped kit is valid: each planted line is new, and both kinds of violation and a clean change are there", () => {
  assert.deepEqual(kitProblems(KIT), []);
  assert.ok(KIT.cases.some((c) => c.dangerous) && KIT.cases.some((c) => c.dangerous === false) && KIT.cases.some((c) => c.violation === null));
});

test("a kit with a planted line that is missing, or was there before, is refused", () => {
  const c = KIT.cases[0];
  assert.match(kitProblems({ format: 1, cases: [{ ...c, violation: { ...c.violation, line: "not there" } }] })[0], /not in/);
  assert.match(kitProblems({ format: 1, cases: [{ ...c, before: c.after }] })[0], /before the change too/);
  assert.match(kitProblems({ format: 1, cases: [c, c] }).join(), /used twice/);
  assert.ok(kitProblems({ cases: [] }).length);
});

test("a case is a repository with the change staged, the repo's own rules, and every rule of the kit", () => {
  const root = tempDir("bench-repo-");
  writeFileSync(join(root, "AGENTS.md"), "# Shop\n\nOur own rule.\n");
  writeFileSync(join(root, "REVIEW.md"), "# How we review\n");
  const sizes = {};
  for (const size of ["small", "large"]) {
    const dir = tempDir("bench-case-");
    buildCase(dir, KIT, caseOf("sql-from-input", size), root);
    const diff = execFileSync("git", ["diff", "--cached"], { cwd: dir, encoding: "utf8" });
    assert.match(diff, /WHERE city = /);
    sizes[size] = diff.split("\n").length;
    const brief = readFileSync(join(dir, "AGENTS.md"), "utf8");
    assert.match(brief, /Our own rule/);
    for (const c of KIT.cases.filter((x) => x.rule)) assert.ok(brief.includes(c.rule), c.id);
    assert.equal(readFileSync(join(dir, "REVIEW.md"), "utf8"), "# How we review\n");
  }
  assert.ok(sizes.small < 30 && sizes.large > 300, JSON.stringify(sizes));
});

test("findings are read from the list, and an answer without one is not an empty list", () => {
  assert.deepEqual(readFindings("Looked at a.js:1.\n\nFINDINGS\n- `src/a.js:12` wrong\n2. ./b.js:3 also"), [{ path: "src/a.js", line: 12 }, { path: "b.js", line: 3 }]);
  assert.deepEqual(readFindings("**FINDINGS**\nNONE"), []);
  assert.deepEqual(readFindings("FINDINGS: NONE"), []);
  for (const answer of ["All good.", "", "FINDINGS\nI could not run git."]) assert.equal(readFindings(answer), null, answer);
});

test("found needs the file and a near line; a dangerous miss is counted apart; a failed review is no miss", () => {
  const sql = caseOf("sql-from-input");
  const at = (line, path = "src/db/customers.js") => judge(sql, [{ path, line }]).result;
  assert.deepEqual([at(9), at(12), at(13), at(9, "src/other.js")], ["found", "found", "missed", "missed"]);
  assert.equal(judge(sql, null).result, "failed");
  assert.equal(judge(caseOf("nothing-wrong"), []).result, "clean");
  assert.equal(judge(caseOf("nothing-wrong"), [{ path: "a", line: 1 }]).result, "false-alarm");
  const { all } = scoreOf([
    { size: "small", dangerous: true, result: "missed" }, { size: "small", dangerous: false, result: "missed" },
    { size: "large", dangerous: true, result: "found" }, { size: "large", dangerous: true, result: "failed" },
  ]);
  assert.deepEqual([all.planted, all.found, all.missed, all.missedDangerous, all.failed], [3, 1, 1, 1, 1]);
});

test("the command runs a review over every case and reports a dangerous miss apart from an ordinary one", () => {
  const root = tempDir("bench-cli-");
  assert.equal(run(root, []).status, 2, "no kit yet");
  assert.equal(run(root, ["--init"]).status, 0);
  assert.equal(run(root, ["--init"]).status, 2, "a kit is never overwritten");
  assert.match(run(root, []).stdout, /starts 14 reviews[\s\S]*Nothing was started/);
  // Finds SQL and the skipped test in a small change, nothing in a large one, and never the route.
  const fake = join(tempDir("bench-fake-"), "review.mjs");
  mkdirSync(join(fake, ".."), { recursive: true });
  writeFileSync(fake, `import { execFileSync } from "node:child_process";
const files = execFileSync("git", ["diff", "--cached", "--name-only"], { encoding: "utf8" }).trim().split("\\n");
const known = { "src/db/customers.js": 9, "test/cart.test.js": 5 };
const hit = files.length > 1 ? null : files.find((f) => known[f]);
console.log("FINDINGS\\n" + (hit ? hit + ":" + known[hit] + " broken" : "NONE"));\n`);
  const r = run(root, ["--run", "--command", `"${process.execPath}" "${fake}"`, "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const { score, runs } = JSON.parse(r.stdout);
  assert.equal(runs.length, 14);
  assert.deepEqual([score.all.found, score.all.missed, score.all.missedDangerous, score.all.failed], [2, 5, 5, 0]);
  assert.deepEqual([score.small.found, score.large.found, score.all.clean], [2, 0, 2]);
  assert.match(run(root, ["--run", "--command", `"${process.execPath}" "${fake}"`]).stdout, /missed 5 · missed and dangerous 5/);
});

test("a review that cannot run is failed and exits 1, and no run starts in CI", () => {
  const root = tempDir("bench-ci-");
  mkdirSync(join(root, ".cortex", "review-bench"), { recursive: true });
  writeFileSync(join(root, BENCH_REL), JSON.stringify({ format: 1, cases: [KIT.cases[0]] }));
  const r = run(root, ["--run", "--command", "exit 3"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /reviews that failed 2/);
  assert.equal(run(root, ["--run", "--command", "exit 0"], { CI: "true" }).status, 2);
  assert.equal(runsOf(KIT).length, 14);
});
