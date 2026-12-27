#!/usr/bin/env node
// cortex-review.mjs — which of this repo's own documents govern a change, and which the change
// just made wrong.
//
//   node index/cortex-review.mjs --staged
//   node index/cortex-review.mjs --since HEAD~3
//   node index/cortex-review.mjs src/lib/db.ts --json
//   node index/cortex-review.mjs --citations
//   node index/cortex-review.mjs --citations --since HEAD~20
//   node index/cortex-review.mjs --rules
//   node index/cortex-review.mjs --since origin/main --pr-body body.md
//
// With a change set it also cites the lines where the change may have lowered the bar it is judged
// against: a suppression added, a test skipped or removed, an assertion stripped, a threshold edited
// down (lib/lowered-bar.mjs). It cites two more kinds of line a review of the logic reads past: a
// dependency added to a manifest (lib/new-dependency.mjs, no network), and text addressed to an AI
// agent rather than a person (lib/instruction-text.mjs). Cited, never judged, and the exit code
// does not move.
//
// Where AGENTS.md has a Risk tiers table, it opens with the tier of the change and who reviews it
// (lib/risk-tiers.mjs). `--pr-body` takes the pull request's text in a file, and names a body without the
// section the repo's own template asks for (lib/pr-template.mjs). A repo with neither sees no difference.
//
// Read-only in the strongest sense: it writes nothing, not even under .cortex/.
//
// It finds and cites. It never judges — deciding whether a change actually violates a documented
// rule needs a model, and that is `/review-change`'s job rather than this file's.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reviewContext, citationDrift } from "./lib/review.mjs";
import { binaryInDiff, changedDiff, changedFiles, failureLines, gitReader, unreadChangeLines, unreadChanges, zPaths } from "./lib/changed.mjs";
import { loweredBar } from "./lib/lowered-bar.mjs";
import { manifestOf, newDependencies } from "./lib/new-dependency.mjs";
import { instructionText } from "./lib/instruction-text.mjs";
import { ruleLedger } from "./lib/rule-ledger.mjs";
import { openTarget } from "./lib/open.mjs";
import { byText } from "./lib/order.mjs";
import { riskLines, riskOf } from "./lib/risk-tiers.mjs";
import { PR_HEADING, hasPrSection, prTemplate } from "./lib/pr-template.mjs";
import { isKnownType } from "./lib/langs.mjs";
import { readTextFile } from "../core/read-text.js";

// Bare arguments are FILE PATHS, so the root comes from `--root`. The index is required: this
// command reads the context layer back against the graph, and there is no honest half-answer.
const { root, args, paths, index } = openTarget(process.argv.slice(2), {
  usage:
    "usage: node index/cortex-review.mjs [paths...] [--staged] [--since REF] " +
    "[--citations] [--fix] [--rules] [--pr-body FILE] [--root DIR] [--index FILE] [--json]",
  flags: {
    "--staged": "boolean",
    "--citations": "boolean",
    "--fix": "boolean",
    "--rules": "boolean",
    "--json": "boolean",
    "--since": "value",
    "--pr-body": "value",
    "--index": "value",
    "--root": "value",
  },
  root: "flag",
  index: "require",
  // --json is walked by a ritual and --fix is a patch someone pipes into `git apply`. Prose on
  // either stream would be a parse error, not a warning.
  freshness: (a) => !a.json && !a.fix,
});

const readText = (p) => {
  try {
    return readTextFile(join(root, p));
  } catch {
    return null;
  }
};

