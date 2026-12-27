// exceptions.js — the shared files one repository keeps its own version of, and until when (#714).
//
// `cortex fleet deliver` (`mcp/lib/fleet.js`) replaces a shared file a repository changed. A repository
// that means to keep its own says so in `.cortex/exceptions.json`, which the repository commits:
//
//   { "format": 1,
//     "exceptions": [
//       { "item": ".claude/rules/testing.md",     a file, or a directory for everything under it
//         "reason": "This service has no unit tests yet",
//         "owner": "payments-team",                a handle or a team name
//         "review": "2027-03-01" } ] }             the day somebody looks at it again
//
// All four fields are required. An entry missing one is invalid, and a file with an invalid entry is
// refused whole: read as "no exceptions" it would let a delivery replace the very file it protects.
//
// A review date that has passed changes nothing about delivery. The item is still left alone, and the
// exception is reported, because an exception that stopped working on a date would be a file replaced
// on a day nobody chose. The review day itself has not passed.
//
// It is in `core/` because both leaves need it: `mcp/` delivers, and whatever tells a person what is
// left to do lists the overdue ones with `expiredExceptions`. Reads one file, writes nothing.

import { existsSync } from "node:fs";
import { stamp } from "./date.js";
import { resolveInRoot } from "./paths.js";
import { readJson } from "./read-text.js";
import { relPathProblem } from "./stamp-record.js";

export const EXCEPTIONS_REL = ".cortex/exceptions.json";
export const EXCEPTIONS_FORMAT = 1;

const FIELDS = ["item", "reason", "owner", "review"];

/** Is this `YYYY-MM-DD` a day that exists? `2027-02-30` is not. */
function isDay(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const itemPath = (item) => (typeof item === "string" ? item.replace(/\/$/, "") : item);

/** Every problem with the document, as sentences. Empty means well-formed. */
export function exceptionsProblems(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["not an object"];
  const problems = [];
  for (const k of Object.keys(doc)) if (!["format", "exceptions"].includes(k)) problems.push(`unknown key ${JSON.stringify(k)}`);
  if (doc.format !== EXCEPTIONS_FORMAT) problems.push(`format must be ${EXCEPTIONS_FORMAT}`);
  if (!Array.isArray(doc.exceptions)) return [...problems, "exceptions must be a list"];
  const seen = new Set();
  doc.exceptions.forEach((e, i) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) { problems.push(`exception ${i + 1} is not an object`); return; }
    const item = itemPath(e.item);
    const bad = (why) => problems.push(`exception ${i + 1}${typeof item === "string" && item ? ` (${item})` : ""} ${why}`);
    for (const k of Object.keys(e)) if (!FIELDS.includes(k)) bad(`has an unknown key ${JSON.stringify(k)}`);
    const pp = relPathProblem(item);
    if (pp) bad(`needs an item: a path in this repo, which ${pp}`);
    else if (seen.has(item)) bad("is listed twice");
    seen.add(item);
    if (typeof e.reason !== "string" || !e.reason.trim()) bad("has no reason");
    if (typeof e.owner !== "string" || !e.owner.trim()) bad("has no owner");
    if (!isDay(e.review)) bad("needs a review date, written YYYY-MM-DD");
  });
  return problems;
}

/**
 * The exceptions a checkout holds, `[{ item, reason, owner, review }]` in file order; `[]` when it has
 * no file. A file that cannot be read as one throws with `code: "exceptions_invalid"`.
 */
export function readExceptions(root) {
  const file = resolveInRoot(root, EXCEPTIONS_REL);
  if (!existsSync(file)) return [];
  let doc;
  let problems;
  try {
    doc = readJson(file);
    problems = exceptionsProblems(doc);
  } catch (e) {
    problems = [`not readable as JSON (${e.message})`];
  }
  if (problems.length) {
    throw Object.assign(new Error(`${EXCEPTIONS_REL}: ${problems.join("; ")}`), { code: "exceptions_invalid", problems });
  }
  return doc.exceptions.map((e) => ({ item: itemPath(e.item), reason: e.reason.trim(), owner: e.owner.trim(), review: e.review }));
}

/** The exception covering `path`, or null: the item itself, or a directory above it. */
export function exceptionFor(list, path) {
  return list.find((e) => path === e.item || path.startsWith(`${e.item}/`)) ?? null;
}

/** Those of `list` whose review day is before `today` (`YYYY-MM-DD`), the longest overdue first. */
export function overdue(list, today = stamp()) {
  return list.filter((e) => e.review < today).sort((a, b) => (a.review < b.review ? -1 : a.review > b.review ? 1 : 0));
}

/** The exceptions in a checkout whose review date has passed. Throws as `readExceptions` does. */
export function expiredExceptions(root, { today = stamp() } = {}) {
  return overdue(readExceptions(root), today);
}
