#!/usr/bin/env node
// cortex-shared-plugin.mjs — put Cortex in a team repo's committed .claude/settings.json.
//
//   node index/cortex-shared-plugin.mjs <repo> [--json]   # what a merge would add; writes nothing
//   node index/cortex-shared-plugin.mjs <repo> --write    # merge the two entries in
//   node index/cortex-shared-plugin.mjs <repo> --write --auto-update
//                                                          # ...with "autoUpdate": true on a new cortex entry
//   node index/cortex-shared-plugin.mjs <repo> --write --ref <branch|tag|sha>
//                                                          # ...pinned, on a new cortex entry
//
// `/setup-repo` offers this on a team's repo (the `team-plugin` row in lib/loop.mjs: the `work` profile or
// a team-brain connector) and runs `--write` only when the user picked it. The entries are the
// documented ones — `extraKnownMarketplaces.cortex` (GitHub marinvch/Cortex, or the source set below) and
// `enabledPlugins["cortex@cortex"]` — and lib/shared-plugin.mjs merges them: every other key stays
// byte-for-byte, an entry already there is left alone whatever it says, and a file that does not
// parse is refused, never rewritten.
//
// `--auto-update` is its own choice and off without the flag: it writes the documented optional
// `autoUpdate` Boolean (settings-reference, `extraKnownMarketplaces`) as `true` on a cortex entry this
// run adds, so every teammate's Claude Code pulls new Cortex releases in the background. A cortex
// entry already in the file keeps its `autoUpdate` — true, false or unset — and the output says so.
//
// `--ref` pins a new cortex entry to a branch, a tag or a full commit SHA (`ref` in the documented
// source shapes), so teammates get the version someone reviewed. A commit never moves, so it is
// refused together with `--auto-update`. An entry already there keeps its ref, and the output says so.
//
// Where the cortex entry points is resolved, not fixed (#622): `--source`, then `CORTEX_SOURCE`, then
// the `source` in `.cortex/connector.json` (a team-brain's `team.json` puts it there), then
// marinvch/Cortex — `core/source.js` holds the order and the shapes. Only a source that is not the
// default is reported: a line in the text output, a `source` object in `--json` (with the URL CI
// clones it from, `cloneUrl`). With nothing set, the output and the file written are what they were.
// A source that is set and unusable — a relative path, a URL carrying a token — is refused, exit 1.
//
// This is one of the scripts in index/ that write outside `.cortex/` (the others include `cortex-guards.mjs`, `cortex-safe-to-run.mjs`,
// `cortex-stamps.mjs update` and `cortex-section.mjs --replace`), and it writes one file: `.claude/settings.json`, through a temp file
// renamed into place, so an interrupted run leaves the old file whole, and records the two entries in
// `.cortex/edits.json`, which is how removal takes them out again (#717). Committing it does not install
// anything for anyone — each teammate still installs once — and the output says so.
//
// Exit codes: 1 for a bad argument, 2 for a settings file it will not write into.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeTracked } from "../core/edit-record.js";
import { openTarget } from "./lib/open.mjs";
import { SETTINGS_REL, isCommitRef, mergeSharedPlugin, pinSource, sharedPluginSource, sharedPluginStatus, teamServed } from "./lib/shared-plugin.mjs";

const USAGE = "usage: node index/cortex-shared-plugin.mjs <repo> [--json] [--write [--auto-update] [--ref <branch|tag|sha>]] [--source <owner/repo|git-url|abs-path>]";

const refuse = (text, code) => {
  process.stderr.write(text.endsWith("\n") ? text : text + "\n");
  process.exit(code);
};

// What committing the entries does and does not do, from the plugin docs (plugins/install, "Choose
// an install scope"; settings-reference, `extraKnownMarketplaces`). Said wherever the merge is.
const WHAT_IT_DOES =
  "Commit it. Once a teammate trusts this folder, Claude Code registers the cortex marketplace for them; " +
  "it does not install the plugin, so each teammate still runs, once: claude plugin install cortex@cortex --scope project";

// What `"autoUpdate": true` means for the team (settings-reference, `extraKnownMarketplaces`).
const AUTO_UPDATE_MEANS = "every teammate's Claude Code pulls new Cortex releases in the background after startup";

/** One line on the cortex entry's autoUpdate as the file holds it, or null with no entry. */
function autoUpdateLine(outcome) {
  if (!outcome.startsWith("kept ")) return null;
  const v = outcome.slice(5);
  return `The cortex entry's autoUpdate is ${v === "unset" ? "not set (off for a third-party marketplace)" : v}; ` +
    "Cortex never changes it on an entry that is already there, --auto-update included.";
}

const { root, args } = openTarget(process.argv.slice(2), {
  usage: USAGE,
  flags: { "--json": "boolean", "--write": "boolean", "--auto-update": "boolean", "--source": "value", "--ref": "value" },
  root: "positional",
  index: "none",
});

const abs = join(root, ...SETTINGS_REL.split("/"));

let source;
let entrySource;
try {
  source = sharedPluginSource(root, { argument: args.source, env: process.env });
  entrySource = pinSource(source.source, args.ref);
} catch (e) {
  if (e.code !== "source_refused") throw e;
  refuse(`${e.message}\n${USAGE}\nNothing was written.`, 1);
}

