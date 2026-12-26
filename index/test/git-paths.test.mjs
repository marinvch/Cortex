// Every path Cortex reads from git, for a name git would otherwise quote and for a root that is not
// the top of the checkout.
//
// git prints `src/плащане.js` as `"src/\320\277…"` unless it is asked not to, and a path from
// `git log` or `git diff` starts at the top of the checkout wherever it is run. Either way the name
// matches nothing in the index, and every reader took "not in the index" for an answer: a changed
// file had no dependents, a busy one no commits, a vendored one was the team's own.

import { tempDir } from "./tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex } from "../lib/build.mjs";
import { branchChanges, changedDiff, changedFiles, normalizeChangedPath } from "../lib/changed.mjs";
import { loweredBar, parseDiff } from "../lib/lowered-bar.mjs";
import { parseChangeList } from "../lib/overlap.mjs";
import { skillDrift } from "../lib/skill-drift.mjs";
import { vendoredPaths } from "../lib/vendored.mjs";

const INDEX_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "src/плащане.js";
const git = (root, ...args) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const put = (root, files) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
};

/** A checkout with an app in `apps/web`, a sibling of the same shape, and a branch that changed both. */
function monorepo() {
  const top = tempDir("cortex-gitpaths-");
  const web = join(top, "apps", "web");
  const app = { [NAME]: "export const a = 1;\n", "src/b.js": `import './плащане.js';\n`, "src/плащане.test.js": "it('a', () => {});\n" };
  put(web, app);
  put(join(top, "src"), { "плащане.js": "other\n" });
  git(top, "init", "-q", "-b", "main");
  git(top, "add", "-A");
  git(top, "commit", "-qm", "ABC-1 one");
  return { top, web };
}

for (const [where, rootOf] of [["the top of the checkout", (r) => r.top], ["a subdirectory of it", (r) => r.web]]) {
  test(`a changed file is named as the index names it, from ${where}`, () => {
    const r = monorepo();
    const root = rootOf(r);
    const prefix = root === r.top ? "apps/web/" : "";
    git(r.top, "checkout", "-qb", "feat");
    put(r.web, { [NAME]: "export const a = 2;\n", "src/плащане.test.js": "it.skip('a', () => {});\n" });
    put(r.top, { "src/плащане.js": "changed too\n" });
    const mine = [`${prefix}${NAME}`, `${prefix}src/плащане.test.js`];
    const want = root === r.top ? [...mine, NAME] : mine;

    assert.deepEqual(changedFiles(root, { staged: true }).files.sort(), want.sort(), "the worktree");
    git(r.top, "add", "-A");
    assert.deepEqual(changedFiles(root, { staged: true }).files.sort(), want.sort(), "the index");
    // The text of the change, whatever the person's own git is set to print.
    git(r.top, "config", "diff.mnemonicPrefix", "true");
    const bar = loweredBar(changedDiff(root, { staged: true }).diff);
    assert.deepEqual(bar.map((b) => b.path), [`${prefix}src/плащане.test.js`]);
    git(r.top, "commit", "-qm", "ABC-2 two");
    assert.deepEqual(changedFiles(root, { since: "main" }).files.sort(), want.sort(), "since a ref");
    git(r.top, "checkout", "-q", "main");
    assert.deepEqual(branchChanges(root, "feat").files.sort(), want.sort(), "another branch");

    const index = buildIndex(root);
    const row = (p) => index.files.find((f) => f.path === `${prefix}${p}`);
    assert.equal(row(NAME).commits, 1, "and its commits are counted");
    assert.equal(row("src/b.js").commits, 1);
    assert.deepEqual(index.edges.map((e) => e.to), [`${prefix}${NAME}`]);
  });
}

test("no diff prefix a person has set reaches the paths read from a diff", () => {
  const { top } = monorepo();
  put(top, { [NAME]: "changed\n" });
  for (const [key, value] of [["diff.noprefix", "true"], ["diff.mnemonicPrefix", "true"], ["diff.srcPrefix", "old/"], ["diff.dstPrefix", "new/"]]) {
    git(top, "config", key, value);
    assert.deepEqual(parseDiff(changedDiff(top, { staged: true }).diff).map((f) => [f.old, f.path]), [[NAME, NAME]], key);
    git(top, "config", "--unset", key);
  }
});

