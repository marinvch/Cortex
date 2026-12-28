#!/usr/bin/env node
// cortex-cross-map.mjs — the cross-repository map: built, kept fresh by pull request, and asked (#719).
//
//   node tools/cortex-cross-map.mjs build <dir of checkouts> [--out FILE]   # print it, or write FILE
//   node tools/cortex-cross-map.mjs refresh [--source <map checkout>] [--dry-run]
//   node tools/cortex-cross-map.mjs ask "<endpoint, file, screen or repo>" [--map FILE] [--json]
//
// `refresh` runs in a checkout of the repository that keeps the map. That repository has a `fleet.json`
// naming the repositories, the same file `cortex fleet` reads. It clones each one, builds the map, and
// when an edge changed opens one pull request. docs/reference/cross-repo-map.md is the user's page.
// The rules:
//
//   - **It never merges, closes or force-pushes**, and never writes in the checkout it is run from. An
//     open map pull request gets a commit on top. One closed without a merge is a no, and that same change is
//     not opened again.
//   - **One repository that cannot be read stops the whole refresh.** A map without it would show every one of
//     its edges as removed.
//   - **Every outward call asks `assertDestination` first**, in the fleet helpers this reuses, and the map
//     passes the publish gate before it is pushed. `lab` sends nothing.
//
// It imports from both leaves, which only a tool may do: the map is index/'s and the pull request is mcp/'s.
//
// Exit codes: 0 done · 1 the refresh failed, or `ask` found nothing · 2 not usable as asked.

import "../core/stdout.js";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assertDestination } from "../core/destinations.js";
import { assertPublishedFields } from "../core/gate.js";
import { resolveInRoot } from "../core/paths.js";
import { resolveProfile } from "../core/profile.js";
import { readJson } from "../core/read-text.js";
import { buildIndex } from "../index/lib/build.mjs";
import { askMap, crossMap, diffMaps, diffText, edgeLine, MAP_FILE, mapProblem, mapText } from "../index/lib/cross-map.mjs";
import { resolveRoutes, workspaceRepos } from "../index/lib/routes.mjs";
import { errorText, FLEET_JSON, fleetProblems, forgeOf, git, listPrs, nameOf, runGh, withClone } from "../mcp/lib/fleet.js";
import { destinationRefusal, ensureIdentity, repoTop } from "../mcp/lib/gitsync.js";

export const BRANCH = "chore/cross-repo-map";
const FLOOR = "A floor, not a total: URLs built at runtime and handlers Cortex cannot read are not in it.";

export class MapRefused extends Error {}
const refuse = (m) => { throw new MapRefused(m); };

const mapOf = (repos) => crossMap(repos, resolveRoutes(repos.map((r) => ({ name: r.name, routes: r.index.routes }))));

/** The map of the checkouts directly under `dir`, always from the code as it is now. */
export function buildFromWorkspace(dir) {
  const members = workspaceRepos(dir);
  if (!members.length) refuse(`no git repositories directly under ${dir}`);
  return mapOf(members.map((m) => ({ name: m.name, index: buildIndex(m.root) })));
}

/** A map file, checked. */
export function readMap(file) {
  let doc;
  try { doc = readJson(file); } catch (e) { refuse(`${file} could not be read as JSON (${e.message})`); }
  const problem = mapProblem(doc);
  if (problem) refuse(`${file} is not a map: ${problem}`);
  return doc;
}

/** The map near `cwd`: in this repository, or in a checkout beside it. Two are a question, not a guess. */
export function findMap(cwd) {
  const top = repoTop(cwd) ?? cwd;
  if (existsSync(join(top, MAP_FILE))) return join(top, MAP_FILE);
  const parent = dirname(top);
  const beside = readdirSync(parent).sort().map((n) => join(parent, n, MAP_FILE)).filter((p) => existsSync(p));
  if (beside.length === 1) return beside[0];
  refuse(beside.length ? `more than one map here: ${beside.join(", ")}. Name one with --map` : `no ${MAP_FILE} in this repository or in a checkout beside it. Name one with --map`);
}

