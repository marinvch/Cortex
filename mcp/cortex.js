#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadManifest, buildPlan, formatCommands, formatStatus, tierStatus } from "./lib/setup-plugins.js";
import { pluginsDir, readRegistry } from "../core/plugin-registry.js";
import { initTeamBrain } from "./lib/team.js";
import { checkProjects, joinProject, listTeamProjects, removeProject } from "./lib/project-files.js";
import { listProjects } from "./lib/projects.js";
import { stamp } from "../core/date.js";
import { readTextFile } from "../core/read-text.js";
import { digest } from "./lib/digest.js";
import { CatchUpRefused, catchUp } from "./lib/catchup.js";
import { openBrain, NoRootError } from "./lib/brain.js";
import { askFrom, inboxFrom, answerFrom, memberFrom } from "./lib/asks.js";
import { JOBS, jobOf } from "./lib/roster.js";
import { assertPublishable, UNTRUSTED_NOTE } from "./lib/tools.js";
import { RecallRefused, recallFrom } from "./lib/recall-from.js";
import { contractFrom, publishFrom } from "./lib/contract.js";
import { genNoteId } from "./lib/noteid.js";
import { syncFrom, integrationsFrom } from "./lib/sync.js";
import { integrationsFromFlags, checkboxes, defaultPrimary, CREDENTIAL_VARS } from "./lib/integrations.js";
import { renderSyncWorkflow, WORKFLOW_REL } from "./lib/sync-workflow.js";
import { graphFrom } from "./lib/graph-stories.js";
import { publishStoryLinksFrom } from "./lib/story-links.js";
import { applyRemoval, checkDelivery, planRemoval } from "../core/delivery.js";
import { resolveProfile } from "../core/profile.js";
import { FleetRefused, fleetDeliver, fleetStatus, readSetup } from "./lib/fleet.js";

// The tracker flags `team init --integrations` and `integrations add` share (#624).
const INTEGRATION_FLAGS = [
  "integrations", "github-repo", "github-api", "servicenow-instance", "servicenow-table", "servicenow-group",
  "servicenow-groups", "jira-site", "jira-project", "jira-issue-type", "route",
];
const TEAM_INIT_USAGE =
  "usage: cortex team init --name <team> --repo <git-url> [--projects a,b] [--source <owner/repo|git-url>]\n" +
  "         [--integrations github,servicenow,jira|none] [--primary <kind>] [--route <role>=<kind>[+<kind>],…]\n" +
  "         [--github-repo <owner/name>] [--servicenow-instance <url>] [--servicenow-table rm_story]\n" +
  "         [--servicenow-group <group>] [--servicenow-groups <role>=<group>,…]\n" +
  "         [--jira-site <url>] [--jira-project <KEY>] [--jira-issue-type Task] [--stories [<kind>,…]] [--write-sync-workflow]";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url))); // mcp/cortex.js -> repo root
const WIN = process.platform === "win32";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      out[key] = next && !next.startsWith("--") ? (i++, next) : true;
    }
  }
  return out;
}

function claudeAvailable() {
  const r = spawnSync("claude", ["--version"], { stdio: "ignore", shell: WIN });
  return r.status === 0;
}

/**
 * `setup-plugins --status` — which tiers are already installed. Read-only: it reads the bundle
 * manifest and Claude Code's plugin registry, starts no `claude` and installs nothing. The findings
 * offer a tier from the index alone (the index may not read the machine), so this is what a ritual
 * asks before it offers one (#548). `--plugins-dir` is where the registry is looked for.
 */
function cmdPluginStatus(args) {
  // A flag with no value must not fall back to the real registry: a caller that meant another
  // directory would be answered about this machine and never know.
  if (args["plugins-dir"] === true) throw new Error("--plugins-dir needs a directory");
  const dir = args["plugins-dir"] ?? pluginsDir();
  const tier = typeof args.tier === "string" ? args.tier : null;
  const status = tierStatus(loadManifest(REPO_ROOT), readRegistry(dir), { tier, cwd: process.cwd() });
  if (args.json) console.log(JSON.stringify(status, null, 2));
  else for (const line of formatStatus(status, dir)) console.log(line);
  return 0;
}

function cmdSetupPlugins(args) {
  if (args.status) return cmdPluginStatus(args);
  const tier = args.tier || "core";
  const scope = args.scope || "user";
  if (!["user", "project", "local"].includes(scope)) throw new Error(`invalid scope: ${scope} (use user|project|local)`);
  const plan = buildPlan(loadManifest(REPO_ROOT), tier, scope);
  if (!claudeAvailable()) {
    console.log(`# 'claude' CLI not found — run these to install the '${tier}' tier (scope ${scope}):`);
    for (const c of formatCommands(plan)) console.log(c);
    return 0;
  }
  for (const a of [...plan.marketplaceAdds, ...plan.installs]) {
    const r = spawnSync("claude", a, { stdio: "inherit", shell: WIN });
    if (r.status !== 0) console.error(`failed: claude ${a.join(" ")}`);
  }
  console.log(`Done: installed the '${tier}' tier (scope ${scope}).`);
  return 0;
}

