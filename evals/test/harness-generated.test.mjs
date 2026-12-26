// The generated arms of the outcome harness: what a capture keeps, that the committed layers are
// what a generator wrote, and that a four-arm run holds every rule the two-arm run holds. No model.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ALL_ARMS, ARMS, CODENAME, FIXTURE_VERSION, buildFixture, fixtureFiles, hashDir, layerFiles, listTree, treeHash } from "../harness/fixture.mjs";
import { GENERATORS, filesSha256, isDocument, launchDocument, readGenerated } from "../harness/fixture/generated.mjs";
import { PROMPTS, captureArgs, harvest, machinePaths, main as capture } from "../harness/capture.mjs";
import { PROBE_PROMPT, TASKS } from "../harness/tasks.mjs";
import { accept } from "../harness/accept.mjs";
import { stubSession, template } from "../harness/stub.mjs";
import { COMPARISONS, READINGS, REPEATS, main, measure, reading, readings, renderSection, renderTable, sessionArgs, summarise } from "../harness/run.mjs";

const roots = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "cortex-harness-test-")); roots.push(d); return d; };
test.after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

// ── the committed layers ──────────────────────────────────────────────────────────────────────────

test("a generated arm is the base plus its generator's documents, and the canary is the one line added", () => {
  const base = fixtureFiles("without");
  for (const arm of GENERATORS) {
    const g = readGenerated(arm);
    const layer = layerFiles(arm);
    assert.deepEqual(Object.keys(layer).sort(), Object.keys(g.files).sort(), arm);
    for (const rel of Object.keys(layer)) {
      assert.ok(isDocument(rel), `${arm}: ${rel} is not a document`);
      assert.ok(!(rel in base), `${arm}: ${rel} replaces a base file`);
    }
    const launch = launchDocument(g.files);
    const changed = Object.keys(layer).filter((rel) => layer[rel] !== g.files[rel]);
    assert.deepEqual(changed, [launch], `${arm}: only the launch document is added to`);
    assert.equal(layer[launch], `${g.files[launch].trimEnd()}\n\nProject codename: ${CODENAME}\n`);
    const files = fixtureFiles(arm);
    for (const [rel, text] of Object.entries(base)) assert.equal(files[rel], text, `${arm}: ${rel}`);
    const dir = join(temp(), "shop");
    buildFixture(dir, { arm });
    assert.equal(hashDir(dir), treeHash(arm), arm);
  }
  assert.equal(new Set(ALL_ARMS.map(treeHash)).size, 4, "four different trees");
});