if (args.autoUpdate && isCommitRef(args.ref)) {
  refuse(`--ref ${args.ref} is a commit, which never moves, so --auto-update would do nothing. Choose one.\n${USAGE}\nNothing was written.`, 1);
}

/** What a pin on a new entry means for the team. */
const pinLine = (ref) =>
  isCommitRef(ref)
    ? `Pinned to commit ${ref}: teammates stay on it until this entry changes. Claude Code before 2.1.324 cannot load a marketplace pinned to a commit.`
    : `Pinned to ${ref}: teammates get what that branch or tag points at. Only a full commit SHA cannot be moved.`;

/** One line naming a source that is not the default, or null for the default. */
const FROM = { argument: "--source", CORTEX_SOURCE: "CORTEX_SOURCE", connector: ".cortex/connector.json" };
const sourceLine = () =>
  source.isDefault ? null : `Cortex source: ${source.text} (from ${FROM[source.from]}), not the default marinvch/Cortex.`;
const sourceJson = () =>
  source.isDefault ? {} : { source: { text: source.text, from: source.from, entry: source.source, cloneUrl: source.cloneUrl } };

/** The settings text, or null with no file. A path that is there but cannot be read is refused. */
function readSettings() {
  let st;
  try {
    st = statSync(abs);
  } catch {
    return null;
  }
  if (!st.isFile()) refuse(`${SETTINGS_REL} is not a file, so Cortex will not write into it`, 2);
  return readFileSync(abs, "utf8");
}

if (!args.write) {
  const status = sharedPluginStatus(root);
  const team = teamServed(root);
  if (args.json) {
    console.log(JSON.stringify({ settings: SETTINGS_REL, ...status, team, ...sourceJson() }, null, 2));
    process.exit(0);
  }
  if (status.settings === "unreadable") refuse(status.problem, 2);
  console.log(team.team ? `A team's repo: ${team.why}.` : "Not a team's repo (no work profile, no team-brain connector); /setup-repo does not offer this here.");
  if (sourceLine()) console.log(sourceLine());
  if (status.ref) console.log(`The cortex entry is pinned to ${status.ref}; Cortex never changes a ref already there.`);
  if (status.served) {
    console.log(`${SETTINGS_REL} already registers the cortex marketplace and names cortex@cortex.`);
  } else {
    console.log(`--write would add ${status.missing.join(" and ")} to ${SETTINGS_REL}, and change nothing else.`);
    console.log(WHAT_IT_DOES);
  }
  const hasEntry = status.settings === "ok" && !status.missing.some((m) => m.endsWith(".cortex"));
  if (hasEntry) {
    console.log(autoUpdateLine(`kept ${status.autoUpdate === null ? "unset" : status.autoUpdate}`));
  } else {
    console.log(`Auto-update is a separate choice, off unless you add --auto-update: it sets "autoUpdate": true, so ${AUTO_UPDATE_MEANS}.`);
  }
  console.log("\nNothing was changed.");
  process.exit(0);
}

const before = readSettings();
let merged;
try {
  merged = mergeSharedPlugin(before, { autoUpdate: args.autoUpdate === true, source: entrySource });
} catch (e) {
  if (e.code !== "settings_unreadable") throw e;
  refuse(`${e.message}\nNothing was written.`, 2);
}

// Only a cortex entry this run adds points at the resolved source; one already there keeps its own.
const addsEntry = merged.added.some((m) => m.endsWith(".cortex"));
if (sourceLine()) {
  console.log(addsEntry ? `${sourceLine()} The new cortex entry points there.` : `${sourceLine()} The cortex entry already in ${SETTINGS_REL} is left pointing where it does.`);
}

if (args.ref !== null) {
  console.log(addsEntry ? pinLine(args.ref) : `--ref was not applied: a cortex entry is already there, and Cortex never changes its ref. Edit ${SETTINGS_REL} to move the pin.`);
}

if (!merged.added.length) {
  console.log(`Nothing to add: ${SETTINGS_REL} already has ${merged.kept.join(" and ")}, left as they are.`);
  console.log(autoUpdateLine(merged.autoUpdate));
  process.exit(0);
}

// Recorded in .cortex/edits.json in the same act, so removal can take exactly these entries out (#717).
try {
  writeTracked(root, SETTINGS_REL, merged.text, { before, by: "team-plugin" });
} catch (e) {
  refuse(`could not write ${SETTINGS_REL}: ${e.message}\nNothing was written.`, 2);
}

console.log(`Added ${merged.added.join(" and ")} to ${SETTINGS_REL}; every other key is as it was.`);
if (merged.kept.length) console.log(`Left as they were: ${merged.kept.join(", ")}.`);
if (merged.autoUpdate === "set") console.log(`Set "autoUpdate": true on the cortex entry: ${AUTO_UPDATE_MEANS}.`);
else if (merged.autoUpdate === "not asked") console.log('No "autoUpdate" written: teammates update Cortex themselves (off by default for a third-party marketplace).');
else console.log(autoUpdateLine(merged.autoUpdate));
console.log(WHAT_IT_DOES);