// `brain` is opened by the entry switch below, never re-derived here. The CLI is the second adapter
// over these operations and it used to read `process.env.AI_OS_ROOT` raw — the bare variable, with
// no walk up to a `.cortex/` and no connector — while the server resolved a root properly. Two
// adapters over the same operations answering "which root" differently is the seam this closes.
// `init` is the only branch that pushes (lib/team.js:70), and it was the only one that had reached
// for the profile, which is why the asymmetry read as deliberate rather than as a gap.
function cmdTeam(teamSub, args, brain) {
  const root = brain.root;
  if (teamSub === "init") {
    if (!args.name || !args.repo || args.source === true) throw new Error(TEAM_INIT_USAGE);
    for (const f of INTEGRATION_FLAGS) if (args[f] === true) throw new Error(`--${f} needs a value\n${TEAM_INIT_USAGE}`);
    const projects = typeof args.projects === "string" ? args.projects.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const source = typeof args.source === "string" ? args.source : null;
    // The tracker selection is validated whole before anything is cloned or written (#624).
    const integrations = args.integrations === undefined ? null : integrationsFromFlags(args);
    const kinds = integrations ? integrations.integrations.map((i) => i.kind) : [];
    // Printed first, written only when asked for (docs/adr/0009).
    const workflow = kinds.length ? renderSyncWorkflow({ kinds, source, profile: brain.profile }) : null;
    const { dir, pushed, error, warnings = [] } = initTeamBrain(root, {
      name: args.name, repo: args.repo, projects, policy: brain.policy, env: brain.env, source,
      integrations, workflow: args["write-sync-workflow"] ? workflow : null,
    });
    for (const w of warnings) console.error(`cortex: ${w}`);
    if (source) console.log(`Cortex source for this team: ${source.trim()} (team.json). Every \`team add\` copies it into the repo's connector.`);
    if (integrations) {
      for (const line of checkboxes(kinds)) console.log(line);
      if (kinds.length) {
        const primary = integrations.primary ?? defaultPrimary(kinds);
        console.log(`Primary for status: ${primary}. Credentials come from the environment, never team.json:`);
        for (const k of kinds) console.log(`  ${k}: ${CREDENTIAL_VARS[k].text}`);
        if (args["write-sync-workflow"]) {
          console.log(`Scheduled sync written to ${WORKFLOW_REL}. Add the secrets it names to the team-brain repo.`);
        } else {
          console.log(`Scheduled sync — not written. This is what \`--write-sync-workflow\` (or \`cortex integrations workflow --write\`) puts at ${WORKFLOW_REL}:`);
          console.log(workflow);
        }
      }
    }
    if (!pushed) {
      console.log(`Team-brain seeded at ${dir}, but NOT pushed: ${error} (profile ${brain.profile}).`);
      return 0;
    }
    console.log(`Team-brain initialized at ${dir} and pushed to ${args.repo}.`);
    return 0;
  }
  if (teamSub === "add") {
    // `--slug` is the old spelling of `--project`, kept so a script written against it still joins.
    // It always meant the project; the connector it wrote was read as the team, which is the bug the
    // two named fields close (lib/team.js).
    const project = args.project ?? args.slug;
    if (!args.name || !args.repo || !project || project === true) throw new Error(TEAM_ADD_USAGE);
    const fields = {};
    for (const [flag, key] of Object.entries(PROJECT_FIELD_FLAGS)) {
      if (args[flag] === undefined) continue;
      if (args[flag] === true) throw new Error(`--${flag} needs a value\n${TEAM_ADD_USAGE}`);
      fields[key] = args[flag];
    }
    // The order (project file, then connector) is `joinProject`'s: a refused join writes no connector.
    const { dir, cloned, file, connector, source, ignored } = joinProject(root, {
      team: args.name, teamRepo: args.repo, project, cwd: process.cwd(), today: stamp(), policy: brain.policy, env: brain.env, fields,
    });
    console.log(describeProjectFile(file, brain));
    for (const w of file.warnings) console.log(`  warning: ${w.msg}`);
    console.log(`Team-brain ${cloned ? "cloned to" : "already at"} ${dir}. Wrote ${connector}.`);
    if (source) console.log(`The team runs Cortex from ${source}: the connector names it, so /setup-repo stamps that source here.`);
    console.log(`Next: commit the connector into THIS repo →  git add .cortex/connector.json${ignored.length ? " .gitignore" : ""}`);
    return 0;
  }
  if (teamSub === "member") {
    const list = (flag) => {
      if (args[flag] === undefined) return undefined;
      if (args[flag] === true) throw new Error(`--${flag} needs a value\n${TEAM_MEMBER_USAGE}`);
      return args[flag].split(",").map((s) => s.trim()).filter(Boolean);
    };
    for (const flag of ["handle", "github", "team", "job"]) if (args[flag] === true) throw new Error(`--${flag} needs a value\n${TEAM_MEMBER_USAGE}`);
    const input = { roles: list("roles") ?? [], projects: list("projects") ?? [] };
    if (typeof args.handle === "string") input.handle = args.handle;
    if (typeof args.github === "string") input.github = args.github;
    if (typeof args.job === "string") input.job = args.job;
    const res = memberFrom(brain, input, { env: process.env, cwd: process.cwd() }, { team: typeof args.team === "string" ? args.team : null });
    for (const w of res.warnings ?? []) console.error(`cortex: ${w}`);
    const m = res.member;
    const what = `${m.handle}: roles ${m.roles.join(", ") || "(none)"}; projects ${m.projects.join(", ") || "(none)"}; job ${jobOf(m)}`;
    if (res.action === "unchanged") { console.log(`Member already in team.json as given — ${what}. Nothing to commit.`); return 0; }
    console.log(`Member ${res.action} in team.json — ${what}, ${describePublish(res, brain)}.`);
    return 0;
  }
  throw new Error("usage: cortex team init|add|member ...");
}

const TEAM_MEMBER_USAGE =
  "usage: cortex team member [--handle <handle>] --roles <role,role> [--projects <slug,slug>] [--github <login>]\n" +
  `         [--job ${JOBS.join("|")}] [--team <name>]`;

/** How far a write to the team-brain got: committed and pushed, or which step it stopped at. */
function describePublish(res, brain) {
  if (res.pushed) return "committed and pushed";
  if (res.committed) return `committed, but NOT pushed: ${res.error} (profile ${brain.profile})`;
  return `NOT committed: ${res.error ?? "nothing changed"}`;
}

const ASK_USAGE = "usage: cortex ask --to <role|project> --title <title> --body <text> [--links <url,url>]";
const ANSWER_USAGE = "usage: cortex answer --id <ask-id> --body <text> [--status answered|decided|wontfix]";

// The CLI half of the ask tools (#620). The gate is the declaration's, the same one the server's
// dispatch applies: what `ask` and `answer` write is pushed to a remote the team pulls.
async function cmdAsk(args, brain) {
  for (const k of ["to", "body"]) if (typeof args[k] !== "string") throw new Error(ASK_USAGE);
  if (args.title === true || args.links === true) throw new Error(ASK_USAGE);
  const a = {
    to: args.to,
    content: args.body,
    title: typeof args.title === "string" ? args.title : undefined,
    links: typeof args.links === "string" ? args.links.split(",").map((s) => s.trim()).filter(Boolean) : [],
  };
  for (const w of assertPublishable("ask", { ...a, fromProject: brain.project }, { policy: brain.policy, env: process.env }).warnings) console.error(w);
  const res = await askFrom(brain, a, { env: process.env, cwd: process.cwd(), id: genNoteId(), today: stamp() });
  console.log(`Ask ${res.id} sent to ${res.toKind} '${res.to}' — ${describePublish(res, brain)}.`);
  console.log(res.path);
  if (res.sync) console.log(describeSync(res.sync, brain));
  return 0;
}

/** One line for the tracker sync an ask, answer or inbox ran. */
function describeSync(s, brain) {
  if (s.error) return `Trackers: not synced — ${s.error}. Links stay pending; \`cortex sync\` retries.`;
  if (!s.ran) return s.reason === "outward_sync_disabled" ? `Trackers: not synced on profile ${brain.profile}, which publishes nothing.` : `Trackers: not synced (${s.reason}).`;
  return `Trackers: ${s.message}${s.committed ? ` — ${describePublish(s, brain)}` : ""}.`;
}

async function cmdInbox(args, brain) {
  const res = await inboxFrom(brain, { env: process.env, cwd: process.cwd(), today: stamp() });
  if (args.json) { console.log(JSON.stringify(res, null, 2)); return 0; }
  if (!res.pull.ok) console.log(`Pull failed, showing the local clone: ${res.pull.error}`);
  if (res.sync) console.log(describeSync(res.sync, brain));
  if (res.notice) console.log(res.notice);
  for (const e of res.rosterErrors ?? []) console.log(`team.json: ${e}`);
  console.log(`Waiting for you (${res.waiting.length}):`);
  for (const a of res.waiting) console.log(`  ${a.id}  to ${a.toKind} ${a.to}, from ${a.from || "?"}${a.fromProject ? ` in ${a.fromProject}` : ""} — ${a.title}`);
  console.log(`Sent by you (${res.sent.length}):`);
  for (const a of res.sent) console.log(`  ${a.id}  ${a.status}, to ${a.toKind} ${a.to}, ${a.answers.length} answer${a.answers.length === 1 ? "" : "s"} — ${a.title}`);
  if (res.truncated) console.log("(more than shown; use --json for the text, and answer or close the oldest)");
  return 0;
}

async function cmdAnswer(args, brain) {
  if (typeof args.id !== "string" || typeof args.body !== "string" || args.status === true) throw new Error(ANSWER_USAGE);
  const a = { id: args.id, content: args.body, status: typeof args.status === "string" ? args.status : undefined };
  for (const w of assertPublishable("answer", a, { policy: brain.policy, env: process.env }).warnings) console.error(w);
  const res = await answerFrom(brain, a, { env: process.env, cwd: process.cwd(), today: stamp() });
  console.log(`Answered ${res.id} (${res.status}) — ${describePublish(res, brain)}.`);
  if (res.sync) console.log(describeSync(res.sync, brain));
  return 0;
}

const SYNC_USAGE = "usage: cortex sync [--dry-run] [--status] [--json] [--clone <team-brain checkout>] [--team <name>] [--no-push]";

