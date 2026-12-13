#!/usr/bin/env node
// cortex-safe-to-run.mjs — the commands Claude may run without asking, and a refusal log on request (#715).
//
//   node index/cortex-safe-to-run.mjs <repo> [--json]           # the list and what --write would add; writes nothing
//   node index/cortex-safe-to-run.mjs <repo> --write            # write the CLAUDE.md list and the allow entries
//   node index/cortex-safe-to-run.mjs <repo> --write --drop "make check,npm run format"
//                                                                # ...leaving out the commands the user struck
//   node index/cortex-safe-to-run.mjs <repo> --write --log      # ...and stamp log-refusal.sh and wire it
//   node index/cortex-safe-to-run.mjs <repo> --write --log --force
//                                                                # ...replacing a log script Cortex did not record
//
// `/setup-repo` offers this as the `safe-to-run` row (lib/loop.mjs): it shows the list this prints
// without --write, the user strikes what they do not want, and only then runs --write. The list is
// `safeToRunCommands` — commands the repo itself defines, nothing else — and lib/safe-to-run.mjs turns
// it into the two things written from it: a `### Safe to run` subsection at the end of the CLAUDE.md
// verification block, and one exact `Bash(<command>)` entry per command in `permissions.allow`. Once
// the subsection exists it is the list: a later run reads the commands back from it, and --drop is
// ignored. A bullet the repo does not define is named and never allowed. A command a deny or ask rule matches is left out, the file's own rules and the guards
// row's, because Claude Code checks deny and ask before allow.
//
// `--log` is its own choice and off without the flag: it stamps `.claude/hooks/log-refusal.sh`, wires
// it as a PermissionDenied hook on Bash and PowerShell, and gitignores `.cortex/refusals.log`, which
// it appends to. It logs only auto mode's refusals — the event does not fire for a deny rule, a
// PreToolUse hook or a permission dialog answered no — and every output that offers it says so.
//
// The order is what keeps a refusal from writing anything: the settings merge and the CLAUDE.md
// insertion are both computed first, so a file either one will not write into stops the run before
// anything else; with --log the script is stamped next (`stampFile` refuses a file Cortex did not
// write before touching it); CLAUDE.md is written, then settings.json last, each through a temp file
// renamed into place.
//
// One of the scripts in index/ that write outside `.cortex/`, beside `cortex-guards.mjs`. It writes
// `CLAUDE.md` and `.claude/settings.json`, and with --log `.claude/hooks/log-refusal.sh`, its entry in
// `.cortex/stamps.json`, and one `.gitignore` line.
//
// Exit codes: 1 for a bad argument, 2 for a settings file it will not write into, 3 for a log script
// it will not write over, 4 for a CLAUDE.md it will not write into (no verification block, two, or
// two Safe to run sections).

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openTarget } from "./lib/open.mjs";
import { safeToRunCommands } from "./lib/loop.mjs";
import {
  CLAUDE_MD, LOG_REL, LOG_SCRIPT_REL, LOG_TEMPLATE, SETTINGS_REL, SafeToRunRefused,
  insertSection, mergeSafeToRun, renderSection, ruleFor, safeToRunStatus,
} from "./lib/safe-to-run.mjs";
import { STAMPS_REL, TEMPLATES_DIR, runningCortex, stampFile } from "./lib/stamps.mjs";
import { ensureGitignored } from "../core/gitignore.js";

const USAGE = 'usage: node index/cortex-safe-to-run.mjs <repo> [--json] [--write [--drop "<command>,..."] [--log [--force]]] [--index PATH]';

const refuse = (text, code) => {
  process.stderr.write(text.endsWith("\n") ? text : text + "\n");
  process.exit(code);
};

const ALLOW_DOES =
  "Claude Code checks deny rules, then ask rules, then allow rules, so a deny rule still wins over every entry here. Each entry " +
  "names one command exactly as written; the same command with other arguments still asks. A listed command runs whatever " +
  "its script or target says.";
const LOG_DOES =
  "The refusal log (--log) appends each Bash or PowerShell call auto mode refuses to " + LOG_REL + ", gitignored, one line per " +
  "refusal. It logs nothing for a deny rule, a PreToolUse hook or a permission dialog answered no: Claude Code does not run " +
  "the PermissionDenied hook for those.";

