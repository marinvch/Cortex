import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { branchChanges, changedFiles, failureLines, gitReader, normalizeChangedPath, unreadChanges, unreadChangeLines as unreadLinesFor, GIT_MAX_BUFFER } from "../lib/changed.mjs";
import { tempDir } from "./tmp.mjs";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..");

// cortex-impact.mjs and cortex-review.mjs each carried this, line for line, differing in one thing:
// review passed maxBuffer and impact did not. So a wide --since on a long-lived repo overflowed the
// 1 MB default, threw, became null, became an empty change set, and /change-impact printed
// "nothing to analyse" — a confident zero in the command whose contract is that a confident total
// tells someone to stop looking.

/** A git stub: map from joined argv → output string, or an Error to throw. */
const stub = (table) => (argv) => {
  const key = argv.join(" ");
  const v = table[key];
  if (v === undefined) return { error: `no stub for: ${key}` };
  return v instanceof Error ? { error: v.message } : { out: v };
};

test("explicit paths need no git at all", () => {
  const r = changedFiles("/x", { paths: ["a.js", "b.js"], git: () => ({ error: "should not be called" }) });
  assert.deepEqual(r.files, ["a.js", "b.js"]);
  assert.deepEqual(r.failures, []);
});

test("--staged reads the index, and falls back to the worktree when nothing is staged", () => {
  const staged = changedFiles("/x", { staged: true, git: stub({ "diff --cached --name-only -z --relative": "a.js\0" }) });
  assert.deepEqual(staged.files, ["a.js"]);

  // Someone mid-edit asking "what does this touch" means their working tree. An empty answer here
  // would read as "nothing depends on this", which is the dangerous direction.
  const worktree = changedFiles("/x", {
    staged: true,
    git: stub({ "diff --cached --name-only -z --relative": "", "diff --name-only -z --relative": "b.js\0" }),
  });
  assert.deepEqual(worktree.files, ["b.js"]);
});

test("--since tries the merge-base diff, then the bare ref", () => {
  const three = changedFiles("/x", { since: "HEAD~3", git: stub({ "diff --name-only -z --relative HEAD~3...HEAD": "a.js\0" }) });
  assert.deepEqual(three.files, ["a.js"]);

  const two = changedFiles("/x", {
    since: "HEAD~3",
    git: stub({ "diff --name-only -z --relative HEAD~3...HEAD": new Error("no merge base"), "diff --name-only -z --relative HEAD~3": "b.js\0" }),
  });
  assert.deepEqual(two.files, ["b.js"]);
  assert.deepEqual(two.failures, [], "a probe the fallback recovers from is not a failure worth reporting");
});

test("an empty diff and a failed diff are different facts", () => {
  // The whole reason this module exists. Both produce zero files; only one means the tree is clean.
  const clean = changedFiles("/x", { since: "HEAD~1", git: stub({ "diff --name-only -z --relative HEAD~1...HEAD": "" }) });
  assert.deepEqual(clean.files, []);
  assert.deepEqual(clean.failures, [], "an empty diff is an answer");

  const broken = changedFiles("/x", {
    since: "HEAD~99999",
    git: stub({
      "diff --name-only -z --relative HEAD~99999...HEAD": new Error("fatal: bad revision"),
      "diff --name-only -z --relative HEAD~99999": new Error("fatal: bad revision"),
    }),
  });
  assert.deepEqual(broken.files, [], "the file list is empty either way");
  assert.equal(broken.failures.length, 1, "but the caller can tell which case it is in");
  assert.equal(broken.failures[0].source, "--since HEAD~99999", "and which source could not be resolved");
  assert.match(broken.failures[0].error, /bad revision/, "with git's own reason, not a generic one");
});

test("a failure on one source does not discard what another source found", () => {
  // Reporting the fault must not also throw away the paths that were read. The radius is smaller
  // than the truth, which is exactly what the caller is told.
  const r = changedFiles("/x", {
    paths: ["kept.js"],
    since: "bad",
    git: stub({ "diff --name-only -z --relative bad...HEAD": new Error("fatal: bad revision"), "diff --name-only -z --relative bad": new Error("fatal: bad revision") }),
  });
  assert.deepEqual(r.files, ["kept.js"]);
  assert.equal(r.failures.length, 1);
});

test("--staged reports a failure only when both the index and the worktree fail", () => {
  const r = changedFiles("/x", {
    staged: true,
    git: stub({ "diff --cached --name-only -z --relative": new Error("not a git repository"), "diff --name-only -z --relative": new Error("not a git repository") }),
  });
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].source, "--staged");
});

test("paths are deduped across sources", () => {
  const r = changedFiles("/x", {
    paths: ["a.js"],
    since: "HEAD~1",
    git: stub({ "diff --name-only -z --relative HEAD~1...HEAD": "a.js\0b.js\0" }),
  });
  assert.deepEqual(r.files, ["a.js", "b.js"]);
});

