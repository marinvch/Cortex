// Which parts of the AI-native SDLC loop this repo already has, and which it is missing.
//
// The install sequence used to be a menu. `/setup-repo` wrote a context layer, `/suggest-skills`
// wrote skills, `/write-area-brief` wrote leaves, and each of those was a separate command the user had
// to know to type — which is why `/resume-work` exists at all. A menu is not an answer, and the
// eleven-commands-sorted-by-nothing problem was never in the ordering. It was that nothing owned
// the *shape* a served repo is supposed to end up in.
//
// This module owns that shape. The loop is the artifact chain: an intent becomes a spec, a spec
// becomes a plan, a plan becomes a diff with tests, the diff becomes a PR judged against a written
// review policy, the release passes a gate, and production writes the next intent. Each stage ends
// by committing a file the next stage reads, so "is this repo served" is a question about files on
// disk — which makes it answerable here, deterministically, with no model and no clock.
//
// Declarative for the same reason `offers()` and `SKILL_CANDIDATES` are: every artifact states its
// own trigger, so the full set is enumerable without reading any bodies and a new one is a row
// rather than another branch. Rank is control flow — `/setup-repo` walks this list top-down, so
// re-ranking an artifact changes what the user is offered first, not just a document.
//
// What this module does NOT do is write bodies. It names what is missing and cites what it
// detected; the ritual writes the file, because a useful CLAUDE.md quotes this repo's real commands
// and a useful REVIEW.md names this repo's real generated paths. Inventing those is exactly the
// failure a deterministic module cannot detect in itself.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { byText } from "./order.mjs";
import { labelsFor } from "./stack.mjs";
import { categoryOf, detectLanguage } from "./langs.mjs";
import { protectedClaudePath } from "../../core/claude-code.js";
import { list as listMemory } from "../../core/memory.js";
import { readOtherAgents, setupPaths } from "./other-agents.mjs";
import { sharedPluginStatus, teamServed } from "./shared-plugin.mjs";
import { TEAM_STAMPS, teamState } from "./team.mjs";
import { GUARD_SCRIPT, GUARD_SCRIPT_REL, gitBashMissing, guardsStatus } from "./guards.mjs";
import { areaRules, scopedBriefs } from "./area-rules.mjs";
import { hasTiers, proposeTiers } from "./risk-tiers.mjs";
import { PR_TEMPLATE_REL, prTemplate } from "./pr-template.mjs";
import { LOG_REL, LOG_SCRIPT, LOG_SCRIPT_REL, safeToRunStatus } from "./safe-to-run.mjs";

// Where the safe-to-run row writes its list: a subsection of the verification block (#715).
const CLAUDE_MD_SAFE = "CLAUDE.md#Safe to run";

// Where /setup-repo stamps its verifier. The verifier row stamps it here, and the team row offers the
// agent found here the upgrade to the Reviewer (T9) — one location, read by both.
const VERIFIER_AT = ".claude/agents/verifier.md";

/** The six stages, in loop order. A row belongs to exactly one. */
export const STAGES = ["plan", "design", "build", "test", "deploy", "maintain"];

/** Whether `rel` exists under `root`. `next.mjs` asks the same question and imports this one. */
export const has = (root, rel) => existsSync(join(root, rel));

// Whether a remote of this checkout is on GitHub, read from git's own config file. A file fact like
// every other in this module: git is not run, so the answer is the same in CI, in a sandbox and on a
// machine with no git on its PATH. `.git` is a directory in a clone and a one-line file in a
// worktree or a submodule, whose `commondir` names the directory that holds the config.
// The host has to be GitHub's: `github.com`, or a `github.` host of a company's own server. A
// path that merely contains the word is some other host's mirror. Anything unreadable is "no".
const GITHUB_REMOTE = /^\s*url\s*=\s*(?:[a-z+]+:\/\/)?(?:[^@\/\s]+@)?github\.[\w.-]+[:\/]/im;
function githubRemote(root) {
  try {
    let dir = join(root, ".git");
    if (statSync(dir).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dir, "utf8"));
      if (!m) return false;
      dir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(root, m[1].trim());
      const common = join(dir, "commondir");
      if (existsSync(common)) dir = resolve(dir, readFileSync(common, "utf8").trim());
    }
    return GITHUB_REMOTE.test(readFileSync(join(dir, "config"), "utf8"));
  } catch {
    return false;
  }
}