// --rules: every rule the briefs state, and which test files each one names (lib/rule-ledger.mjs).
// It reads the whole repo and takes no change set, so it runs before one is read, and a change set
// passed beside it is refused, never ignored. The exit code is 0 whatever it lists: a rule that
// names no test is a place to look, and a check that fails a build over accurate prose is
// switched off.
if (args.prBody && (args.rules || args.citations || args.fix)) {
  console.error("--pr-body goes with the review of a change, not with --rules, --citations or --fix.");
  process.exit(2);
}
if (args.rules) {
  const mixed = ["--staged", "--since", "--citations", "--fix"].filter((f) => args[f.slice(2)]);
  if (paths.length) mixed.push("the file paths");
  if (mixed.length) {
    console.error(`--rules reads every brief in the repo and takes no change set. Remove ${mixed.join(", ")}.`);
    process.exit(2);
  }
  const l = ruleLedger(index, { readText });
  if (args.json) {
    console.log(JSON.stringify(l, null, 2));
    process.exit(0);
  }
  for (const u of l.unread) console.error(`could not read ${u}, so its rules are not listed`);
  if (!l.hasBriefs) {
    console.log(`\nThis repo has no brief: no AGENTS.md, and no CLAUDE.md or GEMINI.md with rules of its own.`);
    console.log(`There is nothing whose rules could be listed. Run /setup-repo to add one.`);
    process.exit(0);
  }
  const briefs = `${l.briefs} brief${l.briefs === 1 ? "" : "s"}`;
  if (!l.rows.length) {
    console.log(
      l.withSections
        ? `\n${briefs} read, and the rules sections found hold no list item.`
        : `\n${briefs} read, and none has a section headed Invariants, Gotchas or Rules.`,
    );
    console.log(`That is where this looks. It is not proof the briefs state no rules.`);
    process.exit(0);
  }
  const STATES = [
    ["test", "name a test file"],
    ["other", "name other files, none of them a test"],
    ["none", "name no file"],
  ];
  const SHOWN = 8;
  const silent = l.briefs - l.withSections;
  console.log(`\nRules in this repo's briefs (${l.rows.length}, from ${briefs}):\n`);
  if (silent) {
    console.log(`  ${silent} of those briefs ${silent === 1 ? "has" : "have"} no section headed Invariants, Gotchas or Rules, and`);
    console.log(`  ${silent === 1 ? "is" : "are"} not counted below.\n`);
  }
  for (const [state, title] of STATES) console.log(`  ${String(l.counts[state]).padStart(4)}  ${title}`);
  if (l.reach.nested || l.reach["one-tool"]) {
    console.log(`\nNot every AI tool is given all of them:\n`);
    console.log(`  ${String(l.reach.root).padStart(4)}  in the root AGENTS.md, which every tool reaches`);
    if (l.reach.nested) console.log(`  ${String(l.reach.nested).padStart(4)}  in a nested AGENTS.md. Claude Code gets there through a link in the root brief, and some Copilot surfaces read only the root`);
    if (l.reach["one-tool"]) {
      const only = [...new Set(l.rows.filter((r) => r.reach === "one-tool").map((r) => r.doc))];
      console.log(`  ${String(l.reach["one-tool"]).padStart(4)}  only in ${only.join(", ")}, which other tools never open. Move them to AGENTS.md`);
    }
    if (l.reach.unlinked.length) console.log(`\n  The root AGENTS.md does not name ${l.reach.unlinked.join(", ")}. Add a row with /write-area-brief.`);
  }
  // The rows that name a test are counted and not listed: the question is which rules do not.
  for (const [state, title] of STATES.slice(1)) {
    const group = l.rows.filter((r) => r.state === state);
    if (!group.length) continue;
    console.log(`\n${title} (${group.length}):\n`);
    for (const r of group.slice(0, SHOWN)) {
      console.log(`  ${r.doc}:${r.line}  ${r.text}`);
      if (r.others.length) console.log(`      names ${r.others.join(", ")}`);
    }
    if (group.length > SHOWN) {
      const rest = group.slice(SHOWN);
      console.log(`  ... and ${rest.length} more in ${new Set(rest.map((r) => r.doc)).size} file(s) — --json lists every one`);
    }
  }
  console.log(`\nA row is not a defect. A gotcha states a limit no test could pin, and a test can hold a`);
  console.log(`rule that does not name it. This reads what a rule names, never whether the rule holds.`);
  process.exit(0);
}

// The rename log below and the change set share one runner, so they share one buffer size. The
// maxBuffer fix lived here and not in cortex-impact.mjs for exactly as long as there were two
// copies of this code — see lib/changed.mjs.
const run = gitReader(root);
const git = (a) => run(a).out ?? null;

