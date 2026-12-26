// The files here are the ones Windows writes: a UTF-8 byte-order mark from Notepad, Visual Studio or
// Windows PowerShell, and UTF-16 from PowerShell 5.1's `>`. A marked package.json read as no
// manifest and its edges went; a UTF-16 source file was "binary" and left the index with no word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex } from "../lib/build.mjs";
import { analyse, isGreenfield, render } from "../lib/findings.mjs";
import { listFiles } from "../lib/walk.mjs";
import { repoText } from "../lib/repo-text.mjs";
import { tempDir } from "./tmp.mjs";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..");
const FORMS = {
  plain: (s) => Buffer.from(s, "utf8"),
  "UTF-8 BOM": (s) => Buffer.from(`\uFEFF${s}`, "utf8"),
  "UTF-16 LE": (s) => Buffer.from(`\uFEFF${s}`, "utf16le"),
  "UTF-16 BE": (s) => Buffer.from(`\uFEFF${s}`, "utf16le").swap16(),
};
const ENCODED = Object.entries(FORMS);

function repo(files) {
  const root = tempDir("encodings-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
const edgesOf = (root) => buildIndex(root).edges.map((e) => `${e.from} -> ${e.to}`);
const cli = (name, ...args) => spawnSync(process.execPath, [join(INDEX, name), ...args], { encoding: "utf8" });

for (const [name, form] of ENCODED) {
  test(`manifests saved as ${name} still give their edges`, () => {
    assert.deepEqual(
      edgesOf(repo({
        "package.json": form('{"private":true,"workspaces":["packages/*"]}'),
        "packages/ui/package.json": form('{"name":"@acme/ui","main":"index.js"}'),
        "packages/ui/index.js": "export const a = 1;\n",
        "packages/app/package.json": form('{"name":"@acme/app"}'),
        "packages/app/main.js": 'import { a } from "@acme/ui";\n',
      })),
      ["packages/app/main.js -> packages/ui/index.js"], "package.json workspaces");
    assert.deepEqual(
      edgesOf(repo({
        "pnpm-workspace.yaml": form("packages:\n  - 'libs/*'\n"),
        "libs/ui/package.json": form('{"name":"ui","main":"index.js"}'),
        "libs/ui/index.js": "export const a = 1;\n",
        "libs/app/package.json": form('{"name":"app"}'),
        "libs/app/main.js": 'import { a } from "ui";\n',
      })),
      ["libs/app/main.js -> libs/ui/index.js"], "pnpm-workspace.yaml");
    assert.deepEqual(
      edgesOf(repo({
        "tsconfig.json": form('{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}'),
        "src/a.ts": "export const a = 1;\n",
        "src/b.ts": 'import { a } from "@/a";\n',
      })),
      ["src/b.ts -> src/a.ts"], "tsconfig paths");
    assert.deepEqual(
      edgesOf(repo({
        "composer.json": form('{"autoload":{"psr-4":{"App\\\\":"src/"}}}'),
        "src/A.php": "<?php\nnamespace App;\nclass A {}\n",
        "src/B.php": "<?php\nnamespace App;\nuse App\\A;\nclass B {}\n",
      })),
      ["src/B.php -> src/A.php"], "composer.json");
  });

  test(`source saved as ${name} keeps its imports, its lines and its secrets`, () => {
    const key = ["AKIA", "Z7Q4M2X9", "K1V8R3T5"].join("");
    const files = {
      "a.js": "export const a = 1;\n",
      "b.js": form('import { a } from "./a.js";\nexport const b = a;\n'),
      "config.cs": form(`class C { string k = "${key}"; }\n`),
      "schema.sql": form("create table t (id int);\n"),
    };
    const root = repo(files);
    const index = buildIndex(root);
    assert.deepEqual(index.files.map((f) => f.path), Object.keys(files));
    assert.deepEqual(index.edges.map((e) => `${e.from} -> ${e.to}`), ["b.js -> a.js"]);
    assert.equal(index.files[1].lines, 3);
    assert.deepEqual(index.stats.unread, []);
    const secrets = analyse(index, root).find((f) => f.kind === "security");
    assert.match(secrets?.evidence.join("\n") ?? "", /config\.cs/);
  });
}

test("a file that belongs in the index and could not be read is counted, named and reported", () => {
  const root = repo({
    "a.js": "export const a = 1;\n",
    "legacy.cs": Buffer.from("class C { }\n", "utf16le"), // UTF-16 with no mark
    "Mod.cls": Buffer.from("VERSION 1.0 CLASS", "utf16le"), // only its text would say which language
    "dump.json": Buffer.alloc(2_000_001, " "),
    "notes.xyz": Buffer.alloc(2_000_001, "x"),
    "logo": Buffer.from([1, 0, 2, 0]), // binary, and nobody would call it source
    "model.blob": Buffer.alloc(2_000_001),
  });
  const index = buildIndex(root);
  assert.deepEqual(index.stats.unread, [
    { why: "binary", files: 2, paths: ["Mod.cls", "legacy.cs"] },
    { why: "too-large", files: 2, paths: ["dump.json", "notes.xyz"] },
  ]);
  const f = analyse(index, root).find((x) => x.kind === "scan");
  assert.match(f.title, /^4 files were not read/);
  assert.match(f.detail, /not scanned for credentials/);
  assert.deepEqual(f.evidence, ["Mod.cls — looks binary", "legacy.cs — looks binary", "dump.json — over 2,000,000 bytes", "notes.xyz — over 2,000,000 bytes"]);
  assert.equal(f.offer, null);
  const r = cli("cortex-index.mjs", root);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Not read, so not in the index: 4 files\. .*legacy\.cs — looks binary/);
});

test("a repo whose every file was unreadable as text is not called greenfield", () => {
  const root = repo({ "a.cs": Buffer.from("class A { }\n", "utf16le") });
  const index = buildIndex(root);
  assert.equal(index.stats.files, 0);
  assert.equal(isGreenfield(index), false);
  const report = render(index, analyse(index, root), { day: "2026-01-01" });
  assert.match(report, /a\.cs — looks binary/);
  assert.doesNotMatch(report, /Greenfield/i);
  assert.equal(isGreenfield(buildIndex(repo({}))), true);
});

test("the unread list is cut at a length and never the count", () => {
  const files = {};
  for (let i = 0; i < 25; i++) files[`f${String(i).padStart(2, "0")}.cs`] = Buffer.from("class C", "utf16le");
  const [row] = listFiles(repo(files)).unread;
  assert.equal(row.files, 25);
  assert.equal(row.paths.length, 20);
});

test("a path that is gone, or is a submodule's directory, is no unread file", () => {
  const root = repo({ "gone.js": "1\n", "a.js": "1\n" });
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...a], { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  execFileSync(process.execPath, ["-e", "require('fs').rmSync('gone.js')"], { cwd: root });
  mkdirSync(join(root, "sub.js"));
  git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub.js`);
  assert.deepEqual(listFiles(root).unread, []);
});

test("a list of changed files written by PowerShell 5.1 is read by --against", () => {
  const root = repo({ "a.js": "export const a = 1;\n", "b.js": 'import "./a.js";\n' });
  assert.equal(cli("cortex-index.mjs", root).status, 0);
  writeFileSync(join(root, "list.txt"), FORMS["UTF-16 LE"]("a.js\r\n"));
  const r = cli("cortex-impact.mjs", "a.js", "--root", root, "--against", join(root, "list.txt"), "--json");
  assert.deepEqual(JSON.parse(r.stdout).overlap, ["a.js"]);
});

// Git shows no line of a UTF-16 file in a diff, so a review said "no line of this change skips a test"
// about a file whose lines it had never seen.
test("a review names the changed files whose lines git does not show", () => {
  const u16 = FORMS["UTF-16 LE"];
  const root = repo({ "a.test.js": u16("it(1)\n"), "gone.test.js": u16("it(1)\n"), "b.js": "1\n", "logo.png": Buffer.from([1, 0, 1]), "код.js": u16("1\n") });
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...a], { cwd: root, stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(root, ".gitignore"), ".cortex/\n");
  git("add", ".");
  git("commit", "-qm", "one");
  assert.equal(cli("cortex-index.mjs", root).status, 0);
  writeFileSync(join(root, "a.test.js"), u16("it.skip(1)\n"));
  writeFileSync(join(root, "код.js"), u16("2\n"));
  writeFileSync(join(root, "logo.png"), Buffer.from([1, 0, 2]));
  writeFileSync(join(root, "b.js"), "2\n");
  git("rm", "-qf", "gone.test.js");
  git("add", ".");
  const review = (...a) => cli("cortex-review.mjs", "--root", root, ...a).stdout;
  assert.deepEqual(JSON.parse(review("--staged", "--json")).linesNotRead, ["a.test.js", "gone.test.js", "код.js"]);
  const out = review("--staged");
  assert.match(out, /Lines not read in 3 changed files[^]*a\.test\.js/);
  assert.ok(out.indexOf("Lines not read") < out.indexOf("No line of this change"));
  assert.deepEqual(JSON.parse(review("b.js", "--json")).linesNotRead, []);
});
