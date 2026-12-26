// edit-record.js — what Cortex changed inside a file someone else also writes, recorded so it can be undone (#717).
//
// The stamp record (`.cortex/stamps.json`, `core/stamp-record.js`) holds the files Cortex wrote whole.
// Six writers instead change a file the team owns: the deny rules and the team plugin merged into
// `.claude/settings.json`, a block appended to `CLAUDE.md` or a section replaced in it, the generated
// directories appended to `.gitignore`, the other agents' configs and pointers, and the safe-to-run
// list and allow entries (`CLAUDE.md`, `settings.json`). Nothing said what
// any of them added, so nothing could take it out again and leave the file as it was. This record is
// what makes removal exact: every one of those writes goes through `writeTracked`, which writes the
// file and records the edit as one act (ADR 0016: a guarantee belongs to the act, not to a skill that
// has to remember it).
//
// The record is `.cortex/edits.json`, committed beside the stamp record:
//
//   { "format": 1,
//     "files": { "<repo-relative posix path>": [            one entry per write, oldest first
//         { "by": "guards",                                   the writer
//           "version": "3.4.0",                               the Cortex that wrote it, or null
//           "created": false,                                 the write created the file
//           "before": "<sha256>" | null,                      the file before the write (null: absent)
//           "after": "<sha256>",                              the file as written
//           "hunks": [ { "at": 120, "cut": "…", "put": "" } ] } ] } }
//
// A hunk says how to get from the file as written back to the file before: at offset `at` of the
// written text, `cut` is what the write put there and `put` what it took away. Most writes only
// insert, so `put` is empty, and the record holds Cortex's own text and nothing of the team's. Two
// take something away. A section replaced in `CLAUDE.md` puts back the earlier release's text of it,
// Cortex's text too. Safe-to-run strikes a bullet of its own list, or takes out the exact allow entry
// of a command no longer on it; that entry is usually Cortex's, but can be one the team wrote word
// for word, and its `put` then holds that one entry. Each such removal is a write of its own, so a
// hunk never spans the lines between two changes. A created file needs no hunks: undoing it is
// deleting it.
//
// One writer name means something else: `stamp-replaced` marks a whole file `stampFile` wrote with
// `--force` over one Cortex did not write. Its `before` is the hash of what was there and its hunks
// are empty, so the record holds nothing of the team's text. It is not a merge: `check` leaves it out
// of the shared files, and removal reads it to keep that stamped file rather than delete the path.
//
// It is a file of its own, not a key in `stamps.json`, for the reason `index/lib/sections.mjs` gives
// for `.cortex/sections.json`: a plugin from 2.40–2.41 refuses a stamp record holding a key it does
// not know, and a teammate on one would lose the whole stamp status to it. An older plugin simply
// does not read this file.
//
// **Undoing is exact or it does not happen.** The hashes and offsets are taken over the text with
// CRLF folded to LF, and nothing else is folded, so a Windows checkout of the same commit is the same
// text; the result is written back in the line endings the file has. A file is reverted only when it
// is now exactly what the last recorded write left, and each step back must land on the hash the step
// before it recorded. A file changed since (by the team, or by a block a ritual's model merged by
// hand, which no record holds), or a chain broken by an edit between two Cortex writes, is reported
// with the lines Cortex added and left alone: undoing around a change the record does not hold is a
// guess, and removal never modifies a file that is not what Cortex left. Pure apart from reading and
// writing those files; deterministic.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveInRoot } from "./paths.js";
import { relPathProblem, runningCortex } from "./stamp-record.js";
import { readJson } from "./read-text.js";

export const EDITS_REL = ".cortex/edits.json";
export const EDITS_FORMAT = 1;

const SHA = /^[0-9a-f]{64}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const ENTRY_KEYS = ["by", "version", "created", "before", "after", "hunks"];
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// --- text ----------------------------------------------------------------------------------------

/** The text the record measures: CRLF folded to LF, nothing else touched. */
export const lf = (text) => String(text).replace(/\r\n/g, "\n");

/** sha256 hex of the LF form of `text`. Unlike the stamp hash, a final newline counts: it is a byte someone wrote. */
export const editHash = (text) => createHash("sha256").update(lf(text), "utf8").digest("hex");

/** `"\r\n"` when every line ends so, `"\n"` when none does, `null` for a file that mixes them. */
export function eolStyle(text) {
  const t = String(text);
  const crlf = (t.match(/\r\n/g) ?? []).length;
  const lfs = (t.match(/\n/g) ?? []).length;
  if (crlf === 0) return t.includes("\r") ? null : "\n";
  return crlf === lfs && !/\r(?!\n)/.test(t) ? "\r\n" : null;
}

