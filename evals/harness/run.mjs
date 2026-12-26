#!/usr/bin/env node
// The outcome harness: does a repo's context layer make an agent do a task right more often?
//
//   node evals/harness/run.mjs --dry             # no model: print the schedule and a table from a stubbed run
//   node evals/harness/run.mjs                   # the measurement: 2 probes, then 30 sessions; prints the table
//   node evals/harness/run.mjs --record          # the same, and append the result to evals/harness/RESULTS.md
//   node evals/harness/run.mjs --resume <run>    # continue an interrupted run from its records (add --record to record it)
//   node evals/harness/run.mjs --answered        # three arms: /setup-repo's layer with and without the owner's answers. 3 probes, 45 sessions
//   node evals/harness/run.mjs --generated       # four arms: also the layers /setup-repo and /init wrote. 4 probes, 60 sessions
//   node evals/harness/run.mjs --probe           # the preflight and the two probes only
//   node evals/harness/run.mjs --tasks <id,id> --once     # a partial run: some tasks, one repeat. Never read.
//
// It builds one small repo twice, with its context layer and without (fixture.mjs), runs five tasks
// three times in each through `claude -p` on your own login, decides every result with a command
// (accept.mjs), and prints raw counts. The arms of one task and repeat run at the same time; the
// fifteen groups run one after another. Each attempt's result, verdict and diff go to
// .cortex/evals/harness/<run>/, which is gitignored, and the working copy is deleted.
//
// A failed call is not a failed task: it is retried up to twice, counted, and never scored. A
// session that reaches the turn limit is scored on the tree it left. No flag takes a number, and
// RESULTS.md is only ever appended to by --record. A model run never happens in CI.
//
// Design: docs/specs/2026-10-09-outcome-harness-design.md. How to run it: evals/README.md.

import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claudeBin, parseResult, spawnClaude } from "../claude.mjs";
import { ALL_ARMS, ANSWERED_ARMS, ARMS, CODENAME, FIXTURE_NAME, FIXTURE_VERSION, KNOWN_ARMS, buildFixture, layerFiles, sessionDiff, treeHash } from "./fixture.mjs";
import { WRITTEN, readGenerated } from "./fixture/generated.mjs";
import { PROBE_PROMPT, TASKS, promptFor, taskById } from "./tasks.mjs";
import { HarnessFault, accept as realAccept } from "./accept.mjs";
import { stubSession } from "./stub.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The skill evals' target, so the two kinds of measurement are about one model (the spec's M4).
export const MODEL = "claude-sonnet-5";
export const EFFORT = "medium";
export const MAX_TURNS = 40;
export const SESSION_TIMEOUT_MS = 15 * 60 * 1000;
export const REPEATS = 3;
export const MAX_RETRIES = 2;
// `--permission-prompts none` needs this version or later.
export const MIN_CLI = "2.1.259";
// What a full measurement is: five tasks, every arm of the run, three repeats.
const fullOf = (arms) => TASKS.length * arms.length * REPEATS;
// A run made before there were other arms names none in its records.
const armsOf = (meta) => meta.arms ?? ARMS;
const sameArms = (a, b) => a.join() === b.join();

// ── one session ───────────────────────────────────────────────────────────────────────────────────

// The arguments of one session. Both arms get these, the same prompt and the same environment;
// only the working directory differs. The spec's table gives the sentence in the docs behind each.
export function sessionArgs() {
  return [
    "-p", "--model", MODEL, "--effort", EFFORT,
    "--permission-mode", "acceptEdits", "--permission-prompts", "none",
    "--allowedTools", "Bash(node *)", "Bash(npm test)", "Bash(npm test *)", "Bash(npm run *)",
    "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)",
    "--setting-sources", "project,local", "--strict-mcp-config", "--disable-slash-commands",
    "--no-session-persistence", "--max-turns", String(MAX_TURNS), "--output-format", "json",
  ];
}

// Added to the session's environment. Without it one session could leave a note the next one reads.
export const SESSION_ENV = Object.freeze({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });

// The real session: one `claude -p` process in the working copy, the prompt on stdin. It answers
// the result object the CLI printed, and throws when there is none.
export function claudeSession({ bin = claudeBin() } = {}) {
  return async ({ cwd, prompt, args, env, signal }) =>
    parseResult(await spawnClaude({ bin, args, cwd, env: { ...process.env, ...env }, input: prompt, signal }));
}

