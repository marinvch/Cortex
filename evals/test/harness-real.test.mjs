// The measurement on real repositories (#770), without a model, a clone or the network.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { READING, RUN_USD, armsOf, promptOf, report, schedule, sessionArgs } from "../harness/real.mjs";
import { REPOS, TASKS } from "../harness/real-tasks.mjs";

const CLI = fileURLToPath(new URL("../harness/real.mjs", import.meta.url));

test("every task names a known repository, a commit and the hidden tests", () => {
  assert.equal(new Set(TASKS.map((t) => t.id)).size, TASKS.length);
  for (const t of TASKS) {
    assert.ok(REPOS[t.repo], t.id);
    assert.match(t.sha, /^[0-9a-f]{7,40}$/, t.id);
    assert.ok(t.tests.length && t.tests.every((f) => /\.test\.tsx?$/.test(f)), t.id);
  }
});

test("a prompt gives away neither the commit nor the hidden test file", () => {
  for (const t of TASKS) {
    const p = promptOf(t);
    assert.ok(!p.includes(t.sha), t.id);
    for (const f of t.tests) assert.ok(!p.includes(f), `${t.id} names ${f}`);
  }
});

test("each arm of a task runs as often as the others, and a repository with no files of its own has no own arm", () => {
  assert.deepEqual(armsOf("hono"), ["none", "cortex"]);
  const count = {};
  for (const s of schedule()) count[`${s.task}/${s.arm}`] = (count[`${s.task}/${s.arm}`] ?? 0) + 1;
  assert.deepEqual([...new Set(Object.values(count))], [2]);
  assert.ok(!Object.keys(count).some((k) => k.startsWith("hono") && k.endsWith("/own")));
});

test("a session has no web tools, a cost cap, and only the project's settings", () => {
  const a = sessionArgs();
  assert.ok(a.includes("WebFetch") && a.indexOf("WebFetch") > a.indexOf("--disallowedTools"));
  assert.ok(a.includes("--max-budget-usd"));
  assert.equal(a[a.indexOf("--setting-sources") + 1], "project");
});

test("the reading needs a lead of three, says when arms cannot be compared, and is printed with the table", () => {
  const rows = (arm, passed, n = 6) => Array.from({ length: n }, (_, i) => ({ task: "h3-host", arm, pass: i < passed, cost: arm === "none" ? 1 : 1.5, turns: 5 }));
  assert.match(report([...rows("none", 2), ...rows("cortex", 5)]), /`cortex` against `none`: 5 and 2 of 6, leads; cost \+50%/);
  assert.match(report([...rows("none", 3), ...rows("cortex", 5)]), /no benefit shown/);
  assert.match(report([...rows("none", 5), ...rows("cortex", 2)]), /trails/);
  assert.match(report([...rows("none", 5), ...rows("cortex", 2, 5)]), /not comparable/);
  assert.ok(report(rows("none", 1)).endsWith(READING));
});

test("without an action it prints the cost cap and starts nothing, and a paid run is refused in CI", () => {
  const work = join(tmpdir(), `cortex-real-none-${process.pid}`);
  const run = (env, ...a) => spawnSync(process.execPath, [CLI, "--work", work, ...a], { encoding: "utf8", env: { ...process.env, ...env } });
  const dry = run({ CI: "" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`At most \\$${RUN_USD} for the sessions`));
  assert.ok(!existsSync(work));
  for (const paid of ["--run", "--capture"]) assert.equal(run({ CI: "1" }, paid).status, 1);
  assert.equal(run({}, "--unknown").status, 1);
  assert.ok(!readdirSync(tmpdir()).includes(`cortex-real-none-${process.pid}`));
});