// The CLI half of tracker sync (#624). Which asks, which trackers and what one run commits are
// `syncFrom`'s (lib/sync.js); this parses and prints.
async function cmdSync(args, brain) {
  for (const k of ["clone", "team"]) if (args[k] === true) throw new Error(`--${k} needs a value\n${SYNC_USAGE}`);
  const res = await syncFrom(
    brain,
    { clone: args.clone ?? null, team: args.team ?? null, dryRun: Boolean(args["dry-run"]), status: Boolean(args.status), push: !args["no-push"] },
    { env: process.env, today: stamp() },
  );
  if (args.json) { console.log(JSON.stringify(res, null, 2)); return 0; }
  if (args.status) {
    console.log(`Integrations: ${res.integrations.join(", ") || "none"}`);
    console.log(`Not in sync (${res.stuck.length}):`);
    for (const s of res.stuck) console.log(`  ${s.id}  ${s.kind}: ${s.state}${s.error ? ` — ${s.error}` : ""}`);
    if (res.inactive.length) {
      console.log(`Links to trackers no longer selected (${res.inactive.length}), kept and not synced:`);
      for (const s of res.inactive) console.log(`  ${s.id}  ${s.kind} ${s.key ?? "(never created)"}${s.url ? `  ${s.url}` : ""}`);
    }
    return res.stuck.length ? 1 : 0;
  }
  if (args["dry-run"]) {
    if (res.reason === "no_integrations") { console.log("No integration is selected; sync has nothing to do. `cortex integrations add <kind>` connects one."); return 0; }
    if (res.reason === "outward_sync_disabled") console.log(`Profile ${brain.profile} publishes nothing, so a real run would call no tracker. The plan anyway:`);
    console.log(`Dry run — no tracker is called and nothing is written. Primary for status: ${res.primary}.`);
    if (!res.plan.length) console.log("No ask has work for a tracker.");
    for (const p of res.plan) {
      console.log(`  ${p.id} (${p.status}, to ${p.to})`);
      for (const s of p.steps) console.log(`    ${s}`);
    }
    for (const s of res.stories ?? []) console.log(`  stories: ${s}`);
    return 0;
  }
  if (!res.ran) {
    if (res.reason === "no_integrations") { console.log("No integration is selected; nothing to sync."); return 0; }
    console.log(`Not synced on profile ${brain.profile}: it publishes nothing, and calling a tracker is publishing.`);
    return 0;
  }
  if (res.changed.length && res.error === "push_left_to_caller") console.log(`${res.message} — committed; not pushed (--no-push).`);
  else console.log(res.changed.length ? `${res.message} — ${describePublish(res, brain)}.` : "Nothing to sync: every linked tracker already matches the brain.");
  const st = res.stories;
  if (st?.ran) {
    console.log(`Stories: ${st.written} written, ${st.unchanged} unchanged${st.withheld.length ? `, ${st.withheld.length} withheld by the publish gate (${[...new Set(st.withheld.map((w) => w.code))].join(", ")})` : ""}` +
      `${st.assigneesWithheld ? `, ${st.assigneesWithheld} assignee${st.assigneesWithheld === 1 ? "" : "s"} left out (not a roster handle)` : ""}.`);
  }
  for (const [k, e] of Object.entries(st?.errors ?? {})) console.log(`Stories from ${k} not read: ${e}`);
  for (const w of st?.warnings ?? []) console.error(`cortex: ${w}`);
  return 0;
}

const INTEGRATIONS_USAGE =
  "usage: cortex integrations list|add|remove|workflow ...\n" +
  "  cortex integrations list [--json]                  the selected trackers, the primary, and which credentials are set\n" +
  "  cortex integrations add github [--github-repo <owner/name>] [--github-api <url>] [--primary]\n" +
  "  cortex integrations add servicenow --servicenow-instance <https://acme.service-now.com> [--servicenow-table rm_story]\n" +
  "                         [--servicenow-group <group>] [--servicenow-groups backend=<group>,…] [--primary]\n" +
  "  cortex integrations add jira --jira-site <https://acme.atlassian.net> --jira-project <KEY> [--jira-issue-type Task] [--primary]\n" +
  "  add --stories to any of them to mirror that tracker's epics and stories into stories/ on each sync\n" +
  "  cortex integrations remove <kind>                  stop syncing it; its links stay readable in every ask\n" +
  "  cortex integrations workflow [--write]             print the scheduled sync workflow; --write commits it to the brain\n" +
  "  every form takes [--team <name>] or [--clone <team-brain checkout>]";

// The CLI half of the tracker selection (#624). Config is CLI-only: no MCP tool changes it.
function cmdIntegrations(sub, args, brain) {
  for (const k of ["clone", "team", ...INTEGRATION_FLAGS]) if (args[k] === true) throw new Error(`--${k} needs a value\n${INTEGRATIONS_USAGE}`);
  const where = { clone: args.clone ?? null, team: args.team ?? null };
  const kind = rest[1];
  if (sub === "list") {
    const res = integrationsFrom(brain, "list", where, { env: process.env });
    if (args.json) { console.log(JSON.stringify(res, null, 2)); return 0; }
    for (const line of checkboxes(res.integrations.map((i) => i.kind))) console.log(line);
    for (const i of res.integrations) {
      console.log(`${i.kind}${i.primary ? " (primary)" : ""}: credentials ${i.credentials.set ? "set" : `NOT set — ${i.credentials.variables}`}`);
    }
    for (const [to, ks] of Object.entries(res.routes)) console.log(`route: asks to ${to} → ${ks.join(", ")}`);
    console.log(res.workflow ? `Scheduled sync: ${res.workflow}` : "Scheduled sync: not written (`cortex integrations workflow`).");
    return 0;
  }
  if (sub === "workflow") {
    const res = integrationsFrom(brain, "workflow", { ...where, write: Boolean(args.write) });
    if (!res.written) {
      console.log(`# Not written. \`cortex integrations workflow --write\` commits this to ${res.path} in the team-brain:`);
      console.log(res.text);
      return 0;
    }
    console.log(`Wrote ${res.path} — ${describePublish(res, brain)}. Add the secrets it names to the team-brain repo.`);
    return 0;
  }
  if (sub === "add") {
    if (!kind || kind.startsWith("--")) throw new Error(INTEGRATIONS_USAGE);
    const { integrations: [entry] } = integrationsFromFlags({ ...args, integrations: kind, primary: undefined, route: undefined });
    const res = integrationsFrom(brain, "add", { ...where, entry, primary: args.primary ? kind : null });
    for (const w of res.warnings ?? []) console.error(`cortex: ${w}`);
    console.log(res.action === "unchanged"
      ? `${kind} is already selected as given. Nothing to commit.`
      : `${kind} added; selected: ${res.kinds.join(", ")}, primary ${res.primary} — ${describePublish(res, brain)}.`);
    console.log(`Credentials for ${kind} come from the environment: ${CREDENTIAL_VARS[kind].text}.`);
    return 0;
  }
  if (sub === "remove") {
    if (!kind || kind.startsWith("--")) throw new Error(INTEGRATIONS_USAGE);
    const res = integrationsFrom(brain, "remove", { ...where, kind });
    console.log(`${kind} removed; selected: ${res.kinds.join(", ") || "none"}${res.primary ? `, primary ${res.primary}` : ""} — ${describePublish(res, brain)}.`);
    console.log(`Links to ${kind} stay in every ask, readable; sync no longer reads or writes them.`);
    return 0;
  }
  throw new Error(INTEGRATIONS_USAGE);
}

const CONTRACT_USAGE =
  "usage: cortex contract publish|show|who-calls|list ...\n" +
  "  cortex contract publish --file <contract.json> [--project <slug>] [--team <name>]\n" +
  "                                                 write projects/<slug>/contract.json + .md; commit, push when changed\n" +
  "  cortex contract show --project <slug> [--path </items>] [--json]\n" +
  "  cortex contract who-calls --path <[METHOD] /items> [--json]\n" +
  "  cortex contract list [--json]";

