// fleet.js — one versioned setup, delivered to many repositories by pull request (#713).
//
// A **setup source** is a git repository holding `fleet.json` (which repositories get the setup) and
// `shared/` (the files they get, at the same path), released by git tag. `fleetStatus` says what each
// repository has; `fleetDeliver` opens one pull request per repository that is behind the tag. A person
// merges it, always: nothing here merges, closes or force-pushes. docs/reference/fleet.md is the user's
// page and docs/adr/0035 the reasoning. The rules:
//
//   - **The content comes from the tag and the list from the checkout.** A tag's files are read with
//     `git ls-tree` and `git cat-file`, so the source's working tree is never switched or written. A
//     repository added to `fleet.json` needs no new tag.
//   - **What was delivered is `.cortex/delivered.json` in the target**, committed by the same pull request:
//     the tag, its commit and a hash per file. It is not the stamp record, whose entries are judged
//     against Cortex's own `templates/`. Its hashes are `hashText`'s, so a line-ending change is no edit.
//   - **A shared file the repository changed is replaced, and the pull request says so by name**, unless
//     `.cortex/exceptions.json` keeps it (`core/exceptions.js`). A file the source stopped shipping is
//     deleted only while it is what was delivered.
//   - **Anything that cannot be decided stops that repository and no other**: a damaged record or
//     exceptions file, a settings.json that does not parse, a link where a file should go. A partial
//     delivery would record a version the repository does not have.
//   - **A file the team also writes is never shipped whole.** `.claude/settings.json` may hold `hooks`
//     alone and is merged (`fleet-hooks.js`) through `writeTracked`; the briefs and `.gitignore` are refused.
//   - **A second run does nothing new.** On the tag, or newer: skipped. Pull request open: left. Closed
//     without a merge: a person said no, and it is not asked again for that tag. Branch pushed and no
//     pull request, which is a run that died in between: the pull request is opened for that branch.
//   - **Every outward call asks `assertDestination` first**: each clone and push, and each `gh` call by
//     the API address it will use. `lab` delivers nothing.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { assertDestination, describeTarget, parseTarget } from "../../core/destinations.js";
import { writeTracked, EDITS_REL } from "../../core/edit-record.js";
import { EXCEPTIONS_REL, exceptionFor, overdue, readExceptions } from "../../core/exceptions.js";
import { assertPublishedFields } from "../../core/gate.js";
import { resolveInRoot } from "../../core/paths.js";
import { resolveProfile } from "../../core/profile.js";
import { carriesCredential } from "../../core/project-file.js";
import { readJson } from "../../core/read-text.js";
import { hashText, newer, readStamps, relPathProblem } from "../../core/stamp-record.js";
import { SETTINGS_REL, entryHash, hooksProblem, mergeHooks } from "./fleet-hooks.js";
import { destinationRefusal, ensureIdentity, repoTop } from "./gitsync.js";
import { byText } from "./text.js";

export const FLEET_JSON = "fleet.json";
export const DELIVERED_REL = ".cortex/delivered.json";
export const DELIVERED_FORMAT = 1;
export const BRANCH_PREFIX = "chore/cortex-";

const SHARED = "shared/";
const SHA = /^[0-9a-f]{64}$/;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const RELEASE = /^v?(\d+\.\d+\.\d+)$/;

/** Files a team writes too: shipping one whole would overwrite theirs in every repository. */
const TEAM_FILES = new Set([
  "agents.md", "claude.md", "gemini.md", ".gitignore", ".gitattributes", ".mcp.json",
  ".github/copilot-instructions.md", ".claude/settings.local.json",
]);

export class FleetRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "FleetRefused";
    this.code = "fleet_refused";
  }
}

const refuse = (message) => { throw new FleetRefused(message); };

// --- processes -----------------------------------------------------------------------------------

export const errorText = (e) => String(e?.stderr?.toString().trim() || e?.message || e);

