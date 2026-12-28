// harness-roles.test.mjs — the two arms of the model-per-role measurement (#725). No model runs here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ARMS, CHEAPER, ROLES, promptOf, roleFile } from "../harness/roles.mjs";
import { taskById } from "../harness/tasks.mjs";

const CLI = fileURLToPath(new URL("../harness/roles.mjs", import.meta.url));

test("the arms differ in the model of the Tester and the Implementer, and in nothing else", () => {
  assert.deepEqual(ARMS, { uniform: {}, split: { tester: CHEAPER, implementer: CHEAPER } });
  for (const role of ROLES) {
    const [plain, split] = [roleFile(role), roleFile(role, ARMS.split[role])];
    assert.doesNotMatch(plain, /^model:/m, role);
    assert.equal(split.replace(`model: ${CHEAPER}\n`, ""), plain, role);
    assert.doesNotMatch(plain, /\{\{|^hooks:|PreToolUse/m, `${role}: a placeholder or the hook is left`);
    assert.match(plain, new RegExp(`^---\\nname: ${role}\\n`));
  }
  assert.ok(promptOf(taskById("cancel")).includes("DELETE /orders/:id"));
});

test("nothing is started without --run, and never in CI", () => {
  const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(run([]).status, 2);
  assert.equal(run(["--run"], { CI: "true" }).status, 2);
  const dry = run(["--dry"]);
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /2 tasks × 2 arms × 2 repeats/);
});
