// impossible.test.mjs — what an agent could not do: recorded on a yes, listed, and closed by a later run (#722).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { addRun, draftProblems, openEntries, readEntries, recordFailure } from "../lib/impossible.mjs";
import { policyFor } from "../../core/profile.js";

const CLI = fileURLToPath(new URL("../cortex-impossible.mjs", import.meta.url));
const policy = policyFor("home");
const DRAFT = {
  task: "Parse nested quotes", criteria: ["AC-quotes-1: a quote inside a quote is kept"], test: "npm test -- quotes",
  output: "expected 2, got 1", attempts: ["a flag for depth", "a stack"], model: "model-a", diagnosis: "model-limit", note: "Both lose the inner quote.",
};
const repo = (t) => {
  const root = mkdtempSync(join(tmpdir(), "cortex-impossible-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const at = (today) => ({ policy, env: {}, today });

test("a yes writes one entry with every field; the first one must say where the store lives", (t) => {
  const root = repo(t);
  assert.throws(() => recordFailure(root, DRAFT, at("2026-01-02")), /first recorded failure.*--commit.*--private/s);
  assert.deepEqual(readdirSync(root), [], "a refusal leaves nothing behind");
  const { entry, path } = recordFailure(root, DRAFT, { ...at("2026-01-02"), keep: "commit" });
  assert.equal(path, ".cortex/impossible/2026-01-02-parse-nested-quotes.json");
  assert.deepEqual(JSON.parse(readFileSync(join(root, path), "utf8")), { id: entry.id, date: "2026-01-02", status: "open", ...DRAFT, runs: [] });
  assert.equal(existsSync(join(root, ".gitignore")), false, "committed was the choice");
});

test("private is ignored by git in the same act, and the question is not open a second time", (t) => {
  const root = repo(t);
  assert.deepEqual(recordFailure(root, DRAFT, { ...at("2026-01-02"), keep: "private" }).ignored, [".cortex/impossible/"]);
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /^\.cortex\/impossible\/$/m);
  assert.throws(() => recordFailure(root, DRAFT, { ...at("2026-01-02"), keep: "commit" }), /decided already/);
  assert.equal(recordFailure(root, DRAFT, at("2026-01-02")).entry.id, "2026-01-02-parse-nested-quotes-2", "the same task twice is two entries");
  assert.equal(recordFailure(root, { ...DRAFT, task: "Поправи парсера" }, at("2026-01-03")).entry.id, "2026-01-03-task");
});

test("a draft missing a field, and output holding a credential, write nothing", (t) => {
  const root = repo(t);
  const { attempts, ...short } = DRAFT;
  assert.match(draftProblems({ ...short, diagnosis: "unlucky", extra: 1 }).join(), /attempts must be.*diagnosis must be one of.*"extra" is not a field/);
  const secret = `ghp_${"a1B2".repeat(9)}`;
  for (const draft of [short, { ...DRAFT, output: `token ${secret}` }]) {
    assert.throws(() => recordFailure(root, draft, { ...at("2026-01-02"), keep: "private" }), (e) => !e.message.includes(secret));
  }
  assert.deepEqual(readdirSync(root), []);
});

test("a run that passes closes the entry with its model; one that fails keeps it open and needs a new diagnosis", (t) => {
  const root = repo(t);
  const old = recordFailure(root, DRAFT, { ...at("2026-01-02"), keep: "commit" }).entry.id;
  const newer = recordFailure(root, { ...DRAFT, task: "Another" }, at("2026-01-03")).entry.id;
  assert.deepEqual(openEntries(root).map((e) => e.id), [old, newer], "oldest first");
  assert.throws(() => addRun(root, old, { passed: false, model: "model-b" }, at("2026-02-01")), /needs a new diagnosis/);
  const failed = addRun(root, old, { passed: false, model: "model-b", diagnosis: "impossible-check", note: "The fixture is wrong." }, at("2026-02-01"));
  assert.equal(failed.status, "open");
  assert.equal(failed.diagnosis, "model-limit", "the first diagnosis stays");
  addRun(root, old, { passed: true, model: "model-c" }, at("2026-03-01"));
  assert.deepEqual(readEntries(root)[0].runs.at(-1), { date: "2026-03-01", model: "model-c", result: "passed" });
  assert.deepEqual(openEntries(root).map((e) => e.id), [newer]);
  assert.throws(() => addRun(root, old, { passed: true, model: "m" }, at("2026-03-02")), /closed already/);
  assert.throws(() => addRun(root, "../../package", { passed: true, model: "m" }, at("2026-03-02")), /No recorded failure/);
});

test("the CLI lists without writing, records, and refuses a mix of acts", (t) => {
  const root = repo(t);
  const env = { ...process.env, CORTEX_PROFILE: "home" };
  delete env.CORTEX_DENYLIST;
  const run = (...a) => spawnSync(process.execPath, [CLI, root, ...a], { encoding: "utf8", env });
  assert.match(run().stdout, /No recorded failure is open/);
  assert.deepEqual(readdirSync(root), [], "a list writes nothing");
  const draft = join(root, "draft.json");
  writeFileSync(draft, JSON.stringify(DRAFT));
  assert.equal(run("--record", draft).status, 2);
  const ok = run("--record", draft, "--private");
  assert.equal(ok.status, 0, ok.stderr);
  const [{ id }] = JSON.parse(run("--json").stdout);
  assert.match(run().stdout, /Parse nested quotes \(model-limit, model-a\)/);
  assert.equal(run("--passed", id, "--failed", id, "--model", "m").status, 2);
  assert.match(run("--passed", id, "--model", "model-b").stdout, /is closed/);
});