// The CLI half of contracts (#621). `publish` is the write; its gate is inside `publishContract`,
// the one function that writes, because no tool row publishes a contract. The reads are the
// `contract` tool's, through the same `contractFrom`.
function cmdContract(sub, args, brain) {
  for (const k of ["file", "project", "team", "path"]) if (args[k] === true) throw new Error(`--${k} needs a value\n${CONTRACT_USAGE}`);
  if (sub === "publish") {
    if (typeof args.file !== "string") throw new Error(CONTRACT_USAGE);
    const input = readTextFile(args.file);
    const res = publishFrom(brain, { input, project: args.project ?? null, team: args.team ?? null });
    for (const w of res.warnings) console.error(`cortex: ${w}`);
    const what = `${res.source}: ${res.serves} served, ${res.calls} called, ${res.events} events`;
    if (res.action === "unchanged") { console.log(`Contract for ${res.project} unchanged (${what}). Nothing to commit.`); return 0; }
    console.log(`Contract for ${res.project} ${res.action} (${what}) — ${describePublish(res, brain)}.`);
    console.log(res.path);
    return 0;
  }
  let res;
  if (sub === "show") {
    if (typeof args.project !== "string") throw new Error(CONTRACT_USAGE);
    res = contractFrom(brain, { project: args.project, path: args.path });
  } else if (sub === "who-calls") {
    if (typeof args.path !== "string") throw new Error(CONTRACT_USAGE);
    res = contractFrom(brain, { calls: args.path });
  } else if (sub === "list") {
    res = contractFrom(brain, {});
  } else {
    throw new Error(CONTRACT_USAGE);
  }
  if (args.json) { console.log(JSON.stringify(res, null, 2)); return 0; }
  if (!res.pull.ok) console.log(`Pull failed, showing the local clone: ${res.pull.error}`);
  const ep = (r) => `${r.method.padEnd(6)} ${r.raw ?? r.path}`;
  if (sub === "list") {
    if (!res.contracts.length) console.log("No project has published a contract yet. /join-team publishes one.");
    for (const c of res.contracts) console.log(c.error ? `  ${c.project}: unreadable — ${c.error}` : `  ${c.project}: ${c.source}, ${c.serves} served, ${c.calls} called, ${c.events} events`);
    return 0;
  }
  if (sub === "show") {
    console.log(`Contract of ${res.project} (source ${res.source})${res.reason ? ` — ${res.reason}` : ""}`);
    console.log(`Serves (${res.serves.length}):`);
    for (const r of res.serves) console.log(`  ${ep(r)}${r.operationId ? `  ${r.operationId}` : ""}${r.response ? ` → ${r.response}` : ""}`);
    console.log(`Calls (${res.calls.length}):`);
    for (const r of res.calls) console.log(`  ${ep(r)}${r.host ? `  on ${r.host}` : ""}`);
    if (res.events.length) console.log(`Events: ${res.events.map((e) => `${e.kind} ${e.name}`).join(", ")}`);
    for (const u of res.unread) console.log(`  not read: ${u.what} — ${u.why}`);
    if (res.truncated) console.log("(more than shown; narrow with --path, or use --json)");
    return 0;
  }
  console.log(`${res.endpoint.method} ${res.endpoint.path} — read ${res.read} contract${res.read === 1 ? "" : "s"}`);
  console.log(`Called by (${res.callers.length}):`);
  for (const c of res.callers) console.log(`  ${c.project}: ${c.calls.map((r) => `${r.method} ${r.path}`).join(", ")}`);
  console.log(`Served by (${res.servedBy.length}):`);
  for (const s of res.servedBy) console.log(`  ${s.project}: ${ep(s)}${s.operationId ? `  ${s.operationId}` : ""}${s.response ? ` → ${s.response}` : ""}`);
  console.log(res.note);
  return 0;
}

const STORIES_USAGE =
  "usage: cortex stories publish --file <stories.json> [--project <slug>] [--team <name>]\n" +
  "  write projects/<slug>/stories.json, the story links index/cortex-stories.mjs extracted; commit, push when changed";

// The CLI half of story links (R3 of the role-packs design). The gate is inside
// `publishStoryLinks`, the one function that writes, as it is for a contract. Reading them is the
// `graph` tool's story ops.
function cmdStories(sub, args, brain) {
  for (const k of ["file", "project", "team"]) if (args[k] === true) throw new Error(`--${k} needs a value\n${STORIES_USAGE}`);
  if (sub !== "publish" || typeof args.file !== "string") throw new Error(STORIES_USAGE);
  const input = readTextFile(args.file);
  const res = publishStoryLinksFrom(brain, { input, project: args.project ?? null, team: args.team ?? null });
  for (const w of res.warnings ?? []) console.error(`cortex: ${w}`);
  const what = `${res.stories} stor${res.stories === 1 ? "y" : "ies"}`;
  if (res.action === "unchanged") { console.log(`Story links for ${res.project} unchanged (${what}). Nothing to commit.`); return 0; }
  console.log(`Story links for ${res.project} ${res.action} (${what}) — ${describePublish(res, brain)}.`);
  console.log(res.path);
  return 0;
}

const TEAM_ADD_USAGE =
  "usage: cortex team add --name <team> --repo <git-url> --project <project-slug>\n" +
  "         [--title <text>] [--project-repo <url>] [--tracker <url>] [--design <url>] [--docs <url>] [--related <slug,slug>]";

// The flags that fill a project file, and the frontmatter key each one sets. `--repo` was already
// the team-brain's URL, so the project's own repository is `--project-repo`.
const PROJECT_FIELD_FLAGS = { title: "title", "project-repo": "repo", tracker: "tracker", design: "design", docs: "docs", related: "related" };

/** One line saying what happened to the project file, including the push that did not happen. */
function describeProjectFile(file, brain) {
  if (file.action === "skipped") return `No project file written: ${file.reason}`;
  if (file.action === "unchanged") return `Project file already at ${file.path}${file.status ? ` (${file.status})` : ""}; left as it is.`;
  const did = `Project file ${file.action}: ${file.path}`;
  if (file.pushed) return `${did}, committed and pushed.`;
  if (file.committed) return `${did}, committed, but NOT pushed: ${file.error} (profile ${brain.profile}).`;
  return `${did}, but NOT committed: ${file.error}`;
}

const PROJECT_USAGE =
  "usage: cortex project list|check|remove ...\n" +
  "  cortex project list [--team <name>]             every project the brain knows, as JSON\n" +
  "  cortex project check [--team <name>]            validate the team's project files; exit 1 on any error\n" +
  "  cortex project remove --project <slug> [--team <name>]\n" +
  "                                                 delete a project file (git rm, commit, push)";