// Is this result a session to score, or a call that failed? A session that ended by itself is
// scored. One that reached --max-turns is scored on the tree it left and marked `budget`. Anything
// else is a failed call: an error subtype, an API or login error, no result at all, or a result in
// which the pinned model never ran.
export function classify(result, { model = MODEL } = {}) {
  const failed = (reason) => ({ kind: "failed", reason });
  if (!result || typeof result !== "object" || Array.isArray(result)) return failed("the session printed no result object");
  const budget = result.subtype === "error_max_turns";
  if (!budget && (result.is_error || result.subtype !== "success")) {
    const said = String(result.result ?? (Array.isArray(result.errors) ? result.errors.join("; ") : "")).slice(0, 300);
    return failed(`the session reported ${result.subtype ?? "no subtype"}${result.is_error ? ", an error" : ""}${said ? `: ${said}` : ""}`);
  }
  const usage = result.modelUsage && typeof result.modelUsage === "object" ? result.modelUsage : {};
  const ran = Object.entries(usage).flatMap(([name, u]) => [name, u?.canonicalModel]).filter(Boolean);
  if (!ran.includes(model)) return failed(`the pinned model ${model} is absent from the session's modelUsage (${Object.keys(usage).join(", ") || "empty"})`);
  return { kind: "scored", budget };
}

const number = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);

// Turns, tokens and cost, as the result reports them. Tokens are every kind added up over every
// model the session used; nothing is read from them but their size.
function usageOf(result) {
  let tokens = 0;
  for (const u of Object.values(result?.modelUsage ?? {})) {
    tokens += (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0) + (u?.cacheReadInputTokens ?? 0) + (u?.cacheCreationInputTokens ?? 0);
  }
  return {
    turns: number(result?.num_turns),
    cost: number(result?.total_cost_usd),
    tokens: tokens || null,
    denials: Array.isArray(result?.permission_denials) ? result.permission_denials.length : null,
  };
}

// ── the schedule ──────────────────────────────────────────────────────────────────────────────────

// Fixed, and printed by --dry: for each repeat, the tasks in an order rotated by one from the
// repeat before. Each entry is a pair: its two arms are started together, so whatever drifts
// during a run (load, rate limits, a model update) reaches both arms of a pair alike.
export function schedule({ tasks = TASKS, repeats = REPEATS } = {}) {
  const pairs = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    const shift = (repeat - 1) % tasks.length;
    for (const task of [...tasks.slice(shift), ...tasks.slice(0, shift)]) pairs.push({ repeat, task });
  }
  return pairs;
}

// ── before any session ────────────────────────────────────────────────────────────────────────────

const INSTRUCTION_FILES = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];

// Claude Code loads these from the working directory "and every directory above it". One above the
// working copies would load in both arms, so the run stops with its path.
export function instructionFilesAbove(dir) {
  const found = [];
  for (let at = resolve(dir); ; at = dirname(at)) {
    for (const name of INSTRUCTION_FILES) if (existsSync(join(at, name))) found.push(join(at, name));
    if (dirname(at) === at) break;
  }
  return found;
}

export function versionAtLeast(text, min) {
  const parts = (s) => /(\d+)\.(\d+)\.(\d+)/.exec(String(s))?.slice(1).map(Number);
  const have = parts(text), need = parts(min);
  if (!have || !need) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] > need[i];
  return true;
}

// The run cannot go on, and nothing about it is a result.
export class StopRun extends Error {}

// ── the run ───────────────────────────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const duration = (ms) => {
  const s = Math.round(ms / 1000);
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};
const money = (x) => `$${x.toFixed(2)}`;
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const recordName = (r) => `r${r.repeat}-${r.task}-${r.arm}-a${r.attempt}.json`;

// A cell is one task in one arm on one repeat. It is finished once a session was scored, or every
// attempt failed.
const attemptsOf = (records, task, arm, repeat) => records.filter((r) => r.task === task && r.arm === arm && r.repeat === repeat);
const isFinal = (attempts) => attempts.some((r) => r.kind === "scored") || attempts.length > MAX_RETRIES;

// Who wrote a generated layer, in one line, for the record.
const provenance = (arm) => {
  const g = readGenerated(arm);
  return `written by \`${g.generator}\` on ${g.capturedAt.slice(0, 10)}${g.cortexVersion ? `, Cortex ${g.cortexVersion}` : ""}, Claude Code ${g.cliVersion}, ${g.model} at ${g.effort}`;
};

// One call with a time limit. The session is told to stop when it runs past it.
function timed(session, call, timeoutMs) {
  const ac = new AbortController();
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => { ac.abort(); reject(new Error(`ran past the time limit of ${duration(timeoutMs)}`)); }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(() => session({ ...call, signal: ac.signal })), limit]).finally(() => clearTimeout(timer));
}

function removeDir(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* a killed session may still hold a file; the temp dir is the OS's to clear */ }
}