test("the failure sentence is shared, so two commands cannot describe one fault two ways", () => {
  const lines = failureLines([{ source: "--since X", error: "fatal: bad revision" }]);
  assert.deepEqual(lines, ["git could not resolve --since X: fatal: bad revision"]);
});

test("the buffer is big enough that overflow is not the failure mode any more", () => {
  // Named rather than inline: `git log -M --name-status` over a long history runs to tens of
  // megabytes, and the 1 MB default is what turned that into "git recorded no renames".
  assert.equal(GIT_MAX_BUFFER, 64 * 1024 * 1024);
});

test("the real runner never throws, and says why when git refuses", () => {
  // Driven against this repository, which is a real git repo with real history.
  const run = gitReader(process.cwd());
  const ok = run(["rev-parse", "--is-inside-work-tree"]);
  assert.equal(ok.error, undefined);
  assert.match(ok.out, /true/);

  const bad = run(["rev-parse", "definitely-not-a-ref-xyz"]);
  assert.equal(bad.out, undefined, "a failure must not arrive in the same field as an answer");
  assert.ok(bad.error, "and it must carry git's own message");
});

// --- another session's change set (#408) ----------------------------------------------------------

test("a branch's changes are read from the merge base, so my own commits are not counted as theirs", () => {
  // `HEAD...ref` is what the other branch did since the two diverged. A two-dot or bare diff would
  // include every commit I made too, and report my own files as their overlap with me.
  const r = branchChanges("/x", "feat/other", { git: stub({ "diff --name-only -z --relative HEAD...feat/other": "a.js\0b.js\0" }) });
  assert.deepEqual(r.files, ["a.js", "b.js"]);
  assert.deepEqual(r.failures, []);
});

test("a ref git cannot resolve is a named failure, not an empty change set", () => {
  // No fallback to a bare diff: without a merge base, "everything that differs" would hand my own
  // work back to me as theirs.
  const r = branchChanges("/x", "nope", { git: stub({ "diff --name-only -z --relative HEAD...nope": new Error("fatal: bad revision 'HEAD...nope'") }) });
  assert.deepEqual(r.files, []);
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].source, "--against-ref nope");
  assert.match(failureLines(r.failures)[0], /bad revision/);
});

test("one normaliser for every changed path: separators, ./ and absolute paths inside the root", () => {
  assert.equal(normalizeChangedPath("src\\lib\\a.js"), "src/lib/a.js");
  assert.equal(normalizeChangedPath("./src/a.js"), "src/a.js");
  assert.equal(normalizeChangedPath(".\\src\\a.js"), "src/a.js");
  const root = resolve("some-root");
  assert.equal(normalizeChangedPath(join(root, "src", "a.js"), root), "src/a.js");
  // Outside the root there is no repo-relative form; the path stays as given (slashes normalised)
  // so it lands in "not in the index" and is named there, rather than being silently rewritten.
  const outside = resolve("other-root", "a.js");
  assert.equal(normalizeChangedPath(outside, root), outside.split("\\").join("/"));
});

// --- the text of the change set, for lib/lowered-bar.mjs -------------------------------------------

import { changedDiff } from "../lib/changed.mjs";

const D = "diff -U0 -M --no-color --no-ext-diff --relative";

test("the diff comes from the same sources, by the same fallbacks, as the file list", () => {
  assert.equal(changedDiff("/x", { staged: true, git: stub({ [`${D} --cached`]: "STAGED\n" }) }).diff, "STAGED\n");
  assert.equal(changedDiff("/x", { staged: true, git: stub({ [`${D} --cached`]: "", [D]: "WORKTREE\n" }) }).diff, "WORKTREE\n");
  assert.equal(changedDiff("/x", { since: "main", git: stub({ [`${D} main...HEAD`]: "MERGE\n" }) }).diff, "MERGE\n");
  assert.equal(changedDiff("/x", { since: "main", git: stub({ [`${D} main...HEAD`]: new Error("no merge base"), [`${D} main`]: "DIRECT\n" }) }).diff, "DIRECT\n");
});

test("named paths with no other source are compared with the last commit", () => {
  const r = changedDiff("/x", { paths: ["a.js", "b c.js"], git: stub({ [`${D} HEAD -- a.js b c.js`]: "NAMED\n" }) });
  assert.deepEqual(r, { diff: "NAMED\n", failures: [] });
  // With --staged the paths are extra files to look up, and the staged diff is the text.
  assert.equal(changedDiff("/x", { paths: ["a.js"], staged: true, git: stub({ [`${D} --cached`]: "STAGED\n" }) }).diff, "STAGED\n");
});

test("a diff git could not read is a failure, never an empty diff", () => {
  const r = changedDiff("/x", { since: "nope", git: stub({}) });
  assert.equal(r.diff, "");
  assert.equal(r.failures.length, 1);
  assert.equal(r.failures[0].source, "--since nope");
  const clean = changedDiff("/x", { staged: true, git: stub({ [`${D} --cached`]: "", [D]: "" }) });
  assert.deepEqual(clean, { diff: "", failures: [] });
});