// A workspace is the project files in one team-brain (docs/adr/0024), and the clone lives under
// the vault — so none of this exists in repo mode, where the root is a product repo's `.cortex/`.
// The team is the connector's, exactly as it is for capture and catch-up; `--team` is the override
// for a person standing outside any joined repo.
function cmdProject(projectSub, args, brain) {
  if (!["list", "check", "remove"].includes(projectSub)) throw new Error(PROJECT_USAGE);
  if (brain.isRepo) {
    // The variable that was set, as MissingRootError names it: CORTEX_ROOT, or AI_OS_ROOT on an
    // older registration. That is the line in the user's config to change.
    const v = brain.sources.root;
    throw new Error(`\`cortex project\` reads the team-brain clone under a vault, and ${v} points at a repo's .cortex/. Set ${v} to your vault.`);
  }
  const team = (typeof args.team === "string" ? args.team : null) ?? brain.team;

  if (projectSub === "list") {
    console.log(JSON.stringify(listProjects(brain.root, { team, policy: brain.policy }), null, 2));
    const skipped = team ? listTeamProjects(brain.root, { team, policy: brain.policy }).skipped : 0;
    if (skipped) console.error(`${skipped} other .md file${skipped === 1 ? "" : "s"} under the team-brain's projects/ ${skipped === 1 ? "is" : "are"} not project files and ${skipped === 1 ? "was" : "were"} skipped.`);
    return 0;
  }

  if (!team) throw new Error(`no team: run this inside a repo joined with \`cortex team add\`, or pass --team <name>\n${PROJECT_USAGE}`);

  if (projectSub === "check") {
    // What counts as a problem is `checkProjects`'s; this prints its rows.
    const { rows, listed, skipped, problems } = checkProjects(brain.root, { team, policy: brain.policy });
    for (const p of rows) {
      if (p.state === "unregistered") { console.log(`${p.slug}: unregistered — a notes folder with no project file`); continue; }
      if (p.state === "withheld") { console.log(`${p.slug}: withheld on profile ${brain.profile} — ${p.withheld}. It belongs in a work install; nothing was changed.`); continue; }
      console.log(`${p.slug}: ${p.state === "invalid" ? "INVALID" : "ok"}`);
      for (const e of p.errors) console.log(`  error ${p.slug}.md:${e.line}: ${e.msg}`);
      for (const w of p.warnings) console.log(`  warning ${p.slug}.md:${w.line}: ${w.msg}`);
    }
    console.log(`${listed} listed, ${skipped} other .md skipped, ${problems} problem${problems === 1 ? "" : "s"}.`);
    return problems ? 1 : 0;
  }

  const project = args.project;
  if (!project || project === true) throw new Error("usage: cortex project remove --project <slug> [--team <name>]");
  const res = removeProject(brain.root, { team, project, policy: brain.policy, env: brain.env });
  const how = res.pushed ? "committed and pushed"
    : res.committed ? `committed, but NOT pushed: ${res.error} (profile ${brain.profile})`
    : `NOT committed: ${res.error ?? "the file was never tracked"}`;
  console.log(`Removed ${res.path} — ${how}.`);
  console.log("Left as it was:");
  console.log(res.left.notes ? `  - ${res.left.notes} — the project's notes. Memory is never deleted.` : "  - no notes folder for this project");
  for (const slug of res.left.relatedIn) console.log(`  - projects/${slug}.md still names '${project}' in related:. It was not edited; it now validates with a warning.`);
  console.log(`  - ${res.left.connector}`);
  return 0;
}

function cmdDigest(args) {
  if (!args.repo || !args.since || !args.out) {
    throw new Error("usage: cortex digest --repo <path> --since <YYYY-MM-DD> --out <file>");
  }
  console.error("`cortex digest` is deprecated and will be removed in 4.0.0.");
  const out = digest(args.repo, args.since, args.out);
  console.log(`Digest appended to ${out}.`);
  return 0;
}

const GRAPH_USAGE =
  "usage: cortex graph <op> [args] [--json]\n" +
  "  cortex graph stats                          files, edges, clusters, cycles, and how old the index is\n" +
  "  cortex graph node <file>                    its cluster, area, imports, importers, the tests that import it\n" +
  "  cortex graph neighbors <file> [--depth 1-3] imports and importers, out to that many hops\n" +
  "  cortex graph cluster <id|file>              members, hub, cohesion and areas\n" +
  "  cortex graph hubs | bridges                 the graph report's lists, as cortex-graph.mjs --json has them\n" +
  "  cortex graph path <from> <to> [--directed]  the shortest import path between two files\n" +
  "  cortex graph callers <path#name>            the calls that reach a function, by confidence\n" +
  "  cortex graph callees <path#name>            the calls a function makes\n" +
  "  cortex graph defines <file>                 the functions, classes and methods a file defines\n" +
  "                                             (these three need the parser add-on: tools/cortex-parsers.mjs)\n" +
  "  cortex graph story <key>                    the code an epic or story touched, across the team's repos\n" +
  "  cortex graph stories-for <file|dir> | --cluster <id> [--project <slug>]\n" +
  "                                             which stories changed this code\n" +
  "  cortex graph risk                           open stories touching untested or hub code\n" +
  "The code ops read the repo CORTEX_ROOT names (a repo's .cortex/), else the git repo you are in; the\n" +
  "story ops read the team-brain. Writes nothing.";

/** The bare arguments after the op, skipping each flag and the value parseArgs took for it. */
function positionals(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--") && argv[i] !== "--directed" && argv[i] !== "--json") i++;
      continue;
    }
    out.push(argv[i]);
  }
  return out;
}

// The `graph` tool's CLI half. The answer is `graphAnswer`'s, the same call the server makes; this
// maps arguments onto it and prints. A refused index exits 2, the index CLIs' code for "this repo is
// not in a state I can answer about"; a wrong question exits 1 through the handler below.
function cmdGraph(op, argv, args, brain) {
  if (!op || op.startsWith("--")) throw new Error(GRAPH_USAGE);
  for (const k of ["file", "from", "to", "cluster", "depth", "key", "project", "symbol"]) if (args[k] === true) throw new Error(`--${k} needs a value\n${GRAPH_USAGE}`);
  const [a, b] = positionals(argv);
  const q = { op, directed: args.directed !== undefined };
  if (op === "node" || op === "neighbors" || op === "defines") q.file = args.file ?? a;
  if (op === "callers" || op === "callees") q.symbol = args.symbol ?? a;
  if (op === "neighbors" && args.depth !== undefined) q.depth = Number(args.depth);
  if (op === "cluster") {
    if (args.cluster) q.cluster = args.cluster;
    else if (args.file) q.file = args.file;
    else if (a && /^c\d+$/.test(a)) q.cluster = a;
    else if (a) q.file = a;
  }
  if (op === "path") {
    q.from = args.from ?? a;
    q.to = args.to ?? (args.from ? a : b);
  }
  if (op === "story") q.key = args.key ?? a;
  if (op === "stories-for") {
    if (args.cluster) q.cluster = args.cluster;
    else q.file = args.file ?? a;
    if (args.project) q.project = args.project;
  }
  const res = graphFrom(brain, q, { cwd: process.cwd() });
  if (res.refused) {
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else console.error(`${res.message}\nRun: ${res.rebuild}`);
    return 2;
  }
  if (args.json) { console.log(JSON.stringify(res, null, 2)); return 0; }
  for (const line of graphText(res)) console.log(line);
  return 0;
}

