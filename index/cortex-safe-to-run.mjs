#!/usr/bin/env node
// cortex-safe-to-run.mjs — the commands Claude may run without asking, and a refusal log on request (#715).
//
//   node index/cortex-safe-to-run.mjs <repo> [--json]           # the list, what each runs, what --write would change; writes nothing
//   node index/cortex-safe-to-run.mjs <repo> --write            # write the CLAUDE.md list and the allow entries
//   node index/cortex-safe-to-run.mjs <repo> --write --drop "make check,npm run format"
//                                                                # ...striking the commands the user does not want
//   node index/cortex-safe-to-run.mjs <repo> --write --keep "npm run build"
//                                                                # ...keeping a command whose body was flagged
//   node index/cortex-safe-to-run.mjs <repo> --write --log      # ...and stamp log-refusal.sh and wire it
//   node index/cortex-safe-to-run.mjs <repo> --write --log --force
//                                                                # ...replacing a log script Cortex did not record
//
// `/setup-repo` offers this as the `safe-to-run` row (lib/loop.mjs): it shows the list this prints
// without --write, the user strikes what they do not want, and only then runs --write. The list is
// `safeToRunCommands` — commands the repo itself defines, nothing else — and lib/safe-to-run.mjs turns
// it into the two things written from it: a `### Safe to run` subsection at the end of the CLAUDE.md
// verification block, and in `permissions.allow` one exact `Bash(<command>)` entry per command with a
// `PowerShell(<command>)` one beside it.
//
// An allow rule approves a name, and the name runs a body: every output shows the script or recipe
// under each command, and a body `bodyHazards` flags (a deny rule matches part of it, a pipe into a
// shell, curl or wget, `rm -rf`, `push`, `--force`, `sudo`) is left out unless --keep names it. A kept
// command's bullet says `(kept ...)`, which is how a later run knows.
//
// Once the subsection exists it is the list: a later run reads the commands back from it. --drop
// then turns the command's bullet into a struck line, and --keep marks its bullet `(kept)`, each a
// one-line edit with every other byte in place. A struck line keeps the command refused even if a
// bullet for it is added back, until the struck line is deleted. A bullet the repo does not define is
// named and never allowed. A command a deny or ask rule matches is left out, the file's own rules and
// the guards row's, because Claude Code checks deny and ask before allow. A command the repo defines
// that is no longer on the list loses its exact allow entry on --write; no other entry is touched.
//
// `--log` is its own choice and off without the flag: it stamps `.claude/hooks/log-refusal.sh`, wires
// it as a PermissionDenied hook on Bash and PowerShell, and gitignores `.cortex/refusals.log`, which
// it appends to. It logs only auto mode's refusals — the event does not fire for a deny rule, a
// PreToolUse hook or a permission dialog answered no — and every output that offers it says so. It is
// wired even when no command is left to list.
//
// The order is what keeps a refusal from writing anything: the settings merge and the CLAUDE.md
// edit are both computed first, so a file either one will not write into stops the run before
// anything else; with --log the script is stamped next (`stampFile` refuses a file Cortex did not
// write before touching it); CLAUDE.md is written, then settings.json last, each through
// `writeTracked` (`core/edit-record.js`), which renames a temp file into place and records the edit
// in `.cortex/edits.json` in the same act, so `cortex remove` can take it out and `cortex check` can
// compare it. A removal (a stale allow entry, a struck bullet) is recorded as well as an insertion:
// each is a write of its own, so a hunk holds that one change and nothing of the team's around it.
//
// One of the scripts in index/ that write outside `.cortex/`, beside `cortex-guards.mjs`. It writes
// `CLAUDE.md` and `.claude/settings.json`, and with --log `.claude/hooks/log-refusal.sh`, its entry in
// `.cortex/stamps.json`, and one `.gitignore` line. The shared files' edits land in `.cortex/edits.json`.
//
// Exit codes: 1 for a bad argument (a --drop or --keep naming a command not on the list or not
// flagged), 2 for a settings file it will not write into, 3 for a log script it will not write over,
// 4 for a CLAUDE.md it will not write into (no verification block, two, or two Safe to run sections).

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readEdits, writeTracked } from "../core/edit-record.js";
import { openTarget } from "./lib/open.mjs";
import { safeToRunCommands } from "./lib/loop.mjs";
import {
  CLAUDE_MD, LOG_REL, LOG_SCRIPT_REL, LOG_TEMPLATE, SETTINGS_REL, SafeToRunRefused,
  insertSection, markSection, mergeSafeToRun, renderSection, ruleFor, safeToRunStatus, withPowerShell,
} from "./lib/safe-to-run.mjs";
import { STAMPS_REL, TEMPLATES_DIR, runningCortex, stampFile } from "./lib/stamps.mjs";
import { ensureGitignored } from "../core/gitignore.js";

