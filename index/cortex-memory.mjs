#!/usr/bin/env node
// Read and write the repo's committed memory.
//
//   node index/cortex-memory.mjs append "text" [--kind dream] [--root .cortex]
//   node index/cortex-memory.mjs recent [--days 7] [--root .cortex]
//
// A CLI rather than a module skills import: an ESM `import()` of an absolute Windows path throws
// ERR_UNSUPPORTED_ESM_URL_SCHEME, so every caller would have to remember pathToFileURL. A command
// works the same on every platform.
//
// Every append goes through the publish gate (core/gate.js). A refused write — a credential, an
// employer denylist entry on a `home` profile, or personal data under CORTEX_PII=refuse — exits 2 and
// prints what kind it found and on which line, never the text itself.
//
// An append lands in `memory/<day>/<author>.md`. Who the author is belongs to core/memory.js and
// core/author.js, not to this file: CORTEX_AUTHOR, otherwise git `user.name` in the repo. With no
// usable name the entry goes to `memory/<day>.md`, the exit is still 0, and one line on stderr says
// so. A CORTEX_AUTHOR that is set and unusable writes nothing and exits 1.

import "../core/stdout.js";
import { resolve } from "node:path";
import { append, recent } from "../core/memory.js";

function parse(argv) {
  const args = { cmd: argv[0], text: null, kind: "note", root: ".cortex", days: 7 };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--kind") args.kind = argv[++i];
    else if (a === "--root") args.root = argv[++i];
    else if (a === "--days") args.days = Number(argv[++i]) || 7;
    else if (!a.startsWith("--") && args.text === null) args.text = a;
  }
  return args;
}

const args = parse(process.argv.slice(2));
const root = resolve(args.root);

function usage(code) {
  process.stderr.write(
    'usage: cortex-memory.mjs append "text" [--kind dream] [--root .cortex]\n' +
      "       cortex-memory.mjs recent [--days 7] [--root .cortex]\n",
  );
  process.exit(code);
}

if (args.cmd === "append") {
  if (!args.text) usage(1);
  try {
    const r = append(root, args.text, { kind: args.kind });
    process.stdout.write(`wrote ${r.path}\n`);
    // The entry is written and the exit is 0, so stdout stays the one `wrote` line a caller parses.
    // The notice goes to stderr, on every such write: a day file is the layout that conflicts.
    if (r.layout === "day") process.stderr.write(`${r.notice}\n`);
    // Personal data in `warn` mode, or a denylist line that could not be used: written, and said.
    for (const w of r.warnings ?? []) process.stderr.write(`${w}\n`);
  } catch (e) {
    // The employer denylist (home profile) and personal data under CORTEX_PII=refuse are refusals
    // too, and exit 2 like a credential. Their messages name the kind and line, never the text.
    if (e.code === "employer_denylist" || e.code === "personal_data") {
      process.stderr.write(`REFUSED — ${e.message}\n`);
      process.exit(2);
    }
    if (e.code === "refused_write") {
      const kinds = [...new Set(e.findings.map((f) => f.kind))].join(", ");
      process.stderr.write(
        `REFUSED — this entry contains ${kinds}.\n` +
          "Memory is committed, so it must not carry secrets. Nothing was written.\n" +
          "Rewrite the note without the credential, or record it somewhere private instead.\n",
      );
      process.exit(2);
    }
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
} else if (args.cmd === "recent") {
  const entries = recent(root, { days: args.days });
  if (!entries.length) {
    process.stdout.write("no memory yet\n");
  } else {
    for (const e of entries) process.stdout.write(`${e.content}\n`);
  }
} else {
  usage(args.cmd ? 1 : 0);
}