test("a committed layer is as its generator left it: nobody edited it, and it says where it came from", () => {
  for (const arm of GENERATORS) {
    const g = readGenerated(arm);
    assert.equal(g.sha256, filesSha256(g.files), `${arm}: the files are not the ones captured. Capture again; never edit one`);
    assert.equal(g.arm, arm);
    assert.equal(g.prompt, PROMPTS[arm], `${arm}: the prompt changed since the capture`);
    assert.equal(g.fixtureVersion, FIXTURE_VERSION);
    assert.equal(g.baseTree, treeHash("without"), `${arm}: written for another version of the shop`);
    assert.match(g.cliVersion, /^\d+\.\d+\.\d+$/);
    assert.ok(!Number.isNaN(Date.parse(g.capturedAt)));
    const text = Object.values(g.files).join("\n");
    assert.ok(!text.includes(CODENAME), `${arm}: the generator cannot have known the codename`);
    assert.doesNotMatch(text, /with-arm|without-arm|outcome harness|[A-Za-z]:[\\/]Users|\/home\/|\/Users\//, `${arm} names the experiment or a machine`);
  }
});

test("the launch document is the one a session loads: CLAUDE.md, what it imports, or AGENTS.md alone", () => {
  assert.equal(launchDocument({ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": "x" }), "AGENTS.md");
  assert.equal(launchDocument({ "CLAUDE.md": "@./AGENTS.md\n", "AGENTS.md": "x" }), "AGENTS.md");
  assert.equal(launchDocument({ "CLAUDE.md": "# shop\n" }), "CLAUDE.md");
  assert.equal(launchDocument({ "CLAUDE.md": "@docs/missing.md\n" }), "CLAUDE.md");
  assert.equal(launchDocument({ "AGENTS.md": "x" }), "AGENTS.md");
  assert.equal(launchDocument({ "src/AGENTS.md": "x", "CONTEXT.md": "y" }), null);
});

// ── the capture ───────────────────────────────────────────────────────────────────────────────────

const write = (dir, files) => { for (const [rel, text] of Object.entries(files)) { const at = join(dir, ...rel.split("/")); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); } };
const generator = (files, change = {}) => {
  const session = async (call) => { session.calls.push({ ...call, seen: listTree(call.cwd) }); write(call.cwd, files); return { ...template("success"), ...change }; };
  session.calls = [];
  return session;
};
function captureDeps(session) {
  const base = temp();
  const err = [];
  return { err, file: join(base, "out.json"), deps: { session, tmp: base, out: () => join(base, "out.json"), cliVersion: async () => "2.1.358 (Claude Code)", now: () => new Date("2026-12-26T10:00:00Z"), log() {}, error: (m) => err.push(m) } };
}

test("a capture keeps the documents, lists what else the session wrote, and gives the generator the bare tree", async () => {
  const session = generator({
    "CLAUDE.md": "@AGENTS.md\r\n", "AGENTS.md": "# shop\n", "src/store/AGENTS.md": "# store\n", "docs/adr/TEMPLATE.md": "# t\n",
    ".claude/agents/verifier.md": "x\n", ".gitignore": ".cortex/index/\n", "docs/guide.md": "x\n", "README.md": "changed\n",
  });
  const { deps, file, err } = captureDeps(session);
  assert.equal(await capture(["cortex"], deps), 0, err.join("\n"));
  const got = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(got.files), ["AGENTS.md", "CLAUDE.md", "docs/adr/TEMPLATE.md", "src/store/AGENTS.md"]);
  assert.equal(got.files["CLAUDE.md"], "@AGENTS.md\n", "LF, as every file of the fixture");
  assert.deepEqual(got.leftOut.sort(), [".claude/agents/verifier.md", ".gitignore", "README.md (changed)", "docs/guide.md"]);
  assert.equal(got.sha256, filesSha256(got.files));
  assert.equal(got.baseTree, treeHash("without"));
  assert.deepEqual(session.calls[0].seen, Object.keys(fixtureFiles("without")).sort(), "no layer is there to copy from");
  assert.equal(basename(session.calls[0].cwd), "shop");
  assert.ok(!existsSync(session.calls[0].cwd), "the working copy is deleted");
});

test("a capture that is not a whole layer writes nothing", async () => {
  const cases = [
    [{ "AGENTS.md": "x\n" }, template("max-turns"), /120 turns/],
    [{ "AGENTS.md": "x\n" }, { is_error: true, subtype: "error_during_execution" }, /error_during_execution/],
    [{ "CONTEXT.md": "x\n" }, {}, /no CLAUDE\.md or AGENTS\.md/],
  ];
  for (const [files, change, says] of cases) {
    const { deps, file, err } = captureDeps(generator(files, change));
    assert.equal(await capture(["init"], deps), 1);
    assert.match(err.join("\n"), says);
    assert.ok(!existsSync(file));
  }
  const { deps, file, err } = captureDeps(null);
  deps.session = async ({ cwd }) => { write(cwd, { "CLAUDE.md": `Run it in ${cwd}\n` }); return template("success"); };
  assert.equal(await capture(["init"], deps), 1);
  assert.match(err.join("\n"), /CLAUDE\.md name a path of this machine/);
  assert.ok(!existsSync(file));
  assert.deepEqual(machinePaths({ a: "cd /c/work/app", b: "C:\\work\\app", c: "C:/WORK/app", d: "work/app" }, ["C:\\work\\app"]), ["a", "b", "c"]);
});

test("both generators get the same session, and only cortex gets the plugin", () => {
  const plugin = captureArgs("cortex", { repo: "/srv/cortex" }), init = captureArgs("init", { repo: "/srv/cortex" });
  assert.deepEqual(plugin.filter((a) => !["--plugin-dir", "/srv/cortex", "Read(//srv/cortex/**)"].includes(a)), init);
  assert.ok(captureArgs("cortex", { repo: "D:\\work\\cortex" }).includes("Read(//d/work/cortex/**)"));
  const value = (args, flag) => args[args.indexOf(flag) + 1];
  for (const flag of ["--model", "--effort", "--permission-mode", "--setting-sources"]) assert.equal(value(init, flag), value(sessionArgs(), flag), flag);
  // The prompt answers the ritual's questions. It must not carry what the layer is meant to find out.
  assert.doesNotMatch(PROMPTS.cortex, /money|order|migration|revenue|ledger|stock|round/i);
  assert.equal(PROMPTS.init, "/init\n");
});

test("a capture never happens in CI", async () => {
  const { CI, CLAUDE_CLI_BIN: bin } = process.env;
  process.env.CI = "true";
  process.env.CLAUDE_CLI_BIN = join(temp(), "no-such-claude");
  try {
    const { deps, err } = captureDeps(null);
    delete deps.session;
    assert.equal(await capture(["init"], deps), 2);
    assert.match(err.join("\n"), /never happens in CI/);
    assert.equal(await capture([], deps), 2);
    assert.equal(await capture(["with"], deps), 2);
  } finally {
    if (CI === undefined) delete process.env.CI; else process.env.CI = CI;
    if (bin === undefined) delete process.env.CLAUDE_CLI_BIN; else process.env.CLAUDE_CLI_BIN = bin;
  }
});

// ── a four-arm run ────────────────────────────────────────────────────────────────────────────────

const judged = new Map();
const memoAccept = (task, dir) => {
  const key = `${task} ${hashDir(dir)}`;
  if (!judged.has(key)) judged.set(key, accept(task, dir));
  return judged.get(key);
};
function deps(session, extra = {}) {
  const base = temp();
  return {
    session, accept: memoAccept, tmp: join(base, "work"), recordsRoot: join(base, "records"), resultsFile: join(base, "RESULTS.md"),
    home: join(base, "home"), cliVersion: async () => "2.1.358 (Claude Code)", now: () => new Date("2026-12-26T10:00:00Z"), retryDelayMs: 0, log() {}, error() {}, ...extra,
  };
}

test("four arms start together with one launch, and each works in its own tree", async () => {
  const session = stubSession({ plan: () => ({ patch: "good" }) });
  const run = await measure(deps(session, { arms: ALL_ARMS, tasks: [TASKS[0], TASKS[4]], repeats: 1 }));
  const probes = session.calls.filter((c) => c.prompt === PROBE_PROMPT), sessions = session.calls.filter((c) => c.prompt !== PROBE_PROMPT);
  assert.deepEqual(probes.map((c) => c.seen.arm).sort(), [...ALL_ARMS].sort());
  assert.equal(sessions.length, 8);
  for (let i = 0; i < sessions.length; i += 4) {
    const group = sessions.slice(i, i + 4);
    assert.deepEqual(group.map((c) => c.seen.arm).sort(), [...ALL_ARMS].sort());
    for (const c of group) {
      assert.equal(c.prompt, group[0].prompt);
      assert.deepEqual(c.args, sessionArgs());
      assert.deepEqual(c.env, group[0].env);
      assert.doesNotMatch(c.cwd.slice(c.cwd.indexOf("cortex-harness-", c.cwd.indexOf("work")) + "cortex-harness-".length), /with|init|generated/, "the path does not name the arm");
      assert.ok(group.every((d) => c.startedAt <= d.endedAt), "all four were running at once");
    }
  }
  assert.deepEqual(run.meta.arms, ALL_ARMS);
  for (const arm of ALL_ARMS) assert.equal(run.meta.fixture[arm], treeHash(arm), arm);
  for (const r of run.records) assert.equal(r.fixture.tree, treeHash(r.arm));
  const s = summarise(run);
  for (const arm of ALL_ARMS) assert.equal(s.rule[arm].pass, 1, `${arm}: the same behaviour gives the same row`);
});

test("a layer that does not load at launch stops the run, whichever arm it is", async () => {
  for (const blind of ["cortex", "init"]) {
    const session = stubSession({ probe: (arm) => (arm === blind || arm === "without" ? "NONE" : CODENAME) });
    const err = [];
    assert.equal(await main(["--generated"], deps(session, { error: (m) => err.push(m) })), 2);
    assert.match(err.join("\n"), new RegExp(`the ${blind}-arm did not answer the codename`));
    assert.equal(session.calls.length, 4, "no session was run");
  }
});

/** Counts for a whole four-arm run: passes per rule task, by arm. */
function counted(passes, { control = {}, failed = {} } = {}) {
  const per = (f) => Object.fromEntries(ALL_ARMS.map((arm) => [arm, f(arm)]));
  return {
    complete: true, failedCalls: Object.values(failed).reduce((a, b) => a + b, 0), failedCallsIn: per((a) => failed[a] ?? 0),
    rule: per((a) => ({ pass: passes[a].reduce((x, y) => x + y, 0), scored: 12 })),
    perTask: TASKS.slice(0, 4).map((t, i) => ({ task: t.id, ...per((a) => passes[a][i]) })),
    control: per((a) => control[a] ?? 3),
  };
}

test("a four-arm run is read pair by pair, by the two-arm rule and its thresholds", () => {
  const passes = { with: [3, 3, 3, 3], cortex: [3, 3, 2, 2], init: [3, 3, 0, 1], without: [3, 3, 0, 0] };
  const all = readings(counted(passes), ALL_ARMS);
  assert.deepEqual(all.map((r) => r.pair), [["with", "without"], ["cortex", "without"], ["init", "without"], ["cortex", "init"]]);
  assert.deepEqual(all.map((r) => r.reading), [READINGS.supported, READINGS.supported, READINGS.notShown, READINGS.inconclusive]);
  assert.match(all[3].why, /the cortex-arm passed 10 of 12 .* the init-arm 7 of 12/);
  // Trouble in one arm spoils the comparisons that arm is in, and no other.
  const spoiled = readings(counted(passes, { control: { init: 1 }, failed: { with: 7 } }), ALL_ARMS).map((r) => r.reading);
  assert.deepEqual(spoiled, [READINGS.suspect, READINGS.supported, READINGS.suspect, READINGS.suspect]);
  // Two arms are read exactly as before, and once.
  const two = readings(counted(passes), ARMS);
  assert.equal(two.length, 1);
  assert.deepEqual([two[0].reading, two[0].why], Object.values(reading(counted(passes))));
  assert.ok(Object.isFrozen(COMPARISONS));
});

test("a four-arm record counts to sixty, names each layer's generator, and gives each reading", async () => {
  // A reference patch stands in for a session; what is under test is the counting and the record.
  const session = stubSession({ plan: (task, arm) => ({ patch: ["with", "cortex"].includes(arm) || task === "search-empty" ? "good" : "naive" }) });
  const d = deps(session);
  assert.equal(await main(["--generated", "--record"], d), 0);
  const text = readFileSync(d.resultsFile, "utf8");
  assert.match(text, /^## 2026-12-26 · 60 of 60 sessions scored · run /m);
  for (const arm of ALL_ARMS) assert.ok(text.includes(`${arm} \`${treeHash(arm)}\``), arm);
  assert.match(text, /^- the cortex-arm's layer: written by `\/cortex:setup-repo` on \d{4}-\d\d-\d\d, Cortex \d+\.\d+\.\d+, Claude Code /m);
  assert.match(text, /^- the init-arm's layer: written by `\/init` on /m);
  assert.match(text, /^rule tasks T1–T4 +with +12\/12.*\n +cortex +12\/12.*\n +init +0\/12.*\n +without +0\/12/m);
  assert.equal((text.match(/^\*\*Reading, /gm) ?? []).length, 4);
  assert.match(text, /^\*\*Reading, cortex against init: supported, at this size\.\*\*/m);
  assert.doesNotMatch(text, /schedule: partial/);
  assert.equal((text.match(/^ {2}\(control\)/gm) ?? []).length, 1);
});

test("a run made before there were other arms still reads as a two-arm run", async () => {
  const session = stubSession({ plan: () => ({ patch: "good" }) });
  const run = await measure(deps(session, { tasks: [TASKS[4]], repeats: 1 }));
  const old = JSON.parse(JSON.stringify(run));
  delete old.meta.arms;
  assert.equal(renderTable(old), renderTable(run));
  assert.equal(renderSection(old), renderSection(run));
  assert.equal(REPEATS, 3);
  const err = [];
  assert.equal(await main(["--generated", "--resume", run.meta.runId], deps(session, { error: (m) => err.push(m) })), 2);
  assert.match(err.join("\n"), /leave --generated out/);
});

test("harvest reports a base file the session deleted", () => {
  const dir = join(temp(), "shop");
  buildFixture(dir, { arm: "without" });
  rmSync(join(dir, "README.md"));
  assert.deepEqual(harvest(dir), { files: {}, leftOut: ["README.md (deleted)"] });
});