const USAGE =
  'usage: node index/cortex-safe-to-run.mjs <repo> [--json] [--write [--drop "<command>,..."] [--keep "<command>,..."] [--log [--force]]] [--index PATH]';

const refuse = (text, code) => {
  process.stderr.write(text.endsWith("\n") ? text : text + "\n");
  process.exit(code);
};

const ALLOW_DOES =
  "Claude Code checks deny rules, then ask rules, then allow rules, so a deny rule still wins over every entry here. Each entry " +
  "names one command exactly as written, for Bash and again for PowerShell; the same command with other arguments still asks. A listed command runs whatever " +
  "its script or target says, shown under it here: approve the body, not the name.";
const LOG_DOES =
  "The refusal log (--log) appends each Bash or PowerShell call auto mode refuses to " + LOG_REL + ", gitignored, one line per " +
  "refusal. It logs nothing for a deny rule, a PreToolUse hook or a permission dialog answered no: Claude Code does not run " +
  "the PermissionDenied hook for those.";

const { root, args, index } = openTarget(process.argv.slice(2), {
  usage: USAGE,
  flags: {
    "--json": "boolean", "--write": "boolean", "--log": "boolean", "--force": "boolean",
    "--drop": "value", "--keep": "value", "--index": "value",
  },
  root: "positional",
  index: "optional",
});

if ((args.log || args.force || args.drop != null || args.keep != null) && !args.write) refuse(`--drop, --keep, --log and --force go with --write\n${USAGE}`, 1);
if (args.force && !args.log) refuse(`--force replaces the log script, which only --log writes\n${USAGE}`, 1);
const listArg = (v) => (v == null ? [] : String(v).split(",").map((s) => s.trim()).filter(Boolean));
const drop = listArg(args.drop);
const keep = listArg(args.keep);
const both = drop.filter((c) => keep.includes(c));
if (both.length) refuse(`--drop and --keep both name ${both.join(", ")}\n${USAGE}`, 1);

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

const detected = safeToRunCommands(root);
const status = safeToRunStatus(root, detected, { index });
const line = (c) => `  ${c.command}${c.kind || c.source ? `  (${[c.kind, c.source].filter(Boolean).join(", ")})` : ""}`;
/** The command, then what it runs: the body, what else it sets off, and why it was flagged. */
const shown = (c) => {
  const out = [line(c)];
  if (c.body == null) out.push("      runs: the toolchain's own command, no script of this repo's");
  else out.push(`      runs: ${c.body || "(an empty recipe)"}`);
  for (const v of c.via ?? []) out.push(`      and ${v.name}: ${v.body || "(an empty recipe)"}`);
  if (c.hazards?.length) out.push(`      ${c.kept ? "kept, although flagged" : "flagged"}: ${c.hazards.join("; ")}`);
  return out;
};
const overruled = () => {
  const out = [];
  for (const c of status.denied) out.push(`Left out, a deny rule matches it: ${c.command}`);
  for (const c of status.asked) out.push(`Left out, an ask rule matches it: ${c.command}`);
  for (const c of status.bashOnly) out.push(`Allowed in Bash only, a deny or ask rule matches it in PowerShell: ${c}`);
  for (const c of status.refused) out.push(`Left out, not one exact command: ${c.command} — ${c.why}`);
  for (const c of status.foreign) out.push(`Listed in ${CLAUDE_MD}, but not a command this repo defines, so no allow entry is written for it: ${c}`);
  for (const c of status.struck) {
    out.push(status.relisted.includes(c)
      ? `Struck in ${CLAUDE_MD}, so not allowed although a bullet lists it again — delete the struck line to allow it: ${c}`
      : `Struck in ${CLAUDE_MD}, so not allowed: ${c}`);
  }
  return out;
};
const flaggedOut = (list, keepHow) => {
  if (!list.length) return [];
  const out = [`Flagged, so left out unless you keep it (${keepHow}) — read what each one runs:`];
  for (const c of list) out.push(...shown(c));
  return out;
};

