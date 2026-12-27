// When /change-impact --size may be acted on without asking (#735): fixture tasks sized single and
// team are confident, one near a line or resting on something nobody looked at is not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./tmp.mjs";
import { sizeTask, SIZING_MARGINS, SIZING_THRESHOLDS as T } from "../lib/sizing.mjs";
import { INDEX_VERSION } from "../lib/format.mjs";

const LANG = { js: "javascript", kt: "kotlin", md: "markdown" };
const ix = (files, edges = []) => ({
  version: INDEX_VERSION,
  files: files.map((path) => {
    const ext = path.split(".").pop();
    return { path, lang: LANG[ext] ?? "other", category: ext === "md" ? "docs" : "code", isTest: path.includes(".test."), isEntry: false, commits: 0, imports: [], inbound: 0 };
  }),
  edges: edges.map(([from, to]) => ({ from, to, type: "imports" })),
});
/** core/hub.js with `n` dependents, each covered by a test named for it unless `tested` is false. */
const hub = (n, tested = true) => {
  const deps = Array.from({ length: n }, (_, i) => `app/d${i}.js`);
  return ix(["core/hub.js", ...deps, ...(tested ? deps.map((d) => d.replace("app/", "test/").replace(".js", ".test.js")) : [])], deps.map((d) => [d, "core/hub.js"]));
};
const size = (index, files) => sizeTask(index, files);

test("a small task is single, and confident", () => {
  const r = size(ix(["src/a.js", "src/b.js"]), ["src/a.js"]);
  assert.equal(r.recommendation, "single");
  assert.equal(r.confident, true);
  assert.match(r.why, /half its team line/);
});

test("a task that crosses two lines is team, and confident", () => {
  const files = ["a/x.js", "b/x.js", "c/x.js"];
  const deps = Array.from({ length: T.directDependents }, (_, i) => `app/d${i}.js`);
  const r = size(ix([...files, ...deps], deps.map((d) => [d, "a/x.js"])), files);
  assert.equal(r.recommendation, "team");
  assert.equal(r.confident, true);
  assert.match(r.why, /signals are at or over/);
});

test("one signal well over its line is enough for team; one just over it is not", () => {
  const well = size(hub(T.directDependents * SIZING_MARGINS.team), ["core/hub.js"]);
  assert.deepEqual([well.recommendation, well.confident], ["team", true]);
  const just = size(hub(T.directDependents), ["core/hub.js"]);
  assert.deepEqual([just.recommendation, just.confident], ["team", false]);
  assert.match(just.why, /Only one signal crosses/);
});

test("an ambiguous task, under every line but near one, still asks", () => {
  const near = size(hub(T.directDependents - 1), ["core/hub.js"]);
  assert.deepEqual([near.recommendation, near.confident], ["single", false]);
  assert.match(near.why, /direct dependents, at 90%/);
  const half = size(hub(T.directDependents * SIZING_MARGINS.single), ["core/hub.js"]);
  assert.equal(half.confident, true, "at the margin itself is clear of the line");
});

test("what was not seen takes single's confidence away, and never team's", () => {
  const unknown = size(ix(["src/a.js"]), ["src/a.js", "src/new.js"]);
  assert.deepEqual([unknown.recommendation, unknown.confident], ["single", false]);
  assert.match(unknown.why, /1 source file not in the index \(src\/new\.js\)/);
  assert.equal(size(ix(["src/a.js"]), ["src/a.js", "docs/new.md"]).confident, true, "a new document has no dependents to miss");
  const big = size(hub(T.directDependents * 2, false), ["core/hub.js", "core/Main.kt"]);
  assert.deepEqual([big.recommendation, big.confident], ["team", true], "an unseen file can only add");
});

test("no recommendation is never confident", () => {
  for (const r of [size(null, ["a.js"]), size(ix(["a.js"]), []), size(ix(["src/Main.kt"]), ["src/Main.kt"])]) {
    assert.equal(r.recommendation, null);
    assert.equal(r.confident, false);
    assert.ok(r.why);
  }
});

const IMPACT = join(dirname(fileURLToPath(import.meta.url)), "..", "cortex-impact.mjs");

test("cli: --size --json carries confident and why, and an index older than the code is not confident", () => {
  const root = tempDir("cortex-confident-");
  mkdirSync(join(root, ".cortex/index"), { recursive: true });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.js"), "export const a = 1;\n");
  const index = join(root, ".cortex/index/index.json");
  writeFileSync(index, JSON.stringify(ix(["src/a.js"])));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "src/a.js"], { cwd: root, stdio: "ignore" });
  const run = () => JSON.parse(spawnSync(process.execPath, [IMPACT, "--root", root, "src/a.js", "--size", "--json"], { encoding: "utf8" }).stdout);
  const now = Date.now() / 1000;
  utimesSync(join(root, "src/a.js"), now - 100, now - 100);
  utimesSync(index, now, now);
  const fresh = run();
  assert.deepEqual([fresh.recommendation, fresh.confident, typeof fresh.why], ["single", true, "string"]);
  utimesSync(join(root, "src/a.js"), now + 100, now + 100);
  const stale = run();
  assert.deepEqual([stale.recommendation, stale.confident], ["single", false], "the recommendation stands; acting on it unasked does not");
  assert.match(stale.why, /older than the code \(src\/a\.js\)/);
});