const { root, args, index } = openTarget(process.argv.slice(2), {
  usage: USAGE,
  flags: { "--json": "boolean", "--write": "boolean", "--log": "boolean", "--force": "boolean", "--drop": "value", "--index": "value" },
  root: "positional",
  index: "optional",
});

if ((args.log || args.force || args.drop != null) && !args.write) refuse(`--drop, --log and --force go with --write\n${USAGE}`, 1);
if (args.force && !args.log) refuse(`--force replaces the log script, which only --log writes\n${USAGE}`, 1);

const settingsAbs = join(root, ...SETTINGS_REL.split("/"));
const claudeAbs = join(root, CLAUDE_MD);

/** A file's text, or null with no file. A path that is there but is not a file is refused. */
function readFile(abs, rel, code) {
  let st;
  try {
    st = statSync(abs);
  } catch {
    return null;
  }
  if (!st.isFile()) refuse(`${rel} is not a file, so Cortex will not write into it\nNothing was written.`, code);
  return readFileSync(abs, "utf8");
}

function writeAtomic(abs, text) {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.cortex-tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, abs);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const detected = safeToRunCommands(root);
const status = safeToRunStatus(root, detected, { index });
const line = (c) => `  ${c.command}${c.kind || c.source ? `  (${[c.kind, c.source].filter(Boolean).join(", ")})` : ""}`;
const overruled = () => {
  const out = [];
  for (const c of status.denied) out.push(`Left out, a deny rule matches it: ${c.command}`);
  for (const c of status.asked) out.push(`Left out, an ask rule matches it: ${c.command}`);
  for (const c of status.refused) out.push(`Left out, not one exact command: ${c.command} — ${c.why}`);
  for (const c of status.foreign) out.push(`Listed in ${CLAUDE_MD}, but not a command this repo defines, so no allow entry is written for it: ${c}`);
  return out;
};

if (!args.write) {
  if (args.json) {
    console.log(JSON.stringify({ settings: SETTINGS_REL, claudeMd: CLAUDE_MD, script: LOG_SCRIPT_REL, log: LOG_REL, ...status }, null, 2));
    process.exit(0);
  }
  if (status.settings === "unreadable") refuse(status.problem, 2);
  if (!status.commands.length && !status.denied.length && !status.asked.length && !status.foreign.length) {
    console.log("This repo defines no command Cortex can name (no package.json script, Makefile target, tox, nox, pytest, ruff, Cargo, Go, Maven or Gradle build), so there is nothing to allow.");
    console.log("\nNothing was changed.");
    process.exit(0);
  }
  console.log(status.from === "section"
    ? `${CLAUDE_MD} § Safe to run lists these; --write allows each one that is not allowed yet:`
    : "This repo defines these commands. Strike any you do not want (--drop \"<command>,...\"), then --write lists them in CLAUDE.md and allows each:");
  for (const c of status.commands) console.log(line(c));
  for (const o of overruled()) console.log(o);
  if (status.missing.length) console.log(`--write would add to permissions.allow: ${status.missing.join(", ")}.`);
  else console.log(`${SETTINGS_REL} already allows every one.`);
  if (status.from === "detected" && !status.verification) {
    console.log(`${CLAUDE_MD} has no "## Verifying your work" section, which the list is written under: --write refuses until it has one.`);
  }
  console.log(ALLOW_DOES);
  if (status.logBroken) console.log(`${SETTINGS_REL} runs ${LOG_SCRIPT_REL} on a refusal, and it is not there: --write --log stamps it.`);
  else if (status.logWired) console.log(`${SETTINGS_REL} already runs ${LOG_SCRIPT_REL} on each refusal.`);
  else console.log(LOG_DOES);
  console.log("\nNothing was changed.");
  process.exit(0);
}

// 1. Everything computed before anything is written: a file either half will not write into stops here.
if (status.settings === "unreadable") refuse(`${status.problem}\nNothing was written.`, 2);
if (status.section === "duplicate") refuse(`${CLAUDE_MD} has two "Safe to run" sections, so Cortex will not guess which is the list\nNothing was written.`, 4);

let list = status.commands;
const dropped = [];
if (args.drop != null) {
  const drop = String(args.drop).split(",").map((s) => s.trim()).filter(Boolean);
  if (status.from === "section") {
    console.log(`${CLAUDE_MD} already holds the list, so --drop is ignored: strike a command there instead.`);
  } else {
    const unknown = drop.filter((d) => !list.some((c) => c.command === d));
    if (unknown.length) refuse(`--drop names a command that is not on the list: ${unknown.join(", ")}\nNothing was written.`, 1);
    dropped.push(...drop);
    list = list.filter((c) => !drop.includes(c.command));
  }
}

