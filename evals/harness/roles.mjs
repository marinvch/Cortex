#!/usr/bin/env node
// Does the agent team cost less, and do as well, when some roles run on a cheaper model? (#725)
//
//   node evals/harness/roles.mjs --dry    # no model: print what would run
//   node evals/harness/roles.mjs --run    # the measurement: 2 tasks, 2 arms, 2 repeats; 8 paid sessions
//
// Both arms get the same repo (the harness's with-arm), the same team roles from templates/team/, the same
// task and the same lead model. `uniform` leaves the roles without a `model:` key, so each runs on the lead's
// model. `split` gives the Tester and the Implementer the cheaper one. accept.mjs decides every result with a
// command. A session in which a role ran on another model than its arm says is not counted.
//
// It leaves out the plan's debate and the Tester's edit hook: neither differs between the arms. Records go to
// .cortex/evals/roles/<run>/, which is gitignored. docs/adr/0037 holds what was measured. Never in CI.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseResult, spawnClaude } from "../claude.mjs";
import { accept } from "./accept.mjs";
import { FIXTURE_NAME, buildFixture, sessionDiff } from "./fixture.mjs";
import { SESSION_ENV, classify } from "./run.mjs";
import { promptFor, taskById } from "./tasks.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LEAD = "claude-opus-5-6";
export const CHEAPER = "claude-sonnet-5-6";
export const ARMS = { uniform: {}, split: { tester: CHEAPER, implementer: CHEAPER } };
export const ROLES = ["architect", "tester", "implementer", "reviewer"];
const TASKS = ["cancel", "revenue"];
const REPEATS = 2;
const MAX_BUDGET_USD = 8; // for one session; a session that reaches it is a failed call, not a result
const TIMEOUT_MS = 25 * 60 * 1000;

const VALUES = { SCOPED_BRIEFS: "   The routing table in `AGENTS.md` names the scoped briefs.", ADR_DIR: "docs/adr", TEST_CMD: "npm test", RUN: "npm test", TEST_PATHS: "`test/`" };

/** One role as this arm stamps it: filled in, without its hook, and with the arm's model. */
export function roleFile(role, model) {
  let text = readFileSync(join(REPO, "templates", "team", `${role}.md`), "utf8").replace(/\r\n/g, "\n");
  text = text.replace(/\{\{(\w+)\}\}/g, (m, k) => VALUES[k] ?? m).replace(/^hooks:\n(?: .*\n)+/m, "");
  return model ? text.replace(/^(name: .*\n)/m, `$1model: ${model}\n`) : text;
}

export const promptOf = (task) => `Do this task with the agents in .claude/agents/, and write no code or tests yourself. In order: \`architect\` returns a short plan, \`tester\` writes the failing test, \`implementer\` makes it pass, \`reviewer\` checks the result. Send what the reviewer finds wrong back to \`implementer\` once. Nobody can answer a question, so decide what the repository settles and go on.

The task: ${promptFor(task)}`;

const args = () => [
  "-p", "--model", LEAD, "--effort", "medium", "--permission-mode", "acceptEdits", "--permission-prompts", "none",
  "--allowedTools", "Agent", "Bash(node *)", "Bash(npm test)", "Bash(npm test *)", "Bash(npm run *)", "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)",
  "--setting-sources", "project,local", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
  "--max-turns", "60", "--max-budget-usd", String(MAX_BUDGET_USD), "--output-format", "json",
];

async function session(dir, taskId, arm, repeat) {
  const root = mkdtempSync(join(tmpdir(), "cortex-roles-"));
  const cwd = join(root, FIXTURE_NAME);
  const row = { task: taskId, arm, repeat };
  const started = Date.now();
  try {
    buildFixture(cwd, { arm: "with" });
    mkdirSync(join(cwd, ".claude", "agents"), { recursive: true });
    for (const role of ROLES) writeFileSync(join(cwd, ".claude", "agents", `${role}.md`), roleFile(role, ARMS[arm][role]));
    const result = parseResult(await spawnClaude({ args: args(), cwd, env: { ...process.env, ...SESSION_ENV }, input: promptOf(taskById(taskId)), signal: AbortSignal.timeout(TIMEOUT_MS) }));
    const c = classify(result, { model: LEAD });
    const models = Object.fromEntries(Object.entries(result.modelUsage ?? {}).map(([m, u]) => [m, { cost: u.costUSD, out: u.outputTokens }]));
    Object.assign(row, { cost: result.total_cost_usd, turns: result.num_turns, models });
    const cheap = Object.keys(models).some((m) => m.startsWith(CHEAPER));
    if (c.kind === "failed") Object.assign(row, { kind: "failed", reason: c.reason });
    else if (cheap !== (arm === "split")) Object.assign(row, { kind: "failed", reason: `the roles did not run as the ${arm} arm says` });
    else Object.assign(row, { kind: "scored", verdict: await accept(taskId, cwd) });
    writeFileSync(join(dir, `r${repeat}-${taskId}-${arm}.json`), JSON.stringify({ ...row, result, diff: sessionDiff(cwd) }, null, 2));
  } catch (e) {
    Object.assign(row, { kind: "failed", reason: e.message });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  row.minutes = Math.round((Date.now() - started) / 6000) / 10;
  console.log(JSON.stringify(row));
  return row;
}

async function main(argv) {
  if (argv.length !== 1 || !["--dry", "--run"].includes(argv[0])) { console.error("usage: node evals/harness/roles.mjs --dry | --run"); return 2; }
  if (argv[0] === "--dry") {
    console.log(`${TASKS.length} tasks × ${Object.keys(ARMS).length} arms × ${REPEATS} repeats, lead ${LEAD}, at most $${MAX_BUDGET_USD} a session`);
    for (const [arm, models] of Object.entries(ARMS)) console.log(`  ${arm}: ${ROLES.map((r) => `${r} on ${models[r] ?? "the lead's model"}`).join(", ")}`);
    return 0;
  }
  if (process.env.CI) { console.error("A model run never happens in CI."); return 2; }
  const dir = join(REPO, ".cortex", "evals", "roles", new Date().toISOString().replace(/[-:]|\.\d+/g, ""));
  mkdirSync(dir, { recursive: true });
  const rows = [];
  // One repeat of everything at a time, its arms together, so what drifts during a run reaches both.
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
    rows.push(...await Promise.all(TASKS.flatMap((t) => Object.keys(ARMS).map((arm) => session(dir, t, arm, repeat)))));
  }
  for (const arm of Object.keys(ARMS)) {
    const scored = rows.filter((r) => r.arm === arm && r.kind === "scored");
    const cost = scored.reduce((a, r) => a + r.cost, 0);
    console.log(`${arm}: passed ${scored.filter((r) => r.verdict.pass).length} of ${scored.length}, $${(cost / (scored.length || 1)).toFixed(2)} a session, ${rows.filter((r) => r.arm === arm).length - scored.length} not counted`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
