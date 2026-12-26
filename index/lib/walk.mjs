import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { BUILD_DIRS, buildDirOf, generatedFiles } from "./build-output.mjs";
import { byText } from "./order.mjs";
import { detectLanguage } from "./langs.mjs";
import { declared, declaredOwn } from "./vendored.mjs";
import { decodeText, isBinary, readTextFile } from "../../core/read-text.js";

// Which files belong to a repository is a question git already answers, so in a git repo Cortex
// asks git rather than reimplementing .gitignore. This deliberately does NOT consult
// `.cortexignore`: that file answers a different question — "what is not knowledge in a vault" —
// and using it here would drop a repo's own source (tools/, skills/) from its index.

export const CODE_SKIP_DIRS = new Set([
  ".git", "node_modules",
  ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".venv", "venv", "__pycache__",
  ".pytest_cache", ".mypy_cache", ".gradle", ".idea",
  ".cortex", ".ua", ".understand-anything",
  // Graphify's output (graph.json, graph.html, GRAPH_REPORT.md). It is written untracked at the
  // repo root, and git-aware listing counts untracked files, so one run of Graphify put a
  // generated graph of the repo into the repo's own index.
  "graphify-out",
]);

// These two names mean build output in some ecosystems and hand-written source in others —
// `bin/cli.js` in an npm package, `bin/rails`, an ops repo's shell tools, C# `obj/`. The name
// alone cannot tell them apart, so git decides: a file git *tracks* is source; an untracked one
// is output. Skipping them outright dropped a third of a real repo's code, and the report said
// nothing about it — a silent gap is the part that costs the most. Keep this set narrow: a
// vendored `node_modules/` is committed too, and still must never be indexed.
export const AMBIGUOUS_SKIP_DIRS = new Set(["bin", "obj"]);

// `vendor/` is somebody else's code by Linguist's default, the vocabulary lib/vendored.mjs reads, so
// it is left out — and counted, because a team can write its own code there. Git tracking cannot
// tell the two apart: a Go or Composer tree is committed on purpose. The repo can, in the file
// GitHub reads too: `vendor/** -linguist-vendored` indexes it as the team's own. Indexing every
// tracked `vendor/` and marking it vendored was measured and rejected: on docker/cli it tripled the
// index, put a vendored package's requirements.txt into the stack, and filled "untested" with
// golang.org/x/sys until the team's own modules fell off the list (#529).
export const VENDOR_DIR = "vendor";

export const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico", "pdf", "zip", "gz", "tar", "bz2",
  "woff", "woff2", "ttf", "eot", "otf", "mp3", "mp4", "mov", "avi", "wasm", "so", "dll",
  "dylib", "exe", "class", "jar", "pyc", "bin", "db", "sqlite",
]);

export function isSkippedPath(rel, { tracked = false, ownVendor = false } = {}) {
  const parts = rel.split("/");
  for (const p of parts.slice(0, -1)) {
    if (CODE_SKIP_DIRS.has(p)) return true;
    // Tracked files there are judged one directory at a time, by lib/build-output.mjs.
    if (!tracked && BUILD_DIRS.has(p)) return true;
    if (!tracked && AMBIGUOUS_SKIP_DIRS.has(p)) return true;
    if (!ownVendor && p === VENDOR_DIR) return true;
  }
  const ext = rel.split(".").pop().toLowerCase();
  if (BINARY_EXT.has(ext)) return true;
  if (rel.endsWith(".lock") || rel.endsWith("-lock.json") || rel.endsWith(".min.js")) return true;
  return false;
}

/**
 * The ambiguous directory that alone accounts for this path being dropped, or null.
 *
 * Null when a certain name (`node_modules/`) or the file's own extension would have dropped it
 * anyway: those are not guesses, and reporting them would bury the one number that is.
 */
export function ambiguousSkipReason(rel) {
  const dirs = rel.split("/").slice(0, -1);
  if (dirs.some((p) => CODE_SKIP_DIRS.has(p))) return null;
  const dir = dirs.find((p) => AMBIGUOUS_SKIP_DIRS.has(p) || BUILD_DIRS.has(p) || p === VENDOR_DIR);
  if (!dir) return null;
  return isSkippedPath(rel, { tracked: true, ownVendor: true }) ? null : dir;
}