/** A graph answer as lines for a person. `--json` is the whole answer. */
function graphText(res) {
  const lines = [];
  const list = (title, l, fmt = (x) => x) => {
    lines.push(`${title} (${l.total}${l.truncated ? `, first ${l.items.length}` : ""}):`);
    for (const x of l.items) lines.push(`  ${fmt(x)}`);
  };
  if (res.index?.state === "unknown") lines.push(`Index freshness unknown: ${res.index.reason}`);
  if (res.pull && !res.pull.ok) lines.push(`Pull failed, answering from the local clone: ${res.pull.error}`);
  for (const r of res.links?.refused ?? []) lines.push(`Story links of ${r.project} left out: ${r.why}. Publish them again.`);
  switch (res.op) {
    case "stats":
      lines.push(`${res.files} files, ${res.edges} import edges, ${res.clusters} clusters (${res.unclustered} code files in none).`);
      lines.push(`${res.cycles} import cycles over ${res.cycleFiles} files, and ${res.testCycles} among tests only. ${res.bridgeCount} bridges between clusters.`);
      lines.push(`Index ${res.index.ageDays}d old${res.index.commit ? ` at ${String(res.index.commit).slice(0, 8)}` : ""}. Every count is a floor.`);
      break;
    case "node":
      lines.push(`${res.path}: ${res.kind}, area ${res.area}, ${res.cluster ?? "no cluster"}${res.lines ? `, ${res.lines} lines` : ""}`);
      if (res.summary) lines.push(`  ${res.summary.summary}`);
      if (res.summaryNote) lines.push(`  ${res.summaryNote.split("\n")[0]}`);
      list("Imports", res.imports);
      list("Imported by", res.importers);
      list("Tests that import it", res.testsImporting);
      break;
    case "neighbors":
      list(`Imports, ${res.depth} deep`, res.imports, (x) => `${x.depth}  ${x.path}`);
      list(`Imported by, ${res.depth} deep`, res.importers, (x) => `${x.depth}  ${x.path}`);
      break;
    case "cluster":
      if (!res.cluster) { lines.push(res.note); break; }
      lines.push(`${res.cluster}: ${res.size} files, hub ${res.hub}, cohesion ${res.cohesion}`);
      lines.push(`Areas: ${Object.entries(res.areas ?? {}).map(([k, v]) => `${k} ${v}`).join(", ")}`);
      list("Members", res.members);
      break;
    case "hubs":
      for (const h of res.hubs) lines.push(`${h.path}  ${h.links} links, imported by ${h.inbound}, ${h.cluster ?? "no cluster"}${h.twins.length ? `, and ${h.twins.length} with the same links` : ""}`);
      if (!res.hubs.length) lines.push("No hubs.");
      break;
    case "bridges":
      lines.push(`${res.bridges.length} of ${res.bridgeCount} bridges, most unexpected first:`);
      for (const br of res.bridges) lines.push(`  ${br.from} -> ${br.to}  score ${br.score}, ${br.fromCluster} to ${br.toCluster}`);
      break;
    case "path":
      if (!res.found) { lines.push(res.note); break; }
      lines.push(`${res.length} step${res.length === 1 ? "" : "s"}, ${res.directed ? "following imports only" : "either direction"}:`);
      lines.push(`  ${res.from}`);
      for (const s of res.steps) lines.push(`    ${s.edge === "imports" ? "imports" : "is imported by"} ${s.to}`);
      break;
    case "callers": {
      const at = (c) => `${c.from}:${c.line}${c.kind ? ` (${c.kind})` : ""}`;
      lines.push(`${res.symbol} (${res.kind}, line ${res.line}): at least ${res.atLeast} call${res.atLeast === 1 ? "" : "s"} reach it.`);
      list("Extracted", res.extracted, at);
      if (res.inferred.total) list("Inferred, not counted", res.inferred, at);
      if (res.ambiguous.total) list("Ambiguous, not counted", res.ambiguous, (c) => `${at(c)}  (${c.candidates} candidates)`);
      lines.push(res.note);
      break;
    }
    case "callees":
      lines.push(`${res.symbol} (${res.kind}, line ${res.line}):`);
      list("Calls", res.calls, (c) => `${c.line}  ${c.name}${c.kind ? ` (${c.kind})` : ""} -> ${c.to.join(", ")}  ${c.confidence}`);
      lines.push(res.note);
      break;
    case "defines":
      list(`Defined in ${res.path}`, res.definitions, (d) => `${d.line}  ${d.kind} ${d.name}${d.exported ? ", exported" : ""}`);
      if (res.note) lines.push(res.note);
      break;
    case "story": {
      const s = res.story;
      lines.push(s ? `${s.key} (${s.kind}, ${s.status}${s.state ? `: ${s.state}` : ""}): ${s.title}` : `${res.key}: ${res.mirrorNote}`);
      if (s?.epic) lines.push(`  epic ${s.epic}`);
      if (s?.url) lines.push(`  ${s.url}`);
      if (res.children.total) list("Stories under it", res.children, (c) => `${c.key} ${c.status}  ${c.title}`);
      lines.push(`${res.commits} commit${res.commits === 1 ? "" : "s"} in ${res.projects.join(", ") || "no repo"}.`);
      list("Files", res.files, (f) => `${f.project}: ${f.path}  ${f.confidence}${f.cluster ? `, ${f.cluster}` : ""}${f.hub ? ", hub" : ""}${f.tested === false ? ", untested" : ""}`);
      list("Clusters", res.clusters, (c) => `${c.project} ${c.cluster}: ${c.files} of its ${c.size ?? "?"} files, hub ${c.hub ?? "none"}`);
      list("Contracts", res.contracts, (c) => `${c.project} ${c.side} ${c.method} ${c.path}`);
      list("Untested", res.untested, (f) => `${f.project}: ${f.path}`);
      list("Hubs", res.hubs, (f) => `${f.project}: ${f.path}`);
      list("Open asks naming it", res.asks, (a) => `${a.id} to ${a.to}: ${a.title}`);
      lines.push(res.note);
      break;
    }
    case "stories-for":
      list(`Stories that changed ${res.file !== undefined ? res.file || "the repo" : `${res.project} ${res.cluster}`}`, res.stories,
        (s) => `${s.key}  ${s.project}, ${s.confidence}${s.title ? `, ${s.status}: ${s.title}` : ", not mirrored"}`);
      lines.push(res.note);
      break;
    case "risk":
      list("Open stories touching untested or hub code", res.stories, (s) => `${s.key} ${s.status}  ${s.untestedCount} untested, ${s.hubCount} hub${s.hubCount === 1 ? "" : "s"}  ${s.title}`);
      if (res.epics.total) list("Epics, by open stories at risk", res.epics, (e) => `${e.key}  ${e.storiesAtRisk}  ${e.title ?? ""}`);
      if (res.unmirroredNote) lines.push(`${res.unmirrored} linked key${res.unmirrored === 1 ? "" : "s"} not ranked. ${res.unmirroredNote}`);
      lines.push(res.note);
      break;
  }
  return lines;
}

const RECALL_USAGE = "usage: cortex recall <words> [--project <name>] [--limit <n>] [--json]";

// The `recall` tool's CLI half: the same search where a policy starts no local MCP server. What it
// searches with no root set is `recallFrom`'s (lib/recall-from.js).
function cmdRecall(argv, args, brain) {
  for (const k of ["query", "project", "limit"]) if (args[k] === true) throw new Error(`--${k} needs a value\n${RECALL_USAGE}`);
  let res;
  try {
    res = recallFrom(
      brain,
      { query: args.query ?? positionals(argv).join(" "), project: args.project, ...(args.limit === undefined ? {} : { limit: Number(args.limit) }) },
      { cwd: process.cwd() },
    );
  } catch (e) {
    if (e instanceof RecallRefused && e.code !== "nothing_to_read") throw new Error(`${e.message}\n${RECALL_USAGE}`);
    throw e;
  }
  if (args.json) { console.log(JSON.stringify(res.hits, null, 2)); return 0; }
  if (!res.hits.length) { console.log(`Nothing found in ${res.root}.`); return 0; }
  // A snippet and a file name are somebody's text on a terminal: an escape sequence in one is shown as nothing.
  const shown = (s) => s.replace(/\p{Cc}/gu, "");
  for (const h of res.hits) console.log(`${shown(h.path)}\n  ${shown(h.snippet)}\n`);
  console.log(UNTRUSTED_NOTE);
  return 0;
}

// --- check and remove (#717) ----------------------------------------------------------------------
//
// What Cortex delivered into a repo, compared and taken out. Both read the stamp record and the edit
// record and open no brain: a delivery is a fact about one checkout, not about a vault or a team. The
// decisions are core/delivery.js's; these print. `remove` prints its plan and writes nothing unless
// --write is given (ADR 0009).

const CHECK_USAGE = "usage: cortex check [--target <checkout>] [--json]";
const REMOVE_USAGE = "usage: cortex remove [--target <checkout>] [--write] [--json]";

function targetOf(args, usage) {
  if (args.target === true) throw new Error(`--target needs a directory\n${usage}`);
  const target = resolve(typeof args.target === "string" ? args.target : process.cwd());
  let dir = false;
  try { dir = statSync(target).isDirectory(); } catch { dir = false; }
  if (!dir) {
    console.error(`not a directory: ${target}\n${usage}`);
    process.exit(2);
  }
  return target;
}

/** A damaged record is exit 2 with its sentence, and nothing is read past it. */
function readOrExit(fn) {
  try {
    return fn();
  } catch (e) {
    if (e?.code !== "stamps_invalid" && e?.code !== "edits_invalid") throw e;
    console.error(`${e.message}\nNothing was changed. Fix the file before asking about the delivery.`);
    process.exit(2);
  }
}