function gitBytes(cwd, args, { env = process.env, input } = {}) {
  return execFileSync("git", args, {
    cwd, input, maxBuffer: 256 * 1024 * 1024, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    // A credential prompt would hang a CI job, and a path is a path even when it holds a `*`.
    env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" },
  });
}
export const git = (cwd, args, opts) => gitBytes(cwd, args, opts).toString("utf8");

/**
 * Run `gh`. `GH_PATH` is gh's own variable for where its executable is; one naming a `.mjs` or `.js`
 * file is run by this Node, which is how a test stands in for GitHub on every platform.
 */
export function runGh(args, { env = process.env, input } = {}) {
  const bin = String(env.GH_PATH ?? "").trim() || "gh";
  const [cmd, argv] = /\.m?js$/.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args];
  try {
    return execFileSync(cmd, argv, {
      env: { ...env, GH_PROMPT_DISABLED: "1" }, input, maxBuffer: 64 * 1024 * 1024,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    }).toString("utf8");
  } catch (e) {
    if (e?.code === "ENOENT") throw new Error("the GitHub CLI (gh) is not installed or not on PATH");
    throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${errorText(e)}`);
  }
}

// --- the setup source ----------------------------------------------------------------------------

/** Why a path may not be shipped, or null. */
function shipProblem(path) {
  const pp = relPathProblem(path);
  if (pp) return `its path ${pp}`;
  const low = path.toLowerCase();
  if (low.split("/").includes(".git")) return "it is inside .git";
  if (low === ".cortex" || low.startsWith(".cortex/")) return ".cortex/ holds each repository's own records and memory";
  if (low.startsWith(".github/workflows/")) return "a workflow runs with each repository's secrets, and the permissions delivery asks for cannot push one";
  if (TEAM_FILES.has(low)) return "each team writes its own; put a shared rule in .claude/rules/ instead";
  return null;
}

/** Every problem with `fleet.json`, as sentences. No address is repeated: it may hold a credential. */
export function fleetProblems(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["not an object"];
  const problems = [];
  for (const k of Object.keys(doc)) if (!["format", "repositories"].includes(k)) problems.push(`unknown key ${JSON.stringify(k)}`);
  if (doc.format !== 1) problems.push("format must be 1");
  if (!Array.isArray(doc.repositories)) return [...problems, "repositories must be a list of git addresses"];
  const seen = new Set();
  doc.repositories.forEach((url, i) => {
    const bad = (why) => problems.push(`repository ${i + 1} ${why}`);
    if (typeof url !== "string" || !url.trim() || /[\s\u0000-\u001f]/.test(url.trim())) return bad("is not a git address");
    if (url.startsWith("-") || /^[a-z0-9]+::/i.test(url)) return bad("is not a git address");
    if (carriesCredential(url)) return bad("carries a credential; use an address with none and let git's credential helper sign in");
    const t = parseTarget(url);
    if (!t) return bad("is not a git address");
    // Cloned from a directory of its own, where a relative path means nothing.
    if (t.local && !isAbsolute(url) && !/^file:/i.test(url)) return bad("is a relative path; write the whole address");
    const key = t.local ? url : describeTarget(t);
    if (seen.has(key)) bad("is listed twice");
    seen.add(key);
  });
  return problems;
}

/** The newest `x.y.z` or `vx.y.z` tag, or null. A pre-release is delivered only when named. */
function newestTag(dir) {
  const tags = git(dir, ["tag", "--list"]).split(/\r?\n/).filter((t) => RELEASE.test(t));
  return tags.reduce((best, t) => (best === null || newer(RELEASE.exec(t)[1], RELEASE.exec(best)[1]) ? t : best), null);
}

/** Read the source at `dir`. `tag` null means the newest release. Writes nothing; throws `FleetRefused`. */
export function readSetup(dir, { tag = null } = {}) {
  const top = repoTop(dir) ?? refuse(`${dir} is not a git repository, so it is not a setup source`);
  const listFile = join(top, FLEET_JSON);
  if (!existsSync(listFile)) refuse(`${top} has no ${FLEET_JSON}, so it is not a setup source (docs/reference/fleet.md shows one)`);
  let doc;
  try { doc = readJson(listFile); } catch (e) { refuse(`${FLEET_JSON} is not readable as JSON (${e.message})`); }
  const problems = fleetProblems(doc);
  if (problems.length) refuse(`${FLEET_JSON}: ${problems.join("; ")}`);

  const name = tag ?? newestTag(top) ?? refuse("the setup source has no release tag such as v1.0.0; tag one, or in CI fetch the tags (fetch-depth: 0)");
  if (!TAG.test(name)) refuse(`${JSON.stringify(name)} cannot be used as a version: letters, digits, dots, dashes, plus and underscore only`);
  let commit;
  try {
    commit = git(top, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}^{commit}`]).trim();
  } catch {
    refuse(`the setup source has no tag ${name}; in CI, fetch the tags (fetch-depth: 0)`);
  }

  const files = new Map();
  let hooks = {};
  for (const row of git(top, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", SHARED]).split("\0").filter(Boolean)) {
    const [, mode, sha, full] = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]*)$/.exec(row);
    const path = full.slice(SHARED.length);
    if (!mode.startsWith("100")) refuse(`${full} at ${name} is a link or a submodule; the setup ships plain files`);
    const why = shipProblem(path);
    if (why) refuse(`${full} at ${name} cannot be delivered: ${why}`);
    const bytes = gitBytes(top, ["cat-file", "blob", sha]);
    if (path === SETTINGS_REL) {
      let settings;
      try { settings = JSON.parse(bytes.toString("utf8")); } catch { refuse(`${full} at ${name} is not valid JSON`); }
      const problem = hooksProblem(settings);
      if (problem) refuse(`${full} at ${name} ${problem}`);
      const other = Object.keys(settings).filter((k) => k !== "hooks");
      if (other.length) refuse(`${full} at ${name} may hold hooks alone, and it also sets ${other.join(", ")}: the rest of settings.json is each team's`);
      hooks = settings.hooks ?? {};
    } else files.set(path, { bytes, hash: hashBytes(bytes), exec: mode === "100755" });
  }
  if (!files.size && !Object.keys(hooks).length) refuse(`the setup source has nothing under ${SHARED} at ${name}`);

  let origin = null;
  try { origin = parseTarget(git(top, ["remote", "get-url", "origin"]).trim()); } catch { /* a source with no remote */ }
  return { dir: top, name: origin && !origin.local ? describeTarget(origin) : null, tag: name, commit, repositories: doc.repositories.map((u) => u.trim()), files, hooks };
}