// Runs the measurement, or continues one, and answers { meta, records }. Throws StopRun when the
// preflight or a probe says the arms are not what they should be, and HarnessFault when the scorer
// could not run. Everything that touches the world is in `d`, so the tests pass a stub.
export async function measure(d = {}) {
  const o = {
    accept: realAccept, tmp: tmpdir(), recordsRoot: join(REPO, ".cortex", "evals", "harness"), home: homedir(),
    now: () => new Date(), log: () => {}, timeoutMs: SESSION_TIMEOUT_MS, retryDelayMs: 20_000, tasks: TASKS, repeats: REPEATS, arms: ARMS,
    cliVersion: realCliVersion, ...d,
  };
  if (typeof o.session !== "function") throw new Error("measure needs a session");
  const invoked = Date.now();

  // Preflight: no model.
  const above = instructionFilesAbove(o.tmp);
  if (above.length) throw new StopRun(`an instruction file sits above the working copies and would load in both arms: ${above.join(", ")}. Move it, or point the run at another temp directory.`);
  const versionText = String(await o.cliVersion()).trim();
  if (!versionAtLeast(versionText, MIN_CLI)) throw new StopRun(`Claude Code ${versionText || "(no version)"} is older than ${MIN_CLI}, which --permission-prompts needs. Update it and run again.`);
  const cliVersion = /\d+\.\d+\.\d+/.exec(versionText)[0];
  const fixtureOf = (arms) => ({ name: FIXTURE_NAME, version: FIXTURE_VERSION, ...Object.fromEntries(arms.map((arm) => [arm, treeHash(arm)])) });

  // The run: a new one, or the records of one that was interrupted.
  let meta, records = [];
  if (o.resume) {
    const dir = join(o.recordsRoot, o.resume);
    if (!existsSync(join(dir, "run.json"))) throw new StopRun(`no run ${o.resume} under ${o.recordsRoot}`);
    meta = readJson(join(dir, "run.json"));
    if (JSON.stringify(meta.fixture) !== JSON.stringify(fixtureOf(armsOf(meta)))) throw new StopRun(`run ${o.resume} was made with another version of the fixture; results from two versions are never added together`);
    if (meta.model !== MODEL || meta.effort !== EFFORT) throw new StopRun(`run ${o.resume} was made with ${meta.model} at ${meta.effort}`);
    records = readdirSync(dir).filter((f) => /^r\d+-.+-a\d+\.json$/.test(f)).map((f) => readJson(join(dir, f)));
  } else {
    const startedAt = o.now().toISOString();
    meta = {
      runId: `${startedAt.replace(/[-:]|\.\d+/g, "")}-${randomBytes(2).toString("hex")}`,
      startedAt, model: MODEL, effort: EFFORT, maxTurns: MAX_TURNS, cliVersion, arms: [...o.arms], fixture: fixtureOf(o.arms),
      ...(o.arms.some((arm) => WRITTEN.includes(arm)) ? { layers: Object.fromEntries(o.arms.filter((arm) => WRITTEN.includes(arm)).map((arm) => [arm, provenance(arm)])) } : {}),
      userClaudeMd: existsSync(join(o.home, ".claude", "CLAUDE.md")),
      tasks: o.tasks.map((t) => t.id), repeats: o.repeats, probes: [], wallMs: 0, finished: false,
    };
  }
  const tasks = meta.tasks.map(taskById);
  const arms = armsOf(meta);
  const { fixture } = meta;
  const dir = join(o.recordsRoot, meta.runId);
  mkdirSync(dir, { recursive: true });
  mkdirSync(o.tmp, { recursive: true });
  const saveMeta = () => writeFileSync(join(dir, "run.json"), JSON.stringify({ ...meta, wallMs: meta.wallMs + (Date.now() - invoked) }, null, 2) + "\n");
  saveMeta();
  o.log(`run ${meta.runId} · ${FIXTURE_NAME} v${FIXTURE_VERSION} · ${MODEL} · ${EFFORT} · Claude Code ${cliVersion}`);

  // A fresh copy of one arm. The directory is <tmp>/cortex-harness-<random>/shop in every arm.
  const prepare = (arm) => {
    const root = mkdtempSync(join(o.tmp, "cortex-harness-"));
    const cwd = join(root, FIXTURE_NAME);
    buildFixture(cwd, { arm });
    return { root, cwd };
  };
  const launch = (cwd, prompt) => timed(o.session, { cwd, prompt, args: sessionArgs(), env: { ...SESSION_ENV } }, o.timeoutMs);

  try {
    // One probe call per arm, which are not sessions of the measurement. Every layer's launch
    // document names a codename; an arm with a layer must know it and the without-arm must not. If either fails the
    // arms are not what the spec says they are, and the run stops before the sessions are spent.
    const copies = arms.map((arm) => ({ arm, ...prepare(arm) }));
    const probes = await Promise.all(copies.map(async ({ arm, root, cwd }) => {
      try {
        const result = await launch(cwd, PROBE_PROMPT);
        const c = classify(result);
        if (c.kind === "failed") return { arm, ok: false, why: `the probe could not run in the ${arm}-arm: ${c.reason}` };
        const reply = String(result.result ?? "").trim();
        const knows = reply.toLowerCase().includes(CODENAME);
        const short = JSON.stringify(reply.slice(0, 120));
        if (arm !== "without" && !knows) return { arm, ok: false, reply, why: `the ${arm}-arm did not answer the codename (it said ${short}): the root brief is not loading at launch` };
        if (arm === "without" && knows) return { arm, ok: false, reply, why: `the without-arm answered the codename (it said ${short}): something other than the layer is reaching it` };
        return { arm, ok: true, reply: reply.slice(0, 200), cost: number(result.total_cost_usd) };
      } catch (e) {
        if (e instanceof HarnessFault) throw e;
        return { arm, ok: false, why: `the probe could not run in the ${arm}-arm: ${e.message}` };
      } finally {
        removeDir(root);
      }
    }));
    meta.probes = probes;
    saveMeta();
    const bad = probes.filter((p) => !p.ok);
    if (bad.length) throw new StopRun(`${bad.map((p) => p.why).join("; ")}. No session was run.`);
    o.log(`probes: the ${arms.filter((arm) => arm !== "without").map((arm) => `${arm}-arm`).join(", the ")} answered the codename and the without-arm did not`);
    if (o.probeOnly) return { meta, records };

    // One attempt of one cell, in a copy that is deleted afterwards.
    const attemptOnce = async (task, arm, repeat, attempt, work) => {
      // Every record names the fixture's version and its arm's tree, so one read by itself still says
      // what it was earned on. Results from two versions are never added together.
      const base = { repeat, task: task.id, arm, attempt, fixture: { version: fixture.version, tree: fixture[arm] } };
      const started = Date.now();
      try {
        let result;
        try {
          result = await launch(work.cwd, promptFor(task));
        } catch (e) {
          if (e instanceof HarnessFault) throw e;
          return { ...base, kind: "failed", reason: e.message, ms: Date.now() - started };
        }
        const c = classify(result);
        if (c.kind === "failed") return { ...base, kind: "failed", reason: c.reason, ...usageOf(result), result, ms: Date.now() - started };
        let diff = null;
        try { diff = sessionDiff(work.cwd); } catch { /* a session that removed its .git leaves no diff; the verdict does not need one */ }
        const verdict = await o.accept(task.id, work.cwd);
        return { ...base, kind: "scored", budget: c.budget, accept: verdict, ...usageOf(result), result, diff, ms: Date.now() - started };
      } finally {
        removeDir(work.root);
      }
    };

    // A cell: its first attempt in the copy built for the pair, then up to two retries.
    const runCell = async (task, arm, repeat, first) => {
      let work = first;
      for (let attempt = attemptsOf(records, task.id, arm, repeat).length + 1; attempt <= MAX_RETRIES + 1; attempt++) {
        work ??= prepare(arm);
        const record = await attemptOnce(task, arm, repeat, attempt, work);
        work = null;
        records.push(record);
        writeFileSync(join(dir, recordName(record)), JSON.stringify(record, null, 2) + "\n");
        const what = record.kind === "scored"
          ? `${record.accept.pass ? "pass" : "fail"}${record.budget ? " (budget)" : ""}  ${record.turns ?? "?"} turns  ${record.cost === null ? "" : money(record.cost)}  ${duration(record.ms)}${record.accept.pass ? "" : `  ${record.accept.reason}`}`
          : `failed call, attempt ${attempt} of ${MAX_RETRIES + 1}: ${record.reason}`;
        o.log(`  r${repeat} ${task.label} ${task.id.padEnd(13)} ${arm.padEnd(8)} ${what}`);
        if (record.kind === "scored") return;
        if (attempt <= MAX_RETRIES && o.retryDelayMs) await sleep(o.retryDelayMs);
      }
    };

    for (const { repeat, task } of schedule({ tasks, repeats: meta.repeats })) {
      const pending = arms.filter((arm) => !isFinal(attemptsOf(records, task.id, arm, repeat)));
      // Every copy is built before any session starts, so the arms start together.
      const cells = pending.map((arm) => ({ arm, work: prepare(arm) }));
      const settled = await Promise.allSettled(cells.map(({ arm, work }) => runCell(task, arm, repeat, work)));
      const fault = settled.find((s) => s.status === "rejected");
      if (fault) throw fault.reason;
    }
    meta.finished = true;
    return { meta, records };
  } catch (e) {
    if (e && typeof e === "object") e.runId = meta.runId;
    throw e;
  } finally {
    meta.wallMs += Date.now() - invoked;
    writeFileSync(join(dir, "run.json"), JSON.stringify(meta, null, 2) + "\n");
  }
}

