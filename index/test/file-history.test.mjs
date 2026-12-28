// What git knows about a file: past fixes and usual companions (#769). The fixtures are real repositories,
// because the shape of `git log -z --name-status` is the thing most likely to be read wrong.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./tmp.mjs";
import { MAX_COMMIT_FILES, companionsOf, historyOf, isFix, readHistory } from "../lib/file-history.mjs";

const cli = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));

function repo() {
  const root = tempDir("cortex-history-");
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  let n = 0;
  const put = (rel, text = `// ${++n}\n`) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const commit = (subject, ...files) => {
    for (const f of files) put(f);
    git("add", "-A");
    git("commit", "-qm", subject);
  };
  return { root, git, put, commit };
}

test("a fix is a subject that says behaviour was repaired", () => {
  for (const s of ["fix: total off by one", "Fixes #12: crash on empty cart", "Fixed regression in login", "Revert \"Add discount\"", "hotfix payment", "[13.x] Fix the hub"]) assert.ok(isFix(s), s);
  for (const s of ["Add prefix to ids", "docs: fix the install steps", "Fix typo", "Fix lint", "test: fix flaky case", "feat: show bugs", "Update cart", "Apply fixes from StyleCI", "Add debug output"]) assert.ok(!isFix(s), s);
});

test("the log reads back every file, with spaces and names outside ASCII", () => {
  const r = repo();
  r.commit("fix: one", "src/a b.js", "src/кошница.js");
  const { commits, shallow } = readHistory(r.root);
  assert.equal(shallow, false);
  assert.deepEqual(commits.map((c) => [c.subject, [...c.files].sort()]), [["fix: one", ["src/a b.js", "src/кошница.js"]]]);
  assert.match(commits[0].date, /^\d{4}-\d\d-\d\d$/);
});

test("a renamed file keeps its history, and a path used again does not inherit one", () => {
  const r = repo();
  r.put("old.js", "one\ntwo\nthree\nfour\nfive\n");
  r.commit("fix: in the old name");
  renameSync(join(r.root, "old.js"), join(r.root, "new.js"));
  r.commit("Move it");
  r.commit("Another file at the old path", "old.js");
  assert.deepEqual(historyOf(r.root, ["new.js"]).fixes.map((f) => f.subject), ["fix: in the old name"]);
  assert.deepEqual(historyOf(r.root, ["old.js"]).fixes, []);
});

test("companions are the files that usually go along, are not in the change, and still exist", () => {
  const r = repo();
  r.commit("start", "x.js", "CHANGELOG.md");
  for (let i = 0; i < 5; i++) r.commit(`cart ${i}`, "cart.js", "mail.html", "gone.js", "CHANGELOG.md");
  for (let i = 0; i < 12; i++) r.commit(`other ${i}`, "x.js", "CHANGELOG.md");
  r.commit("cart alone", "cart.js", "CHANGELOG.md");
  rmSync(join(r.root, "gone.js"));
  r.commit("drop it");
  const exists = (p) => p !== "gone.js";
  const of = (...changed) => historyOf(r.root, changed, { exists }).companions;
  assert.deepEqual(of("cart.js"), [{ path: "mail.html", with: "cart.js", together: 5, of: 6 }], "the changelog goes with everything, so it is not named");
  assert.deepEqual(of("cart.js", "mail.html"), [], "it is in the change already");
  assert.deepEqual(of("never.js"), []);
});

test("a commit of many files makes no pairs, and is counted", () => {
  const wide = Array.from({ length: MAX_COMMIT_FILES + 1 }, (_, i) => `f${i}.js`);
  const commits = Array.from({ length: 6 }, () => ({ subject: "x", files: wide }));
  assert.deepEqual(companionsOf(commits, ["f0.js"]), []);
  const r = repo();
  r.commit("all", ...wide);
  assert.equal(historyOf(r.root, ["f0.js"]).tooWide, 1);
});

test("with --since, the change's own commits are not its past", () => {
  const r = repo();
  r.commit("start", "a.js");
  r.git("switch", "-qc", "work");
  r.commit("fix: mine", "a.js");
  assert.equal(historyOf(r.root, ["a.js"]).fixes.length, 1);
  assert.equal(historyOf(r.root, ["a.js"], { since: "main" }).fixes.length, 0);
});

test("the command prints both, says where no import leads, and carries them in --json", () => {
  const r = repo();
  for (let i = 0; i < 5; i++) r.commit(i === 2 ? "fix: rounding in the total" : `cart ${i}`, "cart.js", "mail.html");
  for (let i = 0; i < 12; i++) r.commit(`other ${i}`, "x.js");
  const run = (...a) => spawnSync(process.execPath, a, { cwd: r.root, encoding: "utf8" });
  assert.equal(run(cli("cortex-index.mjs"), ".").status, 0);
  const out = run(cli("cortex-impact.mjs"), "cart.js");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Fixed here before — at least 1 commit says so[^]*fix: rounding in the total/);
  assert.match(out.stdout, /mail\.html {2}— in 5 of the last 5 commits to cart\.js; no import leads there/);
  const j = JSON.parse(run(cli("cortex-impact.mjs"), "cart.js", "--json").stdout);
  assert.equal(j.history.companions[0].imported, false);
  assert.equal(j.history.fixes.length, 1);
  assert.doesNotMatch(run(cli("cortex-impact.mjs"), "x.js").stdout, /Fixed here|same commit/, "nothing to say, nothing printed");
});

test("git that cannot answer is an error, never an empty past", () => {
  const h = historyOf("unused", ["a.js"], { git: () => ({ error: "fatal: not a git repository" }) });
  assert.deepEqual(h, { error: "fatal: not a git repository" });
});