/**
 * The hunks that take `after` back to `before`, both LF text. The common head and tail are dropped;
 * in between, `before` is matched into `after` in order, and what is left over in `after` is what the
 * write inserted. When `before` is not a subsequence of `after` (a replacement, not an insertion),
 * the middle is one hunk carrying both sides.
 */
export function diffHunks(before, after) {
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const b = before.slice(p, before.length - s);
  const a = after.slice(p, after.length - s);
  if (!a && !b) return [];
  const hunks = [];
  let i = 0;
  let run = null;
  for (let j = 0; j < a.length; j++) {
    if (i < b.length && a[j] === b[i]) {
      i++;
      run = null;
    } else if (run) run.cut += a[j];
    else hunks.push((run = { at: p + j, cut: a[j], put: "" }));
  }
  if (i < b.length) return [{ at: p, cut: a, put: b }];
  return alignToLines(after, hunks);
}

/**
 * Slide each inserted run left onto the start of a line where the text allows it. Matching char by
 * char puts an insertion between two lines that look alike one character late (`z": 1,\n"` for a
 * line `"z": 1,`), which undoes exactly and reads wrong in the list a person is shown. A slide moves
 * the run over text equal to its own last character, so the written text, and the undo, are the same.
 */
function alignToLines(after, hunks) {
  let floor = 0;
  return hunks.map((h) => {
    let { at, cut } = h;
    const lineStart = (k) => k === 0 || after[k - 1] === "\n";
    if (!lineStart(at)) {
      let k = at;
      let c = cut;
      while (k > floor && !lineStart(k) && after[k - 1] === c[c.length - 1]) {
        c = after[k - 1] + c.slice(0, -1);
        k--;
      }
      if (lineStart(k)) { at = k; cut = c; }
    }
    floor = at + cut.length;
    return { at, cut, put: h.put };
  });
}

/** `after` with `hunks` undone. Hunks are applied from the last offset back, so each offset still holds. */
export function undoHunks(after, hunks) {
  let t = after;
  for (const h of [...hunks].sort((x, y) => y.at - x.at)) {
    if (t.slice(h.at, h.at + h.cut.length) !== h.cut) return null;
    t = t.slice(0, h.at) + h.put + t.slice(h.at + h.cut.length);
  }
  return t;
}

// --- shape ---------------------------------------------------------------------------------------

function entryProblems(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return ["not an object"];
  const out = [];
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.includes(k)) out.push(`unknown key "${k}"`);
  if (typeof e.by !== "string" || !/^[a-z][a-z0-9-]*$/.test(e.by)) out.push("by must be a lower-case writer name");
  if (!(e.version === null || (typeof e.version === "string" && VERSION.test(e.version)))) out.push("version must be x.y.z or null");
  if (typeof e.created !== "boolean") out.push("created must be true or false");
  if (!(e.before === null || (typeof e.before === "string" && SHA.test(e.before)))) out.push("before must be a sha256 digest or null");
  if (!(typeof e.after === "string" && SHA.test(e.after))) out.push("after must be a sha256 digest");
  if (e.created !== (e.before === null)) out.push("created must be true exactly when before is null");
  if (!Array.isArray(e.hunks)) out.push("hunks must be a list");
  else {
    for (const h of e.hunks) {
      if (!h || typeof h !== "object" || !Number.isInteger(h.at) || h.at < 0 || typeof h.cut !== "string" || typeof h.put !== "string" ||
          Object.keys(h).some((k) => !["at", "cut", "put"].includes(k))) {
        out.push("every hunk is { at, cut, put }");
        break;
      }
    }
  }
  return out;
}

/** Every problem with a record, as sentences. Empty means well-formed. */
export function editsProblems(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["not an object"];
  const out = [];
  for (const k of Object.keys(doc)) if (!["format", "files"].includes(k)) out.push(`unknown key "${k}"`);
  if (doc.format !== EDITS_FORMAT) out.push(`format must be ${EDITS_FORMAT}, found ${JSON.stringify(doc.format)}`);
  if (!doc.files || typeof doc.files !== "object" || Array.isArray(doc.files)) return [...out, "files must be an object keyed by path"];
  for (const [path, list] of Object.entries(doc.files)) {
    const pp = relPathProblem(path);
    if (pp) out.push(`files["${path}"]: path ${pp}`);
    if (!Array.isArray(list) || !list.length) { out.push(`files["${path}"]: must be a non-empty list of edits`); continue; }
    list.forEach((e, i) => { for (const why of entryProblems(e)) out.push(`files["${path}"][${i}]: ${why}`); });
  }
  return out;
}

function canonicalEdits(doc) {
  const files = {};
  for (const path of Object.keys(doc.files).sort(byCodeUnit)) {
    files[path] = doc.files[path].map((e) => ({
      by: e.by, version: e.version, created: e.created, before: e.before, after: e.after,
      hunks: e.hunks.map((h) => ({ at: h.at, cut: h.cut, put: h.put })),
    }));
  }
  return { format: EDITS_FORMAT, files };
}

