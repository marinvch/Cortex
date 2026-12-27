// What changed, and whether we could tell.
//
// `cortex-impact.mjs` and `cortex-review.mjs` each carried their own copy of this: staged first,
// falling back to the worktree when nothing is staged; `<ref>...HEAD` falling back to a bare ref;
// dedupe. Twenty lines, line for line the same — except that one of them had `maxBuffer` and the
// other did not, so a fix landed in one copy and not the other.
//
// That divergence is a live bug rather than an untidiness. `execFileSync` throws when git's output
// exceeds the 1 MB default, both copies turn a throw into `null`, and `null` becomes an empty change
// set — so a wide `--since` on a long-lived repo made `/change-impact` print "nothing to analyse",
// in the one command whose stated contract is that a confident total tells someone to stop looking.
//
// So the module owns three things, and the third is the point:
//
//   1. the git invocation, with one buffer size;
//   2. the fallback chains, in one place;
//   3. the difference between "git returned nothing" and "git could not answer".
//
// Those two are different facts and no caller could previously tell them apart. They are separate
// fields in the return, not a repaired internal, because the honest report is different in each
// case: an empty diff means the working tree is clean, and a failure means the change set is
// unknown — and a floor computed from an unknown change set is not a floor.

import { execFileSync } from "node:child_process";
import { isAbsolute, relative } from "node:path";
import { byText } from "./order.mjs";

/**
 * 64 MB. `git log -M --name-status` over the whole history of a long-lived repo runs to tens of
 * megabytes, and the 1 MB default turns that into a throw — which used to read as "git recorded no
 * renames". Big enough that the remaining failures are real git errors rather than plumbing.
 */
export const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * How every list of paths is asked for. `-z`, because without it git prints a name outside ASCII
 * quoted and in octal, which matches nothing in the index. `--relative`, because git names a changed
 * file from the top of the checkout, and the root Cortex was given may be one app inside it.
 */
export const NAME_ARGS = ["--name-only", "-z", "--relative"];

/** The paths in `-z` output. */
export const zPaths = (out) => String(out ?? "").split("\0").filter(Boolean);

