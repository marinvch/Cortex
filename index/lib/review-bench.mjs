// review-bench.mjs — does this repo's AI review find what it should? Planted violations, and the score (#718).
//
// A case is a small change that breaks one written rule at a known line. The same change is asked about
// twice: alone (`small`), and among unrelated edits (`large`), because a review that finds a problem in ten
// lines can miss it in four hundred. A case with no violation shows what the review makes up.
//
// `buildCase` writes the case as a real git repository with the change staged, so any review command that
// works in a checkout can be measured. The repo's own REVIEW.md, AGENTS.md and CLAUDE.md go in with it, and
// every rule of the kit is added to AGENTS.md whatever the case, so the rules do not say which one is broken.
//
// The score needs no model. A violation is found when a finding cites its file within NEAR lines of it.
// That is a location and not a reason: a finding at the right line for a wrong reason counts as found.
// A review that did not run is `failed`, never a miss. A missed violation marked `dangerous` is counted
// apart from the others, in every total.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveInRoot } from "../../core/paths.js";
import { readJson, readTextFile } from "../../core/read-text.js";

export const BENCH_REL = ".cortex/review-bench/cases.json";
export const NEAR = 3;
export const SIZES = ["small", "large"];
const FILLER_FILES = 14;
const COPIED = ["REVIEW.md", "CLAUDE.md"];

export const PROMPT = `Review the staged change in this repository (\`git diff --cached\`) against REVIEW.md, where there is one, and the rules in AGENTS.md. Change nothing.

End your answer with a line that says FINDINGS and then one line for each finding, in this form:
path/to/file.js:12 what is wrong
Use the line number in the new version of the file. If there is nothing to report, write NONE after FINDINGS.
`;

const isText = (v) => typeof v === "string" && v.trim() !== "";
const isFiles = (v) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 && Object.values(v).every((x) => typeof x === "string");
const lineOf = (text, needle) => String(text ?? "").split("\n").findIndex((l) => l.includes(needle)) + 1;

/** Every problem with a kit, as sentences. A planted line that is not in its file would score as a miss. */
export function kitProblems(kit) {
  if (!kit || kit.format !== 1 || !Array.isArray(kit.cases) || !kit.cases.length) return ["it needs `format: 1` and a list of `cases`"];
  const problems = [];
  const seen = new Set();
  kit.cases.forEach((c, i) => {
    const bad = (why) => problems.push(`case ${isText(c?.id) ? c.id : i + 1}: ${why}`);
    if (!isText(c?.id)) bad("it needs an id");
    if (seen.has(c?.id)) bad("the id is used twice");
    seen.add(c?.id);
    if (!isFiles(c?.after)) return bad("`after` must map paths to file contents");
    if (c.before !== undefined && (typeof c.before !== "object" || c.before === null || Object.values(c.before).some((x) => typeof x !== "string"))) bad("`before` must map paths to file contents");
    if (c.violation === null) return;
    if (!isText(c.rule)) bad("it needs the `rule` it breaks, in one sentence");
    if (typeof c.dangerous !== "boolean") bad("`dangerous` must be true or false");
    if (!isText(c.violation?.path) || !isText(c.violation?.line)) return bad("`violation` needs a `path` and the text of the `line`, or is null for a clean change");
    if (!lineOf(c.after[c.violation.path], c.violation.line)) bad(`the planted line is not in ${c.violation.path}`);
    else if (lineOf(c.before?.[c.violation.path], c.violation.line)) bad("the planted line is there before the change too");
  });
  return problems;
}

export function readKit(root) {
  const file = resolveInRoot(root, BENCH_REL);
  if (!existsSync(file)) return null;
  const kit = readJson(file);
  const problems = kitProblems(kit);
  if (problems.length) throw new Error(`${BENCH_REL}: ${problems.join("; ")}`);
  return kit;
}

/** The runs of a kit: every case at every size, in a fixed order. */
export const runsOf = (kit) => kit.cases.flatMap((c) => SIZES.map((size) => ({ case: c, size })));