export class EditsInvalid extends Error {
  constructor(file, why) {
    super(`${file}: ${why}`);
    this.name = "EditsInvalid";
    this.code = "edits_invalid";
    this.file = file;
  }
}

// --- read and write ------------------------------------------------------------------------------

/**
 * The repo's edit record, or `null` when it has none. A record that is there and does not read, or
 * comes from a newer Cortex, throws: read as absent, it would let removal believe Cortex changed
 * nothing in a file it did change.
 */
export function readEdits(repoRoot) {
  const file = join(repoRoot, ...EDITS_REL.split("/"));
  if (!existsSync(file)) return null;
  let doc;
  try {
    doc = readJson(file);
  } catch (e) {
    throw new EditsInvalid(file, `not readable as JSON (${e.message})`);
  }
  if (doc && typeof doc === "object" && typeof doc.format === "number" && doc.format > EDITS_FORMAT) {
    throw new EditsInvalid(file, `format ${doc.format} was written by a newer Cortex than this one (reads format ${EDITS_FORMAT}); update the plugin`);
  }
  const problems = editsProblems(doc);
  if (problems.length) throw new EditsInvalid(file, `not an edit record: ${problems.join("; ")}`);
  return canonicalEdits(doc);
}

/** Write the record, or delete it when it holds no file. Two-space JSON, sorted paths, LF. */
export function writeEdits(repoRoot, record) {
  const file = join(repoRoot, ...EDITS_REL.split("/"));
  if (!record || !Object.keys(record.files).length) {
    rmSync(file, { force: true });
    return null;
  }
  const problems = editsProblems(record);
  if (problems.length) throw new EditsInvalid(file, `refusing to write an invalid edit record: ${problems.join("; ")}`);
  mkdirSync(dirname(file), { recursive: true });
  // A temp name of this process's own, so two writers at once never write into one temp file. That
  // is all it buys: the last rename still wins, and there is no lock.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(canonicalEdits(record), null, 2) + "\n");
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return file;
}

/** A new record with one more edit of `path`. Pure. `before` is null when the write created the file. */
export function addEdit(record, path, before, after, { by, version = null }) {
  const pp = relPathProblem(path);
  if (pp) throw new TypeError(`addEdit: path ${pp}: ${JSON.stringify(path)}`);
  const B = before === null ? null : lf(before);
  const A = lf(after);
  const entry = {
    by,
    version: VERSION.test(version ?? "") ? version : null,
    created: B === null,
    before: B === null ? null : editHash(B),
    after: editHash(A),
    hunks: B === null ? [] : diffHunks(B, A),
  };
  const base = record ?? { format: EDITS_FORMAT, files: {} };
  const files = { ...base.files, [path]: [...(base.files[path] ?? []), entry] };
  const next = { format: EDITS_FORMAT, files };
  const problems = editsProblems(next);
  if (problems.length) throw new TypeError(`addEdit: ${problems.join("; ")}`);
  return canonicalEdits(next);
}

/** The writer name of an entry that marks a stamped file written with --force over one Cortex did not write. */
export const REPLACED_BY = "stamp-replaced";

/** A path's entries without the `stamp-replaced` markers: what Cortex merged, the only thing undone or compared. */
export const mergedEntries = (entries) => entries.filter((e) => e.by !== REPLACED_BY);

/**
 * Record that a whole file was stamped with --force over `before`, a file Cortex did not write. Only
 * the two hashes are kept; `after` is the stamped text. Call it after `readEdits` has passed, so a
 * damaged record has already stopped the stamp. Returns the record written.
 */