const { files: changed, failures } = changedFiles(root, {
  paths,
  staged: args.staged,
  since: args.since,
  git: run,
});

// Half a change is staged often enough, and a review of that half read like a review of the whole.
const left = args.staged && !args.citations ? unreadChanges(root, { git: run }) : null;
const leftLines = left ? unreadChangeLines(left) : [];
for (const line of failureLines([...failures, ...(left?.failures ?? [])])) console.error(line);

if (!changed.length && !args.citations) {
  console.error(
    failures.length
      // Deliberately not "there is nothing to review": that is the sentence for a clean branch, and
      // a reader scanning output must not have to parse a clause to tell the two apart.
      ? "The change set could not be read, so nothing was reviewed. This is git failing, not a branch with no changes."
      : "nothing to review. Pass file paths, or --staged, or --since <ref>.",
  );
  for (const line of leftLines) console.error(line);
  process.exit(2);
}

if (args.citations) {
  // Where a deleted path went, from git's own rename record. Deterministic: history is append-only.
  //
  // Read once, without a pathspec. Limiting `git log` by the OLD path returns nothing — history
  // simplification prunes the commit before --diff-filter sees it, and --follow only works forwards
  // from a path that still exists. Neither is available here: the whole premise is that the cited
  // path is gone. So take every rename git recorded and look the citation up.
  let renames = null;
  const renameMap = () => {
    if (renames) return renames;
    renames = new Map();
    const cells = zPaths(git(["log", "-M", "--diff-filter=R", "--name-status", "-z", "--relative", "--format="]));
    // `R100`, old, new. Newest first, so the first record for a source is its latest destination.
    for (let i = 0; i + 2 < cells.length; i += 3) if (!renames.has(cells[i + 1])) renames.set(cells[i + 1], cells[i + 2]);
    return renames;
  };
  const findRename = (cited) => {
    // A file moved twice (a → b → c) leaves two records. Follow the chain, or the answer is a
    // path that is also gone — which proves nothing and correctly stays `suspected`.
    const map = renameMap();
    const seen = new Set();
    let cur = cited;
    while (map.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = map.get(cur);
    }
    return cur === cited ? null : cur;
  };
  const c = citationDrift(index, { readText, findRename });

  // --since narrows to citations this range could have broken: only docs or paths it touched. This
  // was a THIRD copy of the same fallback chain, in the same file as one of the other two.
  if (args.since) {
    const touched = new Set(changedFiles(root, { since: args.since, git: run }).files);
    c.findings = c.findings.filter((f) => touched.has(f.doc) || touched.has(f.cited) || touched.has(f.suggestion));
    c.counts = { provable: 0, suspected: 0, historical: 0 };
    for (const f of c.findings) c.counts[f.class]++;
  }

  if (args.fix) {
    // A patch, not a write. index/ may not modify a target repo outside .cortex/, and this file
    // promises in its header that it writes nothing at all — so the heal is proposed in the one
    // form a human can read, reject, and apply in a single command.
    const provable = c.findings.filter((f) => f.class === "provable");
    if (!provable.length) {
      console.log(`\nNothing to fix — no citation has a destination git can prove.`);
      process.exit(0);
    }
    const byDoc = new Map();
    for (const f of provable) {
      if (!byDoc.has(f.doc)) byDoc.set(f.doc, []);
      byDoc.get(f.doc).push(f);
    }
    let patch = "";
    for (const [doc, group] of [...byDoc].sort((a, b) => byText(a[0], b[0]))) {
      // The bytes as they are, a byte-order mark included: a patch must match them. UTF-16 has no
      // line a text patch could match, so its citations are named and left to a person.
      const lines = readFileSync(join(root, doc), "utf8").split("\n");
      if (!group.every((f) => lines[f.line - 1]?.includes(f.cited))) {
        console.error(`${doc} is not UTF-8, so no patch can edit it. Change ${group.map((f) => `${f.cited} to ${f.suggestion}`).join(", ")} by hand.`);
        continue;
      }
      patch += `--- a/${doc}\n+++ b/${doc}\n`;
      for (const f of group.sort((a, b) => a.line - b.line)) {
        const old = lines[f.line - 1];
        // Replace only the cited token, never the surrounding prose.
        const next = old.split(f.cited).join(f.suggestion);
        patch += `@@ -${f.line},1 +${f.line},1 @@\n-${old}\n+${next}\n`;
      }
    }
    process.stdout.write(patch);
    process.exit(0);
  }

  if (args.json) {
    console.log(JSON.stringify(c, null, 2));
    process.exit(c.counts.provable ? 1 : 0);
  }
  if (!c.hasContextLayer) {
    console.log(`\nThis repo has no context layer — no AGENTS.md, CONTEXT.md or ADRs.`);
    console.log(`There is nothing whose citations could be checked. Run /setup-repo to add one.`);
    process.exit(0);
  }
  if (!c.findings.length) {
    console.log(`\nNo unresolved citations. Every path these documents name still exists.`);
    console.log(`That is not proof they are RIGHT — a claim made in prose, naming no path, is`);
    console.log(`invisible here. This checks pointers, not sentences.`);
    process.exit(0);
  }
  for (const cls of ["provable", "suspected", "historical"]) {
    const group = c.findings.filter((f) => f.class === cls);
    if (!group.length) continue;
    console.log(`\n${cls} (${group.length}):\n`);
    for (const f of group) {
      console.log(`  ${f.doc}:${f.line}  cites ${f.cited}`);
      console.log(`      ${f.text}`);
      if (f.suggestion) console.log(`      git says it moved to: ${f.suggestion}`);
    }
  }
  console.log(`\nOnly "provable" fails this check — git recorded where those files went.`);
  console.log(`"suspected" needs a human; "historical" is an ADR or a stated absence and is correct.`);
  process.exit(c.counts.provable ? 1 : 0);
}

