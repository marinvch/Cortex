// edit-record.test.js — the record of what Cortex changed inside a shared file, and undoing it (#717).
//
// The promise is exactness: undoing gives back the file as it was, byte for byte, or nothing is
// written. So every case here compares whole texts, and every refusal checks the file is untouched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tempDir } from "./tmp.js";
import {
  EDITS_REL, addEdit, diffHunks, editHash, editStatus, eolStyle, readEdits, undoEdits, undoHunks, writeTracked,
} from "../edit-record.js";
import { ensureGitignored, GENERATED_DIRS } from "../gitignore.js";

const roundTrip = (before, after) => {
  const hunks = diffHunks(before, after);
  assert.equal(undoHunks(after, hunks), before, `undo ${JSON.stringify(after)} -> ${JSON.stringify(before)}`);
  return hunks;
};

test("an insertion is recorded as Cortex's text alone, and undone exactly", () => {
  const before = '{\n  "permissions": {\n    "allow": ["a"]\n  }\n}\n';
  const after = '{\n  "permissions": {\n    "allow": ["a"],\n    "deny": ["b"]\n  },\n  "enabledPlugins": {}\n}\n';
  const hunks = roundTrip(before, after);
  assert.ok(hunks.every((h) => h.put === ""), "an insertion takes nothing away");
  const cut = hunks.map((h) => h.cut).join("");
  assert.ok(!cut.includes('"allow"'), "none of the team's text is copied into the record");
  for (const [b, a] of [["", "x\n"], ["a", "ab"], ["ab", "aXab"], ["line\n", "line\n\n# Cortex\n.cortex/index/\n"], ["same", "same"]]) roundTrip(b, a);
});

test("a replacement keeps both sides in one hunk", () => {
  const hunks = roundTrip("## Team\nold text\n## Next\n", "## Team\nnew words here\n## Next\n");
  assert.equal(hunks.length, 1);
  assert.ok(hunks[0].put.length > 0);
});

test("eolStyle tells LF, CRLF and a mix apart", () => {
  assert.equal(eolStyle("a\nb\n"), "\n");
  assert.equal(eolStyle("a\r\nb\r\n"), "\r\n");
  assert.equal(eolStyle("a\r\nb\n"), null);
  assert.equal(eolStyle("no newline"), "\n");
});

test("undoEdits walks the chain back, and refuses a file changed since", () => {
  let rec = addEdit(null, "f.txt", "one\n", "one\ntwo\n", { by: "gitignore", version: "1.0.0" });
  rec = addEdit(rec, "f.txt", "one\ntwo\n", "one\ntwo\nthree\n", { by: "guards", version: "1.0.0" });
  const entries = rec.files["f.txt"];
  assert.deepEqual(undoEdits(entries, "one\ntwo\nthree\n"), { action: "revert", text: "one\n", why: undoEdits(entries, "one\ntwo\nthree\n").why });
  assert.equal(undoEdits(entries, "one\r\ntwo\r\nthree\r\n").text, "one\r\n", "a CRLF checkout is written back in CRLF");
  assert.equal(undoEdits(entries, "one\ntwo\nthree\nmine\n").action, "keep");
  assert.equal(undoEdits(entries, null).action, "gone");
  assert.equal(undoEdits(entries, "one\n").action, "gone", "a file already reverted by an interrupted removal is done");

  const broken = addEdit(addEdit(null, "g", "a\n", "a\nb\n", { by: "gitignore" }), "g", "a\nb\nteam\n", "a\nb\nteam\nc\n", { by: "guards" });
  assert.equal(undoEdits(broken.files.g, "a\nb\nteam\nc\n").action, "keep", "an edit between two Cortex writes stops the undo");

  const created = addEdit(null, "new.json", null, "{}\n", { by: "other-agents" });
  assert.equal(created.files["new.json"][0].created, true);
  assert.equal(undoEdits(created.files["new.json"], "{}\n").action, "delete");
  assert.equal(undoEdits(created.files["new.json"], "{ }\n").action, "keep");
});

test("writeTracked writes and records; no change records nothing; a damaged record stops the write", () => {
  const root = tempDir("cortex-edits-");
  const r = writeTracked(root, "a/b.txt", "hello\n", { before: null, by: "other-agents", version: "1.2.3" });
  assert.deepEqual(r, { path: "a/b.txt", created: true, changed: true });
  assert.equal(readFileSync(join(root, "a/b.txt"), "utf8"), "hello\n");
  const rec = readEdits(root);
  assert.equal(rec.files["a/b.txt"][0].after, editHash("hello\n"));
  assert.equal(writeTracked(root, "a/b.txt", "hello\n", { before: "hello\n", by: "other-agents" }).changed, false);
  assert.equal(readEdits(root).files["a/b.txt"].length, 1);
  assert.deepEqual(editStatus(root, readEdits(root)), [{ path: "a/b.txt", by: ["other-agents"], state: "intact" }]);

  writeFileSync(join(root, EDITS_REL), "{ broken");
  assert.throws(() => writeTracked(root, "c.txt", "x", { before: null, by: "guards" }), { code: "edits_invalid" });
  assert.ok(!existsSync(join(root, "c.txt")), "nothing written past a damaged record");
  writeFileSync(join(root, EDITS_REL), JSON.stringify({ format: 9, files: {} }));
  assert.throws(() => readEdits(root), /newer Cortex/);
});

