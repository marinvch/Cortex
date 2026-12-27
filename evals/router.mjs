#!/usr/bin/env node
// router.mjs — does Claude Code's own router reach a ritual from what a person types?
//
//   node evals/router.mjs setup-repo --model claude-sonnet-5             # one ritual: every prompt, three sessions each
//   node evals/router.mjs setup-repo merge-work --model <id> --record    # and write evals/baselines/router.json
//   node evals/router.mjs --all --model <id> --record                    # every ritual a model may invoke
//   node evals/router.mjs --write setup-repo                             # no model: only write the cases, to read them
//   node evals/router.mjs --show                                         # no model: the recorded numbers
//
// triggers.mjs counts the words a description shares with a prompt. This measures the other half: it
// turns the same prompts (evals/triggers/<ritual>.json) into cases for `claude plugin eval`, which
// starts a real session with only this plugin loaded, and counts the sessions in which the ritual was
// invoked. The cases are generated into evals/router/, which is gitignored, and never committed: one
// list of what people type, not two.
//
// What the number is: a ceiling. The session has no other plugin, no user skill and no CLAUDE.md to
// compete with. It says the ritual was chosen. It does not say the ritual did its job.
//
// It is run by hand, on your own login, with the model named, and never in CI. It gates nothing.
// Design: docs/specs/2026-10-09-plugin-eval-design.md. How to read it: evals/README.md.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readRituals } from "./triggers.mjs";
import { spawnClaude } from "./claude.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The eval directory, below the plugin root as `--eval-dir` requires. */
export const EVAL_DIR = "evals/router";
export const RUNS = 3;
// The invocation happens in the first turn. Later turns are paid for and not graded.
export const MAX_TURNS = 2;
const CONCURRENCY = 3;
const TOOLS = ["Read", "Glob", "Grep", "Skill"];

const at = (root, rel) => join(root, ...rel.split("/"));
const quoteRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

// ── the cases ─────────────────────────────────────────────────────────────────────────────────────

// A `tool_used` grader on the Skill tool, in the form the docs give. It costs nothing: it is read
// from the transcript. `never` asks that the ritual was not invoked at all.
const grader = (ritual, { never = false } = {}) => [
  "---",
  "type: tool_used",
  "tool: Skill",
  // Single quotes: YAML takes a backslash in them as written, and doubles a quote to hold one.
  `input_match: '"skill"\\s*:\\s*"(?:[\\w-]+:)?${quoteRegex(ritual).replace(/'/g, "''")}"'`,
  ...(never ? ["min: 0", "max: 0"] : []),
  "---",
  "",
].join("\n");

const promptFile = (prompt) => `---\nmax_turns: ${MAX_TURNS}\nallowed_tools: [${TOOLS.join(", ")}]\n---\n\n${prompt}\n`;

/**
 * The cases for one ritual, from its trigger file: `[{ name, kind, prompt, owner?, files }]`, where
 * `files` maps a path under the eval directory to its text. Pure: it writes nothing.
 */
export function casesFor(ritual, { reach = [], elsewhere = [] }) {
  const one = (kind, i, prompt, graders, extra = {}) => {
    const name = `${ritual}--${kind}-${i + 1}`;
    const files = { [`${name}/prompt.md`]: promptFile(prompt) };
    for (const [g, text] of Object.entries(graders)) files[`${name}/graders/${g}.md`] = text;
    return { name, kind, prompt, ...extra, files };
  };
  return [
    ...reach.map((p, i) => one("reach", i, p, { fired: grader(ritual) })),
    ...elsewhere.map((e, i) => one("elsewhere", i, e.prompt, { "owner-fired": grader(e.owner), "not-fired": grader(ritual, { never: true }) }, { owner: e.owner })),
  ];
}

const triggersOf = (root, ritual) => JSON.parse(readFileSync(at(root, `evals/triggers/${ritual}.json`), "utf8"));

