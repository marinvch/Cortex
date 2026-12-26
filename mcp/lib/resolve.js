// Which brain, and who is it for.
//
// This is the seam from the three-mode design: everything above it (tools, rituals, the viewer) is
// audience-agnostic, and everything below it is one Vault. The dev side asks for `capture` and gets
// capture; it never learns whether a solo vault, a team clone or a scheduled host answered.
//
// Two axes, and they are NOT the same question — conflating them is a bug waiting to happen:
//
//   mode     (lib/mode.js)  repo | vault   — decided by whether the root ends in `.cortex`
//   audience (this file)    solo | team | server
//
// A repo-mode brain can be on a server; a vault-mode brain can be on a team. See docs/adr/0008.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { originUrl, teamCloneDir } from "./gitsync.js";
import { slugify } from "./slug.js";
import { openVault } from "./vault.js";
import { rootFromEnv, ROOT_VAR } from "../../core/paths.js";
import { parseJson } from "./text.js";

export const SOLO = "solo";
export const TEAM = "team";
export const SERVER = "server";

export class NoRootError extends Error {
  constructor() {
    // Names the variable to set. `AI_OS_ROOT`, the older name, is not set either, or this would
    // not have been thrown; the adapters say that it is still read.
    super(`${ROOT_VAR} is not set`);
    this.name = "NoRootError";
    this.code = "no_root";
  }
}

const CONNECTOR = join(".cortex", "connector.json");

// Walk up from `cwd` to the filesystem root. An agent runs in a subdirectory far more often than at
// the top of a repo, and without this, team mode silently becomes solo mode — notes stop reaching
// the team brain and nothing says so. First hit wins: the nearest connector is the relevant one when
// repos are nested.
function findConnector(cwd) {
  let dir = resolve(cwd);
  for (;;) {
    const candidate = join(dir, CONNECTOR);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * @param {{ cwd: string, env: Record<string,string|undefined> }} ctx
 * @returns {{ audience: string, root: string, team: string|null, project: string|null, teamClone: string|null, teamBrainRepo: string|null, source: string, rootVariable: string, rootIgnored: string|null }}
 */
export function resolveBrain({ cwd, env }) {
  // Never inferred. A resolver that invents a root can file a private note into a work repository,
  // and no amount of convenience is worth that. mcp/AGENTS.md states this as an invariant and
  // server.js has always enforced it; the resolver does not get to soften it.
  //
  // Which variable names it is `rootFromEnv`'s answer, not this file's: CORTEX_ROOT, then
  // AI_OS_ROOT, with an empty value counted as unset. This is the only place in mcp/ that asks.
  const { root, variable: rootVariable, ignored: rootIgnored } = rootFromEnv(env);
  if (!root) throw new NoRootError();
  const named = { rootVariable, rootIgnored };

  let team = null;
  let project = null;
  let teamClone = null;
  // Where the team-brain is cloned from when there is no clone yet: a repo-mode server clones it on
  // the first ask (lib/team.js `ensureTeamClone`). Read, never fetched here.
  let teamBrainRepo = null;
  let detected = null;

  const connectorPath = findConnector(cwd);
  if (connectorPath) {
    try {
      const parsed = parseJson(readFileSync(connectorPath, "utf8"));
      if (parsed?.team && slugify(parsed.team)) {
        team = String(parsed.team);
        project = parsed.project ? String(parsed.project) : null;
        detected = `connector:${connectorPath}`;
      } else if (parsed?.slug && slugify(parsed.slug)) {
        ({ team, project } = legacyTeam(root, parsed));
        detected = `connector:${connectorPath} (old {slug} shape — re-run \`cortex team add\` to rewrite it)`;
      }
      if (team) teamClone = teamCloneDir(root, team);
      if (team && typeof parsed.teamBrainRepo === "string" && parsed.teamBrainRepo.trim()) teamBrainRepo = parsed.teamBrainRepo.trim();
    } catch {
      // A brain that refuses to start because one JSON file is corrupt has turned a papercut into an
      // outage. Degrade to solo and say so in `source`, so the startup line explains itself.
      detected = `unreadable:${connectorPath}`;
    }
  }

  // No connector found: a team may be NAMED instead, for an assistant with no repo to walk up from —
  // Claude Desktop, claude.ai, a PM's role pack (R4 of the role-packs design). `CORTEX_TEAM` names
  // the team; its clone is where every team clone lives under this root, and `CORTEX_TEAM_REPO`
  // says where to clone it from on first use (checked against the profile's destinations like any
  // clone). A connector, when there is one, still wins: it is specific to the repo the agent is in,
  // and a variable in a desktop config is not. Nothing else about the brain changes.
  if (!team && !connectorPath) {
    const named = String(env.CORTEX_TEAM ?? "").trim();
    if (named && slugify(named)) {
      team = named;
      teamClone = teamCloneDir(root, named);
      const repo = String(env.CORTEX_TEAM_REPO ?? "").trim();
      if (repo) teamBrainRepo = repo;
      detected = "env:CORTEX_TEAM";
    }
  }

  // Declaring beats detecting. A scheduled run on a host that happens to sit inside a connected repo
  // is still a server run, and server cannot be detected at all: it is solo minus interactive
  // prompts, plus a scheduler, plus a model that is not Claude Code — none of which leaves a trace.
  // Guessing from the absence of a TTY would be wrong in CI every time.
  if (env.CORTEX_AUDIENCE === SERVER) {
    return { audience: SERVER, root, team, project, teamClone, teamBrainRepo, source: "declared", ...named };
  }

  if (team) return { audience: TEAM, root, team, project, teamClone, teamBrainRepo, source: detected, ...named };
  return { audience: SOLO, root, team: null, project: null, teamClone: null, teamBrainRepo: null, source: detected ?? "default", ...named };
}

// A connector committed before the two named fields: `{ slug, teamBrainRepo }`. `team add` put the
// PROJECT slug there and this file read it as the TEAM, so the answer is not in the file — it is in
// which team-brain clone this vault holds. Checked in the order that cannot be wrong:
//
//   1. a clone already sits at `team/<slug>` — the slug was a team name (a hand-written connector,
//      or one from before `team add` took --slug), so it keeps meaning exactly what it meant;
//   2. a clone's `origin` is the connector's `teamBrainRepo` — that clone is the team, the slug is
//      the project;
//   3. neither — the slug is read as the team, as it always was. Nothing is guessed: a vault holding
//      one unrelated clone does not get to claim a repo that never named it.
function legacyTeam(root, { slug, teamBrainRepo }) {
  const s = String(slug);
  const vault = openVault(root);
  const clones = vault.entries("team", { ignore: false })
    .filter((e) => e.isDirectory && vault.exists(`${e.rel}/.git`));
  if (clones.some((c) => c.name === slugify(s))) return { team: s, project: null };
  if (teamBrainRepo) {
    const want = sameRemote(String(teamBrainRepo));
    const hit = clones.find((c) => sameRemote(originUrl(vault.abs(c.rel)) ?? "") === want);
    if (hit) return { team: hit.name, project: s };
  }
  return { team: s, project: null };
}

// One remote spelt two ways: a trailing slash or `.git`, a backslash from a Windows path, a host in
// another case. Normalised for comparison only; nothing is ever fetched from the result.
function sameRemote(url) {
  return url.trim().replace(/\\/g, "/").replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
}
