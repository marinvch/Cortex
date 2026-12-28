// index/lib/instructions.mjs — which of a repo's scoped AGENTS.md briefs Claude Code reads on its own.
//
// Claude Code reads AGENTS.md directly only when no CLAUDE.md counts at or above the working
// directory, and only then does a subdirectory's AGENTS.md load as Claude opens a file there. The
// shim /write-context-docs writes (CLAUDE.md holding `@AGENTS.md`) is a CLAUDE.md that counts, so under
// it the scoped briefs are reached through the root's routing table and no other way.
//
// That is a fact about the repo and not a finding: the setting that loads both files is read from
// user or managed settings and ignored in a project's. What a repo can do is import the brief from a
// path-scoped rule (`area-rules.mjs`, #767), which `/setup-repo` offers. It is reported as one sentence in the findings report and in cortex-next, and both read it from here so
// they cannot say different things. The rules and their sentences are in core/claude-code.js.
//
// The second sentence here is the pointer to Claude Code's `/doctor prompt-audit`, printed in the
// same glance list whenever the repo has instruction files for it to read.

import { posix } from "node:path";
import { rule, limit } from "../../core/claude-code.js";

/** The files that count as "a CLAUDE.md" in a directory — any one stops AGENTS.md loading directly. */
const COUNTING = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];

/**
 * `briefs` are the repo's scoped AGENTS.md paths (never the root one); `exists(rel)` answers for a
 * repo-relative path. Returns `{ counting, leaves }` when a root CLAUDE.md counts and at least one
 * brief is left to the routing table, else null. A brief whose own directory holds a CLAUDE.md is
 * not listed: Claude reads that CLAUDE.md there, and whether it imports the brief is the repo's
 * business. Nor is one in `ruled`: a rule in `.claude/rules/` imports it (`area-rules.mjs`).
 */
export function leavesNotLoaded({ briefs, exists, ruled = new Set() }) {
  const counting = COUNTING.filter((p) => exists(p));
  if (!counting.length) return null;
  const leaves = briefs
    .filter((p) => !ruled.has(p) && !COUNTING.some((c) => exists(posix.join(posix.dirname(p), c))))
    .sort();
  return leaves.length ? { counting, leaves } : null;
}

/** The one sentence both surfaces print, citing the rule it rests on. */
export function leavesNote(fact) {
  const n = fact.leaves.length;
  const r = rule("agents-md.default-needs-no-claude-md");
  return (
    `${n} scoped brief${n === 1 ? "" : "s"} load${n === 1 ? "s" : ""} through the routing table only: ` +
    `${fact.counting[0]} at the root keeps Claude Code from reading ${n === 1 ? "it" : "them"} on its own. ` +
    `A developer can set Project instructions to \`${limit("agents-md.setting-loads-both")}\` in /config to load both; ` +
    `a repo's own settings cannot, and a rule that imports the brief can: \`cortex-area-rules.mjs\` lists the missing ones. Rule \`${r.id}\` (${r.source}).`
  );
}

/**
 * When the repo holds instruction files Claude Code's own `/doctor prompt-audit` reads — a CLAUDE.md,
 * CLAUDE.local.md or AGENTS.md anywhere, or anything under `.claude/` — the one sentence pointing at
 * it, else null. Cortex keeps the mechanical checks (line budget, prune test, dead references); the
 * audit for instructions written for older models and files that contradict each other is Claude
 * Code's (#733). Information, never a finding: it carries no offer and moves no ranking.
 */
export function promptAuditNote(paths) {
  const named = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];
  const any = [...paths].some((p) => named.includes(posix.basename(p)) || p.startsWith(".claude/"));
  if (!any) return null;
  const r = rule("claude-md.prompt-audit");
  return (
    `To check these instruction files for outdated or conflicting content, run \`${r.value}\` in a Claude Code session ` +
    `(v${limit("claude-md.prompt-audit.min-version")} or later); it proposes edits and changes nothing until asked. ` +
    `Rule \`${r.id}\` (${r.source}).`
  );
}
