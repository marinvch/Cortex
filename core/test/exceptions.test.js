// exceptions.test.js — a repository's own version of a shared file, with a reason, an owner and a date (#714).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exceptionFor, exceptionsProblems, expiredExceptions, readExceptions } from "../exceptions.js";

const GOOD = { item: ".claude/rules/testing.md", reason: "No unit tests here yet", owner: "payments-team", review: "2027-03-01" };
const doc = (...exceptions) => ({ format: 1, exceptions });

function repo(t, text) {
  const root = mkdtempSync(join(tmpdir(), "cortex-exceptions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (text !== undefined) {
    mkdirSync(join(root, ".cortex"));
    writeFileSync(join(root, ".cortex", "exceptions.json"), typeof text === "string" ? text : JSON.stringify(text));
  }
  return root;
}

test("a complete entry is valid, and each missing or blank field is named", () => {
  assert.deepEqual(exceptionsProblems(doc(GOOD)), []);
  for (const [field, said] of [["reason", /has no reason/], ["owner", /has no owner/], ["review", /needs a review date/], ["item", /needs an item/]]) {
    for (const value of [undefined, "", "  ", 7]) {
      if (field === "item" && value === "  ") continue; // a name made of spaces is a path git can hold
      const problems = exceptionsProblems(doc({ ...GOOD, [field]: value }));
      assert.equal(problems.length, 1, `${field}=${JSON.stringify(value)}: ${problems}`);
      assert.match(problems[0], said);
    }
  }
});

test("a day that does not exist, a path that leaves the repo, a misspelt key and a repeat are refused", () => {
  assert.match(exceptionsProblems(doc({ ...GOOD, review: "2027-02-30" }))[0], /review date/);
  assert.match(exceptionsProblems(doc({ ...GOOD, item: "../other/x.md" }))[0], /needs an item/);
  assert.match(exceptionsProblems(doc({ ...GOOD, ownr: "x" }))[0], /unknown key "ownr"/);
  assert.match(exceptionsProblems(doc(GOOD, { ...GOOD, item: `${GOOD.item}/` }))[0], /listed twice/);
});

test("no file is no exceptions; a damaged one is an error and never an empty list", (t) => {
  assert.deepEqual(readExceptions(repo(t)), []);
  for (const bad of ["{ not json", "", "[]", doc({ ...GOOD, owner: "" })]) {
    assert.throws(() => readExceptions(repo(t, bad)), (e) => e.code === "exceptions_invalid" && /exceptions\.json/.test(e.message));
  }
});

test("an exception covers its file, and a directory covers what is under it and nothing beside it", () => {
  const list = [{ ...GOOD, item: ".claude/skills/deploy" }, GOOD];
  assert.equal(exceptionFor(list, ".claude/skills/deploy/SKILL.md").item, ".claude/skills/deploy");
  assert.equal(exceptionFor(list, GOOD.item), GOOD);
  assert.equal(exceptionFor(list, ".claude/skills/deploy-all/SKILL.md"), null);
  assert.equal(exceptionFor(list, ".claude/rules/testing.md.bak"), null);
});

test("an exception is overdue the day after its review date, the oldest first", (t) => {
  const older = { ...GOOD, item: "b.md", review: "2026-12-01" };
  const root = repo(t, doc(GOOD, older));
  const items = (today) => expiredExceptions(root, { today }).map((e) => e.item);
  assert.deepEqual(items("2026-12-01"), []);
  assert.deepEqual(items("2026-12-02"), ["b.md"]);
  assert.deepEqual(items("2027-03-01"), ["b.md"], "the review day itself has not passed");
  assert.deepEqual(items("2027-03-02"), ["b.md", GOOD.item]);
});