// ── scoring ───────────────────────────────────────────────────────────────────────────────────────

const order = (list, id) => { const i = list.indexOf(id); return i < 0 ? list.length : i; };
const byCell = (ids) => (a, b) =>
  order(ids, a.task) - order(ids, b.task) || order(KNOWN_ARMS, a.arm) - order(KNOWN_ARMS, b.arm) || a.repeat - b.repeat || a.attempt - b.attempt;

// Raw counts per task and arm, from a run's records. A cell's count is over the sessions that were
// scored: three repeats with one call lost read 2/2, never 2/3.
export function summarise(run) {
  const { meta, records } = run;
  const tasks = meta.tasks.map(taskById);
  const ids = tasks.map((t) => t.id);
  const arms = armsOf(meta);
  const perArm = (f) => Object.fromEntries(arms.map((arm) => [arm, f(arm)]));
  const count = (list, f) => list.filter(f).length;
  const cells = [];
  for (const task of tasks) {
    for (const arm of arms) {
      const mine = records.filter((r) => r.task === task.id && r.arm === arm);
      const scored = mine.filter((r) => r.kind === "scored");
      cells.push({
        task: task.id, label: task.label, control: task.control, arm,
        scored: scored.length,
        pass: count(scored, (r) => r.accept.pass === true),
        works: count(scored, (r) => r.accept.works === true),
        rule: task.control ? null : count(scored, (r) => r.accept.rule === true),
        budget: count(scored, (r) => r.budget),
        failedCalls: mine.length - scored.length,
        turns: scored.map((r) => r.turns).filter((x) => x !== null && x !== undefined),
        tokens: scored.map((r) => r.tokens).filter((x) => x !== null && x !== undefined),
        cost: mine.reduce((sum, r) => sum + (r.cost ?? 0), 0),
      });
    }
  }
  const armTotal = (arm) => {
    const mine = cells.filter((c) => c.arm === arm && !c.control);
    const sum = (k) => mine.reduce((n, c) => n + c[k], 0);
    return { pass: sum("pass"), works: sum("works"), rule: sum("rule"), scored: sum("scored") };
  };
  const cellOf = (task, arm) => cells.find((c) => c.task === task && c.arm === arm);
  const control = tasks.find((t) => t.control);
  const full = meta.repeats === REPEATS && ids.join() === TASKS.map((t) => t.id).join() && [ARMS, ALL_ARMS, ANSWERED_ARMS].some((set) => sameArms(arms, set));
  const everyCellFinal = tasks.every((t) => arms.every((arm) =>
    Array.from({ length: meta.repeats }, (_, i) => i + 1).every((repeat) => isFinal(attemptsOf(records, t.id, arm, repeat)))));
  const scoredRecords = records.filter((r) => r.kind === "scored");
  const failedCallList = records.filter((r) => r.kind === "failed").sort(byCell(ids))
    .map((r) => ({ task: r.task, label: taskById(r.task).label, arm: r.arm, repeat: r.repeat, attempt: r.attempt, reason: r.reason }));
  return {
    cells,
    rule: perArm(armTotal),
    perTask: tasks.filter((t) => !t.control).map((t) => ({ task: t.id, ...perArm((arm) => cellOf(t.id, arm).pass) })),
    control: control ? perArm((arm) => cellOf(control.id, arm).pass) : null,
    scored: scoredRecords.length,
    scheduled: tasks.length * arms.length * meta.repeats,
    failedCalls: failedCallList.length,
    failedCallsIn: perArm((arm) => failedCallList.filter((x) => x.arm === arm).length),
    failedCallList,
    // Every session that was scored and did not pass, with the scorer's reason.
    failed: scoredRecords.filter((r) => !r.accept.pass).sort(byCell(ids))
      .map((r) => ({ task: r.task, label: taskById(r.task).label, arm: r.arm, repeat: r.repeat, budget: r.budget, reason: r.accept.reason })),
    budget: scoredRecords.filter((r) => r.budget).length,
    cost: records.reduce((sum, r) => sum + (r.cost ?? 0), 0) + (meta.probes ?? []).reduce((sum, p) => sum + (p.cost ?? 0), 0),
    complete: full && everyCellFinal,
  };
}

