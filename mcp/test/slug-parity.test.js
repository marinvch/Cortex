// mcp/test/slug-parity.test.js
//
// One slug rule, four encodings. `mcp/lib/slug.js` is the canonical one; the bash tools and the
// browser-side viewer each re-encode it because they cannot import JS. That duplication is
// deliberate — `cortex-init.sh` is a standalone installer with zero runtime deps, and the viewer's
// copy runs in the browser. Silent drift between them is not deliberate, and it has already caused
// two live defects: `cortex-scan-projects.sh` slugified `my.app` to `myapp` while every other
// encoding produced `my-app`, so the employer-firewall purge deleted a filename nothing wrote.
//
// This test is the seam that keeps the four honest. Same shape as manifest-parity.test.js.
//
// slugify()'s FIXTURES are ASCII, which every copy answers by itself; HARD holds the names the shell
// asks slug.js about. The note id is the exception (#745): it keeps non-ASCII
// characters and folds only ASCII, on purpose, so it is the same bytes in the shell, in the page and
// in mcp/lib/slug.js noteId(). UNICODE below holds the three to that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { slugify, noteId } from "../lib/slug.js";
import { tempDir } from "./tmp.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIB = join(REPO_ROOT, "tools", "_cortex-lib.sh");
const INIT = join(REPO_ROOT, "tools", "cortex-init.sh");
const VIEWER = join(REPO_ROOT, "tools", "cortex.sh");

// Names that actually reach these functions: repo directory names, note filenames, wikilink
// targets. Each fixture below is a case where a naive encoding diverges.
const FIXTURES = [
  "my.app",       // the live defect: `.` must collapse to `-`, not vanish
  "AI OS",
  "a  b",         // runs collapse to a single `-`
  "foo_bar",
  "--Edge--",     // leading/trailing separators are trimmed
  "Note.MD",      // uppercase extension
  "note.md",
  "client/alpha",
  "123",
  "x---y",
];

// Note names in other scripts. Before #745 every one of these got an empty id and the navigator
// dropped the note; a mixed name lost its non-ASCII half.
const UNICODE = [
  "първа.md",
  "Първа.MD",       // only ASCII folds: the id keeps the capital П, in the shell and in the page alike
  "втора бележка",
  "Mixed Име.md",
  "αβγ-Delta",
  "Проект_X 2.md",
  "notes/първа.md", // a path-keyed id for a second note with a shared name
  "ünïcode — 日本",
  "!!!.md",         // no letter or digit at all: still empty, and the navigator lists it in Gaps
];

function bashAvailable() {
  return spawnSync("bash", ["-c", "exit 0"], { stdio: "ignore" }).status === 0;
}

/**
 * Run one shell snippet per fixture; returns the outputs in fixture order.
 * The snippet must not emit its own newline — these helpers use printf, so the harness adds one.
 */
function runBash(snippet, list = FIXTURES) {
  const script = list.map((f) => `IN=${shq(f)}; ${snippet}; echo`).join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  assert.equal(r.status, 0, `bash failed: ${r.stderr}`);
  // Every fixture prints exactly one line, so a trailing newline split is safe.
  return r.stdout.split("\n").slice(0, list.length);
}

function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

test("tools/_cortex-lib.sh slugify() matches mcp/lib/slug.js", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  const got = runBash(`. ${shq(LIB)}; slugify "$IN"`);
  assert.deepEqual(got, FIXTURES.map(slugify));
});

// Names slugify() used to answer wrongly in the shell, by dropping what it could not read. It asks
// slug.js for these now, or answers nothing.
const HARD = ["Лични Финанси", "Mixed Име", "Café", "日本語", "Проект 🚀", "🚀", "***", "...", "", "İstanbul", "a/б\\c", "x".repeat(20) + "Ж".repeat(90)];

test("slugify() in the shell names a project outside ASCII as slug.js does", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  assert.deepEqual(runBash(`. ${shq(LIB)}; slugify "$IN"`, HARD), HARD.map(slugify));
  assert.deepEqual(runBash(`. ${shq(LIB)}; export LC_ALL=C; slugify "$IN"`, HARD), HARD.map(slugify), "in any locale");
});

test("slugify() in the shell answers nothing, never a guess, when it cannot ask slug.js", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  const dir = tempDir("lib-alone-");
  copyFileSync(LIB, join(dir, "_cortex-lib.sh"));
  const lib = shq(join(dir, "_cortex-lib.sh").replaceAll("\\", "/"));
  assert.deepEqual(runBash(`. ${lib}; slugify "$IN"`, ["Mixed Име", "Café", "***", "my.app"]), ["", "", "", "my-app"]);
});

test("tools/_cortex-lib.sh note_id() is slugify() with a .md extension dropped first", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  const got = runBash(`. ${shq(LIB)}; note_id "$IN"`);
  assert.deepEqual(got, FIXTURES.map((f) => slugify(f.replace(/\.md$/i, ""))));
});

test("note_id() keeps non-ASCII names, the same bytes as mcp/lib/slug.js noteId()", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  const want = UNICODE.map(noteId);
  assert.deepEqual(want.slice(0, 4), ["първа", "Първа", "втора-бележка", "mixed-Име"], "the reference rule is the one #745 asked for");
  assert.deepEqual(runBash(`. ${shq(LIB)}; note_id "$IN"`, UNICODE), want);
  // The shell runs it in the C locale whatever the caller's is; a UTF-8 caller gets the same bytes.
  assert.deepEqual(runBash(`. ${shq(LIB)}; LC_ALL=C note_id "$IN"`, UNICODE), want);
  assert.deepEqual(FIXTURES.map(noteId), FIXTURES.map((f) => slugify(f.replace(/\.md$/i, ""))), "for ASCII it is slugify() minus .md");
});

test("the viewer's browser-side slug() matches note_id()", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  // cortex.sh emits a self-contained HTML app; its inline slug() builds the same node ids the
  // bash side wrote into the graph, so a divergence here is a dead [[wikilink]] in the viewer.
  const src = readFileSync(VIEWER, "utf8");
  const m = src.match(/function slug\(s\)\{(return [^}]+?;)\}/);
  assert.ok(m, "tools/cortex.sh must emit a `function slug(s){return …;}` for the viewer");
  const browserSlug = new Function("s", m[1]);

  const fromBash = runBash(`. ${shq(LIB)}; note_id "$IN"`);
  assert.deepEqual(FIXTURES.map(browserSlug), fromBash);
  // A [[първа]] in a note is resolved by this copy, against ids the shell wrote: they must agree.
  assert.deepEqual(UNICODE.map(browserSlug), runBash(`. ${shq(LIB)}; note_id "$IN"`, UNICODE));
});

test("cortex-init.sh's inline slug expression matches the canonical rule", (t) => {
  if (!bashAvailable()) return t.skip("bash not available");
  // cortex-init.sh is a standalone installer (zero runtime deps, copied into any repo), so it
  // cannot source _cortex-lib.sh. It keeps its own copy; this pins the two together.
  const src = readFileSync(INIT, "utf8");
  const m = src.match(/SLUG="\$\(printf '%s' "\$NAME" \| (.+?)\)"/);
  assert.ok(m, "tools/cortex-init.sh must build SLUG from a `printf '%s' \"$NAME\" | …` pipeline");

  const got = runBash(`printf '%s' "$IN" | ${m[1]}`);
  assert.deepEqual(got, FIXTURES.map(slugify));
});
