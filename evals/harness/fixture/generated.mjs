// The context layers a tool wrote for the shop: `cortex` by /setup-repo with nobody to answer it,
// `answered` by /setup-repo with the owner's answers (answers.mjs), `init` by Claude Code's own /init. layer.mjs holds the one a person wrote. Each file under generated/ is one session's output,
// kept as ../capture.mjs harvested it, so an arm is the same bytes in every run and on every machine.
//
// They are JSON and not a directory of documents, because an AGENTS.md or CLAUDE.md on disk in this
// repo would be loaded as instructions by an agent working on Cortex.
//
// Nobody edits one. What a generator got wrong is the thing being measured, so a poor layer is fixed
// in the generator and captured again. `sha256` is over the files, and a test holds them to it.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The generated arms of a `--generated` run, and every arm a generator writes. The answered-arm is not
// in the first list: that comparison was fixed, and read, before it existed.
export const GENERATORS = ["cortex", "init"];
export const WRITTEN = ["cortex", "answered", "init"];

export const generatedFile = (arm) => fileURLToPath(new URL(`./generated/${arm}.json`, import.meta.url));

export const filesSha256 = (files) =>
  createHash("sha256").update(JSON.stringify(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))), "utf8").digest("hex");

/** One capture: `{ arm, generator, ..., files }`. Throws when the arm has none yet. */
export function readGenerated(arm) {
  if (!existsSync(generatedFile(arm))) throw new Error(`the ${arm}-arm has no layer yet: capture one with \`node evals/harness/capture.mjs ${arm}\``);
  return JSON.parse(readFileSync(generatedFile(arm), "utf8"));
}

// The documents a layer is made of, and nothing else (the spec's M2): the briefs at any depth, the
// shims, the glossary and the decision records. A hook, a workflow or a subagent is not a document.
export const isDocument = (rel) => /(^|\/)(AGENTS|CLAUDE|GEMINI|CONTEXT)\.md$/.test(rel) || /^(docs\/)?adr\/[^/]+\.md$/.test(rel);

/**
 * The document a session loads at launch: CLAUDE.md, or the file its first import names, or
 * AGENTS.md when there is no CLAUDE.md. Null when the layer holds neither.
 */
export function launchDocument(files) {
  if (!("CLAUDE.md" in files)) return "AGENTS.md" in files ? "AGENTS.md" : null;
  const imported = /^@(\S+)/m.exec(files["CLAUDE.md"])?.[1]?.replace(/^\.\//, "");
  return imported && imported in files ? imported : "CLAUDE.md";
}
