#!/usr/bin/env node
// Does the model still need this instruction? Some sentences in a skill are there because a model once
// failed without them. crutches.json labels them: the sentence, the failure it covers, and how to see
// whether the failure still happens. This compares the skill with and without one sentence.
//
//   node evals/crutch.mjs [<id>] [--model <id>]        # no model: the comparison from recorded results
//   node evals/crutch.mjs <id> --model <id> --run      # paid: both texts over the skill's test tasks, twice 14 calls
//   node evals/crutch.mjs <id> --model <id> --run --record   # and append the result to crutches.json
//
// It never removes anything. "no longer needed" is evidence to attach to a proposal, which is an
// ordinary change to the skill with its own re-measured baseline.
//
// The label is here and not beside the sentence, because a note in a skill's text is read by the model,
// costs context in every session, and would demand a new baseline. `text` ties the two together: a
// test fails when the sentence is reworded or removed and its label is not.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_EFFORT, DROP_LIMIT, HARD_DROP_LIMIT, claudeCall, runTasks, skillBody } from "./run.mjs";
import { SKILLS, SKILL_FILES } from "./skills.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = join(REPO, "evals", "crutches.json");
export const VERDICTS = { needed: "still needed", unneeded: "no longer needed", unknown: "unknown" };

const readLabels = (file = FILE) => JSON.parse(readFileSync(file, "utf8"));

// The sentence as a pattern: a line wrap in the file is a space in the label.
const patternOf = (text) => new RegExp(text.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "g");

/** The body without the labelled sentence. Throws unless it is there exactly once. */
export function withoutText(body, text) {
  const found = [...body.matchAll(patternOf(text))].length;
  if (found !== 1) throw new Error(`the labelled text is in the file ${found} times, not once`);
  return body.replace(patternOf(text), "");
}

/** What is wrong with a list of labels. Empty when each names its failure and how to observe it. */
export function labelProblems(labels, { root = REPO } = {}) {
  const problems = [];
  const seen = new Set();
  for (const c of labels) {
    const at = c.id || "(no id)";
    if (!c.id || seen.has(c.id)) problems.push(`${at}: every label needs an id of its own`);
    seen.add(c.id);
    for (const [key, what] of [["text", "the instruction it is about"], ["failure", "the model failure it covers"], ["observe", "how to see whether the failure still happens"], ["documented", "where the failure was seen"]]) {
      if (typeof c[key] !== "string" || c[key].trim().split(/\s+/).length < 3) problems.push(`${at}: \`${key}\` does not say ${what}`);
    }
    if (!SKILLS[c.eval]) { problems.push(`${at}: \`eval\` is no skill in skills.mjs, so nothing can run it with and without the text`); continue; }
    if (c.file !== (SKILL_FILES[c.eval] ?? `skills/${c.eval}/SKILL.md`)) { problems.push(`${at}: \`file\` is not the text the ${c.eval} eval measures`); continue; }
    const file = join(root, ...c.file.split("/"));
    if (!existsSync(file)) { problems.push(`${at}: ${c.file} does not exist`); continue; }
    if (c.text) try { withoutText(skillBody(readFileSync(file, "utf8")), c.text); } catch (e) { problems.push(`${at}: ${e.message} (${c.file}). Update the label with the text, or drop both`); }
  }
  return problems;
}

/**
 * What one result says. "Still needed" uses the limits that refuse a baseline. "No longer needed" asks
 * that leaving the text out cost at most one task, which is what one text does against itself.
 * Anything between is unknown, and so is a skill that fails with the text too.
 */
export function verdictOf(result) {
  if (!result) return { verdict: VERDICTS.unknown, why: "no recorded result with and without it" };
  const e = 1e-9, one = 1 / result.n + 0.001;
  const hard = result.with.hard - result.without.hard, soft = result.with.soft - result.without.soft;
  const cost = `without it, hard fell ${hard.toFixed(3)} and soft ${soft.toFixed(3)} on ${result.n} tasks`;
  if (hard > HARD_DROP_LIMIT + e || soft > DROP_LIMIT + e) return { verdict: VERDICTS.needed, why: cost };
  if (result.with.hard < 1 - HARD_DROP_LIMIT) return { verdict: VERDICTS.unknown, why: `${cost}, but the skill fails too often with it to tell` };
  if (hard <= one + e && soft <= one + e) return { verdict: VERDICTS.unneeded, why: `${cost}, no more than one task. Run it again before proposing to remove it` };
  return { verdict: VERDICTS.unknown, why: `${cost}: more than one task and less than the alarm` };
}