if (!args.write) {
  if (args.json) {
    console.log(JSON.stringify({ settings: SETTINGS_REL, claudeMd: CLAUDE_MD, script: LOG_SCRIPT_REL, log: LOG_REL, ...status }, null, 2));
    process.exit(0);
  }
  if (status.settings === "unreadable") refuse(status.problem, 2);
  if (!status.commands.length && !status.flagged.length && !status.denied.length && !status.asked.length && !status.foreign.length && !status.struck.length && !status.stale.length) {
    console.log("This repo defines no command Cortex can name (no package.json script, Makefile target, tox, nox, pytest, ruff, Cargo, Go, Maven or Gradle build), so there is nothing to allow.");
    console.log("\nNothing was changed.");
    process.exit(0);
  }
  console.log(status.from === "section"
    ? `${CLAUDE_MD} § Safe to run lists these; --write allows each one that is not allowed yet:`
    : "This repo defines these commands. Read what each one runs, strike any you do not want (--drop \"<command>,...\"), then --write lists them in CLAUDE.md and allows each:");
  for (const c of status.commands) console.log(shown(c).join("\n"));
  for (const o of flaggedOut(status.flagged, '--write --keep "<command>,..."')) console.log(o);
  for (const o of overruled()) console.log(o);
  if (status.missing.length) console.log(`--write would add to permissions.allow: ${status.missing.join(", ")}.`);
  else console.log(`${SETTINGS_REL} already allows every one.`);
  if (status.stale.length) console.log(`--write would remove from permissions.allow, no longer on the list: ${status.stale.join(", ")}.`);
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
// Both files are written through writeTracked, which reads the edit record first; a damaged one is
// refused here, before the log script is stamped, so a refusal still writes nothing.
try {
  readEdits(root);
} catch (e) {
  if (e.code !== "edits_invalid") throw e;
  refuse(`${e.message}\nNothing was written. Fix the file, or delete it if Cortex has written into no shared file here.`, 2);
}

const onList = (c) => status.commands.some((x) => x.command === c) || status.flagged.some((x) => x.command === c);
const unknownDrop = drop.filter((c) => !onList(c) && !(status.from === "section" && status.foreign.includes(c)));
if (unknownDrop.length) refuse(`--drop names a command that is not on the list: ${unknownDrop.join(", ")}\nNothing was written.`, 1);
const unknownKeep = keep.filter((c) => !status.flagged.some((x) => x.command === c) && !status.commands.some((x) => x.command === c && x.kept));
if (unknownKeep.length) {
  const hint = status.from === "section" ? ` — once ${CLAUDE_MD} holds the list, add a bullet for the command first, then keep it if it is flagged` : "";
  refuse(`--keep names a command that is not flagged: ${unknownKeep.join(", ")}${hint}\nNothing was written.`, 1);
}

// The list this run writes: what is allowed already, less what is struck now, plus what is kept now.
const list = [
  ...status.commands.filter((c) => !drop.includes(c.command)),
  ...status.flagged.filter((c) => keep.includes(c.command)).map((c) => ({ ...c, kept: true })),
].sort((a, b) => detected.findIndex((d) => d.command === a.command) - detected.findIndex((d) => d.command === b.command));
const leftFlagged = status.flagged.filter((c) => !keep.includes(c.command) && !drop.includes(c.command));

const claudeBefore = readFile(claudeAbs, CLAUDE_MD, 4);
let claudeAfter = null;
// Each text CLAUDE.md passes through, one recorded write apiece: a strike or a keep marks one bullet,
// so each edit record entry holds that one line's change and none of the bullets between.
let claudeSteps = [];
if (status.from === "detected") {
  // A run that struck or left out a flagged command writes the section even with no command in it,
  // so the record of what was decided exists and the row can be served.
  if (list.length || drop.length || leftFlagged.length) {
    try {
      claudeAfter = insertSection(claudeBefore ?? "", renderSection(list, { struck: [...drop].sort((a, b) => detected.findIndex((d) => d.command === a) - detected.findIndex((d) => d.command === b)) }));
      claudeSteps = [claudeAfter];
    } catch (e) {
      if (!(e instanceof SafeToRunRefused)) throw e;
      refuse(`${e.message}\nNothing was written.`, e.code);
    }
  } else if (!args.log) {
    console.log("No command is left to list, so nothing was written.");
    process.exit(0);
  }
} else if (drop.length || keep.length) {
  try {
    claudeAfter = markSection(claudeBefore ?? "", { strike: drop, keep });
    let t = claudeBefore ?? "";
    for (const c of drop) claudeSteps.push((t = markSection(t, { strike: [c] })));
    for (const c of keep) claudeSteps.push((t = markSection(t, { keep: [c] })));
    if (t !== claudeAfter) claudeSteps = [claudeAfter]; // one mark moved another: write it as one step
  } catch (e) {
    if (!(e instanceof SafeToRunRefused)) throw e;
    refuse(`${e.message}\nNothing was written.`, e.code);
  }
}

// Revoked only once a section holds the list: the allow entries of commands the repo defines that
// this run does not list.
const listed = list.flatMap((c) => (status.bashOnly.includes(c.command) ? [ruleFor(c.command)] : withPowerShell([ruleFor(c.command)])));
const hasSection = status.from === "section" || claudeAfter !== null;
const remove = hasSection ? status.allowed.filter((r) => !listed.includes(r)) : [];

const settingsBefore = readFile(settingsAbs, SETTINGS_REL, 2);
let merged;
// The settings writes, as recorded steps: each stale entry taken out on its own, then the additions.
// One write that removed an entry and appended another would be recorded as one hunk spanning
// everything between them, the team's own keys included.
const settingsSteps = [];
try {
  let t = settingsBefore;
  const removed = [];
  if (t !== null) {
    for (const r of remove) {
      const step = mergeSafeToRun(t, { remove: [r] });
      if (step.removed.length) { settingsSteps.push((t = step.text)); removed.push(...step.removed); }
    }
  }
  merged = mergeSafeToRun(t, { allow: listed, log: args.log === true });
  if (merged.added.length || merged.log === "added") settingsSteps.push(merged.text);
  merged = { ...merged, removed };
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
    let at = claudeBefore;
    for (const text of claudeSteps) { writeTracked(root, CLAUDE_MD, text, { before: at, by: "safe-to-run" }); at = text; }
  } catch (e) {
    refuse(`could not write ${CLAUDE_MD}: ${e.message}${stamped ? `\n${LOG_SCRIPT_REL} was stamped; nothing runs it yet.` : "\nNothing was written."}`, 4);
  }
}
const settingsChanged = merged.added.length > 0 || merged.removed.length > 0 || merged.log === "added";
if (settingsChanged) {
  try {
    let at = settingsBefore;
    for (const text of settingsSteps) { writeTracked(root, SETTINGS_REL, text, { before: at, by: "safe-to-run" }); at = text; }
  } catch (e) {
    const after = claudeAfter !== null ? `\n${CLAUDE_MD} § Safe to run was written; ${SETTINGS_REL} does not match it until it is.` : "";
    refuse(`could not write ${SETTINGS_REL}: ${e.message}${after}`, 2);
  }
}

