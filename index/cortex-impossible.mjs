#!/usr/bin/env node
// cortex-impossible.mjs — list, record and close what an agent could not do (#722).
//
//   node index/cortex-impossible.mjs .                                  # the open ones; writes nothing
//   node index/cortex-impossible.mjs . --record draft.json --private    # the first one says --private or --commit
//   node index/cortex-impossible.mjs . --passed <id> --model <name>     # a later run got it done
//   node index/cortex-impossible.mjs . --failed <id> --model <name> --diagnosis model-limit --note "..."
//
// It runs no task: running one again is `/resume-work`'s, when a person asks. The fields of a draft and
// what is refused are in lib/impossible.mjs. Exit 2 when nothing was written because something is missing.

import { ImpossibleRefused, addRun, entryLine, openEntries, recordFailure } from "./lib/impossible.mjs";
import { openTarget } from "./lib/open.mjs";
import { resolveProfile } from "../core/profile.js";
import { readJson } from "../core/read-text.js";
import { RefusedWriteError } from "../core/scrub.js";

const usage =
  "usage: node index/cortex-impossible.mjs [root] [--json]\n" +
  "       ... --record FILE [--commit | --private]\n" +
  "       ... --passed ID --model NAME [--note TEXT]\n" +
  "       ... --failed ID --model NAME --diagnosis KIND --note TEXT";
const { root, args } = openTarget(process.argv.slice(2), {
  usage,
  flags: {
    "--record": "value", "--commit": "boolean", "--private": "boolean", "--passed": "value", "--failed": "value",
    "--model": "value", "--diagnosis": "value", "--note": "value", "--json": "boolean",
  },
  root: "positional",
  index: "none",
});

const say = (value, text) => console.log(args.json ? JSON.stringify(value, null, 2) : text);
const acts = ["record", "passed", "failed"].filter((k) => args[k]);
const only = { record: ["commit", "private"], passed: ["model", "note"], failed: ["model", "note", "diagnosis"] }[acts[0]] ?? [];
const stray = ["commit", "private", "model", "note", "diagnosis"].filter((k) => args[k] && !only.includes(k));
if (acts.length > 1 || stray.length || (args.commit && args.private)) {
  console.error(usage);
  process.exit(2);
}

try {
  const { policy } = resolveProfile({ env: process.env });
  if (args.record) {
    let draft;
    try {
      draft = readJson(args.record);
    } catch (e) {
      throw new ImpossibleRefused(`Nothing was written: ${args.record} could not be read as JSON (${e.message}).`);
    }
    const r = recordFailure(root, draft, { keep: args.commit ? "commit" : args.private ? "private" : null, policy });
    say(r, `Recorded ${r.path}${r.ignored.length ? `\nAdded to .gitignore: ${r.ignored.join(", ")}` : ""}`);
  } else if (acts.length) {
    const entry = addRun(root, args.passed ?? args.failed, { passed: !!args.passed, model: args.model, diagnosis: args.diagnosis, note: args.note }, { policy });
    say(entry, `${entry.id} is ${entry.status}.`);
  } else {
    const open = openEntries(root);
    say(open, open.length ? `Could not be done yet, oldest first:\n${open.map((e) => `  ${entryLine(e)}`).join("\n")}` : "No recorded failure is open.");
  }
} catch (e) {
  if (!(e instanceof ImpossibleRefused) && !(e instanceof RefusedWriteError)) throw e;
  console.error(e.message);
  process.exit(2);
}
