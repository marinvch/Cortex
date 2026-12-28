// risk-tiers.mjs — which risk tier a change touches, read from the table the team wrote (#732).
//
// The table is `## Risk tiers` in the root AGENTS.md: glob | tier | reason. The tier of a change is the
// highest tier of any row that matches any changed path, and the answer always cites the row. A path no
// row matches is tier 1. Those paths are listed, because "nobody tiered this" and "a person called this
// tier 1" are different facts, and only the first one means the table may lack a row.
//
// It changes what is shown, never an exit code: requiring a second approver is branch protection's job.
//
// Globs are matched here rather than turned into a RegExp, because the table is text from the repo and a
// crafted glob must not hang a review. `*` and `?` stay inside one path segment, `**` crosses them,
// `{a,b}` is either, a trailing `/` is everything under a directory, a glob with no `/` matches a name at
// any depth, and a leading `/` pins it to the root. Case counts, as it does to git.
//
// A row that cannot be used is returned in `malformed` and never guessed at: dropping it in silence
// would lower a tier the team set.
//
// `proposeTiers` drafts rows from paths, imports and coverage for /setup-repo to show. It writes nothing,
// and each row says what was found. No model.

import { join } from "node:path";
import { findSections } from "./section.mjs";
import { normalizeChangedPath } from "./changed.mjs";
import { categoryOf, detectLanguage, isTestData } from "./langs.mjs";
import { extractImports } from "./imports.mjs";
import { TOOLING_DIRS, commitsIn } from "./layers.mjs";
import { byText } from "./order.mjs";
import { readTextFile } from "../../core/read-text.js";

export const TIERS_AT = "AGENTS.md";
export const TIERS_HEADING = "Risk tiers";
export const REVIEWERS_HEADING = "Who reviews";

/** What each tier asks for where REVIEW.md does not say. The stamped REVIEW.md holds the same words. */
export const REVIEWERS = {
  1: "no human, once every check passes",
  2: "one human",
  3: "two humans, and the pull request says how to roll it back",
};

// --- globs -----------------------------------------------------------------------------------------

const MAX_ALTERNATIVES = 64;

/** `a/{b,c}` as `["a/b", "a/c"]`, or null when the braces do not pair or expand to too many. */
function expandBraces(glob) {
  const todo = [glob];
  const out = [];
  while (todo.length) {
    if (todo.length + out.length > MAX_ALTERNATIVES) return null;
    const g = todo.pop();
    const close = g.indexOf("}");
    const open = close === -1 ? g.indexOf("{") : g.lastIndexOf("{", close);
    if (open === -1 && close === -1) out.push(g);
    else if (open === -1 || close === -1) return null;
    else for (const alt of g.slice(open + 1, close).split(",")) todo.push(g.slice(0, open) + alt + g.slice(close + 1));
  }
  return out;
}

// Greedy wildcard matching with one point to go back to, so the time is bounded by the two lengths
// multiplied. `eq` compares one item, `star` says which items of the pattern match any run.
function wild(pattern, text, star, eq) {
  let p = 0, t = 0, back = -1, from = 0;
  while (t < text.length) {
    if (p < pattern.length && star(pattern[p])) { back = p++; from = t; }
    else if (p < pattern.length && eq(pattern[p], text[t])) { p++; t++; }
    else if (back !== -1) { p = back + 1; t = ++from; }
    else return false;
  }
  while (p < pattern.length && star(pattern[p])) p++;
  return p === pattern.length;
}

const segment = (glob, name) => wild([...glob], [...name], (c) => c === "*", (g, c) => g === "?" || g === c);

/** The `/`-separated patterns a glob stands for, or null for one that cannot be read. */
function compileGlob(glob) {
  const all = expandBraces(glob);
  if (!all) return null;
  return all.map((g) => {
    const rooted = g.startsWith("/");
    let s = g.replace(/^\.?\//, "");
    if (s.endsWith("/")) s += "**";
    if (!rooted && !s.includes("/")) s = `**/${s}`;
    return s.split("/").filter(Boolean);
  });
}

const matches = (patterns, path) => patterns.some((p) => wild(p, path.split("/"), (s) => s === "**", segment));

/** `(path) => boolean` for one glob, or null for a glob this cannot read (a bracket expression, unpaired braces). */
export function globMatcher(glob) {
  const patterns = glob.includes("[") ? null : compileGlob(glob);
  return patterns && ((path) => matches(patterns, path));
}

// --- the table -------------------------------------------------------------------------------------

/** The cells of one table line, `\|` kept as a character, or null for a line that is not a table row. */
function cellsOf(line) {
  const t = line.trim();
  if (!t.startsWith("|")) return null;
  return t.replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.replaceAll("\\|", "|").trim());
}

