// area-rules.mjs — the path-scoped rule that loads a scoped brief in Claude Code (#767).
//
// Under a root CLAUDE.md, Claude Code does not read `<area>/AGENTS.md` on its own (`instructions.mjs`),
// and Claude has to follow the routing table. A file in `.claude/rules/` with `paths:` loads when Claude
// opens a matching file, and what it imports loads with it. So one rule for each such brief, holding an
// import and no rule of its own: AGENTS.md stays the one source (ADR 0031).
//
// The path of a rule repeats the area's (`.claude/rules/areas/src/billing.md`), so `a-b` and `a/b` never meet.
// The file is a stamp: `stampFile` writes it, refuses one it did not write, and records it, which is what
// lets `cortex check` and `cortex remove` see it. An area is served by any rule that imports its brief,
// whoever wrote it.

import { readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { leavesNotLoaded } from "./instructions.mjs";
import { byText } from "./order.mjs";
import { readTextFile } from "../../core/read-text.js";

export const RULES_DIR = ".claude/rules";
export const AREA_RULES_DIR = `${RULES_DIR}/areas`;
export const AREA_RULE_TEMPLATE = "loop/area-rule.md";

// A glob reads some of these as syntax, and an import ends at a space.
const UNFIT = /[\s[\]{}()*?!"'\\@<>,;:$]/;

/** The repo files `text`, at `rel`, imports with `@path`. */
export function importsOf(text, rel) {
  const out = [];
  let fence = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    for (const m of line.replace(/`[^`]*`/g, "").matchAll(/(?:^|\s)@([^\s)\]>,;]+)/g)) {
      const target = m[1].replace(/[.:]+$/, "");
      if (/^[~/]/.test(target) || !/\.\w+$/.test(target)) continue;
      const at = posix.normalize(posix.join(posix.dirname(rel), target));
      if (!at.startsWith("..")) out.push(at);
    }
  }
  return out;
}

/** Every file under `.claude/rules/`, as repo-relative paths. */
export function ruleFiles(root) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk(`${rel}/${e.name}`);
      else if (e.name.endsWith(".md")) out.push(`${rel}/${e.name}`);
    }
  };
  walk(RULES_DIR);
  return out.sort(byText);
}

/** The briefs some rule in the repo already imports. */
export function briefsWithRule(root) {
  const out = new Set();
  for (const rel of ruleFiles(root)) {
    try { for (const p of importsOf(readTextFile(join(root, rel)), rel)) out.add(p); } catch { /* a file that does not read imports nothing */ }
  }
  return out;
}

// Scoped briefs are <dir>/AGENTS.md anywhere but the root. Prefer the index over the filesystem so
// a brief under an ignored directory is not counted as coverage that agents will never load.
export function scopedBriefs(root, index) {
  const fromIndex = (index?.files ?? [])
    .map((f) => f.path)
    .filter((p) => p.endsWith("/AGENTS.md"));
  if (fromIndex.length) return fromIndex.sort();
  const out = [];
  const walk = (rel, depth) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(join(root, rel || "."), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const child = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(child, depth + 1);
      else if (e.name === "AGENTS.md" && rel) out.push(child);
    }
  };
  walk("", 0);
  return out.sort();
}

const areaOf = (brief) => posix.dirname(brief);
export const rulePath = (area) => `${AREA_RULES_DIR}/${area}.md`;
/** What the template is filled with. */
export const ruleValues = (area) => ({ AREA: area, UP: "../".repeat(rulePath(area).split("/").length - 1) });

/**
 * The briefs Claude Code does not load on its own, by what serves them: `{ missing, served, unfit }`, each
 * `[{ area, brief, path }]`. `unfit` is an area whose name a glob or an import cannot hold as written.
 * All three are empty without a root CLAUDE.md, because the briefs then load by themselves.
 */
export function areaRules(root, { briefs, exists }) {
  const out = { missing: [], served: [], unfit: [] };
  const left = leavesNotLoaded({ briefs, exists });
  if (!left) return out;
  const ruled = briefsWithRule(root);
  for (const brief of left.leaves) {
    const area = areaOf(brief);
    out[ruled.has(brief) ? "served" : UNFIT.test(area) ? "unfit" : "missing"].push({ area, brief, path: rulePath(area) });
  }
  return out;
}