// Without a byte-order mark: Windows PowerShell 5.1 and some editors write one, JSON.parse refuses it,
// and a manifest that does not parse reads here as one that declares nothing.
const read = (root, rel) => {
  try {
    return readFileSync(join(root, rel), "utf8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
};

/** A directory that exists and holds at least one entry. An empty dir is not a served artifact. */
function nonEmptyDir(root, rel) {
  try {
    return statSync(join(root, rel)).isDirectory() && readdirSync(join(root, rel)).length > 0;
  } catch {
    return false;
  }
}

/** Every `.md` under a dir, sorted. Used for the intent home and the eval suite. */
/** The `ext` files directly in `rel`, sorted; `[]` when it is missing or unreadable. Shared with `next.mjs`. */
export function filesIn(root, rel, ext = ".md") {
  try {
    return readdirSync(join(root, rel))
      .filter((f) => f.endsWith(ext))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Every digest in `.cortex/memory/`, as its path under that directory, oldest day first:
 * `2026-08-15.md` for a day file, `2026-08-15/dev-a.md` for one author's file of that day.
 *
 * core/memory.js owns the layout and this asks it. Listing `*.md` in the directory, as this did,
 * misses every digest in a day directory, so a repo that only ever wrote one file per author read as
 * having no memory. It also counted a stray README as a digest, which this no longer does.
 * `next.mjs` reads the same list, so the loop and the sequence cannot disagree about it.
 */
export function memoryFiles(root) {
  return listMemory(join(root, ".cortex"))
    .map((f) => (f.author === null ? `${f.day}.md` : `${f.day}/${f.author}.md`))
    .sort();
}

/** Whether any GitHub workflow in this repo names `needle` — a command it runs, not a file it is. */
function workflowsRunning(root, needle) {
  return filesIn(root, ".github/workflows", ".yml")
    .concat(filesIn(root, ".github/workflows", ".yaml"))
    .some((f) => (read(root, `.github/workflows/${f}`) ?? "").includes(needle));
}

const named = (ids) => labelsFor(ids ?? []).join(", ");

// Where a GitHub workflow would run: the repo has workflows, or it has no CI at all and is hosted on
// GitHub. Never beside another CI the repo already chose.
const onGitHubActions = (s) => s.ci === ".github/workflows" || (!s.ci && Boolean(s.githubRemote));

// Whether either hook template would do anything here: protected-paths.sh needs a path to block,
// format-changed.sh a formatter to run. Nothing else — these run on every edit, so a test command is
// not their work. Tests run from the `task-tests` row and the fast check from `stop-check` (ADR 0034).
const hooksHaveWork = (s) => s.protectedPaths.length > 0 || s.formatters.length > 0;

// A Windows machine with no Git Bash cannot run a stamped hook (`gitBashMissing`, guards.mjs), so the
// rows that stamp one wait there rather than stamp what its first session would trip over.
const NEEDS_GIT_BASH = "Git for Windows on this machine — the hook is a Bash script, and without Git Bash Claude Code runs it in PowerShell, where it fails";

// The team row's evidence: what is offered, what already plays a role and by which agent, and what
// waits. Agents are named by their `name`, the identity Claude Code uses, never by file.
function teamWhy(t) {
  if (!t) return "no index yet, so the agents already here are unread rather than absent";
  const parts = [];
  const byRole = (role) => (t.covered[role] ?? []).map((a) => a.name).join(" and ");
  const covered = Object.keys(t.covered);
  if (t.playbook) parts.push("the team is in CLAUDE.md under Working as a team");
  if (t.offer.length) parts.push(`${t.playbook ? "still on offer" : "offers"}: ${t.offer.map((o) => o.role).join(", ")} — each picked on its own`);
  if (covered.length) parts.push(`already played: ${covered.map((r) => `${r} by ${byRole(r)}`).join(", ")}`);
  if (t.upgrade) parts.push(`${t.upgrade.name} is offered the upgrade to the Reviewer`);
  const pm = t.withheld.find((w) => w.role === "project-manager" && !t.covered["project-manager"]);
  if (pm) parts.push(`project-manager waits: ${pm.why}`);
  if (t.proposals.length) parts.push(`${t.proposals.length} existing agent${t.proposals.length === 1 ? " has" : "s have"} proposed edits, asked one agent at a time`);
  return parts.length ? parts.join("; ") : "every role is played by an agent already here";
}

// Every evidence sentence is built through this. A `why` is the one part of a report a reader can
// check against their own repo, so a sentence that reads "null runs here" does not merely look
// untidy — it discredits the rows they cannot check. That exact string printed on the first real
// run of this module, from `s.commands.test ?? s.commands.build` where the repo declares neither,
// because `why` is rendered for PRESENT rows too and `when` had never guarded it.
//
// So the fallback is a value, never a hole, and `evidence()` refuses to interpolate an empty one.
const evidence = (value, fallback) => {
  const ok = value !== null && value !== undefined && String(value).trim() !== "";
  return ok ? String(value) : fallback;
};

// What a row is waiting on, as only the prerequisites that are actually UNMET. A static list shipped
// first, and on `got` and `fzf` — both with `.github/workflows` — the evals row printed ".github/
// workflows is present" directly above "needs: a CI system to run the suite". Both halves were true
// of the row and false of the repo: it was blocked on the missing AGENTS.md, and the one prerequisite
// it named was the one already met. A row with a single prerequisite may keep a plain array, because
// if it is blocked that one is necessarily the unmet one.
function unmet(row, s) {
  const list = typeof row.needs === "function" ? row.needs(s) : (row.needs ?? []);
  return list.filter(Boolean);
}

// Root manifests first, then by depth, then by name. On `flask` the brief cited
// `examples/celery/pyproject.toml` as the source of the stack, because the list is sorted
// alphabetically and `examples/` sorts before `pyproject.toml` — the evidence named a sample app's
// manifest over the project's own. Evidence the reader can check is the part they will check.
function byNearness(paths) {
  const depth = (p) => p.split("/").length;
  return [...paths].sort((a, b) => depth(a) - depth(b) || byText(a, b));
}

// ---------------------------------------------------------------------------
// Commands — the one fact the whole Test stage rests on
// ---------------------------------------------------------------------------

// The feedback-loop play asks for a single command per check that exits non-zero on failure, and
// for CLAUDE.md to name it. Everything downstream depends on that: the verifier subagent runs it,
// the "done means verified" instruction cites it, and the eval suite allowlists it as a tool.
//
// So the commands are detected, never assumed. A CLAUDE.md that tells an agent to run `npm test` in
// a repo whose package.json has no test script is worse than one that says nothing — the agent runs
// it, gets "Missing script", and learns to distrust the file. Where nothing is declared the fields
// stay null and the ritual has to ask, which is the honest outcome.

const NPM_SCRIPTS = { build: ["build", "compile"], test: ["test", "tests"], lint: ["lint", "check"] };

// The runner that owns the scripts. `npm test` in a pnpm workspace resolves none of its
// `workspace:` dependencies, so the manager is read off the repo: the `packageManager` field first,
// because Corepack obeys it and a lockfile left over from before a switch is the stale one; then the
// lockfile each manager writes. `pnpm-workspace.yaml` counts because a workspace can exist before
// its first install.
const LOCKFILES = [
  ["pnpm", ["pnpm-lock.yaml", "pnpm-workspace.yaml"]],
  ["yarn", ["yarn.lock"]],
  ["bun", ["bun.lockb", "bun.lock"]],
];

function packageManager(root, pkg) {
  const field = typeof pkg?.packageManager === "string" ? /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager) : null;
  if (field) return field[1];
  for (const [pm, files] of LOCKFILES) if (files.some((f) => has(root, f))) return pm;
  return "npm";
}

// Lint goes by a family of names, not one word. pmndrs/zustand and pmndrs/jotai both run `eslint .`
// as `test:lint`, one leg of `test: pnpm run "/^test:.*/"`, and both reported `lint: null`. The
// aggregate wins — `lint` usually runs every `lint:*` — then `test:lint`, then a `lint:*` part only
// when it is the ONLY one: of `lint:js` and `lint:css` with no aggregate, either would be a lint
// command that checks half the repo and exits 0, so neither is guessed. A fixer (`lint:fix`,
// `fix:lint`) is never a lint command; it rewrites files rather than failing on them. `check` stays
// the last resort it always was.
function lintScript(scripts, declared) {
  if (declared("lint")) return "lint";
  if (declared("test:lint")) return "test:lint";
  const parts = Object.keys(scripts)
    .filter((n) => n.startsWith("lint:") && !/(^|:)fix($|:)/.test(n) && declared(n))
    .sort();
  if (parts.length === 1) return parts[0];
  if (parts.length > 1) return null;
  return declared("check") ? "check" : null;
}

// A test command that never exits is worse than none. `"test": "vitest"` is the default a Vite app
// ships with, and in a terminal it starts watch mode and waits for edits — so the verification block,
// the verifier subagent and agent-evals.yml all named a command that hangs, and cortex-loop went on
// printing `npm test` after the block had been written by hand with `test:run`. Vitest decides by
// TTY and by `CI`, so the same script runs once in a pipeline and forever in a shell; "exits
// somewhere" is not "exits", and a command we cannot prove exits is not one we may name.
//
// Detection errs one way only. Calling a one-shot command a watcher costs a question the ritual asks
// anyway; calling a watcher one-shot costs a hung session. So anything not recognised here is taken
// at its word, and every rule below names a runner that really does default to watching:
//   - an explicit `--watch` / `--watchAll` (Jest, Mocha, `node --test`), unless `=false`
//   - `vitest` without `run`/`list`, `--run`, `--no-watch` or a `CI=true` in front of it
//   - `react-scripts test` and its wrappers (craco, react-app-rewired) — Jest in watch mode
//   - `ng test`, whose Karma config watches unless told `--watch=false`
//   - `nodemon`, which exists only to watch
// A script that calls another script of the SAME manifest (`npm run x`, `pnpm x`, pnpm's
// `"/^test:.*/"`, `run-s test:*`) is followed; one that reaches into another package (`--filter`,
// `-C`, `workspace`) is not, because which manifest answers is a workspace question — a documented
// limit, and it errs toward taking the script at its word.
const ONE_SHOT_TEST_SCRIPTS = ["test:run", "test:ci", "test:once"];

const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const OTHER_PACKAGE = /^(--filter|-F|-C|--dir|--prefix|--workspace|-w|--recursive|-r|workspace|workspaces)$/;
const TRUTHY_CI = /^CI=(true|1)$/i;

const tokensOf = (segment) =>
  (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^(["'])(.*)\1$/, "$2"));

/** Script names a runner invocation refers to, in this manifest — or null when it runs a binary. */
function scriptsNamed(tokens, scripts) {
  const [runner, ...rest] = tokens;
  if (/^(run-s|run-p|npm-run-all)$/.test(runner)) {
    const globs = rest.filter((t) => !t.startsWith("-"));
    // npm-run-all's globs: `*` stops at a `:`, `**` does not.
    const re = (g) =>
      new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("**", "\0").replaceAll("*", "[^:]*").replaceAll("\0", ".*")}$`);
    return Object.keys(scripts).filter((n) => globs.some((g) => re(g).test(n)));
  }
  if (!SCRIPT_RUNNERS.has(runner)) return null;
  if (rest.some((t) => OTHER_PACKAGE.test(t))) return []; // another package's script: not ours to read
  const args = rest.filter((t) => !t.startsWith("-"));
  let name = args[0];
  if (name === "run" || name === "run-script") name = args[1];
  if (name === undefined) return [];
  // pnpm runs every script a /regex/ matches: zustand's `test` is `pnpm run "/^test:.*/"`.
  const rx = /^\/(.+)\/$/.exec(name);
  if (rx) {
    try {
      const re = new RegExp(rx[1]);
      return Object.keys(scripts).filter((n) => re.test(n));
    } catch {
      return [];
    }
  }
  if (typeof scripts[name] === "string") return [name];
  // `npm test` with no test script, or `bun test` (Bun's own runner): nothing of ours to follow.
  // Anything else is a binary — `yarn vitest` — and the caller reads it as one.
  return name === "test" ? [] : null;
}

const WATCH_FLAG = /^--watch(All)?(=(true|1))?$/;
const WATCH_OFF = /^(--no-watch|--watch(All)?=(false|0))$/;

/** Whether one command, with its env prefix stripped, starts a runner that waits for edits. */
function commandWatches(tokens, ci) {
  const bin = (tokens[0] ?? "").split("/").pop();
  const off = tokens.some((t) => WATCH_OFF.test(t));
  if (bin === "vitest") {
    // `includes`, not "the first positional": `vitest --config x.ts run` is the one-shot form too,
    // and mistaking it the other way would drop a command that works rather than name one that hangs.
    return !(tokens.includes("run") || tokens.includes("list") || tokens.includes("--run") || off || ci);
  }
  if (/^(react-scripts|craco|react-app-rewired)$/.test(bin) && tokens[1] === "test") return !(off || ci);
  if (bin === "ng" && tokens[1] === "test") return !(off || ci);
  return bin === "nodemon";
}

/** Whether a script, followed through the scripts it calls in this manifest, starts a watcher. */
function scriptWatches(name, scripts, seen = new Set()) {
  if (seen.has(name) || typeof scripts[name] !== "string") return false;
  seen.add(name);
  for (const segment of scripts[name].split(/&&|\|\||;|\|/)) {
    let tokens = tokensOf(segment.trim());
    // An explicit watch flag wins wherever it sits — `npm run test:unit -- --watch` included.
    if (tokens.some((t) => WATCH_FLAG.test(t))) return true;
    let ci = false;
    // Environment in front of the command: `CI=true vitest`, `cross-env PORT=4100 react-scripts test`.
    while (tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]) || /^(cross-env|env)$/.test(tokens[0]))) {
      if (TRUTHY_CI.test(tokens[0])) ci = true;
      tokens = tokens.slice(1);
    }
    // A package runner in front of a binary: `npx vitest`, `pnpm exec vitest`.
    if (/^(npx|pnpx|bunx)$/.test(tokens[0])) tokens = tokens.slice(1);
    else if (SCRIPT_RUNNERS.has(tokens[0]) && tokens[1] === "exec") tokens = tokens.slice(2);
    while (tokens[0]?.startsWith("-")) tokens = tokens.slice(1);

    const named = scriptsNamed(tokens, scripts);
    if (named !== null) {
      if (named.some((n) => scriptWatches(n, scripts, seen))) return true;
      continue;
    }
    // `yarn vitest` with no script of that name runs the binary, so read it as the binary.
    if (SCRIPT_RUNNERS.has(tokens[0])) tokens = tokens.slice(1);
    if (commandWatches(tokens, ci)) return true;
  }
  return false;
}

/**
 * The test script to name, and a sentence when the choice needs one. A watcher is passed over for a
 * one-shot script when the manifest declares one; when it does not, there is no test command —
 * the ritual asks, which is the outcome `detectCommands` already gives a repo that declares none.
 */
function testScript(scripts, declared) {
  const first = NPM_SCRIPTS.test.find(declared);
  if (!first || !scriptWatches(first, scripts)) return { hit: first ?? null, note: null };
  const shown = `the \`${first}\` script (\`${scripts[first].trim()}\`) starts a watcher that does not exit`;
  const once = ONE_SHOT_TEST_SCRIPTS.find((n) => declared(n) && !scriptWatches(n, scripts));
  if (once) return { hit: once, note: `${shown}, so \`${once}\` — which runs once — is the test command` };
  return {
    hit: null,
    note: `${shown}, and no script that runs once is declared (looked for ${ONE_SHOT_TEST_SCRIPTS.join(", ")}) — ask for a test command that exits`,
  };
}

function npmCommands(root, text) {
  const none = { commands: {}, notes: {} };
  if (!text) return none;
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return none; // A manifest we cannot parse tells us nothing; it must not tell us something wrong.
  }
  const scripts = pkg?.scripts;
  if (!scripts || typeof scripts !== "object") return none;
  const pm = packageManager(root, pkg);
  const out = {};
  const notes = {};
  const declared = (n) => typeof scripts[n] === "string" && scripts[n].trim();
  for (const [kind, names] of Object.entries(NPM_SCRIPTS)) {
    let hit;
    if (kind === "lint") {
      hit = lintScript(scripts, declared);
      // `expo lint` with no ESLint in the manifest is an installer: on a real app it added 212 packages,
      // rewrote package.json and the lockfile, and exited 0. That is not a check to offer or to allow.
      if (hit && /\bexpo\s+lint\b/.test(scripts[hit]) && !["dependencies", "devDependencies"].some((k) => pkg[k]?.eslint)) {
        notes.lint = `the \`${hit}\` script (\`${scripts[hit].trim()}\`) installs ESLint and edits package.json the first time it runs, and ESLint is not a dependency here, so it is not used as a check`;
        hit = null;
      }
    }
    else if (kind === "test") {
      const t = testScript(scripts, declared);
      hit = t.hit;
      if (t.note) notes.test = t.note;
    } else hit = names.find(declared);
    if (hit) out[kind] = `${pm} run ${hit}`;
  }
  // npm, pnpm and yarn give the test script a bare verb, and it is what a reader expects to see.
  // Bun does not: `bun test` is Bun's own runner and ignores the script entirely.
  if (out.test === `${pm} run test` && pm !== "bun") out.test = `${pm} test`;
  return { commands: out, notes };
}

// A JVM build file declares its lifecycle, so the commands are the lifecycle's: Maven always has
// `verify` and `test`, Gradle always has `build` and `test`. The wrapper wins when it is committed,
// because it pins the tool version CI runs and needs nothing installed. A wrapper with no build file
// beside it declares nothing — it would fail on the first command.
function jvmCommands(root) {
  if (has(root, "pom.xml")) {
    const mvn = has(root, "mvnw") ? "./mvnw" : "mvn";
    return { build: `${mvn} -q verify`, test: `${mvn} test` };
  }
  const gradleFiles = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"];
  if (gradleFiles.some((f) => has(root, f))) {
    const gradle = has(root, "gradlew") ? "./gradlew" : "gradle";
    return { build: `${gradle} build`, test: `${gradle} test` };
  }
  return {};
}

// Only genuine targets. A Makefile's first colon-bearing line is often a variable assignment or a
// pattern rule, and `.PHONY: test` names a target without defining one — matching it would print a
// command that does nothing.
function makeCommands(text) {
  if (!text) return {};
  const targets = new Set();
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z0-9_.-]+)\s*:(?!=)/.exec(line);
    if (m && m[1] !== ".PHONY") targets.add(m[1]);
  }
  const out = {};
  for (const kind of Object.keys(NPM_SCRIPTS)) if (targets.has(kind)) out[kind] = `make ${kind}`;
  return out;
}

/**
 * Build, test and lint as this repo actually declares them.
 *
 * Make wins over everything: a repo carrying a Makefile is almost always wrapping the other tools
 * in it, and the wrapper is the command a human on the team types. A root pom.xml or Gradle build
 * wins over a package.json beside it, which in a JVM repo is tooling the build already drives. The
 * merge is per kind, so a lint script survives a build file that declares no lint.
 */
export function detectCommands(root) {
  return commandsWithNotes(root).commands;
}

// The commands and, per kind, the sentence saying why a choice was not the obvious one — today only
// a watching `test` script passed over or refused. A note is kept only while its kind is still the
// npm answer: a Makefile's `test` target wins the merge, and then the script's watcher is not ours
// to mention.
function commandsWithNotes(root) {
  const fromMake = makeCommands(read(root, "Makefile") ?? read(root, "makefile"));
  const fromJvm = jvmCommands(root);
  const npm = npmCommands(root, read(root, "package.json"));
  const commands = { build: null, test: null, lint: null, ...npm.commands, ...fromJvm, ...fromMake };
  const notes = {};
  for (const [kind, note] of Object.entries(npm.notes)) {
    if (!fromMake[kind] && !fromJvm[kind]) notes[kind] = note;
  }
  return { commands, notes };
}

// ---------------------------------------------------------------------------
// The fast check — what the Stop hook runs on a turn that changed code (ADR 0034)
// ---------------------------------------------------------------------------

// Stop fires after every response, so the check it runs has to be fast and has to exit: the
// typecheck where the repo declares one, else the linter the commands above found. Never the test
// suite; that runs at task completion. Declared, never assumed, like every command here: a Makefile
// `typecheck` target first, as it wraps the tools, then a package.json script by one of the names
// typecheck goes by, then `tsc` itself where TypeScript is a dependency. A script that watches (`tsc --watch`) is passed over, because it never returns.
// A script named `tsc` is not one of them: it is usually the build (`tsc -b`), and running a build
// after every turn is not a fast check.
const TYPECHECK_SCRIPTS = ["typecheck", "type-check", "check-types"];

function detectFastCheck(root, commands) {
  const makefile = read(root, "Makefile") ?? read(root, "makefile");
  if (makefile && /^typecheck\s*:(?!=)/m.test(makefile)) return { command: "make typecheck", kind: "typecheck" };
  const text = read(root, "package.json");
  if (text) {
    try {
      const pkg = JSON.parse(text);
      const scripts = pkg?.scripts;
      if (scripts && typeof scripts === "object") {
        const declared = (n) => typeof scripts[n] === "string" && scripts[n].trim();
        const name = TYPECHECK_SCRIPTS.find((n) => declared(n) && !scriptWatches(n, scripts));
        if (name) return { command: `${packageManager(root, pkg)} run ${name}`, kind: "typecheck" };
      }
    } catch {
      // A manifest that does not parse declares nothing; the linter below may still be known.
    }
  }
  // TypeScript with no script for it: the compiler is a dependency and tsconfig.json says what to check.
  // A solution file (`references`, or an empty `files`) checks nothing under `--noEmit`, so it is not one.
  const tsconfig = read(root, "tsconfig.json");
  if (text && tsconfig && /"typescript"\s*:/.test(text) && !/"references"\s*:|"files"\s*:\s*\[\s*\]/.test(tsconfig)) {
    return { command: "npx tsc --noEmit", kind: "typecheck" };
  }
  return commands.lint ? { command: commands.lint, kind: "lint" } : null;
}

// ---------------------------------------------------------------------------
// Safe to run — the commands Claude may run without asking (#715)
// ---------------------------------------------------------------------------

// The safe-to-run row turns this list into `permissions.allow` entries and a `### Safe to run`
// subsection of the verification block, both from the one array this returns (lib/safe-to-run.mjs).
// It starts from the commands above, so the commands the brief lists and this list never disagree on what
// `test` is, and adds the checks a repo defines that the table has no row for: a typecheck, a
// format script, and the Python, Rust and Go toolchains whose config is the declaration.
//
// Declared, never assumed, like every command here — and narrower than the formatter list: a
// formatter `detectFormatters` reads off a config file is run by the after-edit hook on one file,
// while an allow rule lets Claude run the command whenever it likes, so only a script or target the
// repo named is taken. Nothing through `npx`: Claude Code does not strip a runner before matching
// (core/claude-code.js, permission.bash.runner-not-stripped), so an `npx` rule would approve
// whatever follows it. A script that starts a watcher is left out, because an approved command that
// never exits hangs the session it was approved for.
//
// `detectCommands` is left as it was. Teaching it Cargo or Go would move the verification and
// verifier rows for every such repo; the list here is additive and nothing else reads it.

const FORMAT_SCRIPTS = ["format", "format:check", "fmt"];
const MAKE_EXTRA_TARGETS = [["format", "format"], ["fmt", "format"], ["check", "check"]];

function scriptOf(command, pm) {
  if (command === `${pm} test`) return "test";
  const m = new RegExp(`^${pm} run (\\S+)$`).exec(command);
  return m ? m[1] : null;
}

// What a listed command runs, so the dry run shows the user the body behind each name and
// safe-to-run.mjs can inspect it (#715 review): an allow rule approves `npm run build` by name, and
// the user approves what the name runs only if they can see it. `via` is what else the name sets off
// — a pre/post script npm runs around it, a script it calls by name, a Makefile prerequisite — each
// once, followed transitively.
function scriptsReached(name, scripts) {
  const out = [];
  const seen = new Set([name]);
  const push = (n) => {
    if (seen.has(n) || typeof scripts[n] !== "string") return;
    seen.add(n);
    out.push({ name: n, body: scripts[n].trim() });
    visit(n);
  };
  const visit = (n) => {
    push(`pre${n}`);
    for (const segment of scripts[n].split(/&&|\|\||;|\|/)) {
      let tokens = tokensOf(segment.trim());
      while (tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]) || /^(cross-env|env)$/.test(tokens[0]))) tokens = tokens.slice(1);
      for (const m of scriptsNamed(tokens, scripts) ?? []) push(m);
    }
    push(`post${n}`);
  };
  visit(name);
  return out;
}