/** `hashText` for text, and the plain digest for bytes that are not UTF-8. */
function hashBytes(bytes) {
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? hashText(text) : createHash("sha256").update(bytes).digest("hex");
}

// --- the delivery record -------------------------------------------------------------------------

export function deliveredProblems(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["not an object"];
  const problems = [];
  const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (doc.format !== DELIVERED_FORMAT) problems.push(`format must be ${DELIVERED_FORMAT}`);
  if (typeof doc.version !== "string" || !TAG.test(doc.version)) problems.push("version must be a tag name");
  if (!isMap(doc.files)) problems.push("files must be an object keyed by path");
  else for (const [p, h] of Object.entries(doc.files)) if (shipProblem(p) || !SHA.test(h)) problems.push(`files[${JSON.stringify(p)}] is not a delivered file`);
  if (!isMap(doc.hooks)) problems.push("hooks must be an object keyed by event");
  else for (const [e, l] of Object.entries(doc.hooks)) if (!Array.isArray(l) || !l.every((h) => SHA.test(h))) problems.push(`hooks[${JSON.stringify(e)}] must be a list of digests`);
  return problems;
}

function parseDelivered(doc) {
  const problems = deliveredProblems(doc);
  if (problems.length) throw new Error(`${DELIVERED_REL}: ${problems.join("; ")}`);
  return doc;
}

/** The checkout's delivery record, or null when nothing was delivered. A damaged one throws. */
export function readDelivered(root) {
  const file = resolveInRoot(root, DELIVERED_REL);
  if (!existsSync(file)) return null;
  let doc;
  try { doc = readJson(file); } catch (e) { throw new Error(`${DELIVERED_REL} is not readable as JSON (${e.message})`); }
  return parseDelivered(doc);
}

