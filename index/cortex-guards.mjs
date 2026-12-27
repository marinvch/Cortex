#!/usr/bin/env node
// cortex-guards.mjs — deny rules, and on request a hook, for actions a session cannot take back (#729).
//
//   node index/cortex-guards.mjs <repo> [--json]       # what a merge would add; writes nothing
//   node index/cortex-guards.mjs <repo> --write        # merge the deny entries into .claude/settings.json
//   node index/cortex-guards.mjs <repo> --write --hook # ...and stamp guard-irreversible.sh and wire it
//   node index/cortex-guards.mjs <repo> --write --hook --force
//                                                       # ...replacing a guard script Cortex did not record
//   node index/cortex-guards.mjs <repo> --write --ask-mcp
//                                                       # ...and ask before a merge or push through a GitHub MCP server
//
// `/setup-repo` offers this as the `guards` row (lib/loop.mjs) and runs `--write` only when the user
// picked it. Both halves come from templates/loop/: `settings.guards.json` holds the deny entries and the
// PreToolUse hook; lib/guards.mjs adds a detected stack's deny entries (Prisma, Terraform, Rails,
// Django) and merges. Every other key in .claude/settings.json stays byte-for-byte, an entry already
// there is kept, and a file that does not parse is refused.
//
// `--hook` is its own choice and off without the flag. The hook catches what a deny rule cannot — the
// same action spelled another way — and it costs something the deny rules do not: a /ship or /steward
// watch does not start where a project hook on shell commands could approve them
// (core/claude-code.js, ship.watch.no-project-hook-on-shell). Every output that offers it says so.
// Once a repo has the hook, a plain --write keeps it current: 3.3.0 wired it on Bash alone, and it is
// extended to PowerShell, with its script stamped again when nobody edited it. That yes was given.
//
// `--ask-mcp` is its own choice too. The deny entries cover a repository or file deleted through any MCP
// server; merging, pushing and starting a workflow through one are ordinary work, so they get ask rules,
// and an ask rule stops a session nobody is watching.
//
// `--hook` is refused on a Windows machine with no Git Bash (exit 4): the script could not run there and
// every shell call would be blocked. For the same reason a plain --write there leaves a 3.3.0 hook on Bash alone.
//
// The order is what keeps a refusal from writing anything: the merge is computed first, so a settings
// file it will not write into stops the run before anything else; with --hook the script is stamped
// next (`stampFile` refuses a file Cortex did not write before touching it); settings.json is written
// last, through a temp file renamed into place. A hook entry naming a script that never landed would
// block every shell call, so the script always lands first.
//
// The index is read when there is one (`index: "optional"`), because the loop reads it too: a stack the
// index lists in a subdirectory is a stack whose reset the loop wants denied, and the two must agree.
//
// One of the scripts in index/ that write outside `.cortex/` (beside `cortex-shared-plugin.mjs`,
// `cortex-stamps.mjs update` and `cortex-section.mjs --replace`). It writes `.claude/settings.json`, and
// with --hook `.claude/hooks/guard-irreversible.sh` and its entry in the stamp record `.cortex/stamps.json`.
// What it adds to settings.json is recorded in `.cortex/edits.json`, which is how removal undoes it.
//
// Exit codes: 1 for a bad argument, 2 for a settings file it will not write into, 3 for a guard
// script it will not write over (the code `cortex-stamps.mjs stamp` uses for the same refusal), 4 for
// --hook on Windows without Git Bash.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readEdits, writeTracked } from "../core/edit-record.js";
import { openTarget } from "./lib/open.mjs";
import { GUARD_SCRIPT_REL, GUARD_TEMPLATE, MCP_ASK, SETTINGS_REL, gitBashMissing, guardsStatus, mergeGuards } from "./lib/guards.mjs";
import { STAMPS_REL, TEMPLATES_DIR, olderPlugin, readStamps, runningCortex, stampFile } from "./lib/stamps.mjs";

const USAGE = "usage: node index/cortex-guards.mjs <repo> [--json] [--write [--ask-mcp] [--hook [--force]]] [--index PATH]";

const refuse = (text, code) => {
  process.stderr.write(text.endsWith("\n") ? text : text + "\n");
  process.exit(code);
};

// What the deny rules do, and what the hook adds and costs. Said wherever either is offered.
const DENY_DOES =
  "Claude Code evaluates deny rules before allow rules, so no allow rule lets these through. A deny rule matches the " +
  "command as written, though: git -C . push --force or sh -c 'rm -rf x' gets past it. Each Bash rule has a PowerShell rule " +
  "beside it, which also keeps the PowerShell tool on: on Windows with Git Bash, Bash deny rules alone turn it off.";