// The text of a diff cannot be asked for with `-z`, so the person's own git settings are answered
// instead: no octal in a header, and the `a/` and `b/` its readers strip.
const PLAIN = ["-c", "core.quotePath=false", "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "-c", "diff.srcPrefix=a/", "-c", "diff.dstPrefix=b/"];

/** A path as git C-quotes it (`"src/\\320\\277.js"`), read back. Any other string is returned as it is. */
export function unquotePath(p) {
  if (!/^".*"$/s.test(p)) return p;
  const named = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  const bytes = [];
  for (const m of p.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)) {
    if (m[1]) bytes.push(parseInt(m[1], 8));
    else if (m[2]) bytes.push(named[m[2]] ?? m[2].charCodeAt(0));
    else bytes.push(...Buffer.from(m[3], "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * A git runner bound to a root: `argv → { out }` or `{ error }`.
 *
 * Never throws, and never returns a bare null — the caller has to look at which field it got, so
 * "no output" cannot be written in the same shape as "no answer". stderr is captured rather than
 * discarded so the error can say *why*; `fatal: bad revision 'HEAD~99'` is a sentence the user can
 * act on, and the previous `stdio: [..., "ignore"]` threw it away.
 */
export function gitReader(root) {
  return (argv) => {
    try {
      return {
        out: execFileSync("git", [...PLAIN, ...argv], {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer: GIT_MAX_BUFFER,
        }),
      };
    } catch (e) {
      const stderr = String(e.stderr ?? "").trim();
      return { error: (stderr || String(e.message ?? "git failed")).split("\n")[0] };
    }
  };
}

/**
 * The set of paths a caller asked about.
 *
 * `{ paths, staged, since }` are additive: explicit paths, plus the staged/worktree diff, plus the
 * diff since a ref. Returns `{ files, failures }` where `failures` names the SOURCE that could not
 * be resolved, not every attempt — a first probe that the fallback recovers from is not a failure,
 * and reporting it would cry wolf on every ordinary run.
 *
 * `git` is injectable so this stays testable without building a repository for every branch. The
 * real behaviour still earns a test against a real git fixture; a stub agrees with whatever the
 * person who wrote it believed.
 */
export function changedFiles(root, { paths = [], staged = false, since = null, git = null } = {}) {
  const run = git ?? gitReader(root);
  const files = [...paths];
  const failures = [];
  const push = (out) => files.push(...zPaths(out));

  if (staged) {
    // Staged first, falling back to the worktree when nothing is staged: someone mid-edit asking
    // "what does this touch" means their working tree, and an empty answer would read as
    // "nothing depends on this".
    const cached = run(["diff", "--cached", ...NAME_ARGS]);
    if (!cached.error && cached.out.trim()) {
      push(cached.out);
    } else {
      const worktree = run(["diff", ...NAME_ARGS]);
      if (worktree.error) failures.push({ source: "--staged", error: cached.error ?? worktree.error });
      else push(worktree.out);
    }
  }

  if (since) {
    // `a...b` is the merge-base diff and is what a reviewer means by "since"; a bare ref is the
    // fallback for the cases where three dots has no merge base to work from.
    const merge = run(["diff", ...NAME_ARGS, `${since}...HEAD`]);
    if (!merge.error) {
      push(merge.out);
    } else {
      const direct = run(["diff", ...NAME_ARGS, since]);
      if (direct.error) failures.push({ source: `--since ${since}`, error: direct.error });
      else push(direct.out);
    }
  }

  return { files: [...new Set(files)], failures };
}

/**
 * What `--staged` left out: `{ edited, untracked, failures }`. `edited` holds the tracked files with
 * changes that are not staged, when something else is (with nothing staged, `changedFiles` read
 * them). `untracked` is what git has never seen, which no diff shows; a directory of nothing else is
 * one row, `new/`. `known` holds names the caller has already, for one that works from names alone.
 */
export function unreadChanges(root, { git = null, known = [] } = {}) {
  const run = git ?? gitReader(root);
  const failures = [];
  const ask = (argv) => {
    const r = run(argv);
    if (r.error) failures.push({ source: "what is not staged", error: r.error });
    return zPaths(r.out);
  };
  const have = new Set(known);
  const edited = ask(["diff", "--cached", ...NAME_ARGS]).length ? ask(["diff", ...NAME_ARGS]) : [];
  const untracked = ask(["ls-files", "--others", "--exclude-standard", "--directory", "--no-empty-directory", "-z"]);
  const left = (list) => list.filter((p) => !have.has(p)).sort(byText);
  return { edited: left(edited), untracked: left(untracked), failures: failures.slice(0, 1) };
}

/** `unreadChanges` for a person, or [] when there is nothing to say. */
export function unreadChangeLines({ edited, untracked }, cap = 12) {
  const rows = edited.length ? [...edited, ...untracked.map((p) => `${p} (untracked)`)] : untracked;
  if (!rows.length) return [];
  const why = edited.length ? "--staged reads what is staged" : `git does not track ${rows.length === 1 ? "it" : "them"} yet`;
  return [
    `Not read (${rows.length}), because ${why}:`,
    ...rows.slice(0, cap).map((p) => `  ${p}`),
    ...(rows.length > cap ? [`  ... and ${rows.length - cap} more (--json lists every one)`] : []),
    `Nothing below covers ${rows.length === 1 ? "it" : "them"}. Stage ${rows.length === 1 ? "it" : "them"} to include ${rows.length === 1 ? "it" : "them"}.`,
  ];
}

// `-U0`: only the changed lines, which is all a reader of added and removed lines needs. `-M`: a
// renamed test file is a rename, and without it git prints a deletion.
const BASE_DIFF = ["diff", "-U0", "-M", "--no-color", "--no-ext-diff", "--relative"];

/**
 * The TEXT of the same change set `changedFiles` names, as one unified diff: `{ diff, failures }`.
 *
 * The same sources and the same fallback chains, so the lines read are the lines of the files
 * listed. Named paths with no `--staged` or `--since` are compared with the last commit, which is
 * what "review this file" means for a file someone is editing. A source git could not read is a
 * failure and not an empty diff: "nothing lowered the bar" must not be said about a diff nobody saw.
 *
 * `context` widens the diff to that many unchanged lines around each change, and `only` limits it
 * to those paths: lib/new-dependency.mjs reads a manifest whole, to know which section a line sits
 * in, and has no use for the rest of the change at that width. Whether `--staged` reads the index
 * or the worktree is still decided by the whole change set, so both diffs read the same side.
 */
export function changedDiff(root, { paths = [], staged = false, since = null, git = null, context = 0, only = null } = {}) {
  const gitRun = git ?? gitReader(root);
  const DIFF = context ? ["diff", `-U${context}`, ...BASE_DIFF.slice(2)] : BASE_DIFF;
  // A pathspec goes last, after any ref; the named-paths form below brings its own. Literal, because
  // these are paths git printed, and a `*` or `:` in one is a character, not pathspec magic.
  const run = (a) => (only ? gitRun(["--literal-pathspecs", ...a, ...(a.includes("--") ? [] : ["--", ...only])]) : gitRun(a));
  if (only && paths.length) paths = only;
  const parts = [];
  const failures = [];

  if (staged) {
    const cached = run([...DIFF, "--cached"]);
    const anyStaged = only ? gitRun(["diff", "--cached", ...NAME_ARGS]) : cached;
    if (!anyStaged.error && anyStaged.out.trim() && !cached.error) {
      parts.push(cached.out);
    } else {
      const worktree = run(DIFF);
      if (worktree.error) failures.push({ source: "--staged", error: cached.error ?? worktree.error });
      else parts.push(worktree.out);
    }
  }

  if (since) {
    const merge = run([...DIFF, `${since}...HEAD`]);
    if (!merge.error) {
      parts.push(merge.out);
    } else {
      const direct = run([...DIFF, since]);
      if (direct.error) failures.push({ source: `--since ${since}`, error: direct.error });
      else parts.push(direct.out);
    }
  }

  if (paths.length && !staged && !since) {
    const named = run([...DIFF, "HEAD", "--", ...paths]);
    if (named.error) failures.push({ source: "the named paths", error: named.error });
    else parts.push(named.out);
  }

  return { diff: parts.filter(Boolean).join("\n"), failures };
}

/**
 * The paths in `diff` that git calls binary, so it holds none of their lines: a picture, but also
 * source saved as UTF-16 and a file `.gitattributes` marks `-diff`. A deleted one is listed by its old path.
 */
export function binaryInDiff(diff) {
  const out = new Set();
  for (const line of String(diff ?? "").split("\n")) {
    const m = /^Binary files (.+) and (.+) differ\r?$/.exec(line);
    if (!m) continue;
    const side = m[2] === "/dev/null" ? m[1] : m[2];
    out.add(unquotePath(side).replace(/^[ab]\//, ""));
  }
  return [...out].sort(byText);
}

/**
 * What another branch changed since it diverged from HEAD — the other half of an overlap check
 * (#408), for a second session working in its own worktree on its own branch.
 *
 * Three dots, and deliberately **no fallback**. `HEAD...ref` is the other side's work alone; a
 * bare or two-dot diff is everything that differs between the tips, which includes every commit I
 * made — so it would hand my own files back to me as theirs and report them as overlap. Where there
 * is no merge base, the honest answer is that git could not say, and the failure carries git's
 * reason. Committed work only: the other worktree's uncommitted edits are not in any ref, and the
 * list-file form (`--against <file>`) is how those arrive.
 */
export function branchChanges(root, ref, { git = null } = {}) {
  const run = git ?? gitReader(root);
  const r = run(["diff", ...NAME_ARGS, `HEAD...${ref}`]);
  if (r.error) return { files: [], failures: [{ source: `--against-ref ${ref}`, error: r.error }] };
  return { files: [...new Set(zPaths(r.out))], failures: [] };
}

/**
 * One repo-relative, forward-slash form for a changed path, whoever wrote it.
 *
 * git prints `src/a.js`; a Windows shell or a hand-written list says `src\a.js` or `.\src\a.js`; a
 * list lifted out of another session often carries absolute paths. Compared literally, those are
 * four different files and an overlap check between them reports none — so every caller that
 * compares change sets goes through this one function. An absolute path outside `root` has no
 * repo-relative form and is returned as given (slashes normalised), so it surfaces as "not in the
 * index" and is named there rather than being rewritten into something it is not.
 *
 * Case is kept: git tracks paths case-sensitively even on a case-insensitive filesystem.
 */
export function normalizeChangedPath(p, root = null) {
  let s = unquotePath(String(p));
  if (root && isAbsolute(s)) {
    const rel = relative(root, s);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) s = rel;
  }
  s = s.split("\\").join("/");
  while (s.startsWith("./")) s = s.slice(2);
  return s;
}

/**
 * The one line a CLI prints when a source could not be resolved.
 *
 * Shared because the sentence is the fix. An empty list after a failure must not be reported with
 * the same words as an empty list after a clean tree, and two commands describing one fault two
 * ways is how a user learns to distrust both.
 */
export function failureLines(failures) {
  return failures.map((f) => `git could not resolve ${f.source}: ${f.error}`);
}
