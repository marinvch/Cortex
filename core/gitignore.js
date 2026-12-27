// gitignore.js — append entries to a repo's `.gitignore`, never clobbering, for both leaves.
//
// `index/lib/generated.mjs` ignores the directories the indexer generates (`.cortex/index/` and its
// siblings) at the moment it first creates one. `mcp/` has a directory of its own to ignore: a
// team-brain clone made inside a product repo, `.cortex/team/<team>/`, for the ask tools (#620).
// The two leaves may not import each other, so the one function both need lives here. What to
// ignore stays each caller's: this module only knows how to add lines safely.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeTracked } from "./edit-record.js";

/**
 * The directories under `.cortex/` the indexer generates. `.cortex/memory/` is absent on purpose —
 * it is committed. `index/lib/generated.mjs` ignores them as they are created; removal (#717)
 * deletes them, which is why the list lives here, where both leaves can read it.
 */
export const GENERATED_DIRS = [".cortex/index/", ".cortex/findings/", ".cortex/view/"];

/**
 * Ensure `<repo>/.gitignore` lists every entry in `dirs`, under `marker` when any are added.
 *
 * Append-only and never clobbering: existing content is untouched, and an entry already present —
 * including a broader `.cortex/` the user wrote themselves — is left alone rather than duplicated.
 * Returns the entries it added, so a caller can tell the user what changed rather than editing
 * their repo silently. An unwritable `.gitignore` costs the entry, never the caller's run. The
 * block takes the file's own line endings, so a CRLF file is not left holding both kinds.
 *
 * The append is recorded in `.cortex/edits.json` (`core/edit-record.js`) in the same act, so removal
 * can take exactly these lines out again — including whether the file ended in a newline before, and
 * whether it was there at all, which the result alone cannot tell. A damaged record costs the entry
 * too, with one line on stderr naming the record: an append nobody could undo is not made.
 *
 * @param {string} repo     the repository root, the directory holding `.gitignore`
 * @param {string[]} dirs   entries such as `.cortex/team/`
 * @param {string} marker   a `# …` comment line written above the added block
 * @returns {string[]}
 */
export function ensureGitignored(repo, dirs, marker) {
  const file = join(repo, ".gitignore");
  let existing = "";
  let present = true;
  try {
    existing = readFileSync(file, "utf8");
  } catch {
    existing = "";
    present = false;
  }

  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  // A bare `.cortex/` already covers every subdirectory. Honour it: adding narrower entries under
  // it would be noise, and worse, it would imply memory/ is ignored when that line already ignores
  // it — a disagreement between the file and us that the user would have to resolve.
  if (lines.includes(".cortex/") || lines.includes(".cortex")) return [];

  const missing = dirs.filter((d) => !lines.includes(d) && !lines.includes(d.replace(/\/$/, "")));
  if (!missing.length) return [];

  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const lead = existing === "" ? "" : existing.endsWith("\n") ? eol : eol + eol;
  const block = `${lead}${[marker, ...missing].join(eol)}${eol}`;
  try {
    writeTracked(repo, ".gitignore", existing + block, { before: present ? existing : null, by: "gitignore" });
  } catch (e) {
    // The run goes on without the entry, but a damaged record or an encoding is the team's to fix, so it is said.
    if (e?.code === "edits_invalid" || e?.code === "not_utf8") {
      process.stderr.write(`.gitignore was not updated (${missing.join(", ")}): ${e.message}\n`);
    }
    return [];
  }
  return missing;
}