/** A Makefile's rules: target -> { prereqs, recipe }, each recipe line's `@`, `-` and `+` prefixes dropped. */
function makeRules(text) {
  const rules = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (current && line.startsWith("\t")) {
      const cmd = line.slice(1).replace(/^[@+-]+/, "").trim();
      if (cmd) current.recipe.push(cmd);
      continue;
    }
    if (current && !line.trim()) continue;
    current = null;
    const m = /^([A-Za-z0-9_.-]+)\s*:(?!=)([^;]*)(?:;(.*))?$/.exec(line);
    if (!m || m[1] === ".PHONY") continue;
    current = rules.get(m[1]) ?? { prereqs: [], recipe: [] };
    current.prereqs.push(...m[2].trim().split(/\s+/).filter(Boolean));
    if (m[3]?.trim()) current.recipe.push(m[3].trim());
    rules.set(m[1], current);
  }
  return rules;
}

function targetsReached(name, rules) {
  const out = [];
  const seen = new Set([name]);
  const visit = (n) => {
    for (const p of rules.get(n)?.prereqs ?? []) {
      if (seen.has(p) || !rules.has(p)) continue;
      seen.add(p);
      out.push({ name: p, body: rules.get(p).recipe.join("; ") });
      visit(p);
    }
  };
  visit(name);
  return out;
}

/**
 * The commands this repo defines that Claude may run without asking, as
 * `[{ command, kind, source, body, via }]` in a stable order, no command twice. Empty when it
 * defines none. `body` is the script or the target's recipe the command runs, and `via` what else it
 * sets off (`[{ name, body }]`); both are null for a toolchain's own command (tox, pytest, cargo, go,
 * the Maven or Gradle lifecycle), which runs no script of the repo's.
 */
export function safeToRunCommands(root) {
  const out = [];
  const add = (command, kind, source) => {
    if (command && !out.some((c) => c.command === command)) out.push({ command, kind, source, ...bodyOf(command, source) });
  };
  const makefileName = read(root, "Makefile") !== null ? "Makefile" : read(root, "makefile") !== null ? "makefile" : null;
  const rules = makeRules(makefileName ? read(root, makefileName) : "");
  const targets = new Set(rules.keys());
  let pkg = null;
  try {
    pkg = JSON.parse(read(root, "package.json") ?? "null");
  } catch {
    pkg = null; // A manifest that does not parse declares nothing.
  }
  const scripts = pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
  const pm = packageManager(root, pkg);
  const declared = (n) => typeof scripts[n] === "string" && scripts[n].trim();
  const jvm = has(root, "pom.xml")
    ? "pom.xml"
    : ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].find((f) => has(root, f));
  const sourceOf = (command) =>
    command.startsWith("make ") ? makefileName : /^(\.\/)?(mvnw|mvn|gradlew|gradle) /.test(command) ? jvm : "package.json";
  function bodyOf(command, source) {
    if (source === "package.json") {
      const name = scriptOf(command, pm);
      if (name && typeof scripts[name] === "string") return { body: scripts[name].trim(), via: scriptsReached(name, scripts) };
    } else if (source === makefileName && command.startsWith("make ")) {
      const t = command.slice(5).trim();
      if (rules.has(t)) return { body: rules.get(t).recipe.join("; "), via: targetsReached(t, rules) };
    }
    return { body: null, via: null };
  }

  // The build, test and lint commands first, then the fast check when it is a typecheck.
  const { commands } = commandsWithNotes(root);
  const fast = detectFastCheck(root, commands);
  const seed = [["test", commands.test], ["lint", commands.lint], ["build", commands.build]];
  if (fast?.kind === "typecheck" && !fast.command.startsWith("npx ")) seed.push(["typecheck", fast.command]);
  for (const [kind, command] of seed) {
    if (!command) continue;
    const source = sourceOf(command);
    // `detectCommands` vets only the test script for a watcher; a `build` of `tsc --watch` is caught here.
    const name = source === "package.json" ? scriptOf(command, pm) : null;
    if (name && scriptWatches(name, scripts)) continue;
    add(command, kind, source);
  }

  // A format script or target. A Makefile `check` target is the repo's own aggregate check.
  for (const [t, kind] of MAKE_EXTRA_TARGETS) if (targets.has(t)) add(`make ${t}`, kind, makefileName);
  for (const n of FORMAT_SCRIPTS) if (declared(n) && !scriptWatches(n, scripts)) add(`${pm} run ${n}`, "format", "package.json");

  // Python: the tool's own config is the declaration.
  const pyproject = read(root, "pyproject.toml") ?? "";
  const toxIni = read(root, "tox.ini");
  const setupCfg = read(root, "setup.cfg") ?? "";
  if (toxIni !== null || /^\[tool\.tox\]/m.test(pyproject)) add("tox", "test", toxIni !== null ? "tox.ini" : "pyproject.toml");
  if (has(root, "noxfile.py")) add("nox", "test", "noxfile.py");
  const pytestAt = has(root, "pytest.ini")
    ? "pytest.ini"
    : /^\[tool\.pytest\.ini_options\]/m.test(pyproject)
      ? "pyproject.toml"
      : /^\[pytest\]/m.test(toxIni ?? "")
        ? "tox.ini"
        : /^\[tool:pytest\]/m.test(setupCfg)
          ? "setup.cfg"
          : null;
  if (pytestAt) add("pytest", "test", pytestAt);
  const ruffAt = has(root, "ruff.toml")
    ? "ruff.toml"
    : has(root, ".ruff.toml")
      ? ".ruff.toml"
      : /^\[tool\.ruff[\].]/m.test(pyproject)
        ? "pyproject.toml"
        : null;
  if (ruffAt) add("ruff check", "lint", ruffAt);

  // Rust and Go: the manifest declares the toolchain, and with it the toolchain's own lifecycle.
  if (has(root, "Cargo.toml")) {
    add("cargo build", "build", "Cargo.toml");
    add("cargo test", "test", "Cargo.toml");
  }
  if (has(root, "go.mod")) {
    add("go build ./...", "build", "go.mod");
    add("go test ./...", "test", "go.mod");
    add("go vet ./...", "lint", "go.mod");
  }
  return out;
}

// Whether a checks row is in place: its script is on disk AND settings.json runs it on the row's own
// event. Either alone is not served — a script nothing runs checks nothing, an entry naming a missing
// script fails, and run-tests.sh wired to Stop holds no task open. The settings are parsed rather than
// searched, so a path written with Windows separators still counts and a mention in a comment does not.
function runsHook(root, settings, event, script) {
  if (!has(root, `.claude/hooks/${script}`)) return false;
  let parsed;
  try {
    parsed = JSON.parse(settings);
  } catch {
    return false;
  }
  const entries = parsed?.hooks?.[event];
  if (!Array.isArray(entries)) return false;
  return entries.some((m) =>
    (Array.isArray(m?.hooks) ? m.hooks : []).some(
      (h) => typeof h?.command === "string" && h.command.replace(/\\+/g, "/").includes(`.claude/hooks/${script}`),
    ),
  );
}

// The hooks a row other than the hooks row writes, each its own yes/no: the guards row's (#729) and the
// safe-to-run row's refusal log (#715), and the memory-prompt row's (#771).
const MEMORY_SCRIPT = "propose-memory.sh";
const OPT_IN_HOOKS = [GUARD_SCRIPT, LOG_SCRIPT, MEMORY_SCRIPT];

// Whether every hook command in settings.json is the guard's or the refusal log's. Stamping the guards row writes a hooks
// block, and the hooks row read any block as served — so a repo with protected paths would have been
// told its protected-paths hook was in place when only the guard was. Unparseable settings say
// nothing here, and the regex beside this keeps its old answer.
function onlyGuardHook(settings) {
  let parsed;
  try {
    parsed = JSON.parse(settings.replace(/^﻿/, ""));
  } catch {
    return false;
  }
  const commands = Object.values(parsed?.hooks && typeof parsed.hooks === "object" ? parsed.hooks : {})
    .flatMap((groups) => (Array.isArray(groups) ? groups : []))
    .flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : []))
    .map((h) => (typeof h?.command === "string" ? h.command.replace(/\\+/g, "/") : ""));
  return commands.length > 0 && commands.every((c) => OPT_IN_HOOKS.some((script) => c.includes(`.claude/hooks/${script}`)));
}