test("a commit log of over a megabyte is still counted", () => {
  // execFileSync's default buffer is 1 MB. Past it the call throws, and the churn of the busiest
  // repos read as "no git".
  const root = tempDir("cortex-gitpaths-big-");
  const deep = `${"d".repeat(100)}/${"e".repeat(60)}`;
  put(root, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`${deep}/f${i}.js`, "0\n"])));
  git(root, "init", "-q");
  git(root, "add", "-A");
  // One pack written by fast-import: a hundred commits, each touching every file.
  const lines = [];
  for (let c = 0; c < 110; c++) {
    lines.push("commit refs/heads/big", `committer t <t@t> ${Math.floor(Date.now() / 1000)} +0000`, "data 1", "x");
    for (let i = 0; i < 60; i++) lines.push(`M 644 inline ${deep}/f${i}.js`, `data ${String(c).length}`, String(c));
  }
  execFileSync("git", ["fast-import", "--quiet"], { cwd: root, input: `${lines.join("\n")}\n`, stdio: ["pipe", "ignore", "ignore"] });
  git(root, "symbolic-ref", "HEAD", "refs/heads/big");
  const index = buildIndex(root);
  assert.equal(index.files.find((f) => f.path.endsWith("/f0.js")).commits, 110);
});

test(".gitattributes is asked about a non-ASCII path, and answers", () => {
  const { top } = monorepo();
  put(top, { ".gitattributes": "src/** linguist-vendored\n" });
  assert.deepEqual([...vendoredPaths(top, [NAME, `apps/web/${NAME}`])], [NAME]);
  assert.equal(buildIndex(top).files.find((f) => f.path === NAME).vendored, true);
});

test("an ignored non-ASCII path a skill names is not called missing", () => {
  const { web } = monorepo();
  put(web, { ".gitignore": "изход/\n", ".claude/skills/x/SKILL.md": "---\nname: x\ndescription: Use for x.\n---\n\nRead `изход/отчет.json`, then `src/няма.js`.\n" });
  const index = buildIndex(web);
  const found = skillDrift(web, index).drifted.flatMap((d) => d.findings.map((f) => f.cited));
  assert.deepEqual(found, ["src/няма.js"], "one that is really gone still is");
});

test("a path git quoted is read back, in a list and in a diff header", () => {
  const quoted = '"src/\\320\\277\\320\\273.js"';
  assert.equal(normalizeChangedPath(quoted), "src/пл.js");
  assert.equal(normalizeChangedPath('"a\\tb\\"c.js"'), 'a\tb"c.js');
  assert.deepEqual(parseChangeList("a.js\0b.js\0"), ["a.js", "b.js"], "and a list made with -z is a list");
  const d = parseDiff(`diff --git ${quoted} ${quoted}\n--- "a/src/\\320\\277\\320\\273.js"\n+++ "b/src/\\320\\277\\320\\273.js"\n@@ -1 +1 @@\n-a\n+b\n`);
  assert.equal(d[0].path, "src/пл.js");
});

test("a rename and a story's files are read under their real names", () => {
  const { top, web } = monorepo();
  renameSync(join(web, NAME), join(web, "src/поръчка.js"));
  put(web, { "AGENTS.md": "# A\n\nThe code is in `src/плащане.js`.\n", "docs/b.md": "x\n" });
  git(top, "add", "-A");
  git(top, "commit", "-qm", "ABC-3 rename");
  const run = (cli, ...args) => {
    const r = spawnSync(process.execPath, [join(INDEX_DIR, cli), ...args], { cwd: web, encoding: "utf8" });
    return `${r.stdout}${r.stderr}`;
  };
  run("cortex-index.mjs", ".");
  assert.match(run("cortex-review.mjs", "--citations", "--json"), /src\/поръчка\.js/, "the citation's new home, from git's rename record");
  const stories = run("cortex-stories.mjs", "--keys", "ABC");
  assert.match(stories, /"src\/поръчка\.js"/);
  assert.doesNotMatch(stories, /apps\/web|\\\\32/);
});