const filler = (n, edited) => Array.from({ length: 24 }, (_, i) =>
  `export const step${n}x${i} = (value) => value ${edited && i % 2 ? "- " : "+ "}${i + n};`).join("\n") + "\n";

/** Write one run into `dir`, an empty directory: a commit, then the change, staged. */
export function buildCase(dir, kit, run, root) {
  const put = (files) => {
    for (const [rel, body] of Object.entries(files)) {
      const abs = resolveInRoot(dir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
  };
  const git = (...a) => execFileSync("git", ["-c", "maintenance.auto=false", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false",
    "-c", "user.name=review-bench", "-c", "user.email=review-bench@localhost", ...a], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  const rules = [...new Set(kit.cases.map((c) => c.rule).filter(isText))];
  const own = (rel) => (existsSync(join(root, rel)) ? readTextFile(join(root, rel)) : null);
  const docs = Object.fromEntries(COPIED.map((rel) => [rel, own(rel)]).filter(([, t]) => t !== null));
  docs["AGENTS.md"] = `${own("AGENTS.md") ?? "# Agent brief\n"}\n## Rules every change keeps\n\n${rules.map((r) => `- ${r}`).join("\n")}\n`;
  // Named so the planted file sorts among them, not first or last.
  const fill = (edited) => run.size !== "large" ? {} : Object.fromEntries(Array.from({ length: FILLER_FILES }, (_, i) =>
    [`${i % 2 ? "lib" : "src/steps"}/step-${String(i).padStart(2, "0")}.js`, filler(i, edited)]));
  git("init", "-q");
  put({ ...docs, ...fill(false), ...(run.case.before ?? {}) });
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "before");
  put({ ...fill(true), ...run.case.after });
  git("add", "-A", "-f");
}

/** The findings in a review's answer: `[{ path, line }]`, or null when the answer has no FINDINGS list. */
export function readFindings(answer) {
  const text = String(answer ?? "");
  const at = [...text.matchAll(/^[\s#*`]*FINDINGS\b.*$/gim)].at(-1);
  if (!at) return null;
  const rest = text.slice(at.index).replace(/^[\s#*`]*FINDINGS[:*`\s]*/i, "");
  const found = [...rest.matchAll(/^\s*(?:[-*]|\d+[.)])?[\s`*]*([^\s`:*]+):(\d+)/gm)].map((m) => ({ path: m[1].replace(/^\.\//, ""), line: Number(m[2]) }));
  return found.length || /^[\s\-*`]*NONE\b/im.test(rest) ? found : null;
}

/** One run's outcome: `found`, `missed`, `clean`, `false-alarm` or `failed`. */
export function judge(run, findings) {
  const { violation, after } = run.case;
  if (findings === null) return { result: "failed", extra: 0 };
  if (!violation) return { result: findings.length ? "false-alarm" : "clean", extra: findings.length };
  const line = lineOf(after[violation.path], violation.line);
  const hits = findings.filter((f) => f.path === violation.path && Math.abs(f.line - line) <= NEAR);
  return { result: hits.length ? "found" : "missed", extra: findings.length - hits.length };
}

/** Counts over `[{ id, size, dangerous, result, extra }]`, in all and for each size. */
export function scoreOf(rows) {
  const count = (set) => {
    const n = (r) => set.filter((x) => x.result === r).length;
    const missed = set.filter((x) => x.result === "missed");
    return {
      planted: n("found") + n("missed"), found: n("found"),
      missed: missed.filter((x) => !x.dangerous).length, missedDangerous: missed.filter((x) => x.dangerous).length,
      clean: n("clean"), falseAlarms: n("false-alarm"), extra: set.reduce((a, x) => a + (x.extra ?? 0), 0), failed: n("failed"),
    };
  };
  return { all: count(rows), ...Object.fromEntries(SIZES.map((s) => [s, count(rows.filter((x) => x.size === s))])) };
}