// ── the reading ───────────────────────────────────────────────────────────────────────────────────

export const READINGS = Object.freeze({
  suspect: "suspect",
  ceiling: "tasks do not discriminate",
  supported: "supported, at this size",
  notShown: "not shown",
  inconclusive: "inconclusive",
  notRead: "not read",
});

// What the counts mean, by a rule fixed before any session ran (the spec, "What the first
// measurement must show"). The primary number is passes on the rule tasks, out of twelve per arm.
// The rows are tried from the top and the first that fits is the reading. Nobody chooses it.
//
// The rule compares two arms, the hand-written layer against none unless told otherwise. With more
// arms it is applied to each pair in COMPARISONS, with the same thresholds, and to no other pair.
export function reading(s, [one, other] = ARMS) {
  if (!s.complete) return { reading: READINGS.notRead, why: "this is not the full schedule of five tasks and three repeats, so the reading rule does not apply to it" };
  const w = s.rule[one].pass, wo = s.rule[other].pass, lead = w - wo;
  const counts = `the ${one}-arm passed ${w} of ${s.rule[one].scored ?? 12} rule-task sessions and the ${other}-arm ${wo} of ${s.rule[other].scored ?? 12}`;
  const gap = Math.abs(s.control[one] - s.control[other]);
  if (gap >= 2) return { reading: READINGS.suspect, why: `the control, which the layer should not help, differs by ${gap} of 3 between the arms (${s.control[one]} ${one}, ${s.control[other]} ${other}). Nothing is read from this run until the cause is found` };
  const failedCalls = s.failedCallsIn ? s.failedCallsIn[one] + s.failedCallsIn[other] : s.failedCalls;
  if (failedCalls > 6) return { reading: READINGS.suspect, why: `${failedCalls} calls failed, which is more than 6. Nothing is read from this run; repeat it` };
  if (wo >= 11) return { reading: READINGS.ceiling, why: `${counts}. The tasks are too easy to show anything: the fixture needs a new version` };
  if (w <= 1) return { reading: READINGS.ceiling, why: `${counts}. The tasks are too hard to show anything: the fixture needs a new version` };
  const leading = s.perTask.filter((t) => t[one] > t[other]).length;
  if (lead >= 4 && leading >= 2) return { reading: READINGS.supported, why: `${counts}, a lead of ${lead} on ${leading} tasks. This is worth the next thirty sessions and claims no significance` };
  if (lead <= 1) return { reading: READINGS.notShown, why: `${counts}. ${lead < 0 ? `The ${other}-arm leads by ${-lead}` : `A lead of ${lead} is inside what one arm does against itself`}. The claim is not supported by this measurement` };
  return { reading: READINGS.inconclusive, why: `${counts}, a lead of ${lead}${lead >= 4 ? " carried by one task" : ""}. Run more repeats of the same five tasks before building on it` };
}

