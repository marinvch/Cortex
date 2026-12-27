#!/usr/bin/env node
// Writes the context layer of a generated arm: one real session of the generator on the bare shop,
// and the documents it left.
//
//   node evals/harness/capture.mjs cortex    # /setup-repo of this checkout → fixture/generated/cortex.json
//   node evals/harness/capture.mjs answered  # the same, with the owner's answers → fixture/generated/answered.json
//   node evals/harness/capture.mjs init      # Claude Code's own /init      → fixture/generated/init.json
//
// An arm's layer has to be the same bytes in every session, so it is generated once, committed, and
// built from the file (fixture/generated.mjs). Capturing again is a new layer and a new measurement:
// run it when the generator changed, not because a layer reads badly. Keeping the best of several
// captures would measure the choosing.
//
// Both generators get the same tree, model, effort and limits. Only documents are kept, as in the
// hand-written layer; whatever else the session wrote is listed under `leftOut`. It runs on your own
// login, and never in CI.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claudeBin } from "../claude.mjs";
import { FIXTURE_NAME, FIXTURE_VERSION, buildFixture, fixtureFiles, listTree, treeHash } from "./fixture.mjs";
import { ANSWERS } from "./fixture/answers.mjs";
import { WRITTEN, filesSha256, generatedFile, isDocument, launchDocument } from "./fixture/generated.mjs";
import { EFFORT, MIN_CLI, MODEL, SESSION_ENV, classify, claudeSession, instructionFilesAbove, realCliVersion, versionAtLeast } from "./run.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAX_TURNS = 120;
const TIMEOUT_MS = 25 * 60 * 1000;

// What the user of each generator would type, plus the answers nobody is there to give. The cortex
// prompt takes the documents and nothing else, because the arms compare documents (the spec's M2),
// and it says nothing about the shop.
const SETUP = `/cortex:setup-repo

Nobody is here to answer, so these are my answers. Yes to creating \`.cortex/\`. In the one confirmation I pick the root brief with its shims, the glossary, the ADR directory, and a scoped brief for every area you propose. No to every other row: no verification block, review policy, workflow, hook, agent, skill, plugin, enrichment or memory. Write what I picked, check it, and close. Do not ask me anything.
`;

// The answered prompt is the cortex prompt and the owner's answers, so nothing else differs. The
// answers are in the prompt because a `-p` session cannot be asked. The last line is the yes that the
// ritual's playback of those answers would otherwise wait for.
export const PROMPTS = {
  cortex: SETUP,
  answered: `${SETUP}
My answers to your questions about this repo:

${ANSWERS.map((a, i) => `${i + 1}. ${a.question}. ${a.answer}`).join("\n")}

Yes to committing these answers as I wrote them.
`,
  init: "/init\n",
};

// `Read` under the checkout, for the ritual's own files and templates; a leading `//` is an absolute
// path in a permission rule, and on Windows the drive is its first folder.
const readRule = (dir) => `Read(//${dir.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase()).replace(/^\//, "")}/**)`;

const isRitual = (arm) => arm !== "init";

export function captureArgs(arm, { repo = REPO } = {}) {
  return [
    "-p", "--model", MODEL, "--effort", EFFORT, "--permission-mode", "acceptEdits", "--permission-prompts", "none",
    ...(isRitual(arm) ? ["--plugin-dir", repo] : []),
    "--allowedTools", "Skill", "Bash(node *)", "Bash(npm test)", "Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git ls-files *)",
    ...(isRitual(arm) ? [readRule(repo)] : []),
    "--setting-sources", "project,local", "--strict-mcp-config", "--no-session-persistence", "--max-turns", String(MAX_TURNS), "--output-format", "json",
  ];
}

const commit = () => spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout?.trim() || null;

/** What a session left, against the bare tree: the documents it added, and every other path it touched. */
export function harvest(dir) {
  const base = fixtureFiles("without");
  const text = (rel) => readFileSync(join(dir, ...rel.split("/")), "utf8").replace(/\r\n/g, "\n");
  const now = listTree(dir);
  const files = {}, leftOut = [];
  for (const rel of now) {
    if (rel in base) { if (text(rel) !== base[rel]) leftOut.push(`${rel} (changed)`); }
    else if (isDocument(rel)) files[rel] = text(rel);
    else leftOut.push(rel);
  }
  for (const rel of Object.keys(base)) if (!now.includes(rel)) leftOut.push(`${rel} (deleted)`);
  return { files, leftOut };
}