const HOOK_COSTS =
  "The hook (--hook) refuses the same actions however they are spelled, and refuses a command that only mentions one, " +
  "such as a commit message. It also stops a /ship or /steward watch from starting in this repo: Claude Code does not " +
  "start a watch where a project hook could approve shell commands. Everyone who opens this repo on Windows needs Git for " +
  "Windows (Git Bash): without it the hook cannot run, and every shell call is blocked.";
const NOT_EXTENDED =
  `${SETTINGS_REL} runs ${GUARD_SCRIPT_REL} before each Bash call but not before a PowerShell call. This Windows machine has no Git Bash that ` +
  "Cortex can find, so extending it here would block every shell call you make: run --write on a machine that has it.";
const ASK_DOES =
  `Ask rules (--ask-mcp) for ${MCP_ASK.map((r) => r.replace("mcp__*__", "")).join(", ")} make Claude ask before it does one through an MCP server, ` +
  "in every permission mode. A session nobody is watching waits for an answer there, and a claude -p run is refused the call.";

const { root, args, index } = openTarget(process.argv.slice(2), {
  usage: USAGE,
  flags: { "--json": "boolean", "--write": "boolean", "--hook": "boolean", "--ask-mcp": "boolean", "--force": "boolean", "--index": "value" },
  root: "positional",
  index: "optional",
});

const askMcp = args.askMcp === true;
if ((args.hook || args.force || askMcp) && !args.write) refuse(`--hook, --ask-mcp and --force go with --write\n${USAGE}`, 1);
if (args.force && !args.hook) refuse(`--force replaces the guard script, which only --hook writes\n${USAGE}`, 1);

const noGitBash = gitBashMissing();
if (args.hook && noGitBash) {
  refuse(
    "This Windows machine has no Git Bash that Cortex can find, so the hook could not run here and Claude Code would block every shell call.\n" +
      "Install Git for Windows (https://git-scm.com/downloads/win), or set CLAUDE_CODE_GIT_BASH_PATH to its bash.exe, and run this again. " +
      "Everyone else who opens this repo on Windows needs it too. Without --hook the deny rules need no Git Bash.\nNothing was written.",
    4,
  );
}

const abs = join(root, ...SETTINGS_REL.split("/"));

/** The settings text, or null with no file. A path that is there but is not a file is refused. */
function readSettings() {
  let st;
  try {
    st = statSync(abs);
  } catch {
    return null;
  }
  if (!st.isFile()) refuse(`${SETTINGS_REL} is not a file, so Cortex will not write into it\nNothing was written.`, 2);
  return readFileSync(abs, "utf8");
}

const status = guardsStatus(root, index);
const stackLine = () =>
  status.stacks.length
    ? `Detected: ${status.stacks.map((s) => `${s.label} (${s.evidence})`).join(", ")}, so its reset commands are denied too.`
    : "No Prisma, Terraform, Rails or Django detected, so only the base list is denied.";

if (!args.write) {
  if (args.json) {
    console.log(JSON.stringify({ settings: SETTINGS_REL, script: GUARD_SCRIPT_REL, ...status }, null, 2));
    process.exit(0);
  }
  if (status.settings === "unreadable") refuse(status.problem, 2);
  console.log(stackLine());
  if (status.missing.length) console.log(`--write would add to permissions.deny: ${status.missing.join(", ")}.`);
  else console.log(`${SETTINGS_REL} already denies every entry.`);
  console.log(DENY_DOES);
  if (status.hookBroken) console.log(`${SETTINGS_REL} runs ${GUARD_SCRIPT_REL}, which is not there, so every shell call is blocked: --write --hook stamps it.`);
  else if (status.hookOutdated && noGitBash) console.log(NOT_EXTENDED);
  else if (status.hookOutdated) console.log(`${SETTINGS_REL} runs ${GUARD_SCRIPT_REL} before each Bash call but not before a PowerShell call: --write extends it.`);
  else if (status.hookWired) console.log(`${SETTINGS_REL} already runs ${GUARD_SCRIPT_REL} before each Bash and PowerShell call.`);
  else console.log(HOOK_COSTS);
  console.log(ASK_DOES);
  console.log("\nNothing was changed.");
  process.exit(0);
}

