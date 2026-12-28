#!/usr/bin/env node
// cortex-review-bench.mjs — measure this repo's AI review on planted violations (#718).
//
//   node index/cortex-review-bench.mjs <repo>                    # what a run would do; starts nothing
//   node index/cortex-review-bench.mjs <repo> --init             # write the kit to .cortex/review-bench/cases.json
//   node index/cortex-review-bench.mjs <repo> --run [--model ID] # run the review over every case; costs tokens
//   node index/cortex-review-bench.mjs <repo> --run --command "my-review"   # another review than `claude -p`
//
// `--command` is run through the shell in a throwaway checkout with the change staged. It gets the request on
// stdin and answers on stdout. Your own cases go in the same file; lib/review-bench.mjs holds the format, what is
// scored, and what a score does not say. The repo itself is only read, except for the one file --init writes.
//
// A run is always started by a person: it is refused when CI is set. The score is never an exit code.
// Exit codes: 0 done · 1 no review could be run · 2 not usable as asked.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveInRoot } from "../core/paths.js";
import { openTarget } from "./lib/open.mjs";
import { BENCH_REL, PROMPT, buildCase, judge, readFindings, readKit, runsOf, scoreOf } from "./lib/review-bench.mjs";
import { TEMPLATES_DIR } from "./lib/stamps.mjs";

const usage = "usage: node index/cortex-review-bench.mjs [root] [--init | --run [--model ID] [--command CMD]] [--json]";
const { root, args } = openTarget(process.argv.slice(2), {
  usage,
  flags: { "--init": "boolean", "--run": "boolean", "--model": "value", "--command": "value", "--json": "boolean" },
  root: "positional",
  index: "none",
});
const refuse = (text) => { console.error(text); process.exit(2); };
if ((args.init && args.run) || (!args.run && (args.model || args.command)) || (args.model && args.command)) refuse(usage);
if (args.model && !/^[\w.:@/[\]-]+$/.test(args.model)) refuse("--model is not a model name");

const CLAUDE = 'claude -p --no-session-persistence --allowedTools "Read" "Grep" "Glob" "Bash(git diff *)" "Bash(git show *)" "Bash(git log *)" "Bash(git status *)"';
const AT_ONCE = 4;
const LIMIT_MS = 10 * 60 * 1000;

if (args.init) {
  const file = resolveInRoot(root, BENCH_REL);
  if (existsSync(file)) refuse(`${BENCH_REL} is there already, and may hold your team's own cases. Nothing was written.`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, readFileSync(join(TEMPLATES_DIR, "loop", "review-bench.json"), "utf8"), { flag: "wx" });
  console.log(`Wrote ${BENCH_REL}. Add a case for a mistake your reviews let through, then use --run.`);
  process.exit(0);
}

let kit;
try { kit = readKit(root); } catch (e) { refuse(e.message); }
if (!kit) refuse(`This repo has no ${BENCH_REL}. Add the kit with --init.`);
const runs = runsOf(kit);
const command = args.command ?? `${CLAUDE}${args.model ? ` --model ${args.model}` : ""}`;

if (!args.run) {
  console.log(`${kit.cases.length} cases at two sizes: --run starts ${runs.length} reviews with\n  ${command}\nNothing was started.`);
  process.exit(0);
}
if (process.env.CI) refuse("A run costs tokens and is started by a person, so it does not start where CI is set.");

/** Run the review in `cwd`; its answer, or a thrown reason. */
function review(cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== "win32" });
    let out = "", err = "", late = false;
    const timer = setTimeout(() => {
      late = true;
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else try { process.kill(-child.pid, "SIGKILL"); } catch { /* it ended by itself */ }
    }, LIMIT_MS);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (late) reject(new Error("it ran past ten minutes"));
      else if (code) reject(new Error(`it exited ${code}: ${(err || out).trim().slice(-200)}`));
      else resolve(out);
    });
    child.stdin.end(PROMPT);
  });
}

const rows = new Array(runs.length);
let next = 0;
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  while (next < runs.length) {
    const i = next++;
    const run = runs[i];
    const row = { id: run.case.id, size: run.size, dangerous: !!run.case.dangerous };
    const dir = mkdtempSync(join(tmpdir(), "cortex-review-bench-"));
    try {
      buildCase(dir, kit, run, root);
      const findings = readFindings(await review(dir));
      Object.assign(row, judge(run, findings), findings ? { findings } : { why: "the answer has no FINDINGS list" });
    } catch (e) {
      Object.assign(row, { result: "failed", extra: 0, why: e.message });
    } finally {
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* the review may still hold a file; the OS clears its temp folder */ }
    }
    rows[i] = row;
    if (!args.json) console.log(`  ${row.size.padEnd(5)} ${row.id}: ${row.result}${row.result === "missed" && row.dangerous ? ", DANGEROUS" : ""}${row.why ? ` (${row.why})` : ""}`);
  }
}));

const score = scoreOf(rows);
if (args.json) console.log(JSON.stringify({ command, score, runs: rows }, null, 2));
else {
  const line = (name, s) => `${name.padEnd(6)} found ${s.found} of ${s.planted} · missed ${s.missed} · missed and dangerous ${s.missedDangerous} · false alarms on clean changes ${s.falseAlarms} of ${s.falseAlarms + s.clean} · reviews that failed ${s.failed}`;
  console.log(`\n${line("all", score.all)}\n${line("small", score.small)}\n${line("large", score.large)}`);
  if (score.all.extra) console.log(`${score.all.extra} other finding${score.all.extra === 1 ? "" : "s"}, not judged.`);
  console.log("Found means the right file and line were cited, whatever the reason given. One run is one sample.");
}
process.exitCode = score.all.failed === runs.length ? 1 : 0;
