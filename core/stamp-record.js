// stamp-record.js — the stamp record, read and judged: what Cortex wrote into a repo as whole files.
//
// `.cortex/stamps.json` is written by `index/lib/stamps.mjs`, whose header holds its format, the
// hash rule and the states. This file is the half both leaves need: reading the record and saying,
// per file, whether it is still what Cortex wrote and whether this release still ships what wrote it.
// `index/` stamps and updates; `mcp/`'s `cortex check` and `cortex remove` (#717) only read, and the
// leaves may not import each other, so the reader moved here and `stamps.mjs` re-exports it — as
// `core/index-file.js` did for the index. Nothing here renders a template or writes a file.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./read-text.js";

export const STAMPS_REL = ".cortex/stamps.json";

/** The templates this plugin ships: `../templates/`, the same layout in a clone and in an install. */
export const TEMPLATES_DIR = fileURLToPath(new URL("../templates/", import.meta.url));

export const STAMPS_FORMAT = 1;

export const STATES = ["current", "update", "review", "conflict", "edited", "missing", "retired"];

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const SHA = /^[0-9a-f]{64}$/;
const ENTRY_KEYS = ["template", "version", "templateSha256", "fileSha256", "renderable", "values"];
const RECORD_KEYS = ["format", "cortex", "files"];

// --- hashing -------------------------------------------------------------------------------------

/** sha256 hex of `text` with CRLF folded to LF and trailing newlines dropped — see the header. */
export function hashText(text) {
  const normal = String(text).replace(/\r\n/g, "\n").replace(/\n+$/, "");
  return createHash("sha256").update(normal, "utf8").digest("hex");
}

// --- shape ---------------------------------------------------------------------------------------

// A path the record may name: repo-relative, forward slashes, no `.`/`..` segment, no drive. The
// record is committed, so anyone can edit it, and status reads every path it names.
export function relPathProblem(p) {
  if (typeof p !== "string" || p === "") return "must be a non-empty string";
  if (p.includes("\\")) return "must use forward slashes";
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return "must be relative";
  if (p.split("/").some((s) => s === "" || s === "." || s === "..")) return "must not contain empty, . or .. segments";
  return null;
}

/** Why `p` cannot be a recorded path or template id, or `null` — for a CLI to refuse before reading. */
export const stampPathProblem = relPathProblem;

// A version is x.y.z, or null where it is not known (an adopted entry). A known version is newer
// than an unknown one, so recording a real file into an adopted record sets `cortex` for the first time.
export const isVersionOrNull = (v) => v === null || (typeof v === "string" && VERSION.test(v));

/** Is known version `a` newer than `b`, which may be unknown (null)? `a` is always a real version. */
export function newer(a, b) {
  if (b === null) return true;
  const x = VERSION.exec(a).slice(1).map(Number);
  const y = VERSION.exec(b).slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}


// --- the Cortex doing the asking ------------------------------------------------------------------

/** This Cortex's release, from the `VERSION` file every release stamps — or null when unreadable. */
export function runningCortex() {
  try {
    const v = readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
    return VERSION.test(v) ? v : null;
  } catch {
    return null;
  }
}

export const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sortedValues(values) {
  const out = {};
  for (const k of Object.keys(values).sort(byCodeUnit)) out[k] = values[k];
  return out;
}

/** Every problem with a record, as sentences. Empty means well-formed. */
export function recordProblems(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["not an object"];
  const problems = [];
  for (const k of Object.keys(doc)) if (!RECORD_KEYS.includes(k)) problems.push(`unknown key "${k}"`);
  if (doc.format !== STAMPS_FORMAT) problems.push(`format must be ${STAMPS_FORMAT}, found ${JSON.stringify(doc.format)}`);
  if (!isVersionOrNull(doc.cortex)) problems.push(`cortex must be an x.y.z version or null, found ${JSON.stringify(doc.cortex)}`);
  if (!doc.files || typeof doc.files !== "object" || Array.isArray(doc.files)) {
    problems.push("files must be an object keyed by path");
    return problems;
  }
  for (const [path, e] of Object.entries(doc.files)) {
    const bad = (why) => problems.push(`files["${path}"]: ${why}`);
    const pp = relPathProblem(path);
    if (pp) bad(`path ${pp}`);
    if (!e || typeof e !== "object" || Array.isArray(e)) { bad("not an object"); continue; }
    for (const k of Object.keys(e)) if (!ENTRY_KEYS.includes(k)) bad(`unknown key "${k}"`);
    const tp = relPathProblem(e.template);
    if (tp) bad(`template ${tp}`);
    if (!isVersionOrNull(e.version)) bad("version must be an x.y.z version or null");
    for (const k of ["templateSha256", "fileSha256"]) {
      if (e[k] !== null && !(typeof e[k] === "string" && SHA.test(e[k]))) bad(`${k} must be a sha256 hex digest or null`);
    }
    if (typeof e.renderable !== "boolean") bad("renderable must be true or false");
    if (!e.values || typeof e.values !== "object" || Array.isArray(e.values)) bad("values must be an object");
    else for (const [k, v] of Object.entries(e.values)) if (typeof v !== "string") bad(`values["${k}"] must be a string`);
  }
  return problems;
}