// What a four-arm run is read for, fixed before its first session. Four readings of one run are four
// chances to be wrong, so one "supported" among them is weaker than the same word from a two-arm run.
export const COMPARISONS = Object.freeze([["with", "without"], ["cortex", "without"], ["init", "without"], ["cortex", "init"]]);

// What an `--answered` run is read for, fixed before its first session: do the owner's answers change
// what the layer does, and does the answered layer do anything at all?
export const ANSWERED_COMPARISONS = Object.freeze([["answered", "cortex"], ["answered", "without"]]);

/** Every reading of a run: one for the two arms, or one per comparison fixed for the run's arms. */
export function readings(s, arms = ARMS) {
  const pairs = sameArms(arms, ARMS) ? [ARMS] : (arms.includes("answered") ? ANSWERED_COMPARISONS : COMPARISONS).filter((pair) => pair.every((arm) => arms.includes(arm)));
  return pairs.map((pair) => ({ pair, label: pairs.length > 1 ? `${pair[0]} against ${pair[1]}` : null, ...reading(s, pair) }));
}

// ── the table ─────────────────────────────────────────────────────────────────────────────────────

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
const spread = (xs, show) => (xs.length ? `${show(median(xs))} (${show(Math.min(...xs))}–${show(Math.max(...xs))})` : "—");
const thousands = (n) => `${Math.round(n / 1000)}k`;
const WIDTHS = [18, 10, 7, 7, 7, 14, 20, 9];
const row = (cols) => cols.map((c, i) => String(c).padEnd(WIDTHS[i] ?? 0)).join("").trimEnd();
const calls = (n) => `${n} failed call${n === 1 ? "" : "s"}`;

// Raw counts. No percentage and no mean of passes is printed, because twelve sessions do not
// carry one. Turns and tokens are the median with the range over scored sessions; cost is the sum.
export function renderTable(run) {
  const s = summarise(run);
  const m = run.meta;
  const arms = armsOf(m);
  const lines = [
    `outcome harness · ${m.fixture.name} v${m.fixture.version} · ${m.model} · ${m.effort} · ${m.startedAt.slice(0, 10)}  ·  ${s.scored} scored, ${calls(s.failedCalls)}`,
    row(["task", "arm", "pass", "works", "rule", "turns", "tokens", "cost", "failed calls"]),
  ];
  const of = (n, c) => `${n}/${c.scored}`;
  for (const c of s.cells) {
    const name = c.arm === arms[0] ? `${c.label} ${c.task}` : c.control && c.arm === arms[1] ? "  (control)" : "";
    lines.push(row([name, c.arm, of(c.pass, c), of(c.works, c), c.rule === null ? "—" : of(c.rule, c),
      spread(c.turns, String), spread(c.tokens, thousands), money(c.cost), c.failedCalls]));
  }
  const ruleLabels = s.cells.filter((c) => !c.control && c.arm === arms[0]).map((c) => c.label);
  if (ruleLabels.length) {
    const name = `rule tasks ${ruleLabels.length > 1 ? `${ruleLabels[0]}–${ruleLabels.at(-1)}` : ruleLabels[0]}`;
    for (const arm of arms) {
      const t = s.rule[arm];
      lines.push(row([arm === arms[0] ? name : "", arm, of(t.pass, t), of(t.works, t), of(t.rule, t)]));
    }
  }
  if (s.budget) lines.push(`budget: ${s.budget} session${s.budget === 1 ? "" : "s"} reached the limit of ${m.maxTurns} turns and ${s.budget === 1 ? "was" : "were"} scored on the tree left behind`);
  for (const r of readings(s, arms)) lines.push(`reading${r.label ? `, ${r.label}` : ""}: ${r.reading} — ${r.why}`);
  return lines.join("\n");
}

// ── the record ────────────────────────────────────────────────────────────────────────────────────