const r = reviewContext(index, changed, { readText });

// The text of the same change set. Read after the paths, from the same sources, so a failure here is
// reported in the same sentence.
const bar = changedDiff(root, { paths, staged: args.staged, since: args.since, git: run });
r.loweredBar = { read: bar.failures.length === 0, citations: loweredBar(bar.diff) };
// Every list read from the diff is silent about these, and silence there reads as "nothing found". A
// picture is no news; a file of a type that holds text is.
r.linesNotRead = binaryInDiff(bar.diff).filter(isKnownType);

// A manifest is read whole, so each added line knows which section it sits in (lib/new-dependency.mjs).
// Only the manifests: the rest of the change has no use for the width. A moved manifest brings the
// path it moved from, or -M has nothing to pair it with and every dependency in it reads as new.
const renamedFrom = new Map();
let renameSource = null;
for (const raw of bar.diff.split("\n")) {
  const line = raw.replace(/\r$/, "");
  const from = /^rename from (.+)$/.exec(line);
  const to = /^rename to (.+)$/.exec(line);
  if (from) renameSource = from[1];
  else if (to && renameSource) {
    renamedFrom.set(to[1], renameSource);
    renameSource = null;
  }
}
const manifests = changed.filter((p) => manifestOf(p));
const manifestSpec = [...new Set([...manifests, ...manifests.map((p) => renamedFrom.get(p)).filter(Boolean)])];
const wide = manifests.length
  ? changedDiff(root, { paths, staged: args.staged, since: args.since, git: run, context: 100000, only: manifestSpec })
  : { diff: "", failures: [] };
r.newDependencies = { read: wide.failures.length === 0 && bar.failures.length === 0, citations: newDependencies(wide.diff) };

// A moved file counts at both of its paths: code moved out of a tier 3 directory is a tier 3 change.
const risk = riskOf(root, [...changed, ...changed.map((p) => renamedFrom.get(p)).filter(Boolean)]);
if (risk) r.risk = risk;

if (args.prBody) {
  let body;
  try {
    body = readTextFile(args.prBody);
  } catch (e) {
    console.error(`could not read the pull request body at ${args.prBody}: ${e.message}`);
    process.exit(2);
  }
  const { path, section } = prTemplate(root);
  if (section) r.prBody = { template: path, section: hasPrSection(body) };
}

