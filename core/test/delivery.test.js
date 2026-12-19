// delivery.test.js — removal's plan and its order, on records built in place (#717).
//
// mcp/test/delivery.test.js runs the real install and the real CLI. These build the records with the
// writers in core/ and call planRemoval / applyRemoval directly, for the cases an install cannot
// reach cheaply: a directory Cortex's records do not hold, a link where a generated directory was.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tempDir } from "./tmp.js";
import { applyRemoval, planRemoval } from "../delivery.js";
import { ensureGitignored } from "../gitignore.js";

test("the .gitignore line covering a directory that stays is kept with it", () => {
  const root = tempDir("cortex-deliv-");
  writeFileSync(join(root, ".gitignore"), "node_modules/\n");
  ensureGitignored(root, [".cortex/team/"], "# Cortex — the team-brain clone");
  mkdirSync(join(root, ".cortex/team/shop/.git"), { recursive: true });
  writeFileSync(join(root, ".cortex/team/shop/x.md"), "team\n");
  const installed = readFileSync(join(root, ".gitignore"), "utf8");

  const plan = planRemoval(root);
  const row = plan.actions.find((a) => a.path === ".gitignore");
  assert.equal(row.action, "keep", "reverting it would put the clone in front of git");
  assert.match(row.why, /\.cortex\/team/);
  assert.equal(plan.complete, false);
  applyRemoval(root, plan);
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), installed, "kept byte for byte");
  assert.ok(existsSync(join(root, ".cortex/edits.json")), "the record stays, so a later run can finish");

  // Once the clone is gone, a second run reverts the file exactly.
  rmSync(join(root, ".cortex/team"), { recursive: true, force: true });
  const again = planRemoval(root);
  assert.equal(again.actions.find((a) => a.path === ".gitignore").action, "revert");
  applyRemoval(root, again);
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), "node_modules/\n");
});

test("a .gitignore Cortex created is kept, not deleted, while a directory it ignores stays", () => {
  const root = tempDir("cortex-deliv-");
  ensureGitignored(root, [".cortex/team/"], "# Cortex — the team-brain clone");
  mkdirSync(join(root, ".cortex/team/shop/.git"), { recursive: true });
  writeFileSync(join(root, ".cortex/team/shop/x.md"), "team\n");
  const installed = readFileSync(join(root, ".gitignore"), "utf8");

  const plan = planRemoval(root);
  const row = plan.actions.find((a) => a.path === ".gitignore");
  assert.equal(row.action, "keep", "deleting it would put the clone in front of git");
  assert.match(row.why, /\.cortex\/team/);
  applyRemoval(root, plan);
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), installed);

  rmSync(join(root, ".cortex/team"), { recursive: true, force: true });
  const again = planRemoval(root);
  assert.equal(again.actions.find((a) => a.path === ".gitignore").action, "delete");
  applyRemoval(root, again);
  assert.ok(!existsSync(join(root, ".gitignore")), "once the clone is gone the file Cortex created goes");
});

test("a link where a generated directory was is kept, planned before anything is written", () => {
  const root = tempDir("cortex-deliv-");
  const outside = tempDir("cortex-outside-");
  writeFileSync(join(outside, "precious.txt"), "keep me\n");
  writeFileSync(join(root, ".gitignore"), "x\n");
  ensureGitignored(root, [".cortex/index/"], "# m");
  symlinkSync(outside, join(root, ".cortex/index"), "junction");

  const plan = planRemoval(root);
  assert.ok(!plan.cortexDirs.includes(".cortex/index"), "a link is not the directory Cortex generated");
  assert.ok(plan.keptCortex.includes(".cortex/index"));
  assert.match(plan.keptCortexWhy[".cortex/index"], /link/);
  assert.equal(plan.complete, false);
  assert.doesNotThrow(() => applyRemoval(root, plan));
  assert.equal(readFileSync(join(outside, "precious.txt"), "utf8"), "keep me\n");
  assert.ok(existsSync(join(root, ".cortex/edits.json")), "the record is kept while something it covers stays");
});

test("a generated directory that cannot be deleted leaves the records in place", () => {
  const root = tempDir("cortex-deliv-");
  writeFileSync(join(root, ".gitignore"), "x\n");
  ensureGitignored(root, [".cortex/index/"], "# m");
  mkdirSync(join(root, ".cortex/index"), { recursive: true });
  writeFileSync(join(root, ".cortex/index/index.json"), "{}");
  const plan = planRemoval(root);
  assert.ok(plan.cortexDirs.includes(".cortex/index"));
  // The directory turns into something that is not one between planning and applying.
  rmSync(join(root, ".cortex/index"), { recursive: true });
  writeFileSync(join(root, ".cortex/index"), "a file now");
  plan.cortexDirs.push(".cortex/../../escape");
  assert.throws(() => applyRemoval(root, plan));
  assert.ok(existsSync(join(root, ".cortex/edits.json")), "records go last, so a failed step leaves them for the next run");
});