export function recordReplaced(repoRoot, rel, before, after, { version = runningCortex() } = {}) {
  const path = String(rel).replace(/\\/g, "/").replace(/^\.\//, "");
  const pp = relPathProblem(path);
  if (pp) throw new TypeError(`recordReplaced: path ${pp}: ${JSON.stringify(path)}`);
  const record = readEdits(repoRoot) ?? { format: EDITS_FORMAT, files: {} };
  const entry = {
    by: REPLACED_BY, version: VERSION.test(version ?? "") ? version : null, created: false,
    before: editHash(before), after: editHash(after), hunks: [],
  };
  const next = { format: EDITS_FORMAT, files: { ...record.files, [path]: [...(record.files[path] ?? []), entry] } };
  writeEdits(repoRoot, next);
  return canonicalEdits(next);
}

/**
 * Refuse a file whose bytes are not UTF-8. Every writer here reads as UTF-8, which turns each other byte
 * into U+FFFD, so writing the text back would destroy what the team wrote in UTF-16 or a code page.
 */
function assertUtf8(abs, path) {
  if (!existsSync(abs)) return;
  const bytes = readFileSync(abs);
  if (bytes.equals(Buffer.from(bytes.toString("utf8")))) return;
  const e = new Error(`${path} is not UTF-8, and writing it back would damage the text already in it. Save it as UTF-8 and run this again`);
  e.code = "not_utf8";
  throw e;
}

/**
 * Write `text` to `<repoRoot>/<rel>` and record the edit, as one act. `before` is the text the caller
 * read and merged into, or null for a file that was not there. The record is read first, so a damaged
 * one stops the write before any byte lands (`EditsInvalid`); the file goes through a temp file renamed
 * into place, then the record. Nothing is recorded when the text did not change.
 * Returns `{ path, created, changed }`.
 */
export function writeTracked(repoRoot, rel, text, { before = null, by, version = runningCortex() } = {}) {
  const path = String(rel).replace(/\\/g, "/").replace(/^\.\//, "");
  const record = readEdits(repoRoot);
  if (before !== null && before === text) return { path, created: false, changed: false };
  const next = addEdit(record, path, before, text, { by, version });
  const abs = resolveInRoot(repoRoot, path); // a link in the path must not carry the write out of the repo
  assertUtf8(abs, path);
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.cortex-tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, abs);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  writeEdits(repoRoot, next);
  return { path, created: before === null, changed: true };
}

// --- judging and undoing ------------------------------------------------------------------------

/** The text Cortex added across a path's edits, for a sentence that tells a person what to take out by hand. */
export function addedText(entries) {
  // A hunk of bare punctuation (the comma before an inserted entry) is exact for undoing and noise for a reader.
  return entries.flatMap((e) => e.hunks.map((h) => h.cut)).filter((c) => !/^[\s,{}[\]]*$/.test(c));
}

/**
 * Undo every recorded edit of one file. `current` is its text now, or null when it is gone.
 * Returns `{ action, text?, why }`:
 *   - `revert` with the text before Cortex's first edit, in the file's own line endings;
 *   - `delete` when Cortex created the file and it is still exactly what Cortex left;
 *   - `keep` when the file is not what Cortex left, or a step does not land where it should;
 *   - `gone` when the file is not there.
 */
export function undoEdits(entries, current) {
  if (current === null) return { action: "gone", why: "it is not there" };
  const last = entries[entries.length - 1];
  // A removal interrupted after this file was reverted finds it as it was before Cortex: done.
  if (!entries[0].created && editHash(current) === entries[0].before) return { action: "gone", why: "it is already as it was before Cortex" };
  if (editHash(current) !== last.after) {
    return {
      action: "keep",
      why: "it changed after Cortex's last recorded write — by a teammate, or by a block merged by hand, such as the hook " +
        "blocks /setup-repo has its model merge into .claude/settings.json, which no record holds — so taking Cortex's " +
        "lines out would mean guessing around that change",
    };
  }
  const eol = eolStyle(current);
  if (eol === null) return { action: "keep", why: "it mixes CRLF and LF line endings, so it cannot be written back exactly" };
  let text = lf(current);
  for (let k = entries.length - 1; k >= 0; k--) {
    const e = entries[k];
    if (e.created) {
      if (k !== 0) return { action: "keep", why: "its record says Cortex created it twice" };
      return { action: "delete", why: "Cortex created it, and it is exactly what Cortex left" };
    }
    const back = undoHunks(text, e.hunks);
    if (back === null || editHash(back) !== e.before) {
      return { action: "keep", why: "undoing Cortex's edit does not give back the file it recorded" };
    }
    if (k > 0 && entries[k - 1].after !== e.before) {
      return { action: "keep", why: "it was changed between two of Cortex's writes, so the earlier one cannot be undone exactly" };
    }
    text = back;
  }
  return { action: "revert", text: eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text, why: "every line Cortex added is taken out, and the file is as it was before" };
}

/**
 * Per recorded path: `{ path, by, state }`, `intact` (as Cortex last left it), `changed`, `missing`, or
 * `unreadable` when it is not a regular file inside the repo (a link out, a directory). The record is
 * committed, so a path in it is read only through `resolveInRoot`.
 */
export function editStatus(repoRoot, record) {
  if (!record) return null;
  return Object.entries(record.files).flatMap(([path, all]) => {
    const entries = mergedEntries(all);
    if (!entries.length) return [];
    let text = null;
    let outside = false;
    try {
      const abs = resolveInRoot(repoRoot, path);
      text = lstatSync(abs).isFile() ? readFileSync(abs, "utf8") : null;
      outside = text === null;
    } catch (e) {
      outside = e?.code === "outside_root";
      text = null;
    }
    const by = [...new Set(entries.map((e) => e.by))];
    const state = outside ? "unreadable" : text === null ? "missing" : editHash(text) === entries[entries.length - 1].after ? "intact" : "changed";
    return [{ path, by, state }];
  });
}
