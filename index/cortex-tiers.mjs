#!/usr/bin/env node
// cortex-tiers.mjs — the highest risk tier a change touches, with the row of AGENTS.md that says so (#732).
//
//   node index/cortex-tiers.mjs . src/auth/login.ts
//   node index/cortex-tiers.mjs . --staged
//   node index/cortex-tiers.mjs . --since origin/main --json
//   node index/cortex-tiers.mjs . --propose      # rows for a repo with no table, each with its evidence
//
// Read-only: it writes nothing. `--propose` prints the section for /setup-repo to show; appending it is
// `cortex-section.mjs --append`, after the user's yes. What a tier means and how a glob is read is in
// lib/risk-tiers.mjs.
//
// The tier decides what is shown, never the exit code: 0 for any answer, 1 for a bad argument, 2 for a
// change set git could not give or that is empty, or `--propose` with no index.

import { changedFiles, failureLines, gitReader, unreadChangeLines, unreadChanges } from "./lib/changed.mjs";
import { codeCoverage } from "./lib/findings.mjs";
import { openTarget } from "./lib/open.mjs";
import { textSource } from "./lib/repo-text.mjs";
import { hasTiers, proposeTiers, riskLines, riskOf, tiersBlock } from "./lib/risk-tiers.mjs";

const usage = "usage: node index/cortex-tiers.mjs <root> [files... | --staged | --since REF | --propose] [--index FILE] [--json]";
const { root, args, paths, index } = openTarget(process.argv.slice(2), {
  usage,
  flags: { "--staged": "boolean", "--since": "value", "--propose": "boolean", "--index": "value", "--json": "boolean" },
  root: "first",
  index: "optional",
  freshness: (a) => a.propose && !a.json,
});

const stop = (text, code) => {
  console.error(text);
  process.exit(code);
};

if (args.propose) {
  if (args.staged || args.since || paths.length) stop(`--propose reads the whole repo and takes no change set.\n${usage}`, 1);
  if (hasTiers(root)) stop("AGENTS.md already has a Risk tiers section, so nothing is proposed. Edit it by hand.", 1);
  if (!index) stop("no index to draft rows from. Run cortex-index.mjs first.", 2);
  const text = textSource(root, { index });
  const rows = proposeTiers(index, { text, untested: new Set(codeCoverage(index, text).untested) });
  if (args.json) console.log(JSON.stringify({ rows, block: rows.length ? tiersBlock(rows) : null }, null, 2));
  else if (!rows.length) console.log("Nothing in the index suggests a row.");
  else {
    console.log("Proposed rows and what each rests on. Nothing was written.\n");
    for (const r of rows) console.log(`  ${r.tier}  ${r.glob}\n       ${r.evidence}`);
    console.log(`\n${tiersBlock(rows)}`);
  }
  process.exit(0);
}

// A moved file counts at both of its paths: moving code out of a tier 3 directory is a tier 3 change.
const run = gitReader(root);
const git = (a) => run(a[0] === "diff" ? ["diff", "--no-renames", ...a.slice(1)] : a);
const { files, failures } = changedFiles(root, { paths, staged: args.staged, since: args.since, git });
const left = args.staged ? unreadChanges(root, { git: run }) : null;
for (const line of failureLines([...failures, ...(left?.failures ?? [])])) console.error(line);
if (failures.length) stop("The change set could not be read, so it has no tier.", 2);
if (!files.length) stop("No change to rate. Pass file paths, --staged, or --since <ref>.", 2);

const risk = riskOf(root, files);
if (args.json) {
  const notRead = left ? { notRead: { edited: left.edited, untracked: left.untracked } } : {};
  console.log(JSON.stringify({ present: risk !== null, ...(risk ?? { tier: null }), ...notRead }, null, 2));
} else {
  const lines = risk ? riskLines(risk) : ["AGENTS.md has no Risk tiers section, so no path here has a tier. /setup-repo proposes one."];
  console.log(lines.join("\n"));
  for (const line of left ? unreadChangeLines(left) : []) console.log(line);
}
