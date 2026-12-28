#!/usr/bin/env node
// Does a context layer help an agent on repositories nobody built for the purpose? (#770)
//
//   node evals/harness/real.mjs --work <dir>              # what a run would start and its cost cap; starts nothing
//   node evals/harness/real.mjs --work <dir> --prepare    # clone, install, and prove each task: tests fail before, pass after
//   node evals/harness/real.mjs --work <dir> --capture    # paid: let /setup-repo write the layer of each repository
//   node evals/harness/real.mjs --work <dir> --run        # paid: the sessions
//   node evals/harness/real.mjs --work <dir> --report     # the table, from the sessions on disk
//
// Three arms. `none` has no instruction file, `own` the files the project keeps, `cortex` what /setup-repo wrote
// with nobody to answer it. A repository that keeps none has no `own` arm. Every session gets a fresh copy of the
// tree before the change, as one commit, so the fix is not in its history, and it has no web tools. The project's own
// tests for the change are the only judge. A session that hits a limit is scored on the tree it left.
//
// The rule for reading it is in READING, and was fixed before the first session.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseResult, spawnClaude } from "../claude.mjs";
import { REPOS, TASKS } from "./real-tasks.mjs";
import { PROMPTS, captureArgs } from "./capture.mjs";
import { SESSION_ENV, instructionFilesAbove } from "./run.mjs";

const CORTEX = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MODEL = "claude-sonnet-5-6";
export const EFFORT = "medium";
export const REPEATS = 2;
export const SESSION_USD = 1;
export const CAPTURE_USD = 4;
/** No session starts once the ones on disk have cost this much. */
export const RUN_USD = 30;
const TIMEOUT_MS = 12 * 60 * 1000;
const AT_ONCE = 4;
/** What each arm keeps of the project's instruction files. */
export const OWN = { h3: ["AGENTS.md", "CLAUDE.md"] };
export const armsOf = (repo) => (OWN[repo] ? ["none", "own", "cortex"] : ["none", "cortex"]);

/** Fixed before the first session. A lead this small on this many tasks can be chance, so it is only called a lead. */
export const READING = "An arm leads when it passes at least 3 more sessions than `none` on the same tasks. Otherwise no benefit is shown. Cost is the mean of a session.";

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
const LAYER = /(^|\/)(AGENTS|CLAUDE|GEMINI|CONTEXT)\.md$|^docs\/adr\/|^\.claude\/rules\//;

/** The sessions of a run, interleaved so that drift reaches every arm of a task alike. */
export function schedule(tasks = TASKS, repeats = REPEATS) {
  const out = [];
  for (let repeat = 1; repeat <= repeats; repeat++) for (const t of tasks) for (const arm of armsOf(t.repo)) out.push({ task: t.id, arm, repeat });
  return out;
}

/** The tree before a task's change, as a repository of one commit, with the arm's instruction files. */
function buildTree(work, task, arm, cwd) {
  const src = join(work, "src", task.repo);
  mkdirSync(cwd, { recursive: true });
  const tar = join(dirname(cwd), "tree.tar");
  git(src, "archive", "-o", tar, `${task.sha}^`);
  execFileSync("tar", ["-xf", basename(tar), "-C", basename(cwd)], { cwd: dirname(cwd) });
  rmSync(tar);
  if (arm !== "own") for (const f of OWN[task.repo] ?? []) rmSync(join(cwd, f), { force: true });
  if (arm === "cortex") cpSync(join(work, "layer", task.repo), cwd, { recursive: true });
  git(cwd, "init", "-q");
  git(cwd, "config", "user.email", "bench@example.com");
  git(cwd, "config", "user.name", "bench");
  git(cwd, "config", "maintenance.auto", "false");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "Start");
  symlinkSync(join(src, "node_modules"), join(cwd, "node_modules"), "junction");
}