// 1. The merge, computed before anything is written: an unreadable file stops the run here.
const before = readSettings();
let merged;
try {
  merged = mergeGuards(before, { deny: status.wanted, hook: args.hook === true, ask: askMcp ? MCP_ASK : [], extend: !noGitBash });
} catch (e) {
  if (e.code !== "settings_unreadable") throw e;
  refuse(`${e.message}\nNothing was written.`, 2);
}
// A damaged edit record would stop the settings write after the script landed, so it stops the run here.
try {
  readEdits(root);
} catch (e) {
  if (e.code !== "edits_invalid") throw e;
  refuse(`${e.message}\nNothing was written. Fix the file, or delete it if Cortex has written into no shared file here.`, 2);
}

// 2. With --hook, the script, before the entry that runs it. A repo that already has the hook gets its
// script stamped again on a plain --write, but only one the record holds untouched, and never from an
// older plugin; a refusal there leaves the script as it is and does not stop the deny rules.
let stamped = null;
let left = null;
if (!args.hook && status.hookWired && status.script) {
  const version = runningCortex();
  try {
    const older = olderPlugin(readStamps(root), version);
    if (!version) left = "this plugin's VERSION could not be read.";
    else if (older) left = older.advice;
    else stamped = stampFile({ repoRoot: root, templatesDir: TEMPLATES_DIR, path: GUARD_SCRIPT_REL, template: GUARD_TEMPLATE, values: {}, version });
  } catch (e) {
    if (e.name !== "StampRefused" && e.code !== "stamps_invalid") throw e;
    left = e.message;
  }
}
if (args.hook) {
  const version = runningCortex();
  if (!version) refuse(`this plugin's VERSION could not be read, so the stamp cannot be recorded\nNothing was written.`, 1);
  try {
    stamped = stampFile({ repoRoot: root, templatesDir: TEMPLATES_DIR, path: GUARD_SCRIPT_REL, template: GUARD_TEMPLATE, values: {}, version, force: args.force === true });
  } catch (e) {
    if (e.name !== "StampRefused") throw e;
    refuse(`${e.message}\nNothing was written.`, 3);
  }
}

// 3. settings.json last, through a temp file renamed into place.
// The write is recorded in .cortex/edits.json in the same act (writeTracked), so removal can take
// exactly these entries out again (#717).
const changed = merged.steps.length > 0;
if (changed) {
  try {
    let at = before;
    for (const text of merged.steps) { writeTracked(root, SETTINGS_REL, text, { before: at, by: "guards" }); at = text; }
  } catch (e) {
    const after = stamped ? `\n${GUARD_SCRIPT_REL} was stamped; nothing runs it until ${SETTINGS_REL} is written.` : "\nNothing was written.";
    refuse(`could not write ${SETTINGS_REL}: ${e.message}${after}`, 2);
  }
}

console.log(stackLine());
if (merged.added.length) console.log(`Added to permissions.deny in ${SETTINGS_REL}: ${merged.added.join(", ")}; every other key is as it was.`);
if (merged.kept.length) console.log(`Already there, left as they were: ${merged.kept.join(", ")}.`);
if (merged.addedAsk.length) console.log(`Added to permissions.ask: ${merged.addedAsk.join(", ")}.`);
console.log(ASK_DOES);
if (stamped) {
  const said = { created: "Stamped", replaced: "Stamped again", unchanged: "Already current:" }[stamped.action];
  console.log(`${said} ${GUARD_SCRIPT_REL}, recorded in ${STAMPS_REL}.`);
}
if (left) console.log(`${GUARD_SCRIPT_REL} was left as it is: ${left}`);
if (merged.hook === "updated") console.log(`The hook that runs ${GUARD_SCRIPT_REL} now runs before PowerShell calls too.`);
else if (merged.hook === "added") console.log(`Added a PreToolUse hook on Bash and PowerShell running ${GUARD_SCRIPT_REL}. A /ship or /steward watch will not start in this repo while it is there, and everyone who opens it on Windows needs Git for Windows.`);
else if (status.hookOutdated && noGitBash) console.log(NOT_EXTENDED);
else if (merged.hook === "kept") console.log(`${SETTINGS_REL} already runs ${GUARD_SCRIPT_REL}; left as it was.`);
else console.log(`No hook written. ${HOOK_COSTS}`);
if (!changed) console.log(`Nothing to add to ${SETTINGS_REL}.`);
console.log(`${DENY_DOES} Commit ${SETTINGS_REL}${stamped ? `, ${GUARD_SCRIPT_REL} and ${STAMPS_REL}` : ""}.`);
