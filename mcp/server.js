#!/usr/bin/env node
import { serve } from "./lib/stdio.js";
import { recall } from "./lib/recall.js";
import { listProjects, getProjectContext } from "./lib/projects.js";
import { capture } from "./lib/capture.js";
import { teamCloneDir } from "./lib/gitsync.js";
import { ensureTeamClone } from "./lib/team.js";
import { catchMeUp, catchUpTeam } from "./lib/catchup.js";
import { genNoteId } from "./lib/noteid.js";
import { askFrom, inboxFrom, answerFrom, asksInstructions, authorFor } from "./lib/asks.js";
import { contractFrom } from "./lib/contract.js";
import { graphFrom } from "./lib/graph-stories.js";
import { VERSION } from "./lib/version.js";
import { append as rememberNote, recent as recentMemory } from "../core/memory.js";
import { stamp } from "../core/date.js";
import { toolsFor, assertAvailable, assertPublishable } from "./lib/tools.js";
import { openBrain, MissingRootError, NoRootError, UnknownProfileError } from "./lib/brain.js";

// Three independent questions, composed by one module and answered by three. `mode` is
// repo-vs-vault — what KIND of brain this root is. `audience` is solo/team/server — WHO it serves.
// `profile` is home/work/lab — WHICH WORLD it belongs to. A work laptop can run a repo-mode brain
// on a team. See lib/brain.js, docs/adr/0008 and docs/adr/0015.
//
// Opened once, here, before anything dispatches: the CLI is the second adapter over these same
// operations and it opens the brain at its own entry, so neither one re-derives the answer and
// gets it wrong. A bad value is fatal rather than a fallback — a typo in CORTEX_PROFILE resolving
// quietly to `home` looks identical to a correct home install while the user believes the firewall
// points the other way, and a guessed root files a private note into a work repository.
let brain;
try {
  brain = openBrain({ cwd: process.cwd(), env: process.env });
} catch (e) {
  // Every line this process writes to stderr starts with `cortex:`. One of these used to say
  // `ai-os-mcp:`, so a single server read in a log as two programs (#552).
  if (e instanceof NoRootError) {
    console.error(`cortex: ${e.message}. Set it to your vault path, or a repo's .cortex/. AI_OS_ROOT, the older name, is still read.`);
    process.exit(1);
  }
  if (e instanceof UnknownProfileError || e instanceof MissingRootError) {
    console.error("cortex: " + e.message);
    process.exit(1);
  }
  throw e;
}
const root = brain.root;

// Pointed at a repo's .cortex/, Cortex is a context manager for that codebase: memory is committed
// and shared, and the vault's personal tools (projects, daily notes, team-brain) do not apply.
const REPO_MODE = brain.isRepo;

// Which tools exist, and which mode each runs in, is stated once in lib/tools.js. The list below
// and the guard inside callTool are both derived from that one table, so they cannot disagree.
const TOOLS = toolsFor(REPO_MODE, { team: Boolean(brain.team) });

// What a call writes that the client did not send: the project, which the connector names. A team note
// with none lands under this repo's project rather than the team-brain's `inbox`, and an ask says where
// it came from. Filled in before the gate, because the gate reads what is passed to it.
function published(name, args) {
  if (!brain.team || !brain.project) return args;
  if (name === "capture" && !args.project) return { ...args, project: brain.project };
  if (name === "ask") return { ...args, fromProject: brain.project };
  return args;
}

// Returning plain data; the transport serializes it. Throwing marks the result as an error —
// which covers both a tool that is unavailable in this mode and one that failed outright.
async function callTool(name, sent) {
  // Enforcement, not advertising: a client that already knows a tool's name never reads tools/list,
  // so hiding a vault tool in repo mode is not the same as refusing it.
  assertAvailable(name, REPO_MODE);
  const args = published(name, sent);
  // The second half of the same seam, derived from the same table. `assertAvailable` asks whether
  // this tool may run against this root; this asks whether what it is about to write may leave the
  // machine. `remember` was gated in core/memory.js and `capture` — which commits and PUSHES to a
  // shared remote on a team — was not, because that gate was a convention callers applied rather
  // than the only way through. Refuses, never sanitises (core/scrub.js).
  //
  // The profile comes off the brain, opened once above, so the employer denylist (core/denylist.js)
  // applies on `home` and nowhere else. What the gate had to say without refusing — personal data in
  // `warn` mode, a denylist line it could not use — rides back on the result, where the model reads it.
  const gate = assertPublishable(name, args, { policy: brain.policy, env: process.env });
  const result = await dispatch(name, args);
  if (gate.warnings.length && result && typeof result === "object" && !Array.isArray(result) && !result.warnings) {
    return { ...result, warnings: gate.warnings };
  }
  return result;
}

