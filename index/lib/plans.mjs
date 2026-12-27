// plans.mjs — the specs and plans of a repo, and the two lines a check can follow out of them.
//
// - A criterion carries an ID, `AC-<slug>-<n>`, and a test names it (#737, `traceCriteria`).
// - A spec or plan says what it was built on, `Built on: intent/<name>.md @ <commit>` (#738,
//   `staleReport`), and git says whether that intent changed since.
//
// The files are read off the disk, not from the index: a team may keep its plans out of git (ADR 0027),
// and the index holds what git does. Text in a code fence is an example, never a criterion or a line.
//
// Both report and neither judges. An ID in a test's name or comment says somebody tied the two together,
// not that the test proves the criterion.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gitReader } from "./changed.mjs";
import { byText } from "./order.mjs";
import { readTextFile } from "../../core/read-text.js";

/** Where Cortex's rituals, its Project manager and Superpowers write. `intent/` holds criteria too. */
export const PLAN_DIRS = ["docs/specs", "docs/plans", "docs/superpowers/specs", "docs/superpowers/plans"];
export const INTENT_DIR = "intent";

function markdownUnder(root, dir) {
  try {
    return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && /\.md$/i.test(e.name))
      .map((e) => `${dir}/${join(e.parentPath, e.name).slice(join(root, dir).length + 1).replaceAll("\\", "/")}`);
  } catch {
    return [];
  }
}

const filesOf = (root, dirs) => dirs.flatMap((d) => markdownUnder(root, d)).sort(byText);

/** Each line of `text` outside a code fence, as `[number, line]`. */
function proseLines(text) {
  let fence = null;
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (f && f[0] === fence[0] && f.length >= fence.length) fence = null;
    } else if (f) fence = f;
    else out.push([i + 1, line]);
  });
  return out;
}

const readAt = (root, rel) => {
  try {
    return readTextFile(join(root, rel));
  } catch {
    return null;
  }
};

// --- criteria --------------------------------------------------------------------------------------

const CRITERION = /(?<![A-Za-z0-9_-])AC-[a-z0-9]+(?:-[a-z0-9]+)*-\d+(?![A-Za-z0-9_]|-[A-Za-z0-9])/gi;
// The same ID in either case. A test name in a language without hyphens keeps the ID in its text.
const idOf = (raw) => `AC-${raw.slice(3).toLowerCase()}`;

/**
 * Every criterion against the tests that name it: `{ criteria, uncovered, undefined, plans, tests, unread }`.
 * A criterion is `{ id, at, tests }`, `at` being the first `file:line` that holds it and `tests` each
 * `file:line` that cites it. `undefined` holds IDs a test cites and no plan defines.
 */
export function traceCriteria(root, index) {
  const plans = filesOf(root, [INTENT_DIR, ...PLAN_DIRS]);
  const tests = index.files.filter((f) => f.isTest).map((f) => f.path).sort(byText);
  const unread = [];
  const found = (rel, lines) => {
    const text = readAt(root, rel);
    if (text === null) {
      unread.push(rel);
      return [];
    }
    return lines(text).flatMap(([n, line]) => [...line.matchAll(CRITERION)].map((m) => ({ id: idOf(m[0]), at: `${rel}:${n}` })));
  };
  const criteria = new Map();
  for (const p of plans) for (const { id, at } of found(p, proseLines)) if (!criteria.has(id)) criteria.set(id, { id, at, tests: [] });
  const undef = new Map();
  for (const t of tests) {
    for (const { id, at } of found(t, (s) => s.split(/\r?\n/).map((l, i) => [i + 1, l]))) {
      if (criteria.has(id)) criteria.get(id).tests.push(at);
      else undef.set(id, [...(undef.get(id) ?? []), at]);
    }
  }
  const slug = (id) => id.slice(0, id.lastIndexOf("-"));
  const natural = (a, b) => byText(slug(a.id), slug(b.id)) || Number(a.id.slice(slug(a.id).length + 1)) - Number(b.id.slice(slug(b.id).length + 1));
  const all = [...criteria.values()].sort(natural);
  return {
    criteria: all,
    uncovered: all.filter((c) => !c.tests.length),
    undefined: [...undef].map(([id, at]) => ({ id, at })).sort(natural),
    plans: plans.length,
    tests: tests.length,
    unread,
  };
}

