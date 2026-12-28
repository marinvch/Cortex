// shared-writers.test.js — a file the team also writes is written only through writeTracked (#717).
//
// `cortex remove` can take out only what `.cortex/edits.json` holds, and only `writeTracked`
// (`core/edit-record.js`) writes it. A writer that calls `writeFileSync` on `CLAUDE.md`,
// `.claude/settings.json` or `.gitignore` leaves a change no removal can undo, and nothing fails:
// `cortex-safe-to-run.mjs --write` shipped that way, and `check` then reported its own install as a
// team edit. This reads the source, so it is a tripwire, not a proof: every non-test module in the
// four packages that writes a file and names a shared file must call `writeTracked` (or
// `ensureGitignored`, which does) or be listed below with the reason it is not a shared-file writer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

const WRITES = /\b(writeFileSync|renameSync|appendFileSync|copyFileSync|createWriteStream)\s*\(/;
// `.gitignore` alone may go through ensureGitignored, which calls writeTracked; any other shared file
// needs writeTracked itself, or a module that also gitignores a log would pass for its other writes.
const SHARED = /settings(\.local)?\.json|CLAUDE\.md|AGENTS\.md|GEMINI\.md|copilot-instructions|SETTINGS_REL|CLAUDE_MD/;
const GITIGNORE = /\.gitignore/;
const tracked = (text) => /\bwriteTracked\s*\(/.test(text) || (!SHARED.test(text) && /\bensureGitignored\s*\(/.test(text));
const names = (text) => SHARED.test(text) || GITIGNORE.test(text);

/** Modules that write files and name a shared file, and why neither is a write into a shared file. */
const NOT_SHARED_WRITERS = {
  "core/edit-record.js": "it is writeTracked",
  "core/delivery.js": "removal: it reverts shared files to bytes the edit record proves, and is what reads the record",
  "index/lib/review-bench.mjs": "it writes throwaway repositories in the temp folder and copies the target's AGENTS.md into them; the target is only read",
  "index/lib/stamps.mjs": "it writes whole stamped files and the stamp record; it names .gitignore only to ask git check-ignore",
  "mcp/lib/team.js": "it writes the connector and the team-brain's own files; its .gitignore line goes through ensureGitignored",
  "tools/cortex-pack.mjs": "it writes role packs outside any target; .gitignore appears in a comment",
  "tools/cortex-site-demo.mjs": "it writes the site's demo data; AGENTS.md appears in a comment",
  "tools/cortex-site-facts.mjs": "it reads AGENTS.md and writes the site's facts file",
};

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(join(REPO, dir), { withFileTypes: true })) {
      const rel = `${dir}/${ent.name}`;
      if (ent.isDirectory()) {
        if (!["node_modules", "test", "fixtures"].includes(ent.name)) walk(rel);
      } else if (/\.(m?js)$/.test(ent.name)) out.push(rel);
    }
  };
  for (const d of ["core", "index", "mcp", "tools"]) walk(d);
  return out;
}

test("every module that writes a file and names a shared file writes it through writeTracked", () => {
  const bypass = [];
  for (const rel of sources()) {
    const text = readFileSync(join(REPO, rel), "utf8");
    if (!WRITES.test(text) || !names(text) || tracked(text)) continue;
    if (NOT_SHARED_WRITERS[rel]) continue;
    bypass.push(rel);
  }
  assert.deepEqual(bypass, [], `these write a file and name a shared one without writeTracked: ${bypass.join(", ")}. ` +
    "Write the shared file through writeTracked (core/edit-record.js), or add the module to NOT_SHARED_WRITERS with the reason it writes no shared file.");
});

test("the list of exceptions holds no module that is gone or now goes through writeTracked", () => {
  const all = new Set(sources().map((p) => relative(REPO, join(REPO, p)).replace(/\\/g, "/")));
  for (const rel of Object.keys(NOT_SHARED_WRITERS)) {
    assert.ok(all.has(rel), `${rel} is listed and no longer exists`);
    const text = readFileSync(join(REPO, rel), "utf8");
    assert.ok(WRITES.test(text) && names(text), `${rel} is listed but no longer writes a file naming a shared one`);
  }
});
