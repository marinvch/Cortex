#!/usr/bin/env node
// cortex-area-rules.mjs — a path-scoped rule for each scoped brief Claude Code does not load itself (#767).
//
//   node index/cortex-area-rules.mjs <repo> [--json]   # which briefs have one; writes nothing
//   node index/cortex-area-rules.mjs <repo> --write    # write the missing ones to .claude/rules/areas/
//
// `/setup-repo` offers this as the `area-rules` row and runs `--write` only on a yes. Each file imports the
// brief and says nothing else. It is stamped (lib/stamps.mjs): recorded in `.cortex/stamps.json`, and
// a file that is there and is not Cortex's own is never written over. lib/area-rules.mjs has the reasons.
//
// Exit codes: 0 done or nothing to do · 1 for a bad argument · 3 when a file was refused. The others are written.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { AREA_RULE_TEMPLATE, areaRules, ruleValues, scopedBriefs } from "./lib/area-rules.mjs";
import { openTarget } from "./lib/open.mjs";
import { STAMPS_REL, StampRefused, TEMPLATES_DIR, ignoredAdvice, ignoredFiles, runningCortex, stampFile } from "./lib/stamps.mjs";

const { root, args } = openTarget(process.argv.slice(2), {
  usage: "usage: node index/cortex-area-rules.mjs [root] [--write | --json]",
  flags: { "--write": "boolean", "--json": "boolean" },
  root: "positional",
  index: "none",
});
if (args.write && args.json) {
  console.error("--json reads and --write writes; give one");
  process.exit(1);
}

// Read from disk, not from the index: a brief written a minute ago is not in it yet.
const state = areaRules(root, { briefs: scopedBriefs(root, null), exists: (rel) => existsSync(join(root, rel)) });
if (args.json) {
  console.log(JSON.stringify(state, null, 2));
  process.exit(0);
}

const written = [];
const refused = [];
if (args.write) {
  for (const { area, path } of state.missing) {
    try {
      stampFile({ repoRoot: root, templatesDir: TEMPLATES_DIR, path, template: AREA_RULE_TEMPLATE, values: ruleValues(area), version: runningCortex() });
      written.push(path);
    } catch (e) {
      if (!(e instanceof StampRefused)) throw e;
      refused.push(e.message);
    }
  }
}
// Asked before a write too, so the rule that hides the files is known while the answer can still be no.
const hidden = ignoredFiles(root, args.write ? (written.length ? [...written, STAMPS_REL] : []) : state.missing.map((r) => r.path));
for (const r of state.served) console.log(`  has one   ${r.brief}`);
for (const p of written) console.log(`  wrote     ${p}`);
if (!args.write) for (const r of state.missing) console.log(`  missing   ${r.brief} → ${r.path}`);
for (const r of state.unfit) console.log(`  by hand   ${r.brief}: a rule cannot name this folder as it is written`);
for (const m of refused) console.log(`  refused   ${m}`);
if (!state.served.length && !state.missing.length && !state.unfit.length) console.log("No scoped brief here needs a rule: there is none, or Claude Code reads them by itself.");
else if (!args.write) console.log(state.missing.length ? "Nothing was written. --write adds the missing ones." : "Nothing is missing.");
else if (written.length && !hidden.length) console.log(`Commit them with ${STAMPS_REL}. They load in the next session.`);
else if (written.length) console.log("They load in the next session, on this machine.");
if (hidden.length) console.log(`Warning: ${ignoredAdvice(hidden)}`);
process.exitCode = refused.length ? 3 : 0;
