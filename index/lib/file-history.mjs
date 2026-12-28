// file-history.mjs — what git already knows about a file: what was fixed in it, and what usually changes with it (#769).
//
// The import graph says who depends on a file. It cannot say that the last fixes all landed there, or that
// eight of its ten changes also touched a mail template no import leads to. Both are in the log.
//
// ## What this may claim
//
// - **A fix is a commit whose subject says so.** The subject is all that is read. A repo that writes "update cart"
//   for a bug has fixes this cannot see, so a count is a floor and none found is not "never broke".
// - **A companion is a count, not a rule**: "in 8 of its last 10 commits". It names files to look at. It never says one is missing.
// - **A commit that touches many files says nothing about any two of them.** Those over `MAX_COMMIT_FILES` make no
//   pairs, and the report says how many there were.
//
// Read from git when asked, not stored in the index: the log moves with every commit, and an index that held it
// would be stale by the next one. No clock: the window is a number of commits.

import { gitReader } from "./changed.mjs";
import { byText } from "./order.mjs";

/** How far back the log is read. */
export const MAX_COMMITS = 5000;
/** Above this many files a commit is a rename, a format pass or an import, and makes no pairs. */
export const MAX_COMMIT_FILES = 30;
/** When a companion is worth naming. Chosen by a replay on public repositories: index/AGENTS.md has the numbers. */
export const COMPANION = { together: 4, share: 0.6, lift: 3, recent: 40 };

const FIX = /\b(?:fix|fixe[sd]|fixing|bug|bugs|bugfix|hotfix|regression|crash|crashe[sd]|crashing)\b/i;
const REVERT = /^revert\b/i;
// A conventional type that says the product did not change, and fixes that repair prose or layout.
const OTHER_TYPE = /^(?:docs?|style|test|tests|chore|ci|build|refactor|feat)(?:\([^)]*\))?!?:/i;
const COSMETIC = /\b(?:typos?|spelling|grammar|lint|linting|linter|format|formatting|whitespace|indentation|comments?|wording|styleci)\b/i;

/** Whether a commit subject says it repaired behaviour. */
export const isFix = (subject) => REVERT.test(subject) || (FIX.test(subject) && !OTHER_TYPE.test(subject) && !COSMETIC.test(subject));

/**
 * The log as `[{ hash, date, subject, files }]`, newest first, each file under the name it has **now**: walking back
 * past a rename, the old name counts as the new one. A path added again later is a new file, so its earlier life
 * is not counted.
 */
export function parseLog(out) {
  const commits = [];
  const now = new Map(); // old name → today's name, for the commits older than the rename
  const tokens = String(out ?? "").split("\0");
  let c = null;
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i].replace(/^\n+/, "");
    if (t.startsWith("\x01")) {
      const [head, rest = ""] = t.slice(1).split("\x03");
      const [hash, date, ...subject] = head.split("\x02");
      c = { hash, date, subject: subject.join(" ").replace(/\p{Cc}+/gu, " "), files: [] };
      commits.push(c);
      t = rest.replace(/^\n+/, "");
    }
    if (!c || !/^[A-Z]\d*$/.test(t)) continue;
    const called = (p) => (now.has(p) ? now.get(p) : p);
    if (t[0] === "R" || t[0] === "C") {
      const from = tokens[++i];
      const to = called(tokens[++i]);
      if (to) c.files.push(to);
      if (t[0] === "R") now.set(from, to);
    } else {
      const p = tokens[++i];
      const name = called(p);
      if (name) c.files.push(name);
      if (t === "A") now.set(p, null); // anything older at this path was another file
    }
  }
  return commits.filter((x) => x.files.length);
}

/** `{ commits, shallow }` up to `rev`, or `{ error }` when git could not say. */
export function readHistory(root, { rev = "HEAD", git = gitReader(root) } = {}) {
  const log = git(["log", "--no-merges", `--max-count=${MAX_COMMITS}`, "-M", "--name-status", "-z", "--relative", "--format=%x01%h%x02%cs%x02%s%x03", rev, "--"]);
  if (log.error) return { error: log.error };
  return { commits: parseLog(log.out), shallow: git(["rev-parse", "--is-shallow-repository"]).out?.trim() === "true" };
}

/** The fixes that touched any of `changed`, newest first: `[{ hash, date, subject, files }]`. */
export function fixesOf(commits, changed) {
  const mine = new Set(changed);
  return commits.filter((c) => isFix(c.subject)).map((c) => ({ ...c, files: c.files.filter((f) => mine.has(f)) })).filter((c) => c.files.length);
}

/**
 * The files that usually land in the same commit as one of `changed`, and are not in it:
 * `[{ path, with, together, of }]`, strongest first. `lift` leaves out a file that is in most commits anyway, such as a
 * changelog: it goes with everything, so it says nothing about this file.
 */
export function companionsOf(commits, changed, { exists = () => true, limits = COMPANION } = {}) {
  const paired = commits.filter((c) => c.files.length <= MAX_COMMIT_FILES);
  const mine = new Set(changed);
  const total = new Map();
  for (const c of paired) for (const f of new Set(c.files)) total.set(f, (total.get(f) ?? 0) + 1);
  const best = new Map();
  for (const seed of mine) {
    // Its latest commits only: what a team did together two years ago may be a habit it has dropped.
    const own = paired.filter((c) => c.files.includes(seed)).slice(0, limits.recent);
    const of = own.length;
    if (of < limits.together) continue;
    const together = new Map();
    for (const c of own) for (const f of new Set(c.files)) if (!mine.has(f)) together.set(f, (together.get(f) ?? 0) + 1);
    for (const [path, n] of together) {
      const share = n / of;
      if (n < limits.together || share < limits.share || share < limits.lift * (total.get(path) / paired.length) || !exists(path)) continue;
      const had = best.get(path);
      if (!had || share > had.together / had.of || (share === had.together / had.of && n > had.together)) best.set(path, { path, with: seed, together: n, of });
    }
  }
  return [...best.values()].sort((a, b) => b.together / b.of - a.together / a.of || b.together - a.together || byText(a.path, b.path));
}

/**
 * What the log says about a change set. `since` is the ref the change starts from: its own commits are not its past.
 * `{ error }` when git could not answer, which is not the same as a file with no history.
 */
export function historyOf(root, changed, { since = null, exists, git = gitReader(root) } = {}) {
  const base = since ? git(["merge-base", since, "HEAD"]) : null;
  const rev = !since ? "HEAD" : base.error ? since : base.out.trim();
  const h = readHistory(root, { rev, git });
  if (h.error) return { error: h.error };
  return {
    commits: h.commits.length,
    shallow: h.shallow,
    truncated: h.commits.length >= MAX_COMMITS,
    tooWide: h.commits.filter((c) => c.files.length > MAX_COMMIT_FILES).length,
    fixes: fixesOf(h.commits, changed),
    companions: companionsOf(h.commits, changed, { exists }),
  };
}