function cmdCheck(args) {
  const target = targetOf(args, CHECK_USAGE);
  const r = readOrExit(() => checkDelivery(target));
  if (args.json) {
    console.log(JSON.stringify(r, null, 2));
    return r.recorded ? (r.matches ? 0 : 1) : 2;
  }
  if (!r.recorded) {
    console.log("No record of what Cortex delivered here (.cortex/stamps.json, .cortex/edits.json), so there is nothing to compare.");
    console.log("A repo stamped before the record existed is adopted by /setup-repo (cortex-stamps.mjs adopt).");
    return 2;
  }
  const n = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;
  console.log(`${n(r.files.length, "stamped file")} and ${n(r.merged.length, "shared file")} recorded` +
    (r.cortex ? `, delivered by Cortex ${r.cortex}` : "") + (r.running ? `; this is Cortex ${r.running}.` : "."));
  if (r.behind) {
    console.log(`Cortex ${r.behind.stamped} delivered this, and this plugin is the older ${r.behind.running}: its templates cannot speak for that delivery. Update the plugin and check again.`);
  }
  if (r.editsMissing) {
    console.log("There is no .cortex/edits.json. A Cortex older than that record merged lines into .gitignore, .claude/settings.json " +
      "and CLAUDE.md without recording them, so if this install is that old, those lines are not recorded: they are not compared " +
      "here, and cortex remove leaves them. That is not a clean match.");
  }
  const off = [...r.files.map((f) => ({ ...f, kind: `stamped from ${f.template}` })), ...r.merged.map((m) => ({ ...m, kind: `merged by ${m.by.join(", ")}` }))]
    .filter((x) => !x.matches);
  if (r.matches) {
    console.log("matches");
    return 0;
  }
  if (off.length) {
    console.log(`\nDifferences (${off.length}):`);
    for (const x of off) console.log(`  ${x.path} — ${x.why} (${x.kind}, ${x.state})`);
    console.log("\nA stamped file's difference is shown line by line by node index/cortex-stamps.mjs diff <checkout> <path>.");
  }
  console.log("Nothing was changed.");
  return 1;
}

function cmdRemove(args) {
  const target = targetOf(args, REMOVE_USAGE);
  const plan = readOrExit(() => planRemoval(target));
  if (!plan.recorded) {
    if (args.json) console.log(JSON.stringify({ ...plan, written: false }, null, 2));
    else console.log("No record of what Cortex delivered here (.cortex/stamps.json, .cortex/edits.json), so nothing is removed: Cortex never deletes a file it cannot show it wrote.\nNothing was changed.");
    return 2;
  }
  const result = args.write ? applyRemoval(target, plan) : null;
  if (args.json) {
    const actions = plan.actions.map(({ text, ...a }) => a); // the reverted text is the user's file, not a report
    console.log(JSON.stringify({ ...plan, actions, written: !!result }, null, 2));
    return plan.complete ? 0 : 1;
  }
  const verb = (a) => (result ? { delete: "deleted", revert: "reverted", keep: "kept", gone: "gone" } : { delete: "delete", revert: "revert", keep: "keep", gone: "gone" })[a];
  console.log(result ? "Removed what Cortex recorded:" : "Removal would do this (nothing is changed without --write):");
  for (const a of plan.actions) {
    console.log(`  ${verb(a.action).padEnd(8)} ${a.path} — ${a.why}`);
    if (a.added?.length) {
      console.log("           Cortex added these, to take out by hand:");
      for (const t of a.added) for (const line of t.replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim())) console.log(`             ${line}`);
    }
    if (a.clear) console.log(`           ${a.clear}`);
  }
  for (const [rel, what] of Object.entries(plan.records)) {
    if (what === "absent") continue;
    const said = { delete: result ? "deleted" : "delete", rewrite: result ? "rewritten" : "rewrite", keep: "kept" }[what];
    console.log(`  ${said.padEnd(8)} ${rel} — ${what === "rewrite" ? "holds only what was kept, so a later run can finish" : what === "keep" ? "kept while anything Cortex wrote stays" : "Cortex's own record"}`);
  }
  for (const d of plan.cortexDirs) console.log(`  ${(result ? "deleted" : "delete").padEnd(8)} ${d}/ — generated by Cortex`);
  for (const k of plan.keptCortex) {
    const why = plan.keptCortexWhy?.[k] ? `${plan.keptCortexWhy[k]}, so it is not deleted` : `not a record Cortex removes${k === ".cortex/memory" ? " (the team's committed memory)" : ""}`;
    console.log(`  ${"keep".padEnd(8)} ${k} — ${why}`);
  }
  console.log(`\n${plan.notRecorded}`);
  if (!result) console.log("Run it again with --write to do this. Nothing was changed.");
  else if (!plan.complete) console.log("Some files were kept; they are named above.");
  return plan.complete ? 0 : 1;
}

// --- fleet (#713, #714) ----------------------------------------------------------------------------
//
// One setup source, many repositories. lib/fleet.js decides and docs/reference/fleet.md is the user's
// page. It opens no brain: a fleet is a list in a repository, not a vault or a team. `status` writes
// nothing; `deliver` opens pull requests and merges none.

const FLEET_USAGE =
  "usage: cortex fleet status [--tag <tag>] [--source <setup checkout>] [--json]\n" +
  "       cortex fleet deliver <tag> [--source <setup checkout>] [--dry-run] [--json]";

const ITEM_SAID = {
  missing: "missing", behind: "out of date", changed: "changed here, and no exception", retired: "no longer shipped",
  left: "no longer shipped, changed here", excepted: "kept by an exception", blocked: "cannot be delivered",
};
const RESULT_SAID = {
  opened: "opened", "would-open": "would open a pull request", "already-open": "already open", declined: "closed without a merge, so not opened again",
  "on-version": "already on this version", ahead: "on a newer version", failed: "FAILED",
};

function printItems(row, { skip = [] } = {}) {
  for (const i of row.items) if (!skip.includes(i.state)) console.log(`    ${i.path}: ${ITEM_SAID[i.state]}${i.why ? ` (${i.why})` : ""}`);
  for (const e of row.expired) console.log(`    exception past its review date (${e.review}): ${e.item}, owner ${e.owner}: ${e.reason}`);
}

function cmdFleet(sub, positional, args) {
  const allowed = { status: ["tag", "source", "json"], deliver: ["source", "dry-run", "json"] }[sub];
  // An unknown flag is refused: `--dryrun` read as nothing would open pull requests in every repository.
  const unknown = Object.keys(args).find((k) => !allowed?.includes(k));
  const named = sub === "deliver" && positional && !positional.startsWith("--") ? positional : null;
  const valueless = ["tag", "source"].some((k) => args[k] === true) || ["json", "dry-run"].some((k) => k in args && args[k] !== true);
  if (!allowed || unknown || valueless || (sub === "deliver" && !named)) {
    console.error(`${unknown && allowed ? `unknown flag --${unknown}\n` : ""}${FLEET_USAGE}`);
    return 2;
  }
  const { policy } = resolveProfile({ env: process.env });
  try {
    const setup = readSetup(resolve(args.source ?? process.cwd()), { tag: named ?? args.tag ?? null });
    if (sub === "status") {
      const rows = fleetStatus(setup, { policy });
      const failed = rows.some((r) => r.error);
      if (args.json) {
        console.log(JSON.stringify({ tag: setup.tag, commit: setup.commit, source: setup.name, repositories: rows }, null, 2));
        return failed ? 1 : 0;
      }
      console.log(`Setup ${setup.tag}, ${rows.length} ${rows.length === 1 ? "repository" : "repositories"}:`);
      for (const r of rows) {
        const said = { current: "on it", behind: `on ${r.version}`, ahead: `on ${r.version}, which is newer`, none: "nothing delivered yet", unknown: "unknown" }[r.state];
        console.log(`  ${r.repository}: ${said}${r.cortex ? ` (files stamped by Cortex ${r.cortex})` : ""}`);
        if (r.error) console.log(`    could not be read: ${r.error}`);
        printItems(r);
        for (const p of r.prs ?? []) console.log(`    open delivery: ${p.url} (${p.branch})`);
        if (r.prsUnknown) console.log(`    open deliveries unknown: ${r.prsUnknown}`);
      }
      console.log("Nothing was changed.");
      return failed ? 1 : 0;
    }
    const { warnings, repositories } = fleetDeliver(setup, { policy, dryRun: !!args["dry-run"] });
    const failed = repositories.some((r) => r.error);
    if (args.json) {
      console.log(JSON.stringify({ tag: setup.tag, commit: setup.commit, source: setup.name, warnings, repositories }, null, 2));
      return failed ? 1 : 0;
    }
    for (const w of warnings) console.error(`warning: ${w}`);
    for (const r of repositories) {
      console.log(`  ${r.repository}: ${RESULT_SAID[r.result]}${r.pr ? ` ${r.pr}` : ""}${r.error ? `: ${r.error}` : ""}`);
      printItems(r, { skip: r.result === "opened" || r.result === "would-open" ? [] : ["missing", "behind", "retired"] });
    }
    console.log(args["dry-run"] ? "Nothing was pushed or opened." : "Nothing was merged: that is a person's decision.");
    return failed ? 1 : 0;
  } catch (e) {
    if (!(e instanceof FleetRefused)) throw e;
    console.error(e.message);
    return 2;
  }
}