/** The newest result for a model, or the newest of all when no model is named. */
export const latest = (label, model) => label.results.filter((r) => !model || r.model === model).sort((a, b) => (a.date < b.date ? 1 : -1))[0] ?? null;

export function render(label, model) {
  const r = latest(label, model);
  const { verdict, why } = verdictOf(r);
  const line = (name, x) => `  ${name.padEnd(8)} hard ${x.hard.toFixed(3)}  soft ${x.soft.toFixed(3)}`;
  return [
    `${label.id} · ${label.file}`,
    `  covers:  ${label.failure}`,
    `  observe: ${label.observe}`,
    ...(r ? [`  recorded ${r.date} · ${r.model} · ${r.effort} · ${r.n} tasks`, line("with", r.with), line("without", r.without)] : [`  recorded: nothing${model ? ` for ${model}` : ""}`]),
    `  ${verdict}: ${why}`,
  ].join("\n");
}

const mean = (xs) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000;

export async function main(argv, deps = {}) {
  const { log = console.log, error = console.error, file = FILE, root = REPO, now = () => new Date() } = deps;
  const usage = "usage: node evals/crutch.mjs [<id>] [--model <id>] [--run [--record]]";
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--run" || a === "--record") o[a.slice(2)] = true;
    else if (a === "--model" && argv[i + 1] && !argv[i + 1].startsWith("--")) o.model = argv[++i];
    else if (!a.startsWith("--") && !o.id) o.id = a;
    else { error(usage); return 2; }
  }
  const labels = readLabels(file);
  const label = labels.find((c) => c.id === o.id);
  if (o.id && !label) { error(`no label ${o.id}: it is one of ${labels.map((c) => c.id).join(", ")}`); return 2; }
  if (!o.run) {
    if (o.record) { error("only a --run can be recorded: a result is never typed"); return 2; }
    log((label ? [label] : labels).map((c) => render(c, o.model)).join("\n\n"));
    return 0;
  }
  // The default model changes, and a re-check is about one model by name.
  if (!label || !o.model) { error(`a run needs one label and a --model. ${usage}`); return 2; }
  if (!deps.call && process.env.CI) { error("a model run never happens in CI — run it on your own machine"); return 2; }

  const tasks = JSON.parse(readFileSync(join(root, "evals", "data", label.eval, "test", "tasks.json"), "utf8"));
  const body = skillBody(readFileSync(join(root, ...label.file.split("/")), "utf8"));
  const fill = SKILLS[label.eval].system ?? ((b) => b);
  const call = deps.call ?? claudeCall({ model: o.model, effort: DEFAULT_EFFORT });
  const result = { date: now().toISOString().slice(0, 10), model: o.model, effort: DEFAULT_EFFORT, n: tasks.length };
  for (const [name, text] of [["without", withoutText(body, label.text)], ["with", body]]) {
    log(`${label.id} · ${name} the text · ${tasks.length} tasks · ${o.model}`);
    const scored = await runTasks({ tasks, system: fill(text), call });
    const failed = scored.filter((r) => r.failed);
    if (failed.length) { error(`stopped: ${failed.length} model call(s) failed, and a failed call is not a measurement (${failed[0].reason})`); return 1; }
    result[name] = { hard: mean(scored.map((r) => r.hard)), soft: mean(scored.map((r) => r.soft)) };
  }
  result.source = `node evals/crutch.mjs ${label.id} --run`;
  label.results.push(result);
  log(render({ ...label, results: [result] }));
  if (o.record) { writeFileSync(file, JSON.stringify(labels, null, 2) + "\n"); log("recorded in evals/crutches.json"); }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