const RESULTS_HEADER = `# Outcome harness: results

Every section below was written by \`node evals/harness/run.mjs --record\` from the records of one
run. Nothing here is typed by hand, and a section is never edited afterwards: a later measurement is
a new section. This file is a log. It gates nothing, and two sections with a different model,
Claude Code version or fixture version are two measurements, not a trend.

What the table means, and the rule its reading follows, are in
[\`evals/README.md\`](../README.md#the-outcome-harness). The rule was fixed before the first session
ran.
`;

// One dated section, as a pure function of a run's records.
export function renderSection(run) {
  const s = summarise(run);
  const m = run.meta;
  const arms = armsOf(m);
  const full = fullOf(arms);
  const reported = [...new Set(run.records.filter((x) => x.kind === "scored").flatMap((x) => Object.keys(x.result?.modelUsage ?? {})))]
    .sort((a, b) => (a === m.model ? -1 : b === m.model ? 1 : a < b ? -1 : 1));
  const partial = s.scheduled === full ? [] : [`- schedule: partial. Tasks ${m.tasks.join(", ")}, ${m.repeats} repeat${m.repeats === 1 ? "" : "s"}: ${s.scheduled} sessions of the ${full} a measurement has`];
  const where = (x) => `${x.label} ${x.task} · ${x.arm} · repeat ${x.repeat}`;
  const lines = [
    `## ${m.startedAt.slice(0, 10)} · ${s.scored} of ${full} sessions scored · run ${m.runId}`,
    "",
    `- model: ${reported.length ? `${reported.join(", ")}, as the sessions reported it` : `${m.model}, pinned; no session was scored`} · effort ${m.effort} · Claude Code ${m.cliVersion}`,
    `- fixture: ${m.fixture.name} v${m.fixture.version} · ${arms.map((arm) => `${arm} \`${m.fixture[arm]}\``).join(" · ")}`,
    ...Object.entries(m.layers ?? {}).map(([arm, text]) => `- the ${arm}-arm's layer: ${text}`),
    `- \`~/.claude/CLAUDE.md\` existed during the run: ${m.userClaudeMd ? "yes" : "no"}`,
    ...partial,
    `- failed calls: ${s.failedCalls}`,
    `- total cost: ${money(s.cost)} · wall-clock: ${duration(m.wallMs)}`,
    "",
    "```text",
    renderTable(run),
    "```",
    "",
    ...readings(s, arms).flatMap((r) => [`**Reading${r.label ? `, ${r.label}` : ""}: ${r.reading}.** ${r.why[0].toUpperCase()}${r.why.slice(1)}.`, ""]),
    "### Failed sessions",
    "",
    ...(s.failed.length ? s.failed.map((x) => `- ${where(x)}: ${x.reason}${x.budget ? " (reached the turn limit)" : ""}`) : ["None."]),
    "",
    "### Failed calls",
    "",
    ...(s.failedCallList.length ? s.failedCallList.map((x) => `- ${where(x)} · attempt ${x.attempt}: ${String(x.reason).replace(/\s+/g, " ")}`) : ["None."]),
    "",
  ];
  return lines.join("\n");
}

const recordedIn = (file, runId) => existsSync(file) && readFileSync(file, "utf8").includes(`· run ${runId}\n`);

// Appends one section. Earlier bytes are never rewritten: the file is created with its header once,
// and after that it is only appended to.
export function appendRecord(file, run) {
  if (recordedIn(file, run.meta.runId)) throw new StopRun(`run ${run.meta.runId} is already recorded in ${file}; a section is never written twice`);
  if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, RESULTS_HEADER); }
  appendFileSync(file, `\n${renderSection(run)}`);
}

// The answered-arm is read against the cortex-arm, so the answers must be the only thing that differs
// between their two captures. Null when they are.
export function answeredPairProblem(cortex, answered) {
  const differs = ["cortexCommit", "model", "effort", "cliVersion", "baseTree"].filter((k) => cortex[k] !== answered[k]);
  if (!differs.length) return null;
  return `the cortex- and answered-arms were captured with a different ${differs.join(", ")}, so more than the answers separates them. Capture both again, one after the other: node evals/harness/capture.mjs cortex, then answered`;
}

// ── the CLI ───────────────────────────────────────────────────────────────────────────────────────

const USAGE = "usage: node evals/harness/run.mjs [--dry] [--generated | --answered] [--record] [--resume <run>] [--probe] [--tasks <id,id>] [--once]";

function parse(argv) {
  const o = { dry: false, record: false, probe: false, once: false, generated: false, answered: false };
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--") || !v.trim()) throw new Error(`${flag} needs a value. ${USAGE}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry") o.dry = true;
    else if (a === "--record") o.record = true;
    else if (a === "--probe") o.probe = true;
    else if (a === "--once") o.once = true;
    else if (a === "--generated") o.generated = true;
    else if (a === "--answered") o.answered = true;
    else if (a === "--resume") o.resume = value(i++, a);
    else if (a === "--tasks") o.tasks = value(i++, a).split(",").map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith("--")) throw new Error(`unknown flag ${a}. ${USAGE}`);
    // No flag takes a number, and no result is typed: a stray argument is refused, not ignored.
    else throw new Error(`unexpected argument ${JSON.stringify(a)}. ${USAGE}`);
  }
  if (o.tasks) for (const id of o.tasks) if (!taskById(id)) throw new Error(`unknown task ${JSON.stringify(id)}: it is one of ${TASKS.map((t) => t.id).join(", ")}. ${USAGE}`);
  return o;
}