const claudeBefore = readFile(claudeAbs, CLAUDE_MD, 4);
let claudeAfter = null;
if (status.from === "detected") {
  if (!list.length) {
    console.log("No command is left to list, so nothing was written.");
    process.exit(0);
  }
  try {
    claudeAfter = insertSection(claudeBefore ?? "", renderSection(list));
  } catch (e) {
    if (!(e instanceof SafeToRunRefused)) throw e;
    refuse(`${e.message}\nNothing was written.`, e.code);
  }
}

const settingsBefore = readFile(settingsAbs, SETTINGS_REL, 2);
let merged;
try {
  merged = mergeSafeToRun(settingsBefore, { allow: list.map((c) => ruleFor(c.command)), log: args.log === true });
} catch (e) {
  if (e.code !== "settings_unreadable") throw e;
  refuse(`${e.message}\nNothing was written.`, 2);
}

// 2. With --log, the script, before the entry that runs it, and the log's .gitignore line.
let stamped = null;
let ignored = [];
if (args.log) {
  const version = runningCortex();
  if (!version) refuse(`this plugin's VERSION could not be read, so the stamp cannot be recorded\nNothing was written.`, 1);
  try {
    stamped = stampFile({ repoRoot: root, templatesDir: TEMPLATES_DIR, path: LOG_SCRIPT_REL, template: LOG_TEMPLATE, values: {}, version, force: args.force === true });
  } catch (e) {
    if (e.name !== "StampRefused") throw e;
    refuse(`${e.message}\nNothing was written.`, 3);
  }
  ignored = ensureGitignored(root, [LOG_REL], "# Cortex — the refusal log, this machine's record only.");
}

// 3. CLAUDE.md, then settings.json last.
if (claudeAfter !== null) {
  try {
    writeAtomic(claudeAbs, claudeAfter);
  } catch (e) {
    refuse(`could not write ${CLAUDE_MD}: ${e.message}${stamped ? `\n${LOG_SCRIPT_REL} was stamped; nothing runs it yet.` : "\nNothing was written."}`, 4);
  }
}
const settingsChanged = merged.added.length > 0 || merged.log === "added";
if (settingsChanged) {
  try {
    writeAtomic(settingsAbs, merged.text);
  } catch (e) {
    const after = claudeAfter !== null ? `\n${CLAUDE_MD} § Safe to run was written; its commands are not allowed until ${SETTINGS_REL} is.` : "";
    refuse(`could not write ${SETTINGS_REL}: ${e.message}${after}`, 2);
  }
}

if (claudeAfter !== null) console.log(`Listed ${list.length} command(s) under ${CLAUDE_MD} § Verifying your work › Safe to run; every other line is as it was.`);
else console.log(`${CLAUDE_MD} § Safe to run already holds the list; left as it was.`);
if (dropped.length) console.log(`Struck, as asked: ${dropped.join(", ")}.`);
for (const o of overruled()) console.log(o);
if (merged.added.length) console.log(`Added to permissions.allow in ${SETTINGS_REL}: ${merged.added.join(", ")}; every other key is as it was.`);
if (merged.kept.length) console.log(`Already there, left as they were: ${merged.kept.join(", ")}.`);
if (stamped) {
  const said = { created: "Stamped", replaced: "Stamped again", unchanged: "Already current:" }[stamped.action];
  console.log(`${said} ${LOG_SCRIPT_REL}, recorded in ${STAMPS_REL}.`);
  if (ignored.length) console.log(`Added ${ignored.join(", ")} to .gitignore.`);
}
if (merged.log === "added") console.log(`Added a PermissionDenied hook on Bash and PowerShell running ${LOG_SCRIPT_REL}. ${LOG_DOES.replace(/^The refusal log \(--log\) appends/, "It appends")}`);
else if (merged.log === "kept") console.log(`${SETTINGS_REL} already runs ${LOG_SCRIPT_REL}; left as it was.`);
else console.log(`No refusal log written. ${LOG_DOES}`);
console.log(`${ALLOW_DOES} Commit ${CLAUDE_MD}, ${SETTINGS_REL}${stamped ? `, ${LOG_SCRIPT_REL}, ${STAMPS_REL} and .gitignore` : ""}.`);
