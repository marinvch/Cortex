#!/usr/bin/env node
// cortex-stale.mjs — specs and plans written from an intent that has changed since (#738).
//
//   node index/cortex-stale.mjs .
//   node index/cortex-stale.mjs . --json
//
// Each spec and plan says what it was built on: `Built on: intent/<name>.md @ <commit>`. Git answers
// whether that file changed after that commit (lib/plans.mjs). Read-only, no network. Exit 0 whatever it
// finds: a stale plan is a question for a person.

import { openTarget } from "./lib/open.mjs";
import { staleLine, staleReport } from "./lib/plans.mjs";

const { root, args } = openTarget(process.argv.slice(2), {
  usage: "usage: node index/cortex-stale.mjs [root] [--json]",
  flags: { "--json": "boolean" },
  root: "positional",
  index: "none",
});

const files = staleReport(root);
const of = (state) => files.filter((f) => f.state === state);
if (args.json) console.log(JSON.stringify({ files, stale: of("stale") }, null, 2));
else if (!files.length) console.log("No specs or plans in docs/specs/ or docs/plans/, so nothing can be out of date.");
else {
  const stale = of("stale");
  const unknown = of("unknown");
  const SHOWN = 12;
  console.log(`${stale.length} stale, ${of("current").length} current, ${unknown.length} unknown.`);
  if (stale.length) console.log(`\nBuilt on an older intent. Read the change before following one:\n${stale.map((s) => `  ${staleLine(s)}`).join("\n")}`);
  if (unknown.length) {
    console.log(`\nUnknown:\n${unknown.slice(0, SHOWN).map((s) => `  ${s.path}${s.line ? `:${s.line}` : ""}  ${s.why}`).join("\n")}`);
    if (unknown.length > SHOWN) console.log(`  ... and ${unknown.length - SHOWN} more (--json lists every one)`);
  }
}