/**
 * What git considers part of the tree: `candidates` is tracked plus untracked that .gitignore
 * does not exclude; `tracked` is the committed half alone, which is what lets an ambiguous
 * directory name be overruled. Null outside a git repo.
 */
function gitFiles(root) {
  const ls = (args) =>
    execFileSync("git", ["ls-files", "-z", ...args], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean);
  try {
    const candidates = ls(["--cached", "--others", "--exclude-standard"]);
    const tracked = new Set(ls(["--cached"]));
    return { candidates: [...new Set(candidates)], tracked };
  } catch {
    return null;
  }
}

/** Fallback for a non-git directory: walk the tree applying the skip rules directly. */
function walkFiles(root) {
  const out = [];
  const walk = (absDir, relDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => byText(a.name, b.name));
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        // An ambiguous directory is descended into and dropped later, per file, so the run can
        // say how much it dropped. A certain one is pruned here: nobody needs a count of
        // node_modules, and walking it to produce one would cost the whole tree.
        // `vendor/` too: outside git there is no .gitattributes to declare it the team's own.
        if (CODE_SKIP_DIRS.has(e.name) || BUILD_DIRS.has(e.name) || e.name === VENDOR_DIR) continue;
        walk(join(absDir, e.name), rel);
      } else if (e.isFile()) {
        out.push(rel);
      }
    }
  };
  walk(root, "");
  return out;
}

/** The start of a file, for one too large to load. */
function headOf(abs) {
  const fd = openSync(abs, "r");
  try {
    const head = Buffer.alloc(8192);
    return head.subarray(0, readSync(fd, head, 0, head.length, 0));
  } finally {
    closeSync(fd);
  }
}

/**
 * `{ file }` for text the index can hold, else `{ why }`: "too-large", "binary" or "unreadable" when
 * a reader would call the loss source, null when nobody would miss it. A PNG with no extension is not
 * news. A `.cs` file that looks binary is: it is usually UTF-16 saved without its mark. A path that
 * is gone, or is a directory (a submodule), was never a file to read.
 */
function look(root, rel, maxBytes) {
  const abs = join(root, rel);
  try {
    const stat = statSync(abs);
    if (!stat.isFile()) return { why: null };
    const known = detectLanguage(rel) !== "other";
    if (stat.size > maxBytes) return { why: !isBinary(headOf(abs)) ? "too-large" : known ? "binary" : null };
    const buf = readFileSync(abs);
    if (isBinary(buf)) return { why: known ? "binary" : null };
    const text = decodeText(buf);
    return { file: { path: rel, lines: text ? text.split("\n").length : 0, bytes: stat.size } };
  } catch (e) {
    return { why: e.code === "ENOENT" || e.code === "ENOTDIR" ? null : "unreadable" };
  }
}

const measure = (root, rel, maxBytes) => look(root, rel, maxBytes).file ?? null;

/**
 * Every indexable file, root-relative with POSIX separators, sorted — and what a guess dropped.
 * Deterministic: the same tree always yields the same result.
 *
 * `skipped` counts only the files an *ambiguous* directory name cost, or `vendor/`, one row per
 * directory, and the committed files under `dist/` and its like that a build wrote, on rows of their
 * own carrying `why: "generated"` (lib/build-output.mjs).
 * A count the reader never sees is the expensive half of the `bin/` bug: the run printed a
 * plausible number and nothing said part of the repo was missing from it.
 *
 * `unread` is the same count for files that belong in the index and could not be read: one row per
 * reason, with the first `UNREAD_NAMED` paths.
 */
/**
 * The largest file the Index will hold. Exported because it is the repo's ONE size ceiling: every
 * consumer that reads a tracked file back is reading something this number already bounded, and a
 * second, smaller cap downstream makes a scanner see less than the Index it is scanning without
 * saying so. `lib/repo-text.mjs` reads it rather than inventing a number of its own.
 */