// ---------------------------------------------------------------------------
// Formatters — what the after-edit hook may run on the one file that changed
// ---------------------------------------------------------------------------

// The same rule as commands: declared, never assumed. Running Prettier over a Go repo, or `black`
// where the team formats with ruff, rewrites every file an agent touches in a style nobody chose.
// Each detector reads a config file the formatter itself reads, so it can be wrong only toward
// "not found" — and an empty list stamps a hook that does nothing, which is the honest outcome.
//
// Order is the order the hook's `case` tries them: specific extensions first, Prettier last,
// because its `*` pattern with `--ignore-unknown` would otherwise shadow every one after it.

const PRETTIER_CONFIGS = [
  ".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.json5",
  ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", ".prettierrc.toml",
  "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs",
];

/**
 * Formatters this repo declares, as `{ glob, command }` rows for the format-changed hook. The hook
 * appends the quoted file path to `command`.
 */
export function detectFormatters(root) {
  const out = [];
  // vendor.mod declares the module where go.mod is only made at build time, as in docker/cli (#533).
  if (read(root, "go.mod") !== null || read(root, "vendor.mod") !== null) out.push({ glob: "*.go", command: "gofmt -w" });

  const pyproject = read(root, "pyproject.toml") ?? "";
  if (has(root, "ruff.toml") || has(root, ".ruff.toml") || /^\[tool\.ruff[\].]/m.test(pyproject)) {
    out.push({ glob: "*.py|*.pyi", command: "ruff format --quiet" });
  } else if (/^\[tool\.black\]/m.test(pyproject)) {
    out.push({ glob: "*.py|*.pyi", command: "black --quiet" });
  }

  let pkgPrettier = false;
  try {
    const pkg = JSON.parse(read(root, "package.json") ?? "null");
    pkgPrettier = Boolean(pkg && typeof pkg === "object" && pkg.prettier);
  } catch { /* unparseable manifest: says nothing, so it must not say "prettier" */ }
  if (pkgPrettier || PRETTIER_CONFIGS.some((f) => has(root, f))) {
    // --no-install: a hook that downloads a formatter mid-edit stalls that edit for the download.
    out.push({ glob: "*", command: "npx --no-install prettier --write --ignore-unknown" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Protected paths — what a build-time hook should refuse to edit
// ---------------------------------------------------------------------------

// The hook play wants a deterministic block on generated and frozen paths. Guessing at them writes
// a hook that fires on nothing, so this reports only directories the index actually saw, and the
// ritual is told to confirm the list rather than trust it.
const MIGRATIONS_HINT = /(^|\/)(migrations?|db\/migrate)\//;
const GENERATED_HINTS = [
  /(^|\/)(gen|generated|__generated__)\//,
  /(^|\/)(dist|build|out|target)\//,
  /(^|\/)node_modules\//,
  MIGRATIONS_HINT,
  /\.(pb|generated)\.(go|ts|js|py)$/,
];

// For every other hint the directory name is the evidence. For migrations it is only a hint, and
// the FILE is the evidence: a migration tool writes SQL or code (`prisma/migrations/*/migration.sql`,
// Rails `db/migrate/*.rb`, Django and Alembic `.py`, Flyway `db/migration/V1__*.sql`), so a file of
// any other kind proves nothing, and nothing under a docs tree is a migration whatever it holds.
// pmndrs/zustand keeps two hand-written upgrade guides in `docs/reference/migrations/`; the bare
// name made /setup-repo propose a hook refusing edits to them and list them in REVIEW.md's
// do-not-report section.
const DOCS_TREE = /(^|\/)(docs?|documentation)\//i;

function isMigrationEvidence(path) {
  if (DOCS_TREE.test(path)) return false;
  const cat = categoryOf(detectLanguage(path));
  return cat === "code" || cat === "schema";
}

// A lockfile is generated by definition — the package manager writes it and a hand edit is
// overwritten by the next install — yet no install protected one: every repo had to add
// `pnpm-lock.yaml` or `package-lock.json` to REVIEW.md's out-of-scope list by hand. Matched on the
// exact file name, never a suffix: `yarn.lock.md` is prose and `my-package-lock.json` is not npm's.
export const LOCKFILE_NAMES = new Set([
  "pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lock", "bun.lockb",
  "deno.lock", "Cargo.lock", "poetry.lock", "uv.lock", "Pipfile.lock", "pdm.lock", "composer.lock",
  "Gemfile.lock", "go.sum", "mix.lock", "pubspec.lock", "Podfile.lock", "flake.lock",
  "packages.lock.json", "gradle.lockfile",
]);

// Where a lockfile can sit: beside the manifest that asked for it. The index is NOT enough on its
// own, and this is the half a fixture cannot show — `walk.mjs` drops every `*.lock` and `*-lock.json`
// and anything over its size cap, so on a real repo `yarn.lock`, `Cargo.lock` and a large
// `pnpm-lock.yaml` never reach `index.files`. The index says which directories hold a manifest; the
// disk says whether a lockfile is beside it. Root is always asked, since it is where one usually is.
const MANIFEST_NAMES = new Set([
  "package.json", "deno.json", "deno.jsonc", "Cargo.toml", "pyproject.toml", "Pipfile", "composer.json",
  "Gemfile", "go.mod", "mix.exs", "pubspec.yaml", "Podfile", "flake.nix", "build.gradle", "build.gradle.kts",
]);

const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);

function lockfiles(root, files) {
  const found = new Set();
  const dirs = new Set([""]);
  for (const p of files) {
    const name = baseName(p);
    if (LOCKFILE_NAMES.has(name)) found.add(p); // the index saw it: `go.sum`, a small pnpm-lock.yaml
    else if (MANIFEST_NAMES.has(name) || name.endsWith(".csproj")) dirs.add(p.slice(0, p.length - name.length));
  }
  for (const dir of dirs) {
    for (const name of LOCKFILE_NAMES) if (has(root, dir + name)) found.add(dir + name);
  }
  return byNearness(found);
}

// The Maven and Gradle wrappers are generated as well: `mvn wrapper:wrapper` and `gradle wrapper`
// write them, and the next wrapper upgrade overwrites a hand edit. Missing them left every Maven repo
// reading "no generated paths", so /setup-repo offered no hook and REVIEW.md named nothing (#482). Found
// the way lockfiles are, and for the same reason: on DISK, beside a build file, by exact name and
// kind — the scripts are files, the wrapper homes are directories. `.mvn/` and the wrapper jar are
// exactly what a walker drops, and a repo is often looked at before it has an index at all.
export const WRAPPER_FILES = ["mvnw", "mvnw.cmd", "gradlew", "gradlew.bat"];
export const WRAPPER_DIRS = [".mvn/wrapper", "gradle/wrapper"];
const JVM_BUILD_NAMES = new Set(["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"]);

const isKind = (root, rel, dir) => {
  try {
    const st = statSync(join(root, rel));
    return dir ? st.isDirectory() : st.isFile();
  } catch {
    return false;
  }
};

function wrappers(root, files) {
  const dirs = new Set([""]);
  for (const p of files) {
    const name = baseName(p);
    if (JVM_BUILD_NAMES.has(name)) dirs.add(p.slice(0, p.length - name.length));
  }
  // One project's wrapper stays together, nearest project first, so the cap drops whole far projects.
  // Sorted flat by depth, `.mvn/wrapper/` came after every nested `gradlew`, and gs-rest-service's
  // four sample projects pushed every wrapper directory — the root's too — off the list.
  const out = [];
  for (const dir of byNearness(dirs)) {
    const found = [];
    for (const name of WRAPPER_FILES) if (isKind(root, dir + name, false)) found.push(dir + name);
    // A tree, so a trailing slash: the hook matches it as `*/.mvn/wrapper/*`, like `dist/`.
    for (const name of WRAPPER_DIRS) if (isKind(root, dir + name, true)) found.push(dir + name + "/");
    out.push(...byNearness(found));
  }
  return out;
}

function protectedPaths(root, index) {
  const files = (index?.files ?? []).map((f) => f?.path ?? f).filter((p) => typeof p === "string");
  const dirs = new Set();
  for (const p of files) {
    for (const re of GENERATED_HINTS) {
      const m = re.exec(p);
      if (m && re === MIGRATIONS_HINT && !isMigrationEvidence(p)) continue;
      if (m) {
        // The matched directory prefix, not the whole file path — a hook matches a tree.
        dirs.add(p.slice(0, m.index + m[0].length).replace(/[^/]*$/, ""));
        break;
      }
    }
  }
  // Trees, lockfiles and wrappers are capped apart, so a monorepo with a lockfile per package cannot
  // push its generated trees or its build wrapper off the list, nor the other way round. A lockfile
  // or wrapper script entry is a FILE path — no trailing slash — and the hook matches it by name.
  return [
    ...[...dirs].filter(Boolean).sort().slice(0, 8),
    ...lockfiles(root, files).slice(0, 8),
    ...wrappers(root, files).slice(0, 8),
  ];
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * Every fact the loop rows are allowed to branch on, read once off disk.
 *
 * `overrides` exists for tests and for the greenfield interview, where the commands come from the
 * user rather than from a manifest that does not exist yet.
 */
export function readLoopState(root, index = null, overrides = {}) {
  const stack = index?.stack ?? {
    languages: [], frameworks: [], data: [], services: [], test: [], delivery: [], manifests: [],
  };
  const files = index?.files ?? [];
  const stats = index?.stats ?? { files: files.length, tests: 0 };

  const claudeMd = read(root, "CLAUDE.md");
  const ciDir = ".github/workflows";
  // Whether an index was supplied at all, which is a different question from what it says. Kept
  // separate because every row that cites the stack has to be able to tell "detected nothing" from
  // "never looked", and one value cannot carry both.
  // An index was handed in. `next.mjs` has a field of the same name that asks whether the index file
  // is on disk, which is a different fact: a caller may hold neither, either or both.
  const indexed = index !== null && index !== undefined;
  const detected = commandsWithNotes(root);
  const settings = read(root, ".claude/settings.json") ?? "";

  return {
    root,
    stack,
    stats,
    indexed,
    // Greenfield is a property of the index, not a guess about the repo — and **not** something a
    // missing index may assert. Run against this repository before the indexer, `stats.files ?? 0`
    // was 0 and the header announced "Greenfield: no code yet" over several hundred files. An
    // unbuilt index is an unanswered question, so the honest default is "not greenfield": the cost
    // of treating a real greenfield repo as populated is one skipped offer, and the cost the other
    // way is telling a user their codebase does not exist.
    // Files that were seen but not read are code Cortex could not judge, so not "no code yet" either.
    greenfield: indexed && (stats.files ?? 0) === 0 && !(stats.unread ?? []).length,
    commands: detected.commands,
    // Why a command is not the obvious one, by kind — `{ test: "the `test` script … starts a
    // watcher …" }`. Empty when every command was taken as declared.
    commandNotes: detected.notes,
    // What the Stop hook would run: `{ command, kind: "typecheck" | "lint" }`, or null.
    // A caller's own commands win here as they do for `commands` below, so the row never names a
    // linter the caller replaced.
    fastCheck: detectFastCheck(root, { ...detected.commands, ...(overrides.commands ?? {}) }),
    formatters: detectFormatters(root),
    protectedPaths: protectedPaths(root, index),
    ci: has(root, ciDir) ? ciDir : has(root, ".gitlab-ci.yml") ? ".gitlab-ci.yml" : null,
    // Hosted on GitHub, whether or not a workflow exists yet. `ci` says a CI runs here; this says
    // where one would, which is what the first workflow needs to know (#548).
    githubRemote: githubRemote(root),
    frontend: (stack.frameworks ?? []).some((f) => /next|react|vue|svelte|angular|remix|astro/i.test(f)),

    // Artifact presence. Each is a file fact — "does this repo have it" — never a judgment about
    // whether what is there is any good. A hollow REVIEW.md still counts as present, because a
    // ritual that silently overwrites a file someone wrote is the worse failure.
    rootBrief: has(root, "AGENTS.md"),
    claudeMd: claudeMd !== null,
    // The verification block is the half of CLAUDE.md the Test stage needs, and a CLAUDE.md can
    // exist for years without it. Checked by heading, which is what the template writes.
    verification: claudeMd !== null && /^##+\s+Verifying your work\s*$/m.test(claudeMd),
    review: has(root, "REVIEW.md"),
    // The risk table (#732), and the tier 3 rows a path alone suggests. The full draft, with payment
    // imports and coverage, is `cortex-tiers.mjs --propose`'s: it reads the code, and this does not.
    riskTiers: { table: hasTiers(root), high: proposeTiers(index).filter((r) => r.tier === 3) },
    // Which scoped briefs Claude Code does not load on its own, and which a rule already loads (#767).
    areaRules: areaRules(root, { briefs: scopedBriefs(root, index), exists: (rel) => has(root, rel) }),
    // The pull request template GitHub would use, and whether it says how a change was made (#739).
    prTemplate: prTemplate(root),
    // Any workflow that runs cortex-review counts, whatever it is called: a team that wired the
    // review into its own ci.yml is served, and stamping a second workflow would run it twice.
    reviewCi: workflowsRunning(root, "cortex-review"),
    intentHome: nonEmptyDir(root, "intent"),
    intents: filesIn(root, "intent"),
    subagents: nonEmptyDir(root, ".claude/agents"),
    // Settings may exist without a hooks block; the gate is the block, not the file. A block holding
    // only the guards row's hook or the refusal log is that row's, and does not serve this one.
    // This machine, not the repo: the one fact here that two teammates can answer differently.
    gitBashMissing: gitBashMissing(),
    hooks: /"hooks"\s*:/.test(settings) && !onlyGuardHook(settings),
    taskTests: runsHook(root, settings, "TaskCompleted", "run-tests.sh"),
    stopCheck: runsHook(root, settings, "Stop", "check-on-stop.sh"),
    // Both events, because Stop asks nothing in a session whose start was never noted.
    memoryPrompt: ["SessionStart", "Stop"].every((event) => runsHook(root, settings, event, MEMORY_SCRIPT)),
    evals: nonEmptyDir(root, "evals"),
    bands: has(root, "bands.yaml") || has(root, ".cortex/bands.yaml"),
    memory: memoryFiles(root),
    // Whether this repo is served for a team (the `work` profile or a team-brain connector), and
    // what its settings.json already says about the shared plugin. The profile is this machine's
    // environment; `overrides.team` is how a test states it instead.
    team: teamServed(root),
    sharedPlugin: sharedPluginStatus(root),
    // The guards row (#729): which deny entries this repo should carry, which it lacks, and whether
    // the hook and its script are in place (`guards.mjs`).
    guards: guardsStatus(root, index),
    // The safe-to-run row (#715): the commands the repo defines, the CLAUDE.md list and the allow
    // entries made from it, and whether the refusal log is wired (`safe-to-run.mjs`).
    safeToRun: safeToRunStatus(root, safeToRunCommands(root), { index }),
    // Copilot, Gemini CLI, Codex and Cursor, as the repo's own files show them (`other-agents.mjs`).
    otherAgents: readOtherAgents(root, { cortexHome: overrides.cortexHome }),
    // The agent team (plan step 14): which roles the repo's agents already play, what is offered,
    // and the values each file would be rendered with. `null` without an index — the agents are
    // listed from it, and "no agents" must not be read off an index nobody built.
    agentTeam: teamState(root, index, {
      testCmd: overrides.commands?.test ?? detected.commands.test,
      verifierPath: VERIFIER_AT,
      as: overrides.agentsAs ?? {},
      rounds: overrides.debateRounds ?? null,
    }),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// The artifacts
// ---------------------------------------------------------------------------

// The other-agents row's sentences. Each reads `state.otherAgents`, and every one holds on a repo
// that shows no agent, because `why` is asked of every row.
const detected = (s) => s.otherAgents.detected;
const projectAgents = (s) => detected(s).filter((d) => d.config);
// cortex-setup, for the agents named. Codex is never among the row's: it is written at user scope
// (#708), so its line is each developer's to run, and what is wrong on one machine never stops the
// team's project configs.
const setupLine = (agents) => `node "\${CLAUDE_PLUGIN_ROOT}/tools/cortex-setup.mjs" --agents ${agents} --repo . --write`;

function otherAgentsWhy(s) {
  const problems = projectAgents(s).map((d) => d.problem).filter(Boolean);
  if (problems.length) return problems.join("; ");
  if (!detected(s).length) return "no other agent's files in this repo";
  const aside = { codex: "; user scope", cursor: "; nothing is written for it" };
  const seen = detected(s).map((d) => `${d.agent} (${d.evidence.join(", ")}${aside[d.agent] ?? ""})`).join(", ");
  const held = projectAgents(s).filter((d) => d.served).map((d) => d.config);
  const lacking = projectAgents(s).filter((d) => !d.served).map((d) => d.config);
  if (!lacking.length) return `in use here: ${seen}; the cortex server is in ${held.join(" and ") || "no project config"}`;
  return `in use here: ${seen}; no cortex server in ${lacking.join(" or ")}, so setup writes ${setupPaths(s.root, detected(s)).join(", ")}`;
}

// One line on CORTEX_HOME, which every committed config starts Cortex from. It never decides whether
// the row applies: it is this machine's fact, not the repo's.
function cortexHomeLine(s) {
  const { state, value } = s.otherAgents.cortexHome;
  if (state === "ok") return `CORTEX_HOME is ${value} on this machine, and the committed configs start Cortex from there.`;
  const here = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");
  const how = process.platform === "win32" ? `setx CORTEX_HOME "${here}"` : `export CORTEX_HOME="${here}" in your shell profile`;
  // A clone stays where it is; a plugin's folder is named for its version.
  const stale = existsSync(join(here, ".git"))
    ? ""
    : " That is the plugin's folder, which moves on every plugin update: set it again after one, or point it at a clone.";
  const said = state === "wrong" ? `CORTEX_HOME is ${value}, which holds no mcp/server.js` : "CORTEX_HOME is not set";
  return `${said}. Each developer sets it once: ${how}, then restart the editor.${stale}`;
}

/**
 * Every artifact `/setup-repo` can stamp. Each row is:
 *   id        — stable key; also the offer key the ritual records a yes/no against
 *   stage     — which of the six stages it belongs to
 *   title     — one line, shown in the offer
 *   paths     — what it would write, as the user will see them in the playback; or (s) => that list
 *   rank      — lower is offered first; ties broken by id, so the order is deterministic
 *   template  — under templates/loop/, or null where the body is written from the index
 *   stamps    — the whole files this row writes from a loop template, as { path, template }. These
 *               are what the stamp record tracks and what adoption looks for (`stamps.mjs`). A block
 *               appended or merged into a shared file (CLAUDE.md, settings.json) is not one.
 *   present   — (s) => already there. A file fact, never a quality judgment.
 *   applies   — (s) => optional. False drops the row from every bucket and every count: it is not
 *               this kind of repo, which is different from waiting on a prerequisite (`when`).
 *   when      — (s) => is this repo a candidate at all. Pure predicate over the state.
 *   why       — (s) => the evidence sentence. Must name what was DETECTED.
 *   brief     — instructions to the writer, not the body itself.
 *   effect    — optional, a sentence or (s) => one: what the row changes beyond `paths`.
 *   command, manual, cortexHome — optional, (s) => string or null, carried to the plan as they are.
 */
export const LOOP_ARTIFACTS = [
  {
    id: "brief",
    stage: "build",
    title: "The root brief — what a new joiner would need on day one",
    paths: ["AGENTS.md", "CLAUDE.md", "GEMINI.md"],
    rank: 10,
    template: "../target-AGENTS.md",
    present: (s) => s.rootBrief && s.claudeMd,
    when: () => true,
    why: (s) => {
      const what = named([...s.stack.languages, ...s.stack.frameworks]);
      if (!s.stack.manifests.length) {
        return s.indexed
          ? `${what ? `${what}, by its files — ` : ""}no dependency manifest found, so the brief has to be written from the interview`
          : "no index yet, so the stack is unread rather than absent";
      }
      const where = byNearness(s.stack.manifests).slice(0, 2).join(", ");
      // "no framework detected — read from core/package.json" read as a contradiction: it names the
      // files it just said told it nothing. Say which of the two happened.
      return what ? `${what} — read from ${where}` : `manifests found (${where}) but no framework signal in them`;
    },
    brief:
      "Under ~120 lines. Commands, conventions, and the mistakes this repo actually sees; nothing a " +
      "manifest or a directory listing already shows. Detail belongs in scoped leaves. CLAUDE.md and GEMINI.md are one-line shims.",
  },
  {
    id: "area-rules",
    stage: "build",
    title: "Path-scoped rules — Claude Code loads an area's brief when it opens a file there",
    paths: (s) => (s.areaRules.missing.length ? s.areaRules.missing : s.areaRules.served).map((r) => r.path),
    rank: 15,
    template: "area-rule.md",
    // Only where a scoped brief exists and a root CLAUDE.md keeps Claude Code from reading it.
    applies: (s) => s.areaRules.missing.length + s.areaRules.served.length > 0,
    present: (s) => s.areaRules.missing.length === 0,
    when: () => true,
    why: (s) => {
      const { missing, served } = s.areaRules;
      if (!missing.length) return served.length ? `a rule imports ${served.map((r) => r.brief).join(", ")}` : "no scoped brief needs one";
      return `CLAUDE.md at the root keeps Claude Code from reading ${missing.map((r) => r.brief).join(", ")} by itself, and no rule imports ${missing.length === 1 ? "it" : "them"}`;
    },
    command: () => 'node "${CLAUDE_PLUGIN_ROOT}/index/cortex-area-rules.mjs" . --write',
    brief:
      "Run the row's `command` after the briefs of this pass are written. Each file imports the area's AGENTS.md and holds " +
      "no rule of its own: never copy a line of the brief into it. It records what it writes and refuses a file that is not Cortex's.",
  },
  {
    id: "verification",
    stage: "test",
    title: "The verification block — how Claude checks its own work",
    paths: ["CLAUDE.md#Verifying your work"],
    rank: 20,
    template: "verification.md",
    present: (s) => s.verification,
    // The block sends Claude to the commands. Offering it on a repo where none are declared writes an instruction
    // that fails the first time it runs, which is how a context file loses its reader.
    when: (s) => Boolean(s.commands.test || s.commands.build || s.commands.lint) || s.greenfield,
    needs: ["a declared build, test or lint command — the block sends Claude to them"],
    // Three cases, not two. The first version had a detected branch and an else that said
    // "greenfield, so the commands come from the interview" — and printed it on this repository,
    // which has several hundred files and simply keeps its manifests in core/, index/ and mcp/
    // rather than at the root. A populated repo told it had no code is the same class of error as
    // the greenfield-from-a-missing-index one, one layer down: an else branch asserting a cause it
    // never checked.
    why: (s) => {
      const found = ["build", "test", "lint"].filter((k) => s.commands[k]);
      // A watching test script passed over or refused is said here, because this is the row that
      // writes the command down — and a reader who knows `npm test` exists will otherwise ask why
      // the block names something else, or nothing.
      const note = s.commandNotes?.test ? `; ${s.commandNotes.test}` : "";
      if (found.length) {
        return `${found.map((k) => `${k}: ${s.commands[k]}`).join(" · ")} — detected, so there are real commands for the block to send Claude to${note}`;
      }
      if (s.greenfield) return "greenfield, so the commands come from the interview rather than a manifest";
      return `no build, test or lint command at the root — ask for them, or name the per-package ones${note}`;
    },
    brief:
      "Write the detected commands once, verbatim, in AGENTS.md § Running it, and append the block, which " +
      "points there and names none. It holds the rule that makes it a loop: run all of them before " +
      "reporting done, and fix the code, never the test. If the repo keeps its commands under another " +
      "heading, name that heading in the block.",
  },
  {
    id: "verifier",
    stage: "test",
    title: "The verifier subagent — a fresh context window that checks the work",
    paths: [VERIFIER_AT],
    rank: 30,
    template: "verifier.md",
    stamps: [{ path: VERIFIER_AT, template: "loop/verifier.md" }],
    present: (s) => s.subagents,
    // Nothing to run means nothing to verify. The subagent's whole body is a command.
    when: (s) => Boolean(s.commands.test || s.commands.build),
    needs: ["a declared test or build command"],
    why: (s) =>
      `${evidence(s.commands.test ?? s.commands.build, "no runnable command declared yet")} — a verdict from a fresh context is not coloured by the assumptions that produced the code`,
    brief:
      "Report-only. It runs the change and the two nearest neighbouring flows, says what it ran " +
      "and what it saw, and fixes nothing — a verifier that repairs what it finds has no verdict. Its first word is the " +
      "verdict: PASS, FAIL or BLOCKED.",
  },
  {
    id: "team",
    stage: "build",
    title: "The agent team — one job per agent, each role picked on its own",
    // The directory, because which roles land is the developer's pick; `state.agentTeam.offer` names
    // each file. The playbook is a block appended to CLAUDE.md and, like the verification block, is
    // not a stamp; every whole file is (`TEAM_STAMPS`), and none is ever adopted.
    paths: [".claude/agents/", ".claude/hooks/test-paths.sh", ".claude/skills/team/SKILL.md", "CLAUDE.md#Working as a team"],
    rank: 35,
    template: "../team/playbook.md",
    stamps: TEAM_STAMPS,
    // A repo has a team once the playbook is in CLAUDE.md — the block every session loads. Roles the
    // developer declined do not hold the row open: T4 makes each one their pick.
    present: (s) => Boolean(s.agentTeam?.playbook),
    when: (s) => Boolean(s.agentTeam) && !s.greenfield,
    needs: (s) => [
      !s.agentTeam && "an index — the team is matched against the agents already here, and the index lists them",
      s.greenfield && "code in the repo — a team has nothing yet to plan, test or review",
    ],
    why: (s) => teamWhy(s.agentTeam),
    // The largest behaviour change in the pass, and a path cannot show it (#548): the playbook is
    // loaded by every session, and it stops each one before a code task. The words are the
    // playbook's own (templates/team/playbook.md), and loop.test.mjs fails if they part.
    effect:
      'Every later session in this repo stops before a task that changes code, says what ' +
      '`/change-impact --size` recommends, asks "Single agent or team?", and plans or edits nothing ' +
      "until you answer. Deleting the CLAUDE.md section undoes it.",
    brief:
      "Ask per role, never as one bundle: every role in state.agentTeam.offer is its own yes/no (T4). " +
      "A covered role is not offered; say which agent covers it. The verifier's upgrade to the Reviewer " +
      "is one more yes/no, and a no keeps the verifier as the reviewer. Each existing agent's proposals " +
      "are one question per agent, with the diff, never covered by [a]ll. Get the files, values and " +
      "roster with `cortex-loop.mjs . --team <roles>`; every value in its needs is a question, never a guess.",
  },
  {
    id: "review",
    stage: "deploy",
    title: "REVIEW.md — the review policy every PR is judged against",
    paths: ["REVIEW.md"],
    rank: 40,
    template: "REVIEW.md",
    stamps: [{ path: "REVIEW.md", template: "loop/REVIEW.md" }],
    present: (s) => s.review,
    when: (s) => !s.greenfield,
    needs: ["code in the repo — there is nothing to write a review policy about yet"],
    why: (s) =>
      s.protectedPaths.length
        ? `${s.protectedPaths.length} generated path(s) detected (${s.protectedPaths.slice(0, 2).join(", ")}) — the do-not-report list can name them`
        : "no generated paths detected, so the exclusions list starts empty and grows",
    brief:
      "Three lenses — correctness, safety, fidelity to spec.md and plan.md. Say what makes a finding " +
      "blocking in THIS repo and cap the suggestions with a number. Put the generated paths detected " +
      "above under out-of-scope; a reviewer that flags generated code trains people to skim.",
  },
  {
    id: "risk-tiers",
    stage: "deploy",
    title: "Risk tiers — which paths need a second reviewer, and which need none",
    // A block in a file the team owns, like the verification block, so not a stamp.
    paths: ["AGENTS.md#Risk tiers"],
    rank: 42,
    template: null,
    // Only where a path says a mistake would be hard to undo. A library with none of these has nothing
    // to scale review by, and the row would be noise.
    applies: (s) => s.riskTiers.table || s.riskTiers.high.length > 0,
    present: (s) => s.riskTiers.table,
    when: (s) => s.rootBrief,
    needs: ["AGENTS.md — the table is a section of it"],
    why: (s) => {
      if (s.riskTiers.table) return "AGENTS.md has a Risk tiers section";
      if (!s.riskTiers.high.length) return "no path here names auth, migrations or infrastructure";
      return s.riskTiers.high.slice(0, 3).map((r) => `${r.glob}: ${r.reason} (${r.evidence})`).join("; ") +
        (s.riskTiers.high.length > 3 ? `; and ${s.riskTiers.high.length - 3} more` : "");
    },
    brief:
      "Draft the rows with `node \"${CLAUDE_PLUGIN_ROOT}/index/cortex-tiers.mjs\" . --propose`, which cites what each one " +
      "rests on and writes nothing. Show every row with its evidence; the user keeps, changes or drops each. Never add " +
      "a row of your own. Save the confirmed section outside the repo and add it with " +
      "`node \"${CLAUDE_PLUGIN_ROOT}/index/cortex-section.mjs\" . --append AGENTS.md --from <that file>`. Say that a path in " +
      "no row is tier 1, and that the tier is shown and enforces nothing.",
  },
  {
    id: "review-ci",
    stage: "deploy",
    title: "cortex-review.yml — every PR read against the repo's own documents, in CI",
    paths: [".github/workflows/cortex-review.yml"],
    rank: 45,
    template: "cortex-review.yml",
    stamps: [{ path: ".github/workflows/cortex-review.yml", template: "loop/cortex-review.yml" }],
    present: (s) => s.reviewCi,
    // A review against no documents has nothing to say, and the template is a GitHub workflow — on
    // any other CI it is a file nothing runs. A repo hosted on GitHub with no workflow yet is not
    // "no CI": this file would be its first, and waiting for a workflow to exist before offering
    // the workflow is a circle (#548). A repo that already chose another CI keeps waiting.
    when: (s) => onGitHubActions(s) && s.rootBrief,
    needs: (s) => [
      !onGitHubActions(s) &&
        `GitHub Actions — the template is a GitHub workflow${s.ci ? `, and this repo's CI is ${s.ci}` : ", and no remote of this repo is on GitHub"}`,
      !s.rootBrief && "AGENTS.md — the documents a pull request is reviewed against",
    ],
    why: (s) => {
      if (s.reviewCi) return "a workflow in .github/workflows already runs cortex-review";
      if (s.ci === ".github/workflows") {
        return s.rootBrief
          ? "AGENTS.md and .github/workflows are both here, so every PR can be read against the documents it may have made wrong — deterministic, no API key"
          : ".github/workflows is here, but there is no AGENTS.md yet for a PR to be read against";
      }
      if (onGitHubActions(s)) {
        return s.rootBrief
          ? "the repo is hosted on GitHub and has no workflow yet, so this would be its first workflow — every PR read against AGENTS.md, deterministic, no API key"
          : "the repo is hosted on GitHub, but there is no AGENTS.md yet for a PR to be read against";
      }
      return s.ci
        ? `this repo's CI is ${s.ci}, and the template is a GitHub workflow`
        : "no CI detected, and a review that runs only when someone remembers it is the one that gets skipped";
    },
    brief:
      "Pin CORTEX_REF to the Cortex release doing the stamping. Advisory by default: it reports in " +
      "the log, the run summary and as annotations, and fails nothing unless the repo sets the " +
      "CORTEX_REVIEW_BLOCKING variable — then only a provable broken citation fails the PR. Say that the " +
      "CORTEX_REVIEW_MONTHLY variable, off until the repo sets it to true, adds a monthly check of every " +
      "citation in the repo's documents.",
  },
  {
    id: "pr-template",
    stage: "deploy",
    title: "The pull request section — how AI was used, and what a person verified",
    paths: (s) => [`${s.prTemplate.path ?? PR_TEMPLATE_REL}#How this change was made`],
    rank: 47,
    template: "pull_request_template.md",
    // GitHub's file name and GitHub's lookup. On another host nothing reads it.
    applies: (s) => s.prTemplate.section || onGitHubActions(s),
    present: (s) => s.prTemplate.section,
    when: (s) => !s.greenfield,
    needs: ["code in the repo — there is nothing to open a pull request about yet"],
    why: (s) => {
      if (s.prTemplate.section) return `${s.prTemplate.path} has the section`;
      return s.prTemplate.path
        ? `${s.prTemplate.path} does not say whether an agent wrote the change or what a person ran; the section is added after what is there`
        : "no pull request template, so nothing asks whether an agent wrote the change or what a person ran";
    },
    command: (s) => `node "\${CLAUDE_PLUGIN_ROOT}/index/cortex-section.mjs" . --append ${s.prTemplate.path ?? PR_TEMPLATE_REL} --from "\${CLAUDE_PLUGIN_ROOT}/templates/loop/pull_request_template.md"`,
    brief:
      "Run the row's `command` as it is. It adds one section to the end of the template the repo has, or creates the file, and " +
      "refuses when the section is already there. Say that cortex-review then names a pull request whose body lacks the section, " +
      "and that the line on what a person verified is for a person: an agent leaves it empty.",
  },
  {
    id: "hooks",
    stage: "deploy",
    title: "Hooks — the deterministic layer behind the advisory ones",
    paths: [".claude/settings.json"],
    rank: 50,
    template: "settings.hooks.json",
    // settings.hooks.json itself is merged into settings.json, so only the two scripts are whole files.
    stamps: [
      { path: ".claude/hooks/protected-paths.sh", template: "loop/protected-paths.sh" },
      { path: ".claude/hooks/format-changed.sh", template: "loop/format-changed.sh" },
    ],
    // The row promises exactly what its two templates do — protected-paths.sh blocks edits to the
    // detected paths, format-changed.sh formats the file that changed — and nothing else. It once
    // offered "the test-file lock during a fix" on every repo with a test script, a hook no template
    // provides, so a repo with no generated path and no formatter was stamped with two scripts that
    // do nothing and the row was reported done. Where neither has work the row does not apply, and a
    // hooks block already on disk does not make it served: counting it would report the same no-op
    // stamp as closed that this condition exists to stop writing.
    present: (s) => s.hooks && hooksHaveWork(s),
    when: (s) => hooksHaveWork(s) && !s.gitBashMissing,
    needs: (s) => [
      !hooksHaveWork(s) && "a generated path or lockfile to protect, or a declared formatter — without either, both hooks would do nothing",
      s.gitBashMissing && NEEDS_GIT_BASH,
    ],
    // A committed hook reaches machines this one cannot see (docs/reference/what-lands.md, Hooks on Windows).
    effect: (s) =>
      !hooksHaveWork(s) ? null :
      "Everyone who opens this repo in Claude Code on Windows needs Git for Windows (Git Bash). Without it Claude Code runs " +
      "protected-paths.sh in PowerShell, where it fails, and every edit is blocked until it is installed.",
    why: (s) => {
      const fmt = s.formatters.length
        ? `after-edit formatting with ${s.formatters.map((f) => f.command.split(" ").find((w) => !/^(npx|--)/.test(w))).join(", ")}`
        : "";
      if (s.protectedPaths.length) {
        return `protected paths to block: ${s.protectedPaths.slice(0, 3).join(", ")}${fmt ? `; ${fmt}` : ""}`;
      }
      if (fmt) return `no generated paths to block, so protected-paths.sh starts empty; ${fmt}`;
      return s.hooks
        ? "no generated paths and no declared formatter, so no Cortex hook has work to do here — the hooks block already in .claude/settings.json is left as it is"
        : "no generated paths and no declared formatter, so no hook has work to do here";
    },
    brief:
      "Build-phase hooks are fast and scoped to the file that changed; the tests run at task " +
      "completion (the task-tests row) and in CI, never on an edit. A block must explain itself — the reason and the route to approval go in the " +
      "message, or the user learns only that Claude stopped. protected-paths.sh gets one pattern " +
      "per detected path: a directory entry (ending /) as */<dir>*, a lockfile entry as */<name>. " +
      "format-changed.sh gets one case line per detected formatter and none when nothing was " +
      "detected — it then does nothing.",
  },
  {
    id: "task-tests",
    stage: "test",
    title: "Tests at task completion — a task stays open while they fail",
    paths: [".claude/settings.json", ".claude/hooks/run-tests.sh"],
    rank: 51,
    template: "settings.task-tests.json",
    stamps: [{ path: ".claude/hooks/run-tests.sh", template: "loop/run-tests.sh" }],
    present: (s) => s.taskTests,
    // Only a command that exits: the detection already passes a watcher over for a one-shot sibling,
    // and gives none when there is no such sibling. A hook calling a command the repo lacks fails on
    // its first run.
    when: (s) => Boolean(s.commands.test) && !s.gitBashMissing,
    needs: (s) => [
      !s.commands.test && "a test command that runs once and exits — a watch script would hold the task until the hook timed out",
      s.gitBashMissing && NEEDS_GIT_BASH,
    ],
    // TaskCompleted fires on TaskUpdate and for an agent-team teammate, never for a subagent finishing
    // (core/claude-code.js, hook.task-completed.fires-on). Cortex's team roles are subagents, so the
    // row says so rather than promising to hold their work.
    why: (s) =>
      s.commands.test
        ? `\`${s.commands.test}\` runs once and exits, so it can hold a task open when it fails; it runs ` +
          "when the session marks a task complete, not when a subagent finishes"
        : s.commandNotes?.test ?? "no test command detected, so there is nothing to run when a task closes",
    brief:
      "ADR 0034. Stamp run-tests.sh with TEST set to the detected test command, then merge " +
      "settings.task-tests.json into .claude/settings.json — merge, never replace. Say in the offer " +
      "that it fires when the session marks a task complete with the task tools, and that a team " +
      "role finishing is a subagent and does not fire it; the stop-check row covers a session that " +
      "never uses the task tools.",
  },
  {
    id: "stop-check",
    stage: "build",
    title: "The fast check before a turn that changed code ends",
    paths: [".claude/settings.json", ".claude/hooks/check-on-stop.sh"],
    rank: 52,
    template: "settings.stop-check.json",
    stamps: [{ path: ".claude/hooks/check-on-stop.sh", template: "loop/check-on-stop.sh" }],
    present: (s) => s.stopCheck,
    when: (s) => Boolean(s.fastCheck) && !s.gitBashMissing,
    needs: (s) => [
      !s.fastCheck && "a typecheck or lint command — Stop fires after every response, so it runs only a check that is fast and exits",
      s.gitBashMissing && NEEDS_GIT_BASH,
    ],
    why: (s) =>
      s.fastCheck
        ? `\`${s.fastCheck.command}\` (the ${s.fastCheck.kind}) runs before a turn ends, and only when the ` +
          "turn changed HEAD, the diff or an untracked file — a turn that only answered costs nothing"
        : "no typecheck or lint command detected, so there is no fast check to run before a turn ends",
    brief:
      "ADR 0034. Stamp check-on-stop.sh with FAST_CHECK set to state.fastCheck.command, then merge " +
      "settings.stop-check.json into .claude/settings.json — merge, never replace. Never the test " +
      "suite: Stop fires after every response. The script keeps its per-session record under the " +
      "git dir, so nothing is added to .gitignore.",
  },
  {
    id: "guards",
    stage: "build",
    title: "Guards — deny rules for actions that cannot be undone, and a hook on request",
    // The script is written only when the developer also says yes to the hook (`--hook`).
    paths: [".claude/settings.json", GUARD_SCRIPT_REL],
    // After the other settings.json rows: it is the same file, and the last of them to merge in.
    rank: 53,
    template: "settings.guards.json",
    // No `stamps`. The row's CLI writes the script and records it through `stampFile`, so a later
    // release can update it; LOOP_STAMPS is pinned to the skill's template table, which lists what
    // the model stamps itself, and this row's files are the CLI's.
    // Every repo can force-push and rm -rf, so the row applies everywhere. Served means every wanted
    // deny entry, and no hook naming a script that is not there (`guardsStatus`). The hook itself is
    // a yes/no of its own, so a repo that declined it is still served.
    present: (s) => s.guards.served,
    // Like team-plugin: a settings file that does not parse is waited on, never overwritten.
    when: (s) => s.guards.settings !== "unreadable",
    needs: [".claude/settings.json that parses as JSON — Cortex merges into it and never overwrites it"],
    why: (s) => {
      const g = s.guards;
      if (g.settings === "unreadable") return g.problem;
      const stacks = g.stacks.length
        ? `; ${g.stacks.map((x) => `${x.label} detected (${x.evidence}), so its reset is denied too`).join("; ")}`
        : "";
      const hook = g.hookWired ? `, and runs ${GUARD_SCRIPT_REL} before each Bash and PowerShell call` : "";
      if (g.served) return `.claude/settings.json denies all ${g.wanted.length} entries${hook}${stacks}`;
      if (g.hookBroken) return `.claude/settings.json runs ${GUARD_SCRIPT_REL}, which is not there, so every shell call is blocked${stacks}`;
      if (g.hookOutdated && !g.missing.length) return `.claude/settings.json runs ${GUARD_SCRIPT_REL} before Bash calls only, so a PowerShell call goes past it${stacks}`;
      return `a force push, git reset --hard, git clean -f and rm -rf cannot be undone, and .claude/settings.json denies ${g.wanted.length - g.missing.length} of the ${g.wanted.length} entries that stop them${stacks}`;
    },
    command: () => `node "\${CLAUDE_PLUGIN_ROOT}/index/cortex-guards.mjs" . --write`,
    effect:
      "Claude Code refuses these commands in Bash and PowerShell, and its file tools refuse to read .env files (not .env.example), in every " +
      "later session that reads this repo's .claude/settings.json. A Claude Tag session, a cloud project thread and an organisation's " +
      "managed-only policy do not; Cortex's docs/reference/what-lands.md, Where the guards hold, lists them. " +
      "The rules refuse rm -rf and Remove-Item only of /, ~, ., .. and .git written plainly, so rm -rf node_modules still runs, and so does a delete " +
      "of any other path, spelled any way, unless you take the hook. The hook is a " +
      "separate yes/no: it refuses the same actions however they are spelled, and a command that only mentions one, and " +
      "while it is in .claude/settings.json a /ship or /steward watch does not start in this repo, and everyone who opens it on Windows needs Git for Windows, or every shell call there is blocked. " +
      "Deleting a repository or a file through any MCP server is denied too. Removing the entries " +
      "from .claude/settings.json undoes it.",
    brief:
      "Run the row's `command` as it is, never write these files by hand: it merges the deny entries, plus the detected " +
      "stack's, into .claude/settings.json, keeps every other key, and writes nothing if it refuses the file. The hook is " +
      "its own yes/no in the confirmation, unticked by default: `[ ] hook — refuses these actions however they are spelled; " +
      "a /ship or /steward watch will not start in this repo; Windows needs Git for Windows`. Only a yes adds --hook, which stamps " +
      ".claude/hooks/guard-irreversible.sh first. Exit 3 means that script is already there and Cortex did not write it: " +
      "show the diff and ask, and on a yes add --force. Exit 4 means this Windows machine has no Git Bash: say so and leave the hook out. " +
      "One more yes/no, unticked by default: `[ ] ask first — merging, pushing or starting a workflow through a GitHub MCP server " +
      "asks you, and an unattended session waits there`. Only a yes adds --ask-mcp. " +
      "Say the row's `effect` in the offer, and that a rule nobody may " +
      "break belongs on the git host too: branch protection and required checks hold where these files are not read.",
  },
  {
    id: "safe-to-run",
    stage: "build",
    title: "Safe to run — the commands this repo defines, allowed without asking, and a refusal log on request",
    // The log script is written only when the developer also says yes to the log (`--log`).
    paths: (s) => [CLAUDE_MD_SAFE, ".claude/settings.json", ...(s.safeToRun.logWired ? [LOG_SCRIPT_REL] : [])],
    // After the guards row: its deny rules are what this row's allow entries must never contradict.
    rank: 54,
    template: "settings.safe-to-run.json",
    // No `stamps`, as in the guards row: the CLI stamps the log script through `stampFile`.
    // A repo that defines no command has nothing to allow, which is not a gap.
    applies: (s) => s.safeToRun.detected.length > 0 || s.safeToRun.section === "present",
    // Served is the CLAUDE.md list there, every command on it allowed and no allow entry left for one
    // taken off it (`safeToRunStatus`): a struck or flagged command holds the row open only while it
    // is still allowed.
    present: (s) => s.safeToRun.served,
    // The list goes under the verification block, so it waits on one that exists or is being offered.
    // A settings file that does not parse is waited on, never overwritten.
    when: (s) =>
      s.safeToRun.settings !== "unreadable" &&
      s.safeToRun.section !== "duplicate" &&
      (s.safeToRun.section === "present" || s.verification || Boolean(s.commands.test || s.commands.build || s.commands.lint)),
    needs: (s) => [
      s.safeToRun.settings === "unreadable" && ".claude/settings.json that parses as JSON — Cortex merges into it and never overwrites it",
      s.safeToRun.section === "duplicate" && "one Safe to run section in CLAUDE.md, not two",
      s.safeToRun.section !== "present" && !s.verification && !(s.commands.test || s.commands.build || s.commands.lint) &&
        "the verification block in CLAUDE.md — the list is written under it",
    ],
    why: (s) => {
      const t = s.safeToRun;
      if (t.settings === "unreadable") return t.problem;
      const listed = t.commands.map((c) => c.command).join(", ") || "none";
      const over = [
        t.denied.length ? `${t.denied.map((c) => c.command).join(", ")} left out: a deny rule matches, and deny is checked before allow` : "",
        t.asked.length ? `${t.asked.map((c) => c.command).join(", ")} left out: an ask rule matches, and ask is checked before allow` : "",
        t.flagged.length
          ? `${t.flagged.map((c) => c.command).join(", ")} left out: what it runs was flagged (${t.flagged[0].hazards[0]}), and only --keep allows it`
          : "",
        t.stale.length ? `.claude/settings.json still allows ${t.stale.join(", ")}, no longer on the list: --write removes it` : "",
      ].filter(Boolean).join("; ");
      const tail = over ? `; ${over}` : "";
      if (t.served) return `CLAUDE.md lists ${t.commands.length} command(s) as safe to run and .claude/settings.json allows each${tail}`;
      if (t.logBroken) return `.claude/settings.json runs ${LOG_SCRIPT_REL} on a refusal, and it is not there${tail}`;
      if (t.section === "present") {
        return `CLAUDE.md lists ${listed} as safe to run, and .claude/settings.json allows ${t.rules.length - t.missing.length} of ${t.rules.length}${tail}`;
      }
      return `this repo defines ${listed}, and nothing says Claude may run them without asking${tail}`;
    },
    command: () => `node "\${CLAUDE_PLUGIN_ROOT}/index/cortex-safe-to-run.mjs" . --write`,
    effect:
      "Claude Code runs each listed command without asking, exactly as written, in every later session in this repo; anything else still " +
      "asks, and a deny rule still wins over an allow rule. A listed command runs whatever its script or target says, shown beside it, and " +
      "one whose body pipes into a shell, downloads, deletes recursively, pushes, forces, runs sudo or matches a deny rule is left out " +
      "unless you keep it. A command taken off the list loses its allow entry. The refusal log is a " +
      `separate yes/no: it appends each command auto mode refuses to ${LOG_REL}, gitignored, and logs nothing for a deny rule, a ` +
      "hook, or a permission dialog you answer no. Removing the allow entries and the CLAUDE.md list undoes it.",
    brief:
      "First run the row's command without --write and show the user the list it prints, each command with the body it runs: these " +
      "are the only commands the repo defines, and the user approves what each body does, not its name. The user strikes any they do " +
      "not want, passed as --drop \"<command>,<command>\". A command printed under Flagged is left out unless the user, having read " +
      "its body and why it was flagged, says to keep it, passed as --keep \"<command>\"; never keep one on your own judgment. " +
      "Then run the row's `command` as it is, never write these entries by hand: it writes the ### Safe to run list at the end of " +
      "the CLAUDE.md verification block and the same commands as permissions.allow entries, keeps every other key, and writes " +
      "nothing if it refuses. Exit 4 means the verification block is missing: write that row first. The log is its own yes/no, " +
      `unticked by default: \`[ ] refusal log — appends each command auto mode refuses to ${LOG_REL}\`. Only a yes adds --log, ` +
      "which stamps .claude/hooks/log-refusal.sh first. Exit 3 means that script is already there and Cortex did not write it: show " +
      "the diff and ask, and on a yes add --force. Say the row's `effect` in the offer.",
  },
  {
    id: "intent",
    stage: "plan",
    title: "intent/ — the home for the artifact chain",
    paths: ["intent/README.md", "intent/TEMPLATE.md"],
    rank: 60,
    template: "intent.md",
    stamps: [
      { path: "intent/README.md", template: "loop/intent-README.md" },
      { path: "intent/TEMPLATE.md", template: "loop/intent.md" },
    ],
    present: (s) => s.intentHome,
    when: () => true,
    why: (s) =>
      s.review || s.rootBrief
        ? "the chain has somewhere to end; this is where it starts"
        : "an idea with no committed home is re-litigated every time it is raised",
    brief:
      "One folder in this repo, next to the code derived from it. A separate intent repo is only " +
      "worth the overhead when intent spans many repositories. Say who may write to it.",
  },
  {
    id: "evals",
    stage: "test",
    title: "evals/ — regression tests for the agent's own configuration",
    paths: ["evals/", ".github/workflows/agent-evals.yml"],
    rank: 70,
    template: "agent-evals.yml",
    stamps: [{ path: ".github/workflows/agent-evals.yml", template: "loop/agent-evals.yml" }],
    present: (s) => s.evals,
    // Config to regress against, and somewhere to run it. Without CI this is a file nobody runs.
    when: (s) => Boolean(s.ci) && (s.claudeMd || s.rootBrief),
    needs: (s) => [
      !s.ci && "a CI system to run the suite",
      !(s.claudeMd || s.rootBrief) && "CLAUDE.md or AGENTS.md — the configuration an eval regresses against",
    ],
    why: (s) =>
      `${evidence(s.ci, "no CI detected")} is present — CLAUDE.md, skills and hooks steer the agent, so they deserve the regression testing code gets`,
    brief:
      "Seed it with real tasks from recent work, each with the checks that define acceptable. " +
      "Gate on the pass rate. Every production incident becomes an eval and stays one.",
  },
  {
    id: "memory-prompt",
    stage: "maintain",
    title: "A reminder to keep what a session learned",
    paths: [".claude/settings.json", ".claude/hooks/propose-memory.sh"],
    rank: 75,
    template: "settings.propose-memory.json",
    stamps: [{ path: ".claude/hooks/propose-memory.sh", template: "loop/propose-memory.sh" }],
    present: (s) => s.memoryPrompt,
    when: (s) => s.rootBrief && !s.gitBashMissing,
    needs: (s) => [
      !s.rootBrief && "AGENTS.md — the brief comes before the memory beside it",
      s.gitBashMissing && NEEDS_GIT_BASH,
    ],
    why: (s) => `.cortex/memory/ holds ${s.memory.length ? `${s.memory.length} day${s.memory.length === 1 ? "" : "s"}` : "nothing yet"}, and an entry is written only when somebody remembers to`,
    effect: "Once in a session that committed work and wrote no entry, Claude proposes one and saves it only on a yes. It costs one extra turn then.",
    brief:
      "ADR 0039. A yes of its own, unticked, never under `[a]ll`. Stamp propose-memory.sh, which has nothing to fill, then merge " +
      "settings.propose-memory.json into .claude/settings.json — merge, never replace: add to a Stop or SessionStart list that is there.",
  },
  {
    id: "bands",
    stage: "maintain",
    title: "bands.yaml — what closes the loop back to intent",
    paths: ["bands.yaml"],
    rank: 80,
    template: "bands.yaml",
    stamps: [{ path: "bands.yaml", template: "loop/bands.yaml" }],
    present: (s) => s.bands,
    // Last in the chain and it means it: the tiers escalate to a PR, so the review gate has to
    // exist before anything is allowed to open one.
    when: (s) => s.review && Boolean(s.ci),
    needs: (s) => [
      !s.review && "REVIEW.md — the gate a 3σ breach escalates into",
      !s.ci && "a CI system to run the detection script",
    ],
    why: (s) =>
      s.review && s.ci
        ? `REVIEW.md and ${s.ci} are both in place, so a 3σ breach has a gate to escalate into`
        : "a breach with no review gate has nowhere safe to escalate, so this stays closed for now",
    brief:
      "Detection stays deterministic — mean and standard deviation over a rolling window, unit " +
      "tested, no model. The model is what diagnoses AFTER a band is breached. 1σ logs, 2σ " +
      "diagnoses read-only, 3σ may open a PR or trigger a pre-approved runbook. Never more.",
  },
  {
    id: "other-agents",
    stage: "maintain",
    title: "Cortex for the other agents this repo shows — Copilot, Gemini CLI",
    paths: (s) => setupPaths(s.root, detected(s)),
    // Before team-plugin, and after the brief: setup adds an agent's pointer file only beside a
    // root AGENTS.md.
    rank: 85,
    template: null,
    // Only an agent with a committed config can hold the row open, so Codex or Cursor alone has no
    // row: nothing in the repo could ever say it was served.
    applies: (s) => projectAgents(s).length > 0,
    present: (s) => projectAgents(s).every((d) => d.served),
    when: (s) => !projectAgents(s).some((d) => d.problem),
    needs: (s) => projectAgents(s).filter((d) => d.problem).map((d) => `${d.config} that parses as a JSON object — Cortex merges into it and never overwrites it`),
    why: otherAgentsWhy,
    command: (s) => setupLine(projectAgents(s).map((d) => d.agent).join(",")),
    manual: (s) =>
      detected(s).some((d) => d.agent === "copilot")
        ? "For Copilot's cloud agent, on github.com open the repository's Settings > Copilot > MCP servers and add the cortex server there; its runner also needs a Cortex checkout (copilot-setup-steps.yml). Nothing is written for it."
        : null,
    cortexHome: cortexHomeLine,
    effect: (s) =>
      detected(s).some((d) => d.agent === "codex")
        ? `Codex is not in this command: it is set up at user scope (~/.codex/config.toml or $CODEX_HOME), so each developer who uses it runs, on their own machine: ${setupLine("codex")}`
        : null,
    brief:
      "Run the row's `command` as it is, never write these files by hand: it merges, keeps a cortex entry already " +
      "there, and writes nothing if it refuses one file. Say the row's `cortexHome` line, and its `manual` step when " +
      "there is one, and its `effect` — the Codex line, which each developer runs themselves. When codex or gemini is detected and state.otherAgents.skillsMirror is false, offer the " +
      "`.agents/skills/` copy (ADR 0031) in this same question; that answer is /suggest-skills' answer too.",
  },
  {
    id: "team-plugin",
    stage: "maintain",
    title: "Cortex for the whole team — its marketplace and plugin in the committed settings",
    paths: [".claude/settings.json"],
    rank: 90,
    template: null,
    // A block merged into a shared file, like the hooks: no `stamps`, and not in the stamp record.
    // Only a team's repo: on one person's `home` or `lab` repo there is nobody to share it with,
    // and a row named there would be noise every run.
    applies: (s) => s.team.team,
    present: (s) => s.sharedPlugin.served,
    when: (s) => s.sharedPlugin.settings !== "unreadable",
    needs: [".claude/settings.json that parses as JSON — Cortex merges into it and never overwrites it"],
    why: (s) => {
      if (s.sharedPlugin.settings === "unreadable") return s.sharedPlugin.problem;
      const who = evidence(s.team.why, "not a team repo (no work profile, no connector)");
      if (s.sharedPlugin.served) return `${who}; both entries are in .claude/settings.json`;
      return `${who}, so every teammate should run the same Cortex; .claude/settings.json lacks ${s.sharedPlugin.missing.join(" and ")}`;
    },
    brief:
      "Merge with `node \"${CLAUDE_PLUGIN_ROOT}/index/cortex-shared-plugin.mjs\" . --write`, never by hand: " +
      "it adds the marketplace (GitHub marinvch/Cortex, or the organisation's fork when CORTEX_SOURCE or the " +
      "connector's source names one) and cortex@cortex, keeps every other key, and " +
      "refuses a file that does not parse. Say in the offer what committing it does and does not do: " +
      "once a teammate trusts the folder Claude Code registers the marketplace, and the docs still have " +
      "each teammate install the plugin once — claude plugin install cortex@cortex --scope project. " +
      "Auto-update is a separate yes/no, unticked by default: only a yes adds --auto-update, which sets " +
      "\"autoUpdate\": true so every teammate's Claude Code pulls new Cortex releases in the background.",
  },
];

/**
 * Every whole file a loop row stamps, as `{ path, template, row }`, in rank order. One list, read by
 * the stamp record's adoption (`stamps.mjs`) and pinned to the /setup-repo skill's table by a test, so
 * "where does /setup-repo put verifier.md" has one answer.
 */
export const LOOP_STAMPS = [...LOOP_ARTIFACTS]
  .sort((a, b) => a.rank - b.rank || byText(a.id, b.id))
  .flatMap((row) => (row.stamps ?? []).map((s) => ({ ...s, row: row.id })));

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/**
 * What `/setup-repo` would offer this repo, ranked.
 *
 * Three buckets, and the distinction matters to the ritual: `missing` is the worklist, `present` is
 * what to report as already served, and `blocked` is an artifact whose prerequisite is absent. A
 * blocked row is not a failure and is never silently dropped — it is told to the user by name, with
 * the artifact it is waiting on, because an offer that vanishes looks like Cortex forgot it.
 */
export function loopPlan(root, index = null, overrides = {}) {
  const s = readLoopState(root, index, overrides);
  const rows = [...LOOP_ARTIFACTS].sort((a, b) => a.rank - b.rank || byText(a.id, b.id));

  const missing = [];
  const present = [];
  const blocked = [];

  for (const row of rows) {
    if (row.applies && !row.applies(s)) continue;
    const paths = typeof row.paths === "function" ? row.paths(s) : row.paths;
    const entry = {
      id: row.id,
      stage: row.stage,
      title: row.title,
      paths,
      template: row.template,
      why: row.why(s),
      // What the row changes beyond the files in `paths`, or null. A playback lists paths, and a
      // path does not say that a file changes how every later session behaves.
      effect: (typeof row.effect === "function" ? row.effect(s) : row.effect) ?? null,
      brief: row.brief,
      // Carried on every entry, not only the blocked ones, so a caller rendering a blocked row
      // never has to reach back into LOOP_ARTIFACTS to find out what it is waiting on. "Waiting on
      // an earlier artifact" without naming it is the same failure as dropping the row: the user
      // learns an offer exists and not how to unlock it.
      needs: unmet(row, s),
      // The paths Claude Code will not let an unattended run write. Under `claude -p` a write to
      // .claude/ is refused and no allow rule changes that (core/claude-code.js,
      // permission.protected-path.*), so a headless /setup-repo that stamped everything else still
      // leaves these rows missing. Carried here so the ritual can tell that apart from a user who
      // declined the row, and say what to allow, instead of reporting a write that never landed.
      protectedWrites: paths.filter(protectedClaudePath),
    };
    for (const key of ["command", "manual", "cortexHome"]) if (row[key]) entry[key] = row[key](s);
    if (row.present(s)) present.push(entry);
    else if (row.when(s)) missing.push(entry);
    else blocked.push(entry);
  }

  return {
    root,
    greenfield: s.greenfield,
    state: s,
    stages: STAGES,
    missing,
    present,
    blocked,
    // The loop is closed when nothing that applies to this repo is missing. Blocked rows do not
    // hold it open: a repo with no CI is legitimately finished without an eval suite, and reporting
    // it as incomplete forever would train the user to ignore the number.
    complete: missing.length === 0,
    served: present.length,
    total: present.length + missing.length,
  };
}

/**
 * One line for a CLI footer: what the loop is still missing, or that it is closed. Takes a plan
 * `loopPlan` already gave, so a command that printed the plan does not read the repo a second time
 * to print its last line.
 */
export function loopLineOf(plan) {
  if (plan.complete) return `Loop closed — ${plan.served}/${plan.total} artifacts in place`;
  const first = plan.missing[0];
  return `Loop ${plan.served}/${plan.total} — next: ${first.paths[0]} (${first.stage})`;
}

/** `loopLineOf` for a caller with no plan in hand: reads the repo. */
export function loopLine(root, index = null) {
  return loopLineOf(loopPlan(root, index));
}