function readList(dir) {
  const top = repoTop(dir) ?? refuse(`${dir} is not a git repository`);
  if (!existsSync(join(top, FLEET_JSON))) refuse(`${top} has no ${FLEET_JSON} naming the repositories to map`);
  let doc;
  try { doc = readJson(join(top, FLEET_JSON)); } catch (e) { refuse(`${FLEET_JSON} is not readable as JSON (${e.message})`); }
  const problems = fleetProblems(doc);
  if (problems.length) refuse(`${FLEET_JSON}: ${problems.join("; ")}`);
  if (!doc.repositories.length) refuse(`${FLEET_JSON} names no repository`);
  let origin;
  try { origin = git(top, ["remote", "get-url", "origin"]).trim(); } catch { refuse(`${top} has no origin to open a pull request at`); }
  return { origin, repositories: doc.repositories.map((u) => u.trim()) };
}

/** `web`, or `org/web` when two listed repositories share the last part of their address. */
function shortNames(urls) {
  const parts = urls.map((u) => u.replace(/[\\/]+$/, "").replace(/\.git$/, "").split(/[\\/:]/).filter(Boolean));
  const last = parts.map((p) => p.at(-1));
  return parts.map((p, i) => (last.filter((n) => n === last[i]).length > 1 ? p.slice(-2).join("/") : last[i]));
}

function prBody(diff, commits) {
  return [
    "The calls between these repositories changed since the committed map.", "", diffText(diff) || "Only the counts of what was read changed.", "",
    "**Read from**", "", ...commits.map((c) => `- ${c.repository} at \`${c.commit}\``), "",
    FLOOR, "", "Opened by `cortex-cross-map.mjs refresh`. It never merges: that is a person's decision.", "",
  ].join("\n");
}

/**
 * Build the map from fresh clones and offer it as a pull request.
 * `{ result, pr, diff, warnings }`, `result` one of `unchanged`, `would-open`, `opened`, `updated`, `already-open`, `declined`.
 */