// --- provenance ------------------------------------------------------------------------------------

// Bold, a list mark or code spans around the parts are how people write such a line.
const BUILT_ON = /^\s*(?:[-*>]\s+)?[*_]*Built on:?[*_]*:?\s*(.*)$/i;
const NAMED = /^`?((?:\.\/)?intent\/[^`@]*?\.md)`?\s*@\s*`?([0-9a-f]{7,40})`?(?![0-9a-z])/i;
const TOP = 40; // lines. "At the top": below that, a sentence that starts this way is prose

/** The provenance lines of one spec or plan: `[{ line, intent, commit }]`, `intent` null when unreadable. */
export function builtOn(text) {
  const out = [];
  for (const [line, raw] of proseLines(text)) {
    if (line > TOP) break;
    const m = BUILT_ON.exec(raw);
    if (!m) continue;
    const named = NAMED.exec(m[1].trim());
    out.push({ line, intent: named && !named[1].split("/").includes("..") ? named[1].replace(/^\.\//, "") : null, commit: named?.[2].toLowerCase() ?? null });
  }
  return out;
}

// What git says about one intent since one commit. Contents are compared first, so an edit that was taken
// back is not a change; the log then names the commit to read up to.
function sinceCommit(run, intent, commit) {
  const unknown = (why) => ({ state: "unknown", why });
  const ask = (...a) => run(["--literal-pathspecs", ...a]);
  const base = ask("rev-parse", "-q", "--verify", `${commit}^{commit}`);
  if (base.error) return unknown(`this clone has no commit ${commit}`);
  if (ask("cat-file", "-e", `${commit}:./${intent}`).error) return unknown(`${intent} is not in commit ${commit}`);
  const committed = ask("diff", "--name-only", commit, "HEAD", "--", intent);
  const now = ask("diff", "--name-only", commit, "--", intent);
  if (committed.error || now.error) return unknown(committed.error ?? now.error);
  if (!now.out.trim()) return { state: "current" };
  if (!committed.out.trim()) return { state: "stale", range: `${commit}..`, why: `${intent} has edits that are not committed` };
  const last = ask("log", "-1", "--format=%h", "HEAD", "--", intent);
  return { state: "stale", range: `${commit}..${(last.out ?? "").trim() || "HEAD"}`, why: `${intent} changed since` };
}

/**
 * Each spec and plan against the intent it was built on: `[{ path, line, intent, commit, state, range, why }]`
 * with `state` `stale`, `current` or `unknown`. A file with no provenance line is `unknown`, because
 * nothing says what it was built on.
 */
export function staleReport(root, { git = gitReader(root) } = {}) {
  const asked = new Map();
  const answer = (intent, commit) => {
    const key = `${intent}\0${commit}`;
    if (!asked.has(key)) asked.set(key, sinceCommit(git, intent, commit));
    return asked.get(key);
  };
  const row = (path, b, a) => ({ path, line: b?.line ?? null, intent: b?.intent ?? null, commit: b?.commit ?? null, state: a.state, range: a.range ?? null, why: a.why ?? null });
  return filesOf(root, PLAN_DIRS).flatMap((path) => {
    const text = readAt(root, path);
    if (text === null) return [row(path, null, { state: "unknown", why: "the file could not be read" })];
    const lines = builtOn(text);
    if (!lines.length) return [row(path, null, { state: "unknown", why: "no Built on line" })];
    return lines.map((b) => row(path, b, b.intent ? answer(b.intent, b.commit) : { state: "unknown", why: "its Built on line does not read as intent/<name>.md @ <commit>" }));
  });
}

/** One stale row as a line for a person. */
export const staleLine = (s) => `${s.path}:${s.line}  ${s.why}: git diff ${s.range.replace(/\.\.$/, "")} -- ${s.intent}`;