// The link goes first: a recursive delete must never follow it into the shared install.
function dropTree(root, cwd) {
  try { unlinkSync(join(cwd, "node_modules")); } catch { try { rmSync(join(cwd, "node_modules")); } catch { /* never made */ } }
  if (!existsSync(join(cwd, "node_modules"))) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Whether the project's own tests for the change pass on this tree. */
function judge(work, task, cwd, { fix = false } = {}) {
  const src = join(work, "src", task.repo);
  const names = git(src, "diff", "--name-only", "--no-renames", "--diff-filter=d", `${task.sha}^`, task.sha).trim().split("\n");
  for (const f of names) {
    if (!fix && !/(^|\/)(tests?|__tests__)\/|\.(test|spec)\./.test(f)) continue;
    mkdirSync(dirname(join(cwd, f)), { recursive: true });
    writeFileSync(join(cwd, f), execFileSync("git", ["-C", src, "show", `${task.sha}:${f}`], { maxBuffer: 1 << 28 }));
  }
  const r = spawnSync(process.execPath, [...REPOS[task.repo].test, ...task.tests, "--coverage.enabled=false", "--typecheck.enabled=false"], { cwd, encoding: "utf8", timeout: 180000 });
  const line = /Tests\s+(.*)/.exec(`${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, ""))?.[1]?.trim() ?? null;
  return { pass: r.status === 0 && line !== null, tests: line };
}

async function inTree(work, task, arm, fn) {
  const root = mkdtempSync(join(tmpdir(), "cortex-real-"));
  const cwd = join(root, task.repo);
  try {
    buildTree(work, task, arm, cwd);
    return await fn(cwd);
  } finally {
    dropTree(root, cwd);
  }
}

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await fn(queue.shift()); }));
}

export function prepare(work) {
  mkdirSync(join(work, "src"), { recursive: true });
  for (const [name, r] of Object.entries(REPOS)) {
    const at = join(work, "src", name);
    if (!existsSync(at)) execFileSync("git", ["clone", "-q", "--single-branch", r.url, at], { stdio: "inherit" });
    if (!existsSync(join(at, "node_modules"))) spawnSync("npx", ["-y", ...r.install], { cwd: at, stdio: "ignore", shell: true });
  }
  return pool(TASKS, 3, (t) => inTree(work, t, "none", (cwd) => {
    const before = judge(work, t, cwd);
    const after = judge(work, t, cwd, { fix: true });
    console.log(`${!before.pass && after.pass ? "usable " : "BROKEN "} ${t.id}: before ${before.tests}; after ${after.tests}`);
  }));
}

const base = ["-p", "--model", MODEL, "--effort", EFFORT, "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--output-format", "json", "--disallowedTools", "WebFetch", "WebSearch"];
export const sessionArgs = () => [...base, "--disable-slash-commands", "--max-turns", "60", "--max-budget-usd", String(SESSION_USD), "--allowedTools", "Bash(node *)", "Bash(npx vitest *)", "Bash(npx vp *)", "Bash(npm test *)", "Bash(npx tsc *)", "Bash(git status *)", "Bash(git diff *)"];
export const promptOf = (task) => `${task.prompt}\n\nMake the change, with a test. \`${REPOS[task.repo].testHint}\` runs one test file. Nobody can answer a question.`;

async function claude(cwd, args, input, timeout = TIMEOUT_MS) {
  const r = parseResult(await spawnClaude({ args, cwd, env: { ...process.env, ...SESSION_ENV }, input, signal: AbortSignal.timeout(timeout) }));
  return { result: r, cost: r.total_cost_usd ?? null, turns: r.num_turns ?? null, ended: r.subtype ?? null };
}

/** The arguments the shop's own capture uses (capture.mjs), on this model and with a cost cap. */
const setupArgs = () => {
  const args = captureArgs("cortex", { repo: CORTEX });
  args[args.indexOf("--model") + 1] = MODEL;
  return [...args, "--max-budget-usd", String(CAPTURE_USD)];
};

/** One layer for each repository, from the oldest tree its tasks start from. */
export async function capture(work) {
  await pool(Object.keys(REPOS), 2, async (name) => {
    const tasks = TASKS.filter((t) => t.repo === name);
    const oldest = tasks.map((t) => [Number(git(join(work, "src", name), "log", "-1", "--format=%ct", t.sha)), t]).sort((a, b) => a[0] - b[0])[0][1];
    await inTree(work, oldest, "none", async (cwd) => {
      const s = await claude(cwd, setupArgs(), PROMPTS.cortex, 2 * TIMEOUT_MS);
      // The path-scoped rules are a command's to write, and Claude Code refuses .claude/ to an unattended session.
      spawnSync(process.execPath, [join(CORTEX, "index", "cortex-area-rules.mjs"), cwd, "--write"]);
      const files = git(cwd, "ls-files", "-mo", "--exclude-standard").trim().split("\n").filter((f) => LAYER.test(f) && existsSync(join(cwd, f)));
      rmSync(join(work, "layer", name), { recursive: true, force: true });
      for (const f of files) cpSync(join(cwd, f), join(work, "layer", name, f));
      writeFileSync(join(work, `layer-${name}.json`), JSON.stringify({ name, from: `${oldest.sha}^`, cortex: git(CORTEX, "rev-parse", "HEAD").trim(), model: MODEL, cost: s.cost, turns: s.turns, ended: s.ended, files }, null, 2));
      console.log(`${name}: ${files.length} files, $${s.cost?.toFixed(2)}, ${s.turns} turns, ${s.ended}: ${files.join(" ")}`);
    });
  });
}

export async function run(work) {
  const above = instructionFilesAbove(tmpdir());
  if (above.length) throw new Error(`an instruction file above the temp folder would load in every arm: ${above.join(", ")}`);
  const dir = join(work, "sessions");
  mkdirSync(dir, { recursive: true });
  const file = (s) => join(dir, `r${s.repeat}-${s.task}-${s.arm}.json`);
  await pool(schedule().filter((s) => !existsSync(file(s))), AT_ONCE, async (s) => {
    const spent = readRows(work).reduce((n, r) => n + (r.cost ?? 0), 0);
    if (spent >= RUN_USD) return void console.log(JSON.stringify({ ...s, failed: `not started: $${spent.toFixed(2)} spent, the cap is $${RUN_USD}` }));
    const task = TASKS.find((t) => t.id === s.task);
    await inTree(work, task, s.arm, async (cwd) => {
      try {
        const c = await claude(cwd, sessionArgs(), promptOf(task));
        const row = { ...s, ...judge(work, task, cwd), cost: c.cost, turns: c.turns, ended: c.ended, minutes: Math.round((c.result.duration_ms ?? 0) / 6000) / 10 };
        writeFileSync(file(s), JSON.stringify({ ...row, denied: c.result.permission_denials?.length ?? 0, said: c.result.result }, null, 2));
        console.log(JSON.stringify(row));
      } catch (e) {
        console.log(JSON.stringify({ ...s, failed: e.message })); // no file, so the next --run tries it again
      }
    });
  });
}

/** `rows` as the table and its reading. Each arm is compared with `none` on the repositories that have it. */
export function report(rows) {
  const repoOf = (r) => TASKS.find((t) => t.id === r.task).repo;
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const lines = ["| Repository | Arm | Passed | Cost a session | Turns |", "|---|---|---|---|---|"];
  const sum = (rs) => ({ n: rs.length, pass: rs.filter((r) => r.pass).length, cost: mean(rs.map((r) => r.cost ?? 0)), turns: mean(rs.map((r) => r.turns ?? 0)) });
  for (const repo of Object.keys(REPOS)) for (const arm of armsOf(repo)) {
    const s = sum(rows.filter((r) => r.arm === arm && repoOf(r) === repo));
    lines.push(`| ${repo} | ${arm} | ${s.pass} of ${s.n} | $${s.cost.toFixed(2)} | ${s.turns.toFixed(1)} |`);
  }
  lines.push("");
  for (const arm of ["own", "cortex"]) {
    const repos = new Set(rows.filter((r) => r.arm === arm).map(repoOf));
    const a = sum(rows.filter((r) => r.arm === arm));
    const none = sum(rows.filter((r) => r.arm === "none" && repos.has(repoOf(r))));
    if (!a.n || !none.n) continue;
    const lead = a.pass - none.pass;
    const said = a.n !== none.n ? "not comparable: the arms have different numbers of sessions" : lead >= 3 ? "leads" : lead <= -3 ? "trails" : "no benefit shown";
    lines.push(`- \`${arm}\` against \`none\`: ${a.pass} and ${none.pass} of ${a.n}, ${said}; cost ${none.cost ? `${a.cost >= none.cost ? "+" : ""}${Math.round(100 * (a.cost / none.cost - 1))}%` : "unknown"}.`);
  }
  return `${lines.join("\n")}\n\n${READING}`;
}

export const readRows = (work) => readdirSync(join(work, "sessions")).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(join(work, "sessions", f), "utf8")));

async function main(argv) {
  const at = argv.indexOf("--work");
  const work = at === -1 ? null : resolve(argv[at + 1] ?? "");
  const act = argv.filter((a, i) => i !== at && i !== at + 1);
  if (!work || act.length > 1 || (act[0] && !["--prepare", "--capture", "--run", "--report"].includes(act[0]))) {
    console.error("usage: node evals/harness/real.mjs --work <dir> [--prepare | --capture | --run | --report]");
    return 1;
  }
  if (process.env.CI && ["--capture", "--run"].includes(act[0])) {
    console.error("a paid run is refused in CI");
    return 1;
  }
  if (act[0] === "--prepare") await prepare(work);
  else if (act[0] === "--capture") await capture(work);
  else if (act[0] === "--run") await run(work);
  else if (act[0] === "--report") console.log(report(readRows(work)));
  else {
    const n = schedule().length;
    console.log(`${n} sessions: ${TASKS.length} tasks, ${REPEATS} times, in each arm its repository has. ${MODEL}, ${EFFORT} effort.`);
    console.log(`At most $${RUN_USD} for the sessions, $${SESSION_USD} for one, and $${Object.keys(REPOS).length * CAPTURE_USD} for the captures. Nothing was started.`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
