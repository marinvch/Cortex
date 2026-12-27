#!/usr/bin/env node
// cortex-trace.mjs — which acceptance criteria a test names, and which none does (#737).
//
//   node index/cortex-trace.mjs .
//   node index/cortex-trace.mjs . --json
//   node index/cortex-trace.mjs . --strict     # exit 1 on a gap, for a team that wants it in CI
//
// A criterion is an ID, `AC-<slug>-<n>`, in `intent/`, `docs/specs/` or `docs/plans/` (lib/plans.mjs). A
// test cites it by holding the same ID anywhere in its text. Read-only, and advisory without --strict.

import { buildIndex } from "./lib/build.mjs";
import { openTarget } from "./lib/open.mjs";
import { traceCriteria } from "./lib/plans.mjs";

const { root, args, index } = openTarget(process.argv.slice(2), {
  usage: "usage: node index/cortex-trace.mjs [root] [--strict] [--index FILE] [--json]",
  flags: { "--strict": "boolean", "--index": "value", "--json": "boolean" },
  root: "positional",
  index: "build",
  buildIndex,
  freshness: (a) => !a.json,
});

const t = traceCriteria(root, index);
const gap = t.uncovered.length + t.undefined.length > 0;
if (args.json) console.log(JSON.stringify(t, null, 2));
else {
  for (const p of t.unread) console.error(`could not read ${p}, so no criterion ID was looked for in it`);
  if (!t.criteria.length) console.log(`No traceable criteria: no AC-<slug>-<n> ID in ${t.plans} plan, spec and intent file${t.plans === 1 ? "" : "s"}.`);
  else console.log(`${t.criteria.length - t.uncovered.length} of ${t.criteria.length} criteria are named by a test.`);
  if (t.uncovered.length) console.log(`\nNo test names:\n${t.uncovered.map((c) => `  ${c.id}  ${c.at}`).join("\n")}`);
  if (t.undefined.length) console.log(`\nA test names it and no plan defines it:\n${t.undefined.map((u) => `  ${u.id}  ${u.at.join(", ")}`).join("\n")}`);
  if (t.criteria.length) console.log("\nA test that names a criterion was tied to it by someone. Whether it proves it is for the review.");
}
process.exit(args.strict && gap ? 1 : 0);