// The commit messages of the range, which the diff does not hold. Only --since names a range.
let messages = [];
let messagesRead = false;
if (args.since) {
  const log = run(["log", "--no-color", "--format=%h%x1f%B%x1e", `${args.since}..HEAD`]);
  if (!log.error) {
    messagesRead = true;
    messages = log.out
      .split("\x1e")
      .map((s) => s.replace(/^\s+/, ""))
      .filter(Boolean)
      .map((s) => ({ sha: s.split("\x1f")[0], body: s.split("\x1f").slice(1).join("\x1f") }));
  }
}
r.instructionText = { read: bar.failures.length === 0, messagesRead, citations: instructionText(bar.diff, { messages }) };

const BAR_TITLES = {
  suppression: "a check switched off",
  "skipped-test": "a test skipped",
  "deleted-test": "a test removed",
  "stripped-assertion": "assertions removed",
  threshold: "a threshold lowered or removed",
};
const BAR_SHOWN = 8;

function printLinesNotRead() {
  const files = r.linesNotRead;
  if (!files.length) return;
  const one = files.length === 1;
  console.log(`\nLines not read in ${files.length} changed file${one ? "" : "s"}, which git shows as binary (often UTF-16, or marked so in .gitattributes):`);
  for (const f of files.slice(0, 12)) console.log(`  ${f}`);
  if (files.length > 12) console.log(`  ... and ${files.length - 12} more — --json lists every one`);
  console.log(`Nothing below covers ${one ? "its" : "their"} lines. Read ${one ? "it" : "them"} whole.`);
}

function printLoweredBar() {
  const { read, citations } = r.loweredBar;
  if (!read) {
    for (const line of failureLines(bar.failures)) console.error(line);
    console.log(`\nThe diff could not be read, so nothing was looked for among its lines. This is git`);
    console.log(`failing, not a change that lowered no bar.`);
    return;
  }
  if (!citations.length) {
    console.log(`\nNo line of this change switches a check off, skips or removes a test, or lowers a threshold.`);
    console.log(`That is not proof the bar held — a test weakened by changing what it asserts is invisible here.`);
    return;
  }
  console.log(`\nLines where this change may have lowered the bar it is judged against (${citations.length}) — read these:`);
  for (const [kind, title] of Object.entries(BAR_TITLES)) {
    const group = citations.filter((c) => c.kind === kind);
    if (!group.length) continue;
    console.log(`\n  ${title} (${group.length}):`);
    for (const c of group.slice(0, BAR_SHOWN)) {
      console.log(`      ${c.path}${c.line == null ? "" : `:${c.line}`}${c.side === "removed" && c.line != null ? " (removed)" : ""}  ${c.text}`);
      console.log(`          ${c.note}`);
    }
    if (group.length > BAR_SHOWN) {
      const rest = group.slice(BAR_SHOWN);
      console.log(`      ... and ${rest.length} more in ${new Set(rest.map((c) => c.path)).size} file(s) — --json lists every one`);
    }
  }
  console.log(`\nA citation is not a defect. A skip can be right and a suppression can be the honest fix.`);
  console.log(`It is the line a review of the logic does not look at, so it is the one to ask about.`);
}

function printCitations(citations) {
  for (const c of citations.slice(0, BAR_SHOWN)) {
    console.log(`      ${c.path}:${c.line}  ${c.text}`);
    console.log(`          ${c.note}`);
  }
  if (citations.length > BAR_SHOWN) {
    const rest = citations.slice(BAR_SHOWN);
    console.log(`      ... and ${rest.length} more in ${new Set(rest.map((c) => c.path)).size} place(s) — --json lists every one`);
  }
}

