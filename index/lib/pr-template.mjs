// pr-template.mjs — the pull request section that says how a change was made (#739).
//
// The section is one block, `templates/loop/pull_request_template.md`. `/setup-repo` adds it through
// `cortex-section.mjs --append`, which creates the file or adds to the end of one the team already has,
// so it is a block in a shared file and not a stamp. Its heading is the only thing read back: a team may
// reword every line under it.
//
// GitHub takes the template from `.github/`, then the root, then `docs/`, in any letter case.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { findSections } from "./section.mjs";
import { readTextFile } from "../../core/read-text.js";

export const PR_HEADING = "How this change was made";
export const PR_TEMPLATE_REL = ".github/pull_request_template.md";

/** Whether `text` holds the section. */
export const hasPrSection = (text) => findSections(text, PR_HEADING).length > 0;

/** The template GitHub would use: `{ path, section }`, `path` null when the repo has none. */
export function prTemplate(root) {
  for (const dir of [".github", "", "docs"]) {
    let name;
    try {
      name = readdirSync(join(root, dir)).sort().find((f) => /^pull_request_template\.md$/i.test(f));
    } catch {
      continue;
    }
    if (!name) continue;
    const path = dir ? `${dir}/${name}` : name;
    try {
      return { path, section: hasPrSection(readTextFile(join(root, path))) };
    } catch {
      return { path, section: false };
    }
  }
  return { path: null, section: false };
}
