#!/usr/bin/env node
// Build the deterministic index for a repository.
//
//   node index/cortex-index.mjs [repoRoot] [--out <path>] [--json]
//
// Writes <repoRoot>/.cortex/index/index.json unless --out says otherwise. No LLM, no network:
// the same tree always produces the same file, so this is safe to run in CI and on every install.

import { existsSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { buildIndex } from "./lib/build.mjs";
import { loadParsers } from "./lib/parsers.mjs";
import { symbolCache, symbolsLine } from "./lib/symbol-cache.mjs";
import { nextLine } from "./lib/next.mjs";
import { unfollowedLine } from "./lib/imports.mjs";
import { ensureGeneratedFileDir } from "./lib/generated.mjs";
import { defaultIndexPath, generatedNotice, openTarget } from "./lib/open.mjs";
import { unreadCount, unreadLines } from "./lib/walk.mjs";
import { unknownTypesLine } from "./lib/langs.mjs";

// This command WRITES the index, so it never reads one — `index: "none"`. Everything else about
// opening a target (the flag allowlist, the root check, the default path) is lib/open.mjs's.
const { root, args } = openTarget(process.argv.slice(2), {
  usage: "usage: node index/cortex-index.mjs [root] [--out FILE] [--json]",
  flags: { "--out": "value", "--json": "boolean" },
  root: "positional",
  index: "none",
});

const out = args.out ? (isAbsolute(args.out) ? args.out : resolve(args.out)) : defaultIndexPath(root);

const started = Date.now();
// The parser add-on, when the person installed it (lib/parsers.mjs). Absent is the usual case and
// says nothing; an install that cannot be used says so once, and the index is built without it.
const notes = [];
const parsers = await loadParsers({ onNote: (n) => notes.push(n) });
const cache = parsers ? symbolCache(join(dirname(out), "symbols")) : null;
// Asked before the build: the symbol cache writes under .cortex/ while it builds, so asking after
// would find .cortex/ already there and say nothing about creating it.
const hadCortex = existsSync(join(root, ".cortex"));
const index = buildIndex(root, { parsers, symbolCache: cache });

const gen = ensureGeneratedFileDir(root, out);
if (!hadCortex) gen.created = existsSync(join(root, ".cortex"));
writeFileSync(out, JSON.stringify(index, null, 2));
cache?.prune();

if (args.json) {
  process.stdout.write(`${JSON.stringify(index.stats, null, 2)}\n`);
  for (const n of notes) process.stderr.write(`${n}\n`);
} else {
  const s = index.stats;
  const top = Object.entries(s.languages)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  // `bin/` and `obj/` are skipped on the strength of their name alone, and the name is sometimes
  // wrong — bin/ holds the whole program in an ops repo. Printing the count is what stops the
  // reader from taking an incomplete index for a complete one; without it the guess is invisible.
  // `vendor/` is left out for another reason and is overruled another way (lib/walk.mjs), so it
  // gets its own line: telling its reader that tracking a file indexes it would be false.
  const rows = (keep) =>
    s.skipped
      .filter(keep)
      .map((k) => `${k.files} file${k.files === 1 ? "" : "s"} under ${k.dir}/`)
      .join(", ");
  const skipped = rows((k) => k.dir !== "vendor" && !k.why);
  const vendor = rows((k) => k.dir === "vendor");
  const generated = rows((k) => k.why === "generated");
  process.stdout.write(
    `Indexed ${s.files} files (${s.lines.toLocaleString("en-US")} lines), ${s.edges} imports, ${s.tests} tests\n` +
      (skipped ? `Skipped by name: ${skipped} — git-tracked files there are indexed as source\n` : "") +
      (vendor ? `Vendored by default: ${vendor} — \`vendor/** -linguist-vendored\` in .gitattributes indexes it as your own\n` : "") +
      (generated ? `Left out as build output: ${generated} — \`-linguist-generated\` on that path in .gitattributes indexes it as source\n` : "") +
      (unreadCount(index) ? `Not read, so not in the index: ${unreadCount(index)} file${unreadCount(index) === 1 ? "" : "s"}. ${unreadLines(index, 5).join("; ")}\n` : "") +
      // The import count above is a floor, and this is by how much, where the source says so.
      (unfollowedLine(index) ? `${unfollowedLine(index)}\n` : "") +
      `Languages: ${top}\n` +
      (unknownTypesLine(index) ? `${unknownTypesLine(index)} — no imports or tests were read in them\n` : "") +
      `Areas: ${index.areas.length}\n` +
      // Areas are directories; layers come from the import graph. Both are printed because a reader
      // shown only one will assume it is the other — which is exactly what the old field name did.
      `Layers: ${index.layers.length} (depth 0 = foundation)` +
      (index.cycles.length ? `, ${index.cycles.length} files in import cycles` : "") +
      `\n` +
      // Only when there is something to join: a repo with no calls and no handlers gains a line of
      // zeros that says nothing.
      (index.routes.calls.length || index.routes.handlers.length || index.routes.gateways.length
        ? `Routes: ${index.routes.calls.length} calls, ${index.routes.gateways.length} gateway routes, ` +
          `${index.routes.handlers.length} handlers — resolve them with node index/cortex-routes.mjs\n`
        : "") +
      // Like routes: a repo in no language the add-on reads gains no line of zeros.
      (index.symbols?.files ? `${symbolsLine(index.symbols)}\n` : "") +
      notes.map((n) => `${n}\n`).join("") +
      `Wrote ${out} in ${Date.now() - started}ms\n` +
      generatedNotice(gen) +
      // An index answers nothing a user actually asked. Without this line the sequence is
      // invisible and they are left holding a menu of eleven commands sorted by nothing.
      `\n${nextLine(root, index)}\n`,
  );
}