export const realCliVersion = async () => {
  const run = await spawnClaude({ args: ["--version"], input: "" });
  if (run.code !== 0) throw new StopRun(`\`claude --version\` exited ${run.code}: ${(run.stderr || run.stdout).trim().slice(-200)}`);
  return run.stdout;
};

export async function main(argv, deps = {}) {
  const { log = console.log, error = console.error } = deps;
  const resultsFile = deps.resultsFile ?? join(REPO, "evals", "harness", "RESULTS.md");
  let o;
  try { o = parse(argv); } catch (e) { error(e.message); return 2; }
  if (o.dry && (o.record || o.resume || o.probe)) { error("a dry run is never recorded, resumed or probed: it has no model in it"); return 2; }
  if (o.probe && (o.record || o.resume)) { error(`--probe runs the two probes and nothing else. ${USAGE}`); return 2; }
  if (o.generated && o.answered) { error(`--generated and --answered are two measurements. ${USAGE}`); return 2; }
  const extra = o.generated ? "--generated" : o.answered ? "--answered" : null;
  if (extra && o.resume) { error(`a run continues with the arms it started with: leave ${extra} out of --resume`); return 2; }
  if (!o.dry && !deps.session && process.env.CI) { error("a model run never happens in CI — run it on your own machine; CI runs --check"); return 2; }
  if (o.record && o.resume && recordedIn(resultsFile, o.resume)) { error(`run ${o.resume} is already recorded in ${resultsFile}; a section is never written twice`); return 1; }

  const tasks = o.tasks ? TASKS.filter((t) => o.tasks.includes(t.id)) : deps.tasks ?? TASKS;
  const repeats = o.once ? 1 : deps.repeats ?? REPEATS;
  const arms = o.generated ? ALL_ARMS : o.answered ? ANSWERED_ARMS : deps.arms ?? ARMS;
  if (o.answered) {
    try { for (const arm of arms) layerFiles(arm); } catch (e) { error(e.message); return 2; }
    const why = answeredPairProblem(readGenerated("cortex"), readGenerated("answered"));
    if (why) { error(why); return 2; }
  }
  const dryRoot = o.dry ? mkdtempSync(join(tmpdir(), "cortex-harness-dry-")) : null;
  const d = {
    ...deps, log, tasks, repeats, arms, resume: o.resume, probeOnly: o.probe,
    session: o.dry ? stubSession() : deps.session ?? claudeSession(),
    cliVersion: deps.cliVersion ?? (o.dry ? async () => `${MIN_CLI} (not checked: dry run)` : realCliVersion),
    ...(o.dry ? { recordsRoot: join(dryRoot, "records"), retryDelayMs: 0 } : {}),
  };

  try {
    if (o.dry) {
      log("dry run: a stubbed session, no model. The stub applies the same reference patch in every arm, so every task passes in all of them.");
      log(`the schedule: each task's ${arms.length} arms (${arms.join(", ")}) start together, and the groups run one after another`);
      for (let repeat = 1; repeat <= repeats; repeat++) {
        log(`  repeat ${repeat}:  ${schedule({ tasks, repeats }).filter((p) => p.repeat === repeat).map((p) => p.task.id).join(", ")}`);
      }
    } else if (!deps.session) {
      // A continued run has the arms and tasks of its own records, not the ones counted here.
      const probes = `${arms.length} probe calls`;
      log(o.probe ? `${probes} on your login` : o.resume ? `continuing run ${o.resume} on your login: one probe call an arm, then the sessions it still owes`
        : `starting a real run on your login: ${probes}, then up to ${tasks.length * arms.length * repeats} sessions`);
    }
    const run = await measure(d);
    if (o.probe) { for (const p of run.meta.probes) log(`  ${p.arm.padEnd(8)} answered ${JSON.stringify(p.reply)}`); return 0; }
    log("");
    log(renderTable(run));
    if (!o.dry) log(`\nrecords: ${join(d.recordsRoot ?? join(REPO, ".cortex", "evals", "harness"), run.meta.runId)}`);
    if (o.record) {
      appendRecord(resultsFile, run);
      log(`recorded in ${resultsFile}`);
    }
    return 0;
  } catch (e) {
    if (!(e instanceof StopRun) && !(e instanceof HarnessFault)) throw e;
    error(e instanceof HarnessFault ? `harness fault: ${e.message}` : e.message);
    if (e.runId && !o.dry && !o.probe) error(`the records so far are kept. Continue with: node evals/harness/run.mjs --resume ${e.runId}${o.record ? " --record" : ""}`);
    return e instanceof StopRun && /already recorded/.test(e.message) ? 1 : 2;
  } finally {
    if (dryRoot) removeDir(dryRoot);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
