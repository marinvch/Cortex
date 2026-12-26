// recall-from.js — which markdown `cortex recall` searches, for someone without the server.
//
// Apart from recall.js because that module scores and touches no files, and this one has to ask the disk
// whether there is anything to search.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoTop } from "./gitsync.js";
import { hasWords, recall } from "./recall.js";

/** A search that cannot be made. `code` is `no_query`, `bad_limit` or `nothing_to_read`. */
export class RecallRefused extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RecallRefused";
    this.code = code;
  }
}

/**
 * `cortex recall`: the tool's search for someone without the server. `brain` is null when no root is
 * set, and then the repo's committed `.cortex/` is read, as a catch-up reads it: writes nothing, reads no
 * vault that was not named. Returns `{ root, hits }`, the hits exactly as the tool gives them.
 */
export function recallFrom(brain, { query, project, limit = 8 }, { cwd, top = repoTop }) {
  if (!hasWords(query ?? "")) throw new RecallRefused("no_query", "recall needs at least one word to look for");
  if (!Number.isInteger(limit) || limit < 1) throw new RecallRefused("bad_limit", "--limit is a whole number from 1");
  let root = brain?.root;
  if (!root) {
    const repo = top(cwd);
    if (!repo) {
      throw new RecallRefused("nothing_to_read", "recall found nothing to search: the current directory is not inside a git repository and CORTEX_ROOT is not set. Run it from a repo with Cortex memory, or set CORTEX_ROOT to your vault.");
    }
    root = join(repo, ".cortex");
  }
  if (!existsSync(root)) throw new RecallRefused("nothing_to_read", `recall found nothing to search: there is no .cortex/ yet, looked for at ${root}.`);
  return { root, hits: recall(root, { query, project, limit }) };
}