const CATCH_UP_USAGE ="usage: cortex catch-up --since <YYYY-MM-DD> [--project <slug>] [--team <name>]";

// Which sources are read, which repo and which project is `catchUp`'s (lib/catchup.js). This parses
// the flags, prints the document, and turns a refusal into this command's own words.
function cmdCatchUp(args, brain) {
  if (!args.since || args.since === true) throw new Error(CATCH_UP_USAGE);
  try {
    const res = catchUp({
      brain,
      since: args.since,
      project: args.project && args.project !== true ? args.project : undefined,
      team: args.team,
      cwd: process.cwd(),
    });
    console.log(JSON.stringify(res, null, 2));
    return 0;
  } catch (e) {
    if (e instanceof CatchUpRefused && e.code === "no_project") throw new Error(CATCH_UP_USAGE);
    throw e;
  }
}

/**
 * Open the brain for the commands that talk to one — root, mode, audience, team clone and profile
 * together, at entry, before the command picks a branch. The same module `server.js` opens, so the
 * two adapters cannot resolve the same inputs differently (lib/brain.js).
 *
 * `setup-plugins` and `digest` are deliberately not here: neither reads the brain, and demanding
 * a root to install plugins would be a new requirement, not a fix.
 */
function open(what, { rootOptional = false } = {}) {
  try {
    const brain = openBrain({ cwd: process.cwd(), env: process.env });
    // stderr, as the server does: stdout is what a caller parses.
    for (const line of brain.notices) console.error(line);
    return brain;
  } catch (e) {
    // Only a command that writes nothing and reads no vault it was not given may go on without a
    // root — today that is `catch-up`, `graph` and `recall`. The profile was settled before this error was thrown
    // (lib/brain.js), so a misspelt CORTEX_PROFILE still fails here rather than riding along.
    if (e instanceof NoRootError && rootOptional) return null;
    if (e instanceof NoRootError) throw new Error(`${e.message} (required for ${what})`);
    throw e; // an unknown CORTEX_PROFILE already says exactly what is wrong
  }
}

// Every team command is a CLI command too (design R16), so an agent with no Claude skills — Copilot,
// Gemini CLI, Codex — or a person in a terminal reaches the same behaviour through the same lib/
// function the MCP tool calls. `help` is how anyone finds them; the usage line below is its short form.
const HELP = `usage: cortex <command> [--flags]

The team-brain (needs a repo joined with \`team add\`, or a vault with a team clone):
  team init --name <team> --repo <git-url>   create and seed a team-brain repo
  team add --name <team> --repo <git-url> --project <slug>
                                             join it from this repo: clone it, write .cortex/connector.json
  team member --roles <role,role> [--job <job>]
                                             say which roles and projects you hold, and your job
                                             (developer, architect, lead, pm, qa, po, ba), in team.json
  ask --to <role|project> --title <t> --body <text>
                                             send a question to a role or a project
  inbox                                      the asks waiting for you — run it at the start of a task
  answer --id <ask-id> --body <text>         reply, optionally --status answered|decided|wontfix
  contract publish|show|who-calls|list       a repo's API surface, and who calls an endpoint
  stories publish --file <stories.json>      this repo's story links: which code each ticket key touched
  integrations list|add|remove|workflow      the trackers asks are filed in: github, servicenow, jira
  sync [--dry-run] [--status]                move asks and tracker items both ways; one commit per run
  catch-up --since <YYYY-MM-DD>              what the team captured, and which contracts changed
  project list|check|remove                  the projects the team-brain knows

Memory (writes nothing):
  recall <words> [--project <name>]          search the notes, or a repo's committed memory: what the
                                             recall tool answers, for when the server cannot run

The code graph (writes nothing):
  graph stats|node|neighbors|cluster|hubs|bridges|path
                                             this repo's import graph, from its Cortex index
  graph callers|callees|defines              its functions and calls, with the parser add-on
  graph story|stories-for|risk               the team's stories, traced to code through the team-brain
                                             graph with no op prints each op's arguments

What Cortex delivered into a repo (opens no brain):
  check [--target <checkout>]                compare the files Cortex stamped and merged with what this
                                             release delivers; prints "matches" or the differences
  remove [--target <checkout>] [--write]     take out what Cortex recorded: delete untouched stamped
                                             files, revert merged lines; prints the plan without --write

One setup in many repositories (docs/reference/fleet.md; opens no brain):
  fleet status [--tag <tag>]                 per repository: the version it has, what is missing, the open
                                             delivery, exceptions past their review date. Writes nothing
  fleet deliver <tag> [--dry-run]            one pull request per repository behind that tag; never merges

Other:
  digest --repo <path> --since <date> --out <file>
  setup-plugins [--tier core] [--scope user|project|local] [--status]

Each command prints its own flags when they are wrong. CORTEX_ROOT names the brain; the MCP tools
of the same names do the same things (node tools/cortex-setup.mjs registers them in Copilot,
Gemini CLI and Codex).`;

const [sub, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
if (sub === "help" || sub === "--help" || sub === "-h") {
  console.log(HELP);
  process.exit(0);
}
try {
  switch (sub) {
    case "setup-plugins":
      process.exit(cmdSetupPlugins(args));
    case "team":
      process.exit(cmdTeam(rest[0], args, open("team operations")));
    case "project":
      process.exit(cmdProject(rest[0], args, open("project operations")));
    case "digest":
      process.exit(cmdDigest(args));
    case "catch-up":
      process.exit(cmdCatchUp(args, open("catch-up", { rootOptional: true })));
    case "recall":
      process.exit(cmdRecall(rest, args, open("recall", { rootOptional: true })));
    case "ask":
      process.exit(await cmdAsk(args, open("ask")));
    case "inbox":
      process.exit(await cmdInbox(args, open("inbox")));
    case "answer":
      process.exit(await cmdAnswer(args, open("answer")));
    case "contract":
      process.exit(cmdContract(rest[0], args, open("contract")));
    case "stories":
      process.exit(cmdStories(rest[0], args, open("stories")));
    case "sync":
      process.exit(await cmdSync(args, open("sync")));
    case "integrations":
      process.exit(cmdIntegrations(rest[0], args, open("integrations")));
    case "check":
      process.exit(cmdCheck(args));
    case "remove":
      process.exit(cmdRemove(args));
    case "fleet":
      process.exit(cmdFleet(rest[0], rest[1], args));
    case "graph":
      // Writes nothing, so like catch-up it reads the repo the cwd is in when no root is set.
      process.exit(cmdGraph(rest[0], rest.slice(1), args, open("graph", { rootOptional: true })));
    default:
      console.error("usage: cortex <setup-plugins|team|project|digest|catch-up|recall|ask|inbox|answer|contract|stories|sync|integrations|graph|check|remove|fleet|help> [--flags]");
      process.exit(sub ? 1 : 2);
  }
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