test("a wide diff of some paths reads the same side of --staged as the whole change set", () => {
  const W = "--literal-pathspecs diff -U100000 -M --no-color --no-ext-diff --relative";
  const opts = { context: 100000, only: ["package.json"] };
  // Something is staged, though not the manifest: the index is the side, so the manifest's
  // unstaged edit is not read.
  const staged = stub({ [`${W} --cached -- package.json`]: "", "diff --cached --name-only -z --relative": "src/a.js\0", [`${W} -- package.json`]: "WORKTREE\n" });
  assert.equal(changedDiff("/x", { staged: true, git: staged, ...opts }).diff, "");
  // Nothing staged at all: the worktree, as for the narrow diff.
  const none = stub({ [`${W} --cached -- package.json`]: "", "diff --cached --name-only -z --relative": "", [`${W} -- package.json`]: "WORKTREE\n" });
  assert.equal(changedDiff("/x", { staged: true, git: none, ...opts }).diff, "WORKTREE\n");
  assert.equal(changedDiff("/x", { since: "main", git: stub({ [`${W} main...HEAD -- package.json`]: "MERGE\n" }), ...opts }).diff, "MERGE\n");
  assert.equal(changedDiff("/x", { paths: ["package.json", "src/a.js"], git: stub({ [`${W} HEAD -- package.json`]: "NAMED\n" }), ...opts }).diff, "NAMED\n");
});

// --staged reads the index and nothing else once anything is staged. A half-staged change then got a
// review of its first half, and no line said the rest had not been looked at.
test("--staged names the changes it did not read", () => {
  const root = tempDir("half-staged-");
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...a], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  git("init", "-q");
  for (const f of ["a.js", "b.js", "плащане.js", "both.js"]) put(f, "export const x = 1;\n");
  put("AGENTS.md", "# Brief\n");
  put(".gitignore", ".cortex/\nignored.js\n");
  git("add", ".");
  git("commit", "-qm", "one");
  const run = (name, ...args) => spawnSync(process.execPath, [join(INDEX, name), "--root", root, ...args], { encoding: "utf8" });
  assert.equal(spawnSync(process.execPath, [join(INDEX, "cortex-index.mjs"), root]).status, 0);

  put("a.js", "export const x = 2;\n");
  put("both.js", "export const x = 2;\n");
  git("add", "a.js", "both.js");
  put("both.js", "export const x = 3;\n");
  put("b.js", "// eslint-disable-next-line\nexport const x = 2;\n");
  put("плащане.js", "export const x = 2;\n");
  put("ignored.js", "1\n");
  put("new/one.js", "1\n");
  put("new/two.js", "1\n");

  const want = { edited: ["b.js", "both.js", "плащане.js"], untracked: ["new/"] };
  assert.deepEqual(unreadChanges(root), { ...want, failures: [] });
  const review = run("cortex-review.mjs", "--staged");
  assert.match(review.stdout, /Not read \(4\), because --staged reads what is staged:\n {2}b\.js\n {2}both\.js\n {2}плащане\.js\n {2}new\/ \(untracked\)\n/);
  assert.deepEqual(JSON.parse(run("cortex-review.mjs", "--staged", "--json").stdout).notRead, want);

  // Impact works from names, so a file it already has is not one it missed.
  const impact = run("cortex-impact.mjs", "--staged");
  assert.match(impact.stdout, /Not read \(3\)/);
  assert.deepEqual(JSON.parse(run("cortex-impact.mjs", "--staged", "--json").stdout).notRead, { edited: ["b.js", "плащане.js"], untracked: ["new/"] });
  assert.deepEqual(JSON.parse(run("cortex-impact.mjs", "--staged", "--size", "--json").stdout).notRead.untracked, ["new/"]);

  // Nothing staged: the working tree is read, and only a file git has never seen is missed.
  git("reset", "-q");
  assert.deepEqual(unreadChanges(root), { edited: [], untracked: ["new/"], failures: [] });
  assert.match(run("cortex-review.mjs", "--staged").stdout, /Not read \(1\), because git does not track it yet:\n {2}new\/\n/);

  // Nothing but new files: still nothing to review, and the reason is named.
  git("checkout", "-q", ".");
  const none = run("cortex-review.mjs", "--staged");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /nothing to review[\s\S]*new\//);

  // No --staged, no list: the question was about something else.
  assert.equal(JSON.parse(run("cortex-review.mjs", "a.js", "--json").stdout).notRead, undefined);
});

test("a clean tree has nothing unread, and git failing is not a clean tree", () => {
  const quiet = unreadChanges("/x", { git: () => ({ out: "" }) });
  assert.deepEqual(quiet, { edited: [], untracked: [], failures: [] });
  assert.deepEqual(unreadLinesFor(quiet), []);
  const failed = unreadChanges("/x", { git: () => ({ error: "boom" }) });
  assert.equal(failed.failures[0].error, "boom");
});