/** Write the cases of these rituals, and nothing else, into the eval directory. */
export function writeCases(root, rituals) {
  const dir = at(root, EVAL_DIR);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const cases = rituals.flatMap((ritual) => casesFor(ritual, triggersOf(root, ritual)).map((c) => ({ ritual, ...c })));
  for (const c of cases) {
    for (const [rel, text] of Object.entries(c.files)) {
      const file = at(dir, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }
  return cases;
}

// ── the run ───────────────────────────────────────────────────────────────────────────────────────

// One arm: a firing grader cannot pass without the plugin, so a second arm would only cost. The
// report stays on this machine. `--trust-plugin` because `--json` cannot stop to ask; it is right
// here only because the plugin is always the checkout this file sits in, and no flag names another.
export function evalArgs({ model, json }) {
  return ["plugin", "eval", ".", "--eval-dir", EVAL_DIR, "--ablation", "none", "--runs", String(RUNS), "-j", String(CONCURRENCY),
    "--model", model, "--no-publish", "--trust-plugin", "--json", json];
}

// Every firing run is cut at MAX_TURNS, and the command reports that as the run's error and grades it
// anyway. Any other error means the session was not a measurement.
const TURN_CAP = /maximum number of turns/i;

export class NotMeasured extends Error {}

/**
 * Fired and total runs per prompt, from the document `claude plugin eval --json` writes. Throws
 * NotMeasured when the suite is partial, a case is missing, a run ended on anything but the turn cap
 * (a rate limit scores 0 there, and would read as a ritual that stopped firing), or a run holds no
 * verdict for a grader. A field this does not know is ignored.
 */
export function readResult(doc, cases) {
  if (doc?.schemaVersion !== 1) throw new NotMeasured(`the result is schemaVersion ${doc?.schemaVersion}, and this reads 1`);
  if (doc.partial) throw new NotMeasured(`the suite did not finish (${doc.partialReason ?? "no reason given"})`);
  const byName = new Map((doc.cases ?? []).map((c) => [c.name, c]));
  const problems = [];
  const rows = cases.map((c) => {
    const runs = byName.get(c.name)?.arms?.with ?? [];
    if (runs.length !== RUNS) problems.push(`${c.name}: ${runs.length} run(s), and a measurement is ${RUNS}`);
    const count = (name) => runs.filter((r, i) => {
      const g = (r.graders ?? []).find((x) => x.name === name);
      if (typeof g?.passed !== "boolean") problems.push(`${c.name}, run ${i + 1}: no verdict from ${name}`);
      return g?.passed === true;
    }).length;
    runs.forEach((r, i) => {
      if (r.aborted) problems.push(`${c.name}, run ${i + 1}: aborted`);
      else if (r.error && !TURN_CAP.test(String(r.error))) problems.push(`${c.name}, run ${i + 1}: ${String(r.error).slice(0, 200)}`);
    });
    const row = { ritual: c.ritual, kind: c.kind, prompt: c.prompt, runs: runs.length };
    if (c.kind === "reach") return { ...row, fired: count("fired") };
    const kept = count("not-fired");
    return { ...row, owner: c.owner, ownerFired: count("owner-fired"), fired: runs.length - kept };
  });
  if (problems.length) throw new NotMeasured(problems.join("\n"));
  return { rows, claudeVersion: doc.claudeVersion ?? null, costUsd: doc.costUsd ?? null, durationSeconds: doc.durationSeconds ?? null };
}

// ── the record ────────────────────────────────────────────────────────────────────────────────────

const recordFile = (root) => at(root, "evals/baselines/router.json");
const readRecord = (root) => (existsSync(recordFile(root)) ? JSON.parse(readFileSync(recordFile(root), "utf8")) : {});

/** One entry per ritual, replacing that ritual's last one. The description's hash says what was measured. */
export function record(root, result, { model, date }) {
  const all = readRecord(root);
  const described = new Map(readRituals(root).map((r) => [r.name, r.description]));
  for (const ritual of new Set(result.rows.map((r) => r.ritual))) {
    all[ritual] = {
      model, claudeVersion: result.claudeVersion, recordedAt: date, descriptionSha256: sha256(described.get(ritual) ?? ""),
      prompts: result.rows.filter((r) => r.ritual === ritual).map(({ ritual: _, ...row }) => row),
    };
  }
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)));
  mkdirSync(dirname(recordFile(root)), { recursive: true });
  writeFileSync(recordFile(root), JSON.stringify(sorted, null, 2) + "\n");
}

export function renderRows(rows) {
  return rows.map((r) => (r.kind === "reach"
    ? `  ${r.fired}/${r.runs}  reached it          ${r.prompt}`
    : `  ${r.ownerFired}/${r.runs}  reached /${r.owner}${r.fired ? `, and ${r.fired}/${r.runs} reached this one` : ""}   ${r.prompt}`)).join("\n");
}