export const MAX_INDEXED_BYTES = 2_000_000;

/** How many paths a row of `stats.unread` names. The count beside them is the whole of it. */
export const UNREAD_NAMED = 20;

const WHY = {
  "too-large": `over ${MAX_INDEXED_BYTES.toLocaleString("en-US")} bytes`,
  binary: "looks binary",
  unreadable: "could not be opened",
};

/** The rows of `stats.unread` as lines, one per path. An index built before the field has none. */
export function unreadLines(index, cap = UNREAD_NAMED) {
  return (index.stats?.unread ?? []).flatMap(({ why, files, paths }) => [
    ...paths.slice(0, cap).map((p) => `${p} — ${WHY[why] ?? why}`),
    ...(files > Math.min(cap, paths.length) ? [`... and ${files - Math.min(cap, paths.length)} more (${WHY[why] ?? why})`] : []),
  ]);
}

/** How many files `stats.unread` counts. */
export const unreadCount = (index) => (index.stats?.unread ?? []).reduce((n, r) => n + r.files, 0);

export function listFiles(root, { maxBytes = MAX_INDEXED_BYTES } = {}) {
  const git = gitFiles(root);
  const candidates = git ? git.candidates : walkFiles(root);
  const ownVendor = git ? declaredOwn(root, candidates.filter((rel) => rel.split("/").slice(0, -1).includes(VENDOR_DIR))) : new Set();
  const files = [];
  const skipped = new Map();
  const unread = new Map();
  const count = (dir, why) => {
    const key = `${dir}\0${why}`;
    skipped.set(key, (skipped.get(key) ?? 0) + 1);
  };
  const inBuild = git ? candidates.filter((rel) => git.tracked.has(rel) && !isSkippedPath(rel, { tracked: true, ownVendor: ownVendor.has(rel) }) && buildDirOf(rel)) : [];
  const said = declared(root, inBuild, "linguist-generated");
  const generated = generatedFiles(inBuild, {
    all: git?.tracked ?? new Set(),
    declared: (rel) => said.get(rel),
    read: (rel) => (measure(root, rel, maxBytes) ? readTextFile(join(root, rel)) : null),
  });
  // An untracked file under one of these names is output, and thousands of them are no news. Where
  // the directory holds source, it may be the file someone has just written, so it is counted.
  const sourceDirs = new Set(inBuild.filter((rel) => !generated.has(rel)).map(buildDirOf));
  for (const rel of candidates) {
    if (generated.has(rel)) {
      count(buildDirOf(rel).split("/").pop(), "generated");
      continue;
    }
    if (isSkippedPath(rel, { tracked: git ? git.tracked.has(rel) : false, ownVendor: ownVendor.has(rel) })) {
      const dir = ambiguousSkipReason(rel);
      // Measured, not just counted: the number has to mean "readable source you cannot see".
      // Counting compiled output as a hidden file would make it noise in exactly the repos
      // where the skip was right. `vendor/` holds no build output, so its files are counted
      // without opening each one — a Go tree is thousands of them, and reading them only to count
      // doubled the index time on docker/cli.
      if (BUILD_DIRS.has(dir) && !sourceDirs.has(buildDirOf(rel))) continue;
      if (dir && (dir === VENDOR_DIR || measure(root, rel, maxBytes))) count(dir, "");
      continue;
    }
    const { file, why } = look(root, rel, maxBytes);
    if (file) files.push(file);
    else if (why) unread.has(why) ? unread.get(why).push(rel) : unread.set(why, [rel]);
  }
  return {
    files: files.sort((a, b) => byText(a.path, b.path)),
    skipped: [...skipped]
      .sort((a, b) => byText(a[0], b[0]))
      .map(([key, n]) => {
        const [dir, why] = key.split("\0");
        return why ? { dir, files: n, why } : { dir, files: n };
      }),
    unread: [...unread]
      .sort((a, b) => byText(a[0], b[0]))
      .map(([why, paths]) => ({ why, files: paths.length, paths: paths.sort(byText).slice(0, UNREAD_NAMED) })),
  };
}