export function refresh(dir, { env = process.env, policy = resolveProfile({ env }).policy, dryRun = false } = {}) {
  const { origin, repositories } = readList(dir);
  if (!policy?.outwardSync && !dryRun) refuse(`the ${policy?.label ?? "current"} profile sends nothing off this machine`);
  const names = shortNames(repositories);
  const commits = [];
  const repos = repositories.map((url, i) => {
    try {
      return withClone(url, { policy, env }, (at) => {
        commits.push({ repository: nameOf(url), commit: git(at, ["rev-parse", "HEAD"], { env }).trim().slice(0, 12) });
        return { name: names[i], index: buildIndex(at) };
      });
    } catch (e) {
      throw new Error(`${nameOf(url)} could not be read, so no map was made: ${errorText(e)}`);
    }
  });
  const text = mapText(mapOf(repos));
  const { warnings } = assertPublishedFields({ [MAP_FILE]: text }, { policy, env });

  return withClone(origin, { policy, env }, (at) => {
    const file = resolveInRoot(at, MAP_FILE);
    const before = existsSync(file) ? readMap(file) : null;
    const old = before ? mapText(before) : "";
    const diff = diffMaps(before, JSON.parse(text));
    const done = (result, pr = null) => ({ result, pr, diff, warnings });
    if (old === text) return done("unchanged");

    const forge = forgeOf(origin) ?? refuse("a pull request needs an address on GitHub, as in https://github.com/<owner>/<repo>");
    const prs = listPrs(forge, { policy, env }, ["--state", "all"]).filter((p) => p.branch.startsWith(BRANCH));
    const open = prs.find((p) => p.state === "OPEN");
    const onBranch = (branch) => {
      git(at, ["fetch", "-q", "--depth", "1", "origin", `refs/heads/${branch}`], { env });
      try { return git(at, ["show", `FETCH_HEAD:${MAP_FILE}`], { env }); } catch { return null; }
    };
    const commit = () => {
      writeFileSync(file, text);
      git(at, ["add", "-f", "--", MAP_FILE], { env });
      ensureIdentity(at);
      git(at, ["commit", "-q", "-m", "chore: refresh the cross-repository map"], { env });
    };
    const push = (branch) => {
      const refused = destinationRefusal(at, { policy, env }, { push: true });
      if (refused) throw new Error(refused);
      git(at, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`], { env });
    };
    const body = prBody(diff, commits);

    if (open) {
      if (onBranch(open.branch) === text) return done("already-open", open.url);
      if (dryRun) return done("would-open", open.url);
      git(at, ["checkout", "-q", "--detach", "FETCH_HEAD"], { env });
      commit();
      push(open.branch);
      assertDestination(forge.api, { kind: "https", policy, env });
      runGh(["pr", "edit", String(open.number), "--repo", forge.repo, "--body-file", "-"], { env, input: body });
      return done("updated", open.url);
    }

    // The branch is named for the change itself, so a declined change is recognised and a new one is not
    // mistaken for it. The same change can be right again after it was merged and undone: that gets a number.
    const id = createHash("sha256").update(old).update("\0").update(text).digest("hex").slice(0, 10);
    const same = prs.filter((p) => p.branch === `${BRANCH}-${id}` || p.branch.startsWith(`${BRANCH}-${id}-`));
    const declined = same.find((p) => p.state === "CLOSED");
    if (declined) return done("declined", declined.url);
    const branch = `${BRANCH}-${id}${same.length ? `-${same.length + 1}` : ""}`;
    const pushed = !!git(at, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], { env }).trim();
    if (pushed && onBranch(branch) !== text) throw new Error(`a branch ${branch} is there already and does not hold this map; it was not touched`);
    if (dryRun) return done("would-open");
    const base = git(at, ["symbolic-ref", "--short", "HEAD"], { env }).trim();
    if (!pushed) { commit(); push(branch); }
    assertDestination(forge.api, { kind: "https", policy, env });
    return done("opened", runGh(["pr", "create", "--repo", forge.repo, "--head", branch, "--base", base,
      "--title", "chore: refresh the cross-repository map", "--body-file", "-"], { env, input: body }).trim());
  });
}

const USAGE = `usage: node tools/cortex-cross-map.mjs build <dir of checkouts> [--out FILE]
       node tools/cortex-cross-map.mjs refresh [--source <map checkout>] [--dry-run]
       node tools/cortex-cross-map.mjs ask "<endpoint, file, screen or repo>" [--map FILE] [--json]`;
const FLAGS = { build: { out: 1 }, refresh: { source: 1, "dry-run": 0 }, ask: { map: 1, json: 0 } };
const SAID = {
  unchanged: "The committed map matches the code.", "would-open": "The map changed. Nothing was pushed or opened.", opened: "Opened",
  updated: "Added a commit to", "already-open": "Already open:", declined: "Closed without a merge, so not opened again:",
};

function parse(argv) {
  const [cmd, ...rest] = argv;
  const known = FLAGS[cmd] ?? refuse(USAGE);
  const args = {}, words = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("--")) { words.push(rest[i]); continue; }
    const name = rest[i].slice(2);
    // An unknown flag is refused: `--dryrun` read as nothing would open a pull request.
    if (!(name in known)) refuse(`unknown flag --${name}\n${USAGE}`);
    if (!known[name]) { args[name] = true; continue; }
    if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) refuse(`--${name} needs a value\n${USAGE}`);
    args[name] = rest[++i];
  }
  if (words.length !== (cmd === "refresh" ? 0 : 1)) refuse(USAGE);
  return { cmd, word: words[0], args };
}

function main(argv) {
  try {
    const { cmd, word, args } = parse(argv);
    if (cmd === "build") {
      const map = buildFromWorkspace(resolve(word));
      if (!args.out) { process.stdout.write(mapText(map)); return 0; }
      writeFileSync(resolve(args.out), mapText(map));
      console.log(`${map.edges.length} edges between ${map.repositories.length} repositories, written to ${args.out}\n${FLOOR}`);
      return 0;
    }
    if (cmd === "ask") {
      const file = args.map ? resolve(args.map) : findMap(process.cwd());
      const edges = askMap(readMap(file), word);
      if (args.json) console.log(JSON.stringify({ map: file, edges }, null, 2));
      else {
        console.log(`From ${file}:`);
        for (const e of edges) console.log(`  ${edgeLine(e)}\n    reached from ${e.entries.join(", ")}`);
        if (!edges.length) console.log("  no edge names that");
        console.log(FLOOR);
      }
      return edges.length ? 0 : 1;
    }
    const { result, pr, diff, warnings } = refresh(resolve(args.source ?? process.cwd()), { dryRun: !!args["dry-run"] });
    for (const w of warnings) console.error(`warning: ${w}`);
    console.log(`${SAID[result]}${pr ? ` ${pr}` : ""}`);
    const text = diffText(diff);
    if (text && result !== "unchanged") console.log(`\n${text}`);
    return 0;
  } catch (e) {
    console.error(errorText(e));
    return e instanceof MapRefused ? 2 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