test("ensureGitignored records its append, in the file's own line endings, and undo restores the file", () => {
  for (const before of [null, "", "node_modules/", "node_modules/\n", "node_modules/\r\n"]) {
    const root = tempDir("cortex-gi-");
    if (before !== null) writeFileSync(join(root, ".gitignore"), before);
    assert.deepEqual(ensureGitignored(root, GENERATED_DIRS, "# Cortex"), GENERATED_DIRS);
    const now = readFileSync(join(root, ".gitignore"), "utf8");
    if (before?.includes("\r\n")) assert.equal(eolStyle(now), "\r\n", "a CRLF .gitignore stays CRLF");
    const u = undoEdits(readEdits(root).files[".gitignore"], now);
    if (before === null) assert.equal(u.action, "delete", "a .gitignore Cortex created is deleted");
    else assert.equal(u.text, before, `undo gives back ${JSON.stringify(before)}`);
  }
});

test("a record is refused when its shape is wrong", () => {
  const root = tempDir("cortex-edits-shape-");
  mkdirSync(join(root, ".cortex"));
  for (const bad of [
    { format: 1, files: { "../x": [] } },
    { format: 1, files: { a: [{ by: "x", version: null, created: false, before: null, after: "0".repeat(64), hunks: [] }] } },
    { format: 1, files: {}, extra: true },
  ]) {
    writeFileSync(join(root, EDITS_REL), JSON.stringify(bad));
    assert.throws(() => readEdits(root), { code: "edits_invalid" }, JSON.stringify(bad));
  }
});

test("an insertion between two lines alike is recorded as whole lines, so the list for a person is not shifted", () => {
  const before = 'a\n"x": 1,\n"y": 2\n';
  const after = 'a\n"x": 1,\n"z": 1,\n"y": 2\n';
  const hunks = roundTrip(before, after);
  assert.deepEqual(hunks.map((h) => h.cut), ['"z": 1,\n']);
  for (const [b, a] of [
    ["k\nk\n", "k\nk\nk\n"], ["aa", "aaa"], ['{"deny": ["a"], "hooks": {}}', '{"deny": ["a", "b"], "hooks": {"PreToolUse": [1]}}'],
    ["x\n\n", "x\n\n# Cortex\n.cortex/index/\n\n"], ["- a\n- c\n", "- a\n- b\n- c\n"],
  ]) roundTrip(b, a);
});

test("ensureGitignored says so when a damaged record stops its append", () => {
  const root = tempDir("cortex-gi-dmg-");
  mkdirSync(join(root, ".cortex"));
  writeFileSync(join(root, EDITS_REL), "{");
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { said.push(String(chunk)); return true; };
  let got;
  try { got = ensureGitignored(root, [".cortex/index/"], "# m"); } finally { process.stderr.write = write; }
  assert.deepEqual(got, []);
  assert.ok(!existsSync(join(root, ".gitignore")));
  assert.match(said.join(""), /\.gitignore[\s\S]*edits\.json/, "a skipped append is never silent");
});

test("writeTracked refuses a path that leads out of the repo", () => {
  const root = tempDir("cortex-edits-out-");
  const outside = tempDir("cortex-edits-elsewhere-");
  symlinkSync(outside, join(root, "link"), "junction");
  assert.throws(() => writeTracked(root, "link/x.txt", "x\n", { before: null, by: "guards" }), { code: "outside_root" });
  assert.ok(!existsSync(join(outside, "x.txt")));
});

// Node reads bytes that are not UTF-8 as U+FFFD and writes them back that way, so an append to a file in
// another encoding destroyed every such character in it and reported the file as untouched.
test("a file that is not UTF-8 is refused, not rewritten as noise", () => {
  const forms = {
    "UTF-16": Buffer.from("\uFEFF# Brief\n", "utf16le"),
    "an 8-bit code page": Buffer.concat([Buffer.from("# "), Buffer.from([0xcf, 0xee, 0xec, 0xee, 0xf9]), Buffer.from("\n")]),
  };
  for (const [name, bytes] of Object.entries(forms)) {
    const root = tempDir("edit-record-");
    writeFileSync(join(root, "CLAUDE.md"), bytes);
    writeFileSync(join(root, ".gitignore"), bytes);
    const before = readFileSync(join(root, "CLAUDE.md"), "utf8");
    assert.throws(() => writeTracked(root, "CLAUDE.md", `${before}more\n`, { before, by: "section-append" }), { code: "not_utf8" }, name);
    const said = [];
    const write = process.stderr.write;
    let got;
    try {
      process.stderr.write = (s) => said.push(s);
      got = ensureGitignored(root, GENERATED_DIRS, "# m");
    } finally {
      process.stderr.write = write;
    }
    assert.deepEqual(got, [], name);
    assert.match(said.join(""), /\.gitignore was not updated .*not UTF-8/, name);
    for (const f of ["CLAUDE.md", ".gitignore"]) assert.deepEqual(readFileSync(join(root, f)), bytes, `${f}, ${name}`);
    assert.equal(existsSync(join(root, EDITS_REL)), false, name);
  }
  const root = tempDir("edit-record-");
  writeFileSync(join(root, "CLAUDE.md"), "\uFEFF# \u041F\n");
  writeTracked(root, "CLAUDE.md", "\uFEFF# \u041F\nmore\n", { before: "\uFEFF# \u041F\n", by: "section-append" });
  assert.equal(readFileSync(join(root, "CLAUDE.md"), "utf8"), "\uFEFF# \u041F\nmore\n", "a UTF-8 mark is kept");
});
