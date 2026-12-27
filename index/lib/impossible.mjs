// impossible.mjs — what an agent could not do, kept so it can be tried again later (#722).
//
// One JSON file per failure in `.cortex/impossible/`: the task, its criteria, the red test and its output,
// what each attempt tried, the model, and a diagnosis. It stays open until a later run passes. `/resume-work`
// writes one after the developer's yes, lists the open ones and runs one again when asked. Nothing here
// runs a task, and nothing writes without being called for exactly that.
//
// - **The first write says whether the store is committed, and does it in the same act** (ADR 0016).
//   Entries quote code and test output, so there is no default: no answer, no write. "private" adds the
//   directory to `.gitignore` before the entry exists.
// - **Every field passes the publish gate** (`core/gate.js`), private store or not: test output is where a
//   credential turns up, and an ignored directory is committed the day somebody edits `.gitignore`.
// - **A run is added, never edited in.** The first diagnosis stays readable beside the later ones.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { stamp } from "../../core/date.js";
import { assertPublishedFields } from "../../core/gate.js";
import { ensureGitignored } from "../../core/gitignore.js";
import { resolveInRoot } from "../../core/paths.js";
import { readJson } from "../../core/read-text.js";
import { byText } from "./order.mjs";

export const IMPOSSIBLE_REL = ".cortex/impossible";
const MARKER = "# Cortex — recorded failures, kept on this machine by choice.";

/** Why it failed, as far as anybody can tell. */
export const DIAGNOSES = {
  "missing-context": "the agent was not told something it needed",
  "impossible-check": "the check cannot pass as it is written",
  "vague-request": "the request did not say what done means",
  "model-limit": "the request and the check are sound, and the model did not get there",
};

/** A refusal with a sentence for the person who asked. */
export class ImpossibleRefused extends Error {}
const refuse = (message) => { throw new ImpossibleRefused(message); };

const isText = (v) => typeof v === "string" && v.trim() !== "";
const isTexts = (v) => Array.isArray(v) && v.length > 0 && v.every(isText);
const DRAFT = { task: isText, criteria: isTexts, test: isText, output: isText, attempts: isTexts, model: isText, diagnosis: (v) => Object.hasOwn(DIAGNOSES, v), note: isText };
const SAID = { criteria: "a list of sentences", attempts: "a list of sentences, one per attempt", diagnosis: `one of ${Object.keys(DIAGNOSES).join(", ")}` };

/** Every problem with a draft, as sentences. Empty means it can be recorded. */
export function draftProblems(draft) {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) return ["it is not a JSON object"];
  return [
    ...Object.entries(DRAFT).filter(([k, ok]) => !ok(draft[k])).map(([k]) => `${k} must be ${SAID[k] ?? "text"}`),
    ...Object.keys(draft).filter((k) => !Object.hasOwn(DRAFT, k)).map((k) => `${JSON.stringify(k)} is not a field`),
  ];
}

const ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const fileOf = (root, id) => resolveInRoot(root, `${IMPOSSIBLE_REL}/${id}.json`);
const slugOf = (task) => task.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48).replace(/-$/, "") || "task";

function readEntry(root, id) {
  const e = readJson(fileOf(root, id));
  const ok = e && e.id === id && isText(e.task) && ["open", "closed"].includes(e.status) && Array.isArray(e.runs);
  if (!ok) throw new Error(`${IMPOSSIBLE_REL}/${id}.json is not a recorded failure`);
  return e;
}

/** Every entry, oldest first. `[]` with no store. A file that does not read as one throws, by name. */
export function readEntries(root) {
  const dir = resolveInRoot(root, IMPOSSIBLE_REL);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort(byText).map((f) => {
    const id = f.slice(0, -5);
    if (!ID.test(id)) throw new Error(`${IMPOSSIBLE_REL}/${f} is not named like a recorded failure`);
    return readEntry(root, id);
  });
}

/** The entries no later run has closed, oldest first. */
export const openEntries = (root) => readEntries(root).filter((e) => e.status === "open");

const put = (root, entry, flag) => writeFileSync(fileOf(root, entry.id), `${JSON.stringify(entry, null, 2)}\n`, { flag });

/**
 * Write one failure down: `{ entry, path, ignored }`. `keep` is `"commit"` or `"private"`, required for the
 * first entry and refused later, when the store has its answer. `ignored` is what `.gitignore` gained.
 */
export function recordFailure(root, draft, { keep = null, policy, env = process.env, today = stamp() } = {}) {
  const problems = draftProblems(draft);
  if (problems.length) refuse(`Nothing was written: ${problems.join("; ")}.`);
  const dir = resolveInRoot(root, IMPOSSIBLE_REL);
  const first = !existsSync(dir);
  if (first && !["commit", "private"].includes(keep)) {
    refuse(`Nothing was written. This is the first recorded failure here, and entries quote code and test output. Ask whether ${IMPOSSIBLE_REL}/ is committed for the team (--commit) or kept on this machine (--private).`);
  }
  if (!first && keep) refuse(`Nothing was written. ${IMPOSSIBLE_REL}/ exists, so that was decided already. Leave out --${keep}.`);
  assertPublishedFields(draft, { policy, env });

  let ignored = [];
  if (first && keep === "private") {
    ignored = ensureGitignored(root, [`${IMPOSSIBLE_REL}/`], MARKER);
  }
  mkdirSync(dir, { recursive: true });
  const base = `${today}-${slugOf(draft.task)}`;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const entry = { id, date: today, status: "open", ...Object.fromEntries(Object.keys(DRAFT).map((k) => [k, draft[k]])), runs: [] };
    try {
      put(root, entry, "wx");
    } catch (e) {
      if (e.code === "EEXIST") continue;
      throw e;
    }
    return { entry, path: `${IMPOSSIBLE_REL}/${id}.json`, ignored };
  }
}

/**
 * Add what a later run did. A pass closes the entry; a failure keeps it open and must say why again,
 * because "it failed" with last month's diagnosis is not a finding.
 */
export function addRun(root, id, { passed, model, diagnosis = null, note = null }, { policy, env = process.env, today = stamp() } = {}) {
  if (!ID.test(id) || !existsSync(fileOf(root, id))) refuse(`No recorded failure is called ${id}.`);
  const entry = readEntry(root, id);
  if (entry.status === "closed") refuse(`${id} is closed already.`);
  if (!isText(model)) refuse("Name the model that ran it (--model).");
  if (!passed && !(Object.hasOwn(DIAGNOSES, diagnosis ?? "") && isText(note))) {
    refuse(`A run that failed needs a new diagnosis (--diagnosis ${Object.keys(DIAGNOSES).join("|")}) and a sentence on it (--note).`);
  }
  const run = { date: today, model, result: passed ? "passed" : "failed", ...(passed ? {} : { diagnosis }), ...(isText(note) ? { note } : {}) };
  assertPublishedFields(run, { policy, env });
  const next = { ...entry, status: passed ? "closed" : "open", runs: [...entry.runs, run] };
  put(root, next, "w");
  return next;
}

/** One entry as a line for a person, with what its last run said. */
export function entryLine(e) {
  const last = e.runs.at(-1) ?? e;
  return `${e.date}  ${e.id}  ${e.task} (${last.diagnosis}, ${last.model}${e.runs.length ? `, tried again ${last.date}` : ""})`;
}