const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => byText(a, b)));

// --- one repository ------------------------------------------------------------------------------

/** Clone `url` into a directory of its own, run `fn(dir)`, and delete it. Nothing else is written. */
export function withClone(url, { policy, env }, fn) {
  assertDestination(url, { kind: "git", policy, env, inbound: true });
  const tmp = mkdtempSync(join(tmpdir(), "cortex-fleet-"));
  try {
    // An `insteadOf` rule can send the address somewhere else, and that is the place to check.
    const real = git(tmp, ["ls-remote", "--get-url", url], { env }).trim();
    assertDestination(real, { kind: "git", policy, env, inbound: true });
    const dir = join(tmp, "repo");
    // autocrlf off: the bytes compared and written back are the repository's, on every platform.
    git(tmp, ["-c", "core.autocrlf=false", "clone", "-q", "--depth", "1", "-c", "core.autocrlf=false", "--", url, dir], { env });
    return fn(dir);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** `path → mode` for everything git tracks in the clone. A link checks out as a plain file on Windows; its mode does not lie. */
function trackedModes(dir) {
  const out = new Map();
  for (const row of git(dir, ["ls-files", "-s", "-z"]).split("\0").filter(Boolean)) {
    const tab = row.indexOf("\t");
    out.set(row.slice(tab + 1), row.slice(0, 6));
  }
  return out;
}

/** Why `path` cannot be read or written as a plain file in this repository, or null. */
function placeProblem(modes, path) {
  const mode = modes.get(path);
  if (mode && !mode.startsWith("100")) return "is a link or a submodule there";
  for (let d = dirname(path); d !== "."; d = dirname(d)) if (modes.has(d)) return `cannot be placed: ${d} is not a directory there`;
  for (const p of modes.keys()) if (p.startsWith(`${path}/`)) return "is a directory there";
  return null;
}

/**
 * What delivering `setup` into the checkout `dir` would do, decided before anything is written:
 *
 *   version   the recorded tag, or null       cortex   the version in the stamp record, or null
 *   items     `{ path, state }` for each shared item that is not as this tag has it:
 *               missing   not there                         behind    as delivered, and the tag has a newer one
 *               changed   not what was delivered: replaced  excepted  kept by an exception
 *               retired   no longer shipped: deleted        left      no longer shipped, changed here: kept
 *               blocked   cannot be delivered; `why` says so
 *   record    the delivery record to write     settings   the merged settings.json, or null for no change
 *   exceptions, expired                        as `core/exceptions.js` reads them
 *
 * Throws on a damaged record or exceptions file.
 */
export function planDelivery(dir, setup, { today } = {}) {
  const modes = trackedModes(dir);
  for (const rel of [DELIVERED_REL, EXCEPTIONS_REL, EDITS_REL]) {
    const why = placeProblem(modes, rel);
    if (why) throw new Error(`${rel} ${why}`);
  }
  const delivered = readDelivered(dir);
  const exceptions = readExceptions(dir);
  let cortex = null;
  try { cortex = readStamps(dir)?.cortex ?? null; } catch { /* `cortex check` names a damaged stamp record */ }

  const items = [];
  const add = (path, state, why) => items.push({ path, state, ...(why ? { why } : {}) });
  const files = {};
  const read = (path) => (modes.has(path) ? readFileSync(resolveInRoot(dir, path)) : null);

  for (const [path, want] of setup.files) {
    if (exceptionFor(exceptions, path)) { add(path, "excepted"); continue; }
    const why = placeProblem(modes, path);
    if (why) { add(path, "blocked", why); continue; }
    files[path] = want.hash;
    const bytes = read(path);
    if (bytes === null) { add(path, "missing"); continue; }
    const hash = hashBytes(bytes);
    if (hash === want.hash) {
      if (want.exec && modes.get(path) !== "100755") add(path, "behind", "is not executable");
    } else add(path, hash === delivered?.files[path] ? "behind" : "changed");
  }
  for (const [path, was] of Object.entries(delivered?.files ?? {})) {
    if (setup.files.has(path) || !modes.has(path) || placeProblem(modes, path)) continue;
    if (exceptionFor(exceptions, path)) add(path, "excepted");
    else add(path, hashBytes(read(path)) === was ? "retired" : "left");
  }

  let settings = null;
  let hooks = sorted(Object.fromEntries(Object.entries(setup.hooks).map(([e, list]) => [e, list.map(entryHash)])));
  const earlier = delivered?.hooks ?? {};
  if (Object.keys(setup.hooks).length || Object.keys(earlier).length) {
    if (exceptionFor(exceptions, SETTINGS_REL)) {
      add(SETTINGS_REL, "excepted");
      hooks = earlier; // still what an earlier delivery put there, so a later one can take it out
    } else {
      const place = placeProblem(modes, SETTINGS_REL);
      const before = place ? null : read(SETTINGS_REL)?.toString("utf8") ?? null;
      const m = place ? { problem: place } : mergeHooks(before, setup.hooks, earlier);
      if (m.problem) add(SETTINGS_REL, "blocked", m.problem);
      else if (m.text !== before) {
        const n = (k, verb) => (k ? [`${k} hook ${k === 1 ? "entry" : "entries"} to ${verb}`] : []);
        settings = { before, text: m.text };
        add(SETTINGS_REL, m.added ? "missing" : "behind", [...n(m.added, "add"), ...n(m.removed, "take out")].join(", "));
      }
    }
  }

  items.sort((a, b) => byText(a.path, b.path));
  return {
    version: delivered?.version ?? null, cortex, items, settings, exceptions, expired: overdue(exceptions, today),
    record: { format: DELIVERED_FORMAT, source: setup.name, version: setup.tag, commit: setup.commit, files: sorted(files), hooks },
  };
}

/** `none`, `current`, `ahead` or `behind`: the recorded version against the tag being asked about. */
function standing(version, tag) {
  if (version === null) return "none";
  if (version === tag) return "current";
  const [a, b] = [RELEASE.exec(version)?.[1], RELEASE.exec(tag)?.[1]];
  return a && b && newer(a, b) ? "ahead" : "behind";
}

/** Write the plan into the clone on `branch` and commit it. Only the paths the plan names are touched. */
function commitPlan(dir, setup, plan, branch, env) {
  git(dir, ["checkout", "-q", "-b", branch], { env });
  const paths = [DELIVERED_REL];
  const exec = [];
  for (const { path, state } of plan.items) {
    if (["missing", "behind", "changed"].includes(state) && setup.files.has(path)) {
      const file = setup.files.get(path);
      const abs = resolveInRoot(dir, path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, file.bytes);
      paths.push(path);
      if (file.exec) exec.push(path);
    } else if (state === "retired") {
      rmSync(resolveInRoot(dir, path));
      paths.push(path);
    }
  }
  if (plan.settings) {
    writeTracked(dir, SETTINGS_REL, plan.settings.text, { before: plan.settings.before, by: "fleet" });
    paths.push(SETTINGS_REL, EDITS_REL);
  }
  const record = resolveInRoot(dir, DELIVERED_REL);
  mkdirSync(dirname(record), { recursive: true });
  writeFileSync(record, `${JSON.stringify(plan.record, null, 2)}\n`);
  // -f: a repository that ignores `.claude/` or `.cortex/` would otherwise lose the file without a word,
  // and with it the record that keeps the next run from delivering again.
  git(dir, ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], { env, input: paths.join("\0") });
  for (const path of exec) git(dir, ["update-index", "--chmod=+x", "--", path], { env });
  ensureIdentity(dir);
  git(dir, ["commit", "-q", "-m", `chore: deliver setup ${setup.tag}`], { env });
}

/** Does `branch` on the remote hold this delivery? True only when its record names the tag's commit. */
function branchHoldsDelivery(dir, branch, setup, env) {
  try {
    git(dir, ["fetch", "-q", "--depth", "1", "origin", `refs/heads/${branch}`], { env });
    const doc = parseDelivered(JSON.parse(git(dir, ["show", `FETCH_HEAD:${DELIVERED_REL}`], { env })));
    return doc.version === setup.tag && doc.commit === setup.commit;
  } catch {
    return false;
  }
}

// --- pull requests -------------------------------------------------------------------------------

/** `{ repo, api }` for an address `gh` can open a pull request at, or null. */
export function forgeOf(url) {
  const t = parseTarget(url);
  if (!t || t.local || t.scheme === "unc" || t.segments.length !== 2) return null;
  const path = t.segments.join("/");
  return {
    repo: `${t.host}/${path}`,
    api: t.host === "github.com" ? `https://api.github.com/repos/${path}` : `https://${t.host}/api/v3/repos/${path}`,
  };
}

/** Pull requests from this repository's own branches; a fork's branch can carry any name. */
export function listPrs(forge, { policy, env }, filter) {
  assertDestination(forge.api, { kind: "https", policy, env, inbound: true });
  const out = runGh(["pr", "list", "--repo", forge.repo, ...filter, "--limit", "200",
    "--json", "number,url,state,headRefName,isCrossRepository"], { env });
  return JSON.parse(out).filter((p) => !p.isCrossRepository)
    .map((p) => ({ number: p.number, url: p.url, state: String(p.state).toUpperCase(), branch: p.headRefName }));
}

function prBody(setup, plan) {
  const of = (state) => plan.items.filter((i) => i.state === state);
  const lines = [`Brings this repository to \`${setup.tag}\` of the shared setup${setup.name ? ` in ${setup.name}` : ""} (\`${setup.commit.slice(0, 12)}\`).`];
  const section = (title, rows) => { if (rows.length) lines.push("", `**${title}**`, "", ...rows); };
  const row = (i) => `- \`${i.path}\`${i.why ? `: ${i.why}` : ""}`;
  section(`Replaces this repository's own version. To keep one, close this, add it to \`${EXCEPTIONS_REL}\` with a reason, an owner and a review date, and it is left alone from the next version on`, of("changed").map(row));
  section("Added", of("missing").map(row));
  section("Updated", of("behind").map(row));
  section("Removed, because the setup no longer ships it", of("retired").map(row));
  section("No longer shipped, and left because it was changed here", of("left").map(row));
  section("Left alone by an exception", of("excepted").map((i) => {
    const e = exceptionFor(plan.exceptions, i.path);
    return `- \`${i.path}\`: owner ${e.owner}, review ${e.review}${plan.expired.includes(e) ? " (**passed**)" : ""}`;
  }));
  lines.push("", "Opened by `cortex fleet deliver`. It never merges: that is a person's decision.");
  return `${lines.join("\n")}\n`;
}

// --- the two commands ----------------------------------------------------------------------------

export const nameOf = (url) => { const t = parseTarget(url); return t && !t.local ? describeTarget(t) : url; };

/**
 * What each repository has, against `setup`'s tag. One row per repository:
 * `{ repository, state, version, cortex, items, expired, prs, prsUnknown, error }`, where `state` is
 * `current`, `behind`, `ahead`, `none` (nothing delivered) or `unknown`, with `error` saying why.
 * `prs` is the open delivery pull requests, or null with the reason in `prsUnknown`. Writes nothing.
 */
export function fleetStatus(setup, { env = process.env, policy = resolveProfile({ env }).policy, today } = {}) {
  return setup.repositories.map((url) => {
    const row = { repository: nameOf(url), state: "unknown", version: null, cortex: null, items: [], expired: [], prs: null, prsUnknown: null, error: null };
    try {
      const plan = withClone(url, { policy, env }, (dir) => planDelivery(dir, setup, { today }));
      Object.assign(row, { state: standing(plan.version, setup.tag), version: plan.version, cortex: plan.cortex, items: plan.items, expired: plan.expired });
    } catch (e) {
      row.error = errorText(e);
    }
    const forge = forgeOf(url);
    if (!forge) row.prsUnknown = "not an address on GitHub";
    else {
      try {
        row.prs = listPrs(forge, { policy, env }, ["--state", "open"]).filter((p) => p.branch.startsWith(BRANCH_PREFIX))
          .map(({ number, url: link, branch }) => ({ number, url: link, branch }));
      } catch (e) {
        row.prsUnknown = errorText(e);
      }
    }
    return row;
  });
}

function deliverOne(url, setup, { policy, env, today, dryRun }) {
  const branch = BRANCH_PREFIX + setup.tag;
  return withClone(url, { policy, env }, (dir) => {
    const plan = planDelivery(dir, setup, { today });
    const was = { version: plan.version, items: plan.items, expired: plan.expired };
    const at = standing(plan.version, setup.tag);
    if (at === "current") return { ...was, result: "on-version" };
    if (at === "ahead") return { ...was, result: "ahead" };
    const blocked = plan.items.filter((i) => i.state === "blocked");
    if (blocked.length) throw new Error(blocked.map((i) => `${i.path} ${i.why}`).join("; "));

    const forge = forgeOf(url);
    if (!forge) throw new Error("a pull request needs an address on GitHub, as in https://github.com/<owner>/<repo>");
    const prs = listPrs(forge, { policy, env }, ["--state", "all", "--head", branch]).filter((p) => p.branch === branch);
    const pr = prs.find((p) => p.state === "OPEN") ?? prs[0];
    if (pr?.state === "OPEN") return { ...was, result: "already-open", pr: pr.url };
    if (pr?.state === "MERGED") throw new Error(`${pr.url} was merged, and the default branch does not hold ${setup.tag}; look at what was merged`);
    if (pr) return { ...was, result: "declined", pr: pr.url };

    const pushed = !!git(dir, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], { env }).trim();
    if (pushed && !branchHoldsDelivery(dir, branch, setup, env)) throw new Error(`a branch ${branch} is there already and does not hold this delivery; it was not touched`);
    if (dryRun) return { ...was, result: "would-open" };
    const base = git(dir, ["symbolic-ref", "--short", "HEAD"], { env }).trim();
    if (!pushed) {
      commitPlan(dir, setup, plan, branch, env);
      const refused = destinationRefusal(dir, { policy, env }, { push: true });
      if (refused) throw new Error(refused);
      git(dir, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`], { env });
    }
    assertDestination(forge.api, { kind: "https", policy, env });
    const link = runGh(["pr", "create", "--repo", forge.repo, "--head", branch, "--base", base,
      "--title", `chore: deliver setup ${setup.tag}`, "--body-file", "-"], { env, input: prBody(setup, plan) }).trim();
    return { ...was, result: "opened", pr: link };
  });
}

/**
 * One pull request per repository behind `setup`'s tag. `{ warnings, repositories }`, a row each:
 * `{ repository, result, version, items, expired, pr, error }`, `result` one of `opened`, `would-open`,
 * `already-open`, `declined`, `on-version`, `ahead` or `failed`. One failure does not stop the rest.
 */
export function fleetDeliver(setup, { env = process.env, policy = resolveProfile({ env }).policy, today, dryRun = false } = {}) {
  if (!policy?.outwardSync && !dryRun) refuse(`the ${policy?.label ?? "current"} profile sends nothing off this machine, so nothing is delivered`);
  // Checked before the first clone: the same text goes to every repository.
  const texts = Object.fromEntries([...setup.files].map(([path, f]) => [path, f.bytes.toString("utf8")]));
  const { warnings } = assertPublishedFields({ ...texts, [SETTINGS_REL]: setup.hooks }, { policy, env });
  const repositories = setup.repositories.map((url) => {
    const row = { repository: nameOf(url), result: "failed", version: null, items: [], expired: [], pr: null, error: null };
    try {
      return Object.assign(row, deliverOne(url, setup, { policy, env, today, dryRun }));
    } catch (e) {
      return Object.assign(row, { error: errorText(e) });
    }
  });
  return { warnings, repositories };
}