async function dispatch(name, args) {
  switch (name) {
    case "recall": return recall(root, args);
    case "remember": {
      // No author is passed: the writer finds it (CORTEX_AUTHOR, then git user.name in the repo),
      // so this caller cannot forget to. `layout` is "author" for <day>/<author>.md and "day" when
      // no name was usable and the entry went to <day>.md. `notice` is there only then, and is how
      // the model learns to tell the person, on every such write.
      const r = rememberNote(root, args.content, { kind: args.kind || "note", policy: brain.policy });
      const out = { path: r.path, day: r.day, author: r.author, layout: r.layout };
      if (r.notice) out.notice = r.notice;
      if (r.warnings) out.warnings = r.warnings;
      return out;
    }
    case "recall_memory": return recentMemory(root, { days: args.days || 7 });
    // Read-only: the code ops over the repo's index, the story ops over the team-brain. A missing or
    // stale index or story links come back refused, with the rebuild.
    case "graph": return graphFrom(brain, args, { cwd: process.cwd() });
    // The team and the policy come off the record, as they do for capture: a brain on a team lists
    // that team's project files beside the vault's own, and the profile decides which it may show.
    case "list_projects": return listProjects(root, { team: brain.team, policy: brain.policy });
    case "get_project_context": return getProjectContext(root, args.project);
    // The team comes from the resolution, not from the caller. Requiring the agent to pass `team`
    // was the seam leaking: it made the dev side learn which world it was in, which is exactly what
    // the resolver exists to prevent. The argument survives as an explicit override.
    case "capture": {
      const team = args.team ?? brain.team ?? undefined;
      // stamp(), not toISOString().slice(0,10). The day a note is filed under is the day the
      // person filing it is living in: at 01:00 in UTC+3 those are 2026-08-19 and 2026-08-18, and
      // the UTC answer put the capture into yesterday's daily note. core/date.js is the only clock.
      // The policy decides whether the note is pushed (outwardSync) and where it may go
      // (destinations, core/destinations.js); the firewall's direction is prose the rituals read.
      // Passing it here rather than letting capture read the environment keeps capture a pure
      // function of its arguments, which is what its tests rely on.
      const cargs = { ...args, team, today: stamp(), policy: brain.policy, env: brain.env };
      if (team) cargs.noteId = genNoteId();
      // The clone comes before the note. Written first, the note makes a folder git will not clone
      // into, and every team tool after it fails. Another team's clone must already be there, since
      // nothing names a remote for it.
      if (team) {
        // Compared as paths: `capture` slugs the name, so "Acme" and "acme" are one clone.
        const teamClone = teamCloneDir(root, team);
        const target = teamClone === brain.teamClone ? brain : { ...brain, team, teamClone, teamBrainRepo: null };
        ensureTeamClone(target, "capture");
      }
      return capture(root, cargs);
    }
    case "catch_me_up": return catchMeUp(root, { ...args, team: catchUpTeam(args.team, brain), policy: brain.policy, env: brain.env });
    // Asks (#620). Which clone, which caller and whether the commit is pushed are lib/asks.js's,
    // from the brain record and the policy; the gate above already scanned what they publish.
    // Each also syncs the asks it touched with the team's trackers (#624) — only when the team
    // selected one, and never on a profile that publishes nothing. No tool configures trackers:
    // that is `cortex integrations`, a lead's command, not an agent's.
    case "ask": return askFrom(brain, args, { env: process.env, cwd: process.cwd(), id: genNoteId(), today: stamp() });
    case "inbox": return inboxFrom(brain, { env: process.env, cwd: process.cwd(), today: stamp() });
    case "answer": return answerFrom(brain, args, { env: process.env, cwd: process.cwd(), today: stamp() });
    // Contracts (#621): read-only over the team-brain clone; lib/contract.js decides which question.
    case "contract": return contractFrom(brain, args);
    // assertAvailable already rejected anything the table does not name, so reaching here means a
    // tool was declared in lib/tools.js and never wired up.
    default: throw new Error(`tool declared but not implemented: ${name}`);
  }
}

// stderr, never stdout — stdout is the MCP protocol channel and one stray line there corrupts the
// stream. Worth saying out loud because the audience is now load-bearing: if this says `solo` in a
// repo you expected to be connected, the connector is missing or unreadable, and `source` says
// which.
//
// The notices come first: today that is the one line saying CORTEX_ROOT and AI_OS_ROOT name
// different roots and which was used. Each already starts with `cortex:` (lib/brain.js).
for (const line of brain.notices) console.error(line);
console.error(brain.describe());

// On a team, the initialize result tells the agent how many asks wait for this person and to call
// `inbox` first (#620, R10). No hook: the plugin ships none (ADR 0021), and every MCP client reads
// `instructions`. Local clone only, no pull, and a failure drops the count rather than the session.
const instructions = () => asksInstructions(brain, () => authorFor(brain, { env: process.env, cwd: process.cwd() }));

serve({ name: "cortex", version: VERSION, tools: TOOLS, call: callTool, instructions });