/** The table lines of every section under `heading`, outside code fences: `[{ line, cells }]`. */
function tableRows(text, heading) {
  const out = [];
  for (const s of findSections(text, heading)) {
    let fence = false;
    text.slice(s.start, s.end).split("\n").forEach((raw, i) => {
      if (/^ {0,3}(```|~~~)/.test(raw)) fence = !fence;
      const cells = fence ? null : cellsOf(raw);
      if (cells && !cells.every((c) => /^:?-+:?$/.test(c))) out.push({ line: s.line + i, cells });
    });
  }
  return out;
}

/**
 * The risk table in `text` (AGENTS.md, or null): `{ present, rows, malformed }`. A row is
 * `{ glob, tier, reason, line }`, a malformed one `{ line, text, why }`.
 */
export function readTiers(text) {
  const rows = [];
  const malformed = [];
  if (typeof text !== "string") return { present: false, rows, malformed };
  const sections = findSections(text, TIERS_HEADING);
  for (const { line, cells } of tableRows(text, TIERS_HEADING)) {
    const [rawGlob = "", rawTier = "", ...rest] = cells;
    if (/^`?globs?`?$/i.test(rawGlob)) continue;
    const glob = rawGlob.replace(/^`+|`+$/g, "").trim();
    const reason = rest.join(" | ").trim();
    const tier = /^(?:tier\s*)?([123])$/i.exec(rawTier.replace(/[`*]/g, "").trim());
    const patterns = glob ? compileGlob(glob) : null;
    const why = !glob ? "it names no glob"
      : /\{\{/.test(cells.join()) ? "it still holds a template placeholder"
      : !patterns ? "its glob has braces that do not pair, or too many alternatives"
      : !tier ? `its tier is "${rawTier}", not 1, 2 or 3`
      : !reason ? "it gives no reason"
      : null;
    if (why) malformed.push({ line, text: `| ${cells.join(" | ")} |`, why });
    else rows.push({ glob, tier: Number(tier[1]), reason, line });
  }
  if (sections.length && !rows.length && !malformed.length) {
    malformed.push({ line: sections[0].line, text: `## ${TIERS_HEADING}`, why: "the section holds no row" });
  }
  return { present: sections.length > 0, rows, malformed };
}

/**
 * The highest tier `files` touch: `{ tier, row, file, files, unmatched }`. `row` is the row that decided
 * it and `file` the first path it matched, both null when no row matched. `tier` is null, not 1, when
 * the table has no usable row: an answer from an unread table would be a guess.
 */
export function tierOf(table, files) {
  const rows = table.rows.map((r) => ({ row: r, patterns: compileGlob(r.glob) }));
  const best = (path) => rows.filter((r) => matches(r.patterns, path)).map((r) => r.row).sort((a, b) => b.tier - a.tier || a.line - b.line)[0] ?? null;
  const each = [...new Set(files)].sort(byText).map((path) => ({ path, row: best(path) }));
  const top = each.filter((e) => e.row).sort((a, b) => b.row.tier - a.row.tier || a.row.line - b.row.line || byText(a.path, b.path))[0];
  return {
    tier: rows.length ? top?.row.tier ?? 1 : null,
    row: top?.row ?? null,
    file: top?.path ?? null,
    files: each.map((e) => ({ path: e.path, tier: e.row?.tier ?? 1, line: e.row?.line ?? null })),
    unmatched: each.filter((e) => !e.row).map((e) => e.path),
  };
}

/** Who reviews `tier`, from REVIEW.md's `## Who reviews` table, else the default: `{ who, from }`. */
export function whoReviews(reviewText, tier) {
  if (tier === null) return null;
  for (const { cells, line } of typeof reviewText === "string" ? tableRows(reviewText, REVIEWERS_HEADING) : []) {
    if (Number(/^\W*(?:tier\s*)?([123])\b/i.exec(cells[0])?.[1]) === tier && cells[1]) return { who: cells[1], from: `REVIEW.md:${line}` };
  }
  return { who: REVIEWERS[tier], from: null };
}

const textAt = (root, rel) => {
  try {
    return readTextFile(join(root, rel));
  } catch {
    return null;
  }
};

/** Everything a surface prints about a change's tier, or null when the repo has no `## Risk tiers`. */
export function riskOf(root, files) {
  const table = readTiers(textAt(root, TIERS_AT));
  if (!table.present) return null;
  const paths = files.map((f) => normalizeChangedPath(f, root));
  const t = tierOf(table, paths);
  return { ...t, malformed: table.malformed, reviewers: whoReviews(textAt(root, "REVIEW.md"), t.tier), tableChanged: paths.includes(TIERS_AT) };
}

const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const some = (list, cap = 5) => list.slice(0, cap).join(", ") + (list.length > cap ? ` and ${list.length - cap} more` : "");

/** `riskOf` for a person. [] for a repo with no table, so its output is what it was. */
export function riskLines(risk) {
  if (!risk) return [];
  const out = [];
  if (risk.tier === null) out.push(`Risk tier: not known. No row of the Risk tiers table in ${TIERS_AT} can be used.`);
  else {
    out.push(`Risk tier: ${risk.tier}. Who reviews: ${risk.reviewers.who}${risk.reviewers.from ? ` (${risk.reviewers.from})` : ""}`);
    out.push(risk.row
      ? `  ${TIERS_AT}:${risk.row.line}  | ${risk.row.glob} | ${risk.row.tier} | ${risk.row.reason} |  matches ${risk.file}`
      : "  no row of the table matches any of these files, and a path in no row is tier 1");
    const code = risk.unmatched.filter((p) => categoryOf(detectLanguage(p)) === "code");
    if (code.length) out.push(`  ${count(code.length, "code file")} in no row: ${some(code)}. Add a row if a person should review ${code.length === 1 ? "it" : "them"}.`);
  }
  for (const m of risk.malformed) out.push(`  ${TIERS_AT}:${m.line} was not used, because ${m.why}. The tier may be higher: ${m.text}`);
  if (risk.tableChanged) out.push(`  This change edits ${TIERS_AT}, which holds the table. Check that it does not lower its own tier.`);
  return out;
}

// --- the proposal ----------------------------------------------------------------------------------

const AREAS = [
  { what: "authentication or security code", names: /^(auth|authn|authz|authentication|authorization|oauth2?|sso|security|permissions|iam|crypto)$/i, kinds: ["code"] },
  { what: "sign-in code", names: /^(sign-?in|sign-?up|log-?in|register)$/i, kinds: ["code"] },
  { what: "the database schema", names: /^schema$/i, kinds: ["config"], ext: /\.prisma$/i },
  { what: "database migrations", names: /^(migrations?|migrate)$/i, kinds: ["code", "schema"] },
  { what: "infrastructure as code", names: /^(terraform|infra|infrastructure|k8s|kubernetes|helm|pulumi|ansible|cloudformation)$/i, kinds: null },
];
const IAC_FILE = /\.(tf|bicep)$/i;
const DOCS_TREE = /(^|\/)(docs?|documentation)\//i;
const PAYMENT_SDK = /^(@stripe\/|stripe($|[/.])|com\.stripe\.|github\.com\/stripe\/|braintree|@paypal\/|paypal|@adyen\/|adyen|@mollie\/|mollie|razorpay|square($|\/)|squareup)/i;
// Asked first, so a file that names none of them is not scanned for imports. A tagged specifier
// (`import-scan.mjs`) carries its tag before a colon.
const PAYMENT_NAMES = /stripe|braintree|paypal|adyen|mollie|razorpay|square/i;
const untagged = (spec) => String(spec).replace(/^[a-z]+:/, "");
const CHURN = 5; // recent commits in one area before its missing tests are worth saying
const AREA_ROWS = 12;

const inScope = (f) => !f.vendored && !f.isTest && !isTestData(f.path) && !DOCS_TREE.test(f.path) && !TOOLING_DIRS.has(f.path.split("/")[0]);

/**
 * Rows to show for a repo with no table: `[{ glob, tier, reason, evidence }]`, tier 3 first.
 *
 * Tier 3 comes from what a path or an import says. Each top-level directory of code is then proposed at
 * tier 2, because a path in no row is tier 1, and tier 1 means no human looks. `text` (a
 * `repo-text.mjs` source) finds payment SDK imports and `untested` (a set of paths) is what coverage
 * found no test for; without them those facts are left out, not reported as absent.
 */
export function proposeTiers(index, { text = null, untested = null } = {}) {
  const files = (index?.files ?? []).filter(inScope);
  const rows = new Map();
  const add = (glob, tier, what, path) => {
    const r = rows.get(glob) ?? { glob, tier, what, paths: [] };
    r.paths.push(path);
    rows.set(glob, r);
  };
  for (const f of files) {
    const parts = f.path.split("/");
    const cat = categoryOf(f.lang ?? detectLanguage(f.path));
    const stem = parts.at(-1).split(".")[0];
    let hit = false;
    for (const a of AREAS) {
      if ((a.kinds && !a.kinds.includes(cat)) || (a.ext && !a.ext.test(f.path))) continue;
      const at = parts.slice(0, -1).findIndex((p) => a.names.test(p));
      if (at !== -1) add(`${parts.slice(0, at + 1).join("/")}/**`, 3, a.what, f.path);
      else if (a.kinds?.length === 1 && a.names.test(stem)) add(f.path, 3, a.what, f.path);
      else continue;
      hit = true;
      break;
    }
    if (!hit && IAC_FILE.test(f.path)) {
      add(parts.length > 1 ? `${parts.slice(0, -1).join("/")}/**` : `/*.${f.path.split(".").pop()}`, 3, "infrastructure as code", f.path);
      hit = true;
    }
    if (hit || cat !== "code" || !text) continue;
    const body = text.read(f.path);
    const sdk = body && PAYMENT_NAMES.test(body) ? extractImports(body, f.lang ?? detectLanguage(f.path)).map(untagged).find((s) => PAYMENT_SDK.test(s)) : null;
    if (sdk) add(f.path, 3, `imports the payment SDK ${sdk}`, f.path);
  }
  const high = [...rows.values()].sort((a, b) => byText(a.glob, b.glob)).map((r) => ({
    glob: r.glob, tier: 3, reason: r.what, evidence: r.glob === r.paths[0] ? r.what : `${count(r.paths.length, "file")}, such as ${r.paths.sort(byText)[0]}`,
  }));

  const areas = new Map();
  for (const f of files) {
    if (categoryOf(f.lang ?? detectLanguage(f.path)) !== "code") continue;
    const top = f.path.includes("/") ? `${f.path.split("/")[0]}/**` : `/${f.path}`;
    if (rows.has(top)) continue; // proposed at tier 3 already
    const a = areas.get(top) ?? { glob: top, code: 0, untested: 0, missing: [] };
    a.code++;
    if (untested?.has(f.path)) { a.untested++; a.missing.push(f); }
    areas.set(top, a);
  }
  for (const a of areas.values()) a.commits = commitsIn(index.stats, a.glob.replace(/\/\*\*$/, ""), a.missing);
  const mid = [...areas.values()].sort((a, b) => b.commits - a.commits || b.code - a.code || byText(a.glob, b.glob)).slice(0, AREA_ROWS).map((a) => {
    const churny = a.untested > 0 && a.commits > CHURN;
    return {
      glob: a.glob, tier: 2,
      reason: churny ? "changes often, and much of it has no test" : "product code",
      evidence: count(a.code, "code file") + (churny ? `, ${a.untested} with no test found, changed in ${count(a.commits, "commit")}` : ""),
    };
  });
  return [...high, ...mid];
}

/** The section `/setup-repo` shows and, on a yes, appends to AGENTS.md. */
export function tiersBlock(rows) {
  const cell = (s) => String(s).replaceAll("|", "\\|");
  return [
    `## ${TIERS_HEADING}`, "",
    "How risky a change to a path is. A change takes the highest tier it touches, and a path in no row is",
    `tier 1. \`REVIEW.md\` § ${REVIEWERS_HEADING} says what each tier asks for.`, "",
    "| glob | tier | reason |", "|---|---|---|",
    ...rows.map((r) => `| \`${cell(r.glob)}\` | ${r.tier} | ${cell(r.reason)} |`), "",
  ].join("\n");
}

/** Whether AGENTS.md already holds the table. For the loop row, which reads no more than that. */
export function hasTiers(root) {
  return readTiers(textAt(root, TIERS_AT)).present;
}