/** Machine paths in a layer. The file is committed to a public repo, and the path is gone by then. */
export function machinePaths(files, dirs) {
  const forms = dirs.flatMap((d) => [d, d.replace(/\\/g, "/"), d.replace(/\\/g, "\\\\"), d.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, x) => `/${x.toLowerCase()}`)]);
  return Object.entries(files).filter(([, t]) => forms.some((f) => t.toLowerCase().includes(f.toLowerCase()))).map(([rel]) => rel);
}

export async function main(argv, deps = {}) {
  const { log = console.log, error = console.error, tmp = tmpdir(), out = generatedFile, now = () => new Date(), cliVersion = realCliVersion } = deps;
  const [arm] = argv;
  if (argv.length !== 1 || !WRITTEN.includes(arm)) { error(`usage: node evals/harness/capture.mjs <${WRITTEN.join("|")}>`); return 2; }
  if (!deps.session && process.env.CI) { error("a model run never happens in CI — run it on your own machine; CI runs --check"); return 2; }
  const above = instructionFilesAbove(tmp);
  if (above.length) { error(`an instruction file sits above the working copy and would reach the generator: ${above.join(", ")}`); return 2; }
  const version = String(await cliVersion()).trim();
  if (!versionAtLeast(version, MIN_CLI)) { error(`Claude Code ${version || "(no version)"} is older than ${MIN_CLI}`); return 2; }

  const session = deps.session ?? claudeSession({ bin: claudeBin() });
  const root = mkdtempSync(join(tmp, "cortex-harness-"));
  const cwd = join(root, FIXTURE_NAME);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    buildFixture(cwd, { arm: "without" });
    log(`one session of ${isRitual(arm) ? "/setup-repo" : "/init"} on the bare shop, ${MODEL} at ${EFFORT}`);
    const result = await session({ cwd, prompt: PROMPTS[arm], args: captureArgs(arm), env: { ...SESSION_ENV }, signal: ac.signal });
    const c = classify(result);
    // A generator cut off part-way leaves part of a layer, which is not what it writes.
    if (c.kind !== "scored" || c.budget) { error(`not captured: ${c.reason ?? `the session reached ${MAX_TURNS} turns`}`); return 1; }
    const { files, leftOut } = harvest(cwd);
    if (!launchDocument(files)) { error(`not captured: the session left no CLAUDE.md or AGENTS.md. It said: ${String(result.result ?? "").slice(-600)}`); return 1; }
    const leaked = machinePaths(files, [cwd, REPO, homedir()]);
    if (leaked.length) { error(`not captured: ${leaked.join(", ")} name a path of this machine`); return 1; }
    const capture = {
      arm, generator: PROMPTS[arm].split("\n")[0],
      // The version alone does not say which text ran: a checkout between two releases has the last one's.
      ...(isRitual(arm) ? { cortexVersion: readFileSync(join(REPO, "VERSION"), "utf8").trim(), cortexCommit: commit() } : {}),
      model: MODEL, effort: EFFORT, cliVersion: /\d+\.\d+\.\d+/.exec(version)[0], capturedAt: now().toISOString(),
      fixtureVersion: FIXTURE_VERSION, baseTree: treeHash("without"), prompt: PROMPTS[arm],
      turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, denials: result.permission_denials?.length ?? null,
      leftOut, sha256: filesSha256(files), files,
    };
    mkdirSync(dirname(out(arm)), { recursive: true });
    writeFileSync(out(arm), JSON.stringify(capture, null, 2) + "\n");
    log(`captured ${Object.keys(files).length} document(s): ${Object.keys(files).join(", ")}`);
    log(`left out: ${leftOut.join(", ") || "nothing"}`);
    log(`${capture.turns} turns · $${(capture.costUsd ?? 0).toFixed(2)} · ${capture.denials ?? "?"} denied call(s)`);
    return 0;
  } catch (e) {
    error(`not captured: ${ac.signal.aborted ? `the session ran past ${TIMEOUT_MS / 60000} minutes` : e.message}`);
    return 1;
  } finally {
    clearTimeout(timer);
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the OS clears its temp dir */ }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