/** The record in its one written form: fixed key order, paths and values sorted. */
export function canonical(doc) {
  const files = {};
  for (const path of Object.keys(doc.files).sort(byCodeUnit)) {
    const e = doc.files[path];
    files[path] = {
      template: e.template,
      version: e.version,
      templateSha256: e.templateSha256,
      fileSha256: e.fileSha256,
      renderable: e.renderable,
      values: sortedValues(e.values),
    };
  }
  return { format: doc.format, cortex: doc.cortex, files };
}

export function stampsError(file, why) {
  const err = new Error(`${file}: ${why}`);
  err.code = "stamps_invalid";
  err.file = file;
  return err;
}

// --- read ----------------------------------------------------------------------------------------

/**
 * The repo's stamp record, or `null` when it has none.
 *
 * Absent is `null` — never an empty record, because "Cortex recorded nothing here" and "Cortex
 * recorded these files" are different answers. Present but unreadable, unparseable or the wrong
 * shape is an error naming the file: a damaged record read as absent would let the next `/setup-repo`
 * run treat every stamped file as unknown and re-stamp over the team's edits.
 */
export function readStamps(repoRoot) {
  const file = join(repoRoot, ...STAMPS_REL.split("/"));
  if (!existsSync(file)) return null;
  let doc;
  try {
    doc = readJson(file);
  } catch (e) {
    throw stampsError(file, `not readable as JSON (${e.message})`);
  }
  if (doc && typeof doc === "object" && typeof doc.format === "number" && doc.format > STAMPS_FORMAT) {
    throw stampsError(file, `format ${doc.format} was written by a newer Cortex than this one (reads format ${STAMPS_FORMAT}); update the plugin`);
  }
  const problems = recordProblems(doc);
  if (problems.length) throw stampsError(file, `not a stamp record: ${problems.join("; ")}`);
  return canonical(doc);
}

// --- status --------------------------------------------------------------------------------------

export function readIfFile(abs) {
  let st;
  try {
    st = statSync(abs);
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    throw e;
  }
  return st.isFile() ? readFileSync(abs, "utf8") : null;
}

/**
 * One entry per recorded path, sorted: `{ path, template, version, state }`, where `state` is one of
 * `STATES` — decided as in the header. `null` when there is no record, so "nothing recorded" never
 * reads as "everything current". `templatesDir` is the running Cortex's `templates/` directory.
 */
export function stampStatus({ repoRoot, record, templatesDir }) {
  if (record == null) return null;
  // Status reads every path the record names, so a record built by hand is held to the same shape.
  const problems = recordProblems(record);
  if (problems.length) throw new TypeError(`stampStatus: not a stamp record: ${problems.join("; ")}`);
  let dirOk = false;
  try { dirOk = statSync(templatesDir).isDirectory(); } catch { dirOk = false; }
  if (!dirOk) throw new Error(`stampStatus: templates directory not found: ${templatesDir}`);

  const doc = canonical(record);
  const out = [];
  for (const [path, e] of Object.entries(doc.files)) {
    const fileText = readIfFile(join(repoRoot, ...path.split("/")));
    const templateText = readIfFile(join(templatesDir, ...e.template.split("/")));
    let state;
    if (fileText === null) state = "missing";
    else if (templateText === null) state = "retired";
    else {
      // A `null` (unknown) recorded hash equals no digest, so it always reads as changed.
      const fileSame = hashText(fileText) === e.fileSha256;
      const templateSame = hashText(templateText) === e.templateSha256;
      state = fileSame
        ? (templateSame ? "current" : e.renderable ? "update" : "review")
        : (templateSame ? "edited" : "conflict");
    }
    out.push({ path, template: e.template, version: e.version, renderable: e.renderable, state });
  }
  return out;
}