// Two more kinds of line a review of the logic reads past. The diff's failure was already reported
// above, so an unread diff is one sentence here.
function printAddedLines() {
  const deps = r.newDependencies;
  const text = r.instructionText;
  if (!deps.read) {
    console.log(`\nThe manifests could not be read in full, so no dependency was looked for.`);
  } else if (!deps.citations.length) {
    console.log(`\nNo line of this change adds a dependency to a manifest this reads (package.json, pyproject.toml,`);
    console.log(`requirements*.txt, go.mod, Cargo.toml, pom.xml, build.gradle, Gemfile, *.csproj). Lockfiles and`);
    console.log(`version catalogs are not read.`);
  } else {
    console.log(`\nDependencies this change adds (${deps.citations.length}) — nothing was looked up, so verify each:\n`);
    printCitations(deps.citations);
  }
  if (!text.read) {
    console.log(`\nThe diff could not be read, so no line was looked at for text addressed to an AI agent.`);
    return;
  }
  const where = text.messagesRead ? "line or commit message" : "line";
  if (!text.citations.length) {
    console.log(`\nNo added ${where} matches the short list of phrases addressed to an AI agent. A reworded`);
    console.log(`instruction is invisible here${text.messagesRead ? "" : ", and commit messages are read only with --since"}.`);
  } else {
    console.log(`\nText addressed to an AI agent, not a person (${text.citations.length}) — read each as the next agent will:\n`);
    printCitations(text.citations);
    console.log(`\nA match is not an attack. A test of an injection filter has to contain one, and a doc about`);
    console.log(`prompt injection quotes the phrases. What it is decides whether it stays.`);
  }
}

if (args.json) {
  if (left) r.notRead = { edited: left.edited, untracked: left.untracked };
  console.log(JSON.stringify(r, null, 2));
  process.exit(0);
}
if (leftLines.length) console.log(`\n${leftLines.join("\n")}`);
if (risk) console.log(`\n${riskLines(risk).join("\n")}`);
if (r.prBody && !r.prBody.section) {
  console.log(`\nThe pull request body has no "${PR_HEADING}" section, which ${r.prBody.template} asks for. It says`);
  console.log("whether an agent wrote the change, and what a person ran themselves.");
}

if (!r.hasContextLayer) {
  // The honest answer, and an actionable one: there is nothing to review against yet.
  console.log(`\nThis repo has no context layer — no AGENTS.md, CONTEXT.md or ADRs.`);
  console.log(`There is nothing to review the change against. Run /setup-repo to add one.`);
  // The lines below are read from the diff and need no context layer.
  printLinesNotRead();
  printLoweredBar();
  printAddedLines();
  process.exit(0);
}

console.log(`\nChanged (${r.changed.length}):`);
for (const c of r.changed.slice(0, 12)) console.log(`  ${c}`);
if (r.changed.length > 12) console.log(`  ... and ${r.changed.length - 12} more`);

if (r.unknown.length) {
  console.log(`\nNot in the index (${r.unknown.length}) — new, ignored, or a typo:`);
  for (const u of r.unknown) console.log(`  ${u}`);
}

console.log(`\nDocuments governing this change, nearest scope first:\n`);
for (const b of r.briefs) {
  console.log(`  ${b.path}`);
  console.log(`      scope: ${b.scope} · covers ${b.covers.length} changed file${b.covers.length === 1 ? "" : "s"}`);
}
if (!r.briefs.length) console.log(`  (none — no AGENTS.md sits at or above these files)`);

if (r.glossary.length) {
  console.log(`\nGlossary terms this change is working in:`);
  console.log(`  ${r.glossary.join(" · ")}`);
}

if (r.stale.length) {
  console.log(`\nDocuments that NAME something this change touched — re-read these:\n`);
  for (const s of r.stale) {
    console.log(`  ${s.path}  (${s.total} mention${s.total === 1 ? "" : "s"})`);
    for (const m of s.mentions.slice(0, 4)) console.log(`      :${m.line}  ${m.text}`);
    if (s.total > s.mentions.slice(0, 4).length) console.log(`      ...`);
  }
  console.log(`\nA mention is not a defect — it is where one would hide. This repo has shipped`);
  console.log(`"Coverage uses two signals" while it used three, and a pointer to mcp/lib/scrub.js`);
  console.log(`months after scrub moved to core/. Neither broke a test; both misled the next reader.`);
} else {
  console.log(`\nNo context document names any of these files.`);
  console.log(`That is not proof the docs are still right — only that none of them says the file's`);
  console.log(`name. A rule described in prose, without naming a path, is invisible here.`);
}

printLinesNotRead();
printLoweredBar();
printAddedLines();