if (status.from === "detected" && claudeAfter !== null) {
  console.log(`Listed ${list.length} command(s) under ${CLAUDE_MD} § Verifying your work › Safe to run; every other line is as it was.`);
} else if (status.from === "detected") {
  console.log(`No command is left to list, so ${CLAUDE_MD} was not changed.`);
} else if (claudeAfter !== null) {
  console.log(`Marked ${[...drop, ...keep].join(", ")} in ${CLAUDE_MD} § Safe to run; every other line is as it was.`);
} else {
  console.log(`${CLAUDE_MD} § Safe to run already holds the list; left as it was.`);
}
if (drop.length) console.log(`Struck, as asked, and recorded as struck lines: ${drop.join(", ")}.`);
const keptNow = list.filter((c) => keep.includes(c.command));
for (const c of keptNow) console.log(`Kept, as asked, although flagged: ${c.command} — ${c.hazards.join("; ")}.`);
for (const o of flaggedOut(leftFlagged, status.from === "section" ? "--write --keep, or add (kept) to its bullet" : "--write --keep")) console.log(o);
for (const o of overruled()) console.log(o);
if (merged.added.length) console.log(`Added to permissions.allow in ${SETTINGS_REL}: ${merged.added.join(", ")}; every other key is as it was.`);
if (merged.removed.length) console.log(`Removed from permissions.allow, no longer on the list: ${merged.removed.join(", ")}; nothing else was touched.`);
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