function show(root, log) {
  const all = readRecord(root);
  const described = new Map(readRituals(root).map((r) => [r.name, r.description]));
  if (!Object.keys(all).length) log("nothing is recorded yet");
  for (const [ritual, e] of Object.entries(all)) {
    const stale = !described.has(ritual) ? "  — no such ritual now" : sha256(described.get(ritual)) === e.descriptionSha256 ? "" : "  — its description has changed since";
    log(`/${ritual} · ${e.model} · Claude Code ${e.claudeVersion} · ${e.recordedAt.slice(0, 10)}${stale}`);
    log(renderRows(e.prompts));
  }
}

// ── the CLI ───────────────────────────────────────────────────────────────────────────────────────

const USAGE = "usage: node evals/router.mjs <ritual>... | --all  --model <id> [--record]   ·   --write <ritual>...   ·   --show";

function parse(argv) {
  const o = { rituals: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--all", "--record", "--write", "--show"].includes(a)) o[a.slice(2)] = true;
    else if (a === "--model") {
      o.model = argv[++i];
      if (!o.model || o.model.startsWith("--")) throw new Error(`--model needs a value. ${USAGE}`);
    } else if (a.startsWith("--")) throw new Error(`unknown flag ${a}. ${USAGE}`);
    else o.rituals.push(a.replace(/^\//, ""));
  }
  return o;
}

// `call({ args, cwd })` starts the CLI. It is injected so no test needs the `claude` binary.
export async function main(argv, deps = {}) {
  const { root = REPO, log = console.log, error = console.error, now = () => new Date() } = deps;
  let o;
  try { o = parse(argv); } catch (e) { error(e.message); return 2; }
  if (o.show) { show(root, log); return 0; }

  const known = readRituals(root).map((r) => r.name);
  const rituals = o.all ? known : [...new Set(o.rituals)];
  if (!rituals.length) { error(USAGE); return 2; }
  const unknown = rituals.filter((r) => !known.includes(r));
  if (unknown.length) { error(`not a ritual a model may invoke: ${unknown.join(", ")}`); return 2; }

  if (o.write) {
    const cases = writeCases(root, rituals);
    log(`wrote ${cases.length} case(s) under ${EVAL_DIR}/`);
    return 0;
  }
  // Checked before anything is written. The default model changes without notice, so a number
  // without one cannot be compared with the last.
  if (!o.model) { error(`name the model with --model, so two measurements can be compared. ${USAGE}`); return 2; }
  if (process.env.CI) { error("a model run never happens in CI — run it on your own machine; CI runs `node evals/run.mjs --check`"); return 2; }

  const cases = writeCases(root, rituals);
  const json = `${EVAL_DIR}/result.json`;
  log(`${rituals.length} ritual(s), ${cases.length} prompt(s), ${cases.length * RUNS} sessions of at most ${MAX_TURNS} turns on ${o.model}, on your login`);
  const call = deps.call ?? (({ args, cwd }) => spawnClaude({ args, cwd }));
  let result;
  try {
    // The exit code is not read: 1 is also what the command answers when a ritual did not fire.
    const run = await call({ args: evalArgs({ model: o.model, json }), cwd: root });
    if (!existsSync(at(root, json))) throw new NotMeasured(`claude plugin eval exited ${run?.code} and wrote no result: ${String(run?.stderr || run?.stdout || "").trim().slice(-400)}`);
    result = readResult(JSON.parse(readFileSync(at(root, json), "utf8")), cases);
  } catch (e) {
    if (!(e instanceof NotMeasured) && !(e instanceof SyntaxError)) throw e;
    error(`not a measurement: ${e.message}`);
    return 1;
  }
  for (const ritual of rituals) {
    log(`/${ritual}`);
    log(renderRows(result.rows.filter((r) => r.ritual === ritual)));
  }
  log(`Claude Code ${result.claudeVersion}${result.costUsd === null ? "" : ` · $${result.costUsd.toFixed(2)} at list price`}${result.durationSeconds === null ? "" : ` · ${Math.round(result.durationSeconds)}s`}`);
  if (o.record) {
    record(root, result, { model: o.model, date: now().toISOString() });
    log("recorded evals/baselines/router.json");
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
