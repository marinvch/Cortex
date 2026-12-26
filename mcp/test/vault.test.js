// The Vault module: the one door onto a vault root.
//
// The refusal cases here are not edge cases — they are the reason this module exists. Every
// operation that takes a caller-supplied path must refuse one that escapes the root, because
// "the caller will pass something sensible" is exactly the assumption that produced the
// getProjectContext disclosure bug.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { openVault } from "../lib/vault.js";
import { OutsideRootError } from "../../core/paths.js";
import { tempDir } from "./tmp.js";

function seed() {
  const root = tempDir("vault-mod-");
  mkdirSync(join(root, "projects", "client"), { recursive: true });
  writeFileSync(join(root, "notes.md"), "top level note\n");
  writeFileSync(join(root, "projects", "alpha.md"), "# Alpha\n");
  writeFileSync(join(root, "projects", "client", "beta.md"), "# Beta\n");
  writeFileSync(join(root, "notes.txt"), "not markdown\n");
  return root;
}

test("read returns file contents", () => {
  const v = openVault(seed());
  assert.match(v.read("notes.md"), /top level note/);
});

test("exists answers without throwing for a missing file", () => {
  const v = openVault(seed());
  assert.equal(v.exists("notes.md"), true);
  assert.equal(v.exists("ghost.md"), false);
});

test("abs returns an absolute path under the root", () => {
  const root = seed();
  const v = openVault(root);
  const p = v.abs("notes.md");
  assert.ok(isAbsolute(p));
  assert.ok(p.startsWith(root));
});

test("write creates parent directories and overwrites", () => {
  const root = seed();
  const v = openVault(root);
  v.write("daily/2026-08-18.md", "first\n");
  assert.equal(readFileSync(join(root, "daily", "2026-08-18.md"), "utf8"), "first\n");
  v.write("daily/2026-08-18.md", "second\n");
  assert.equal(readFileSync(join(root, "daily", "2026-08-18.md"), "utf8"), "second\n");
});

test("append creates parent directories and appends", () => {
  const root = seed();
  const v = openVault(root);
  v.append("inbox/notes.md", "one\n");
  v.append("inbox/notes.md", "two\n");
  assert.equal(readFileSync(join(root, "inbox", "notes.md"), "utf8"), "one\ntwo\n");
});

test("list walks recursively and returns root-relative POSIX paths", () => {
  const v = openVault(seed());
  const found = v.list("", { ext: ".md" }).sort();
  assert.deepEqual(found, ["notes.md", "projects/alpha.md", "projects/client/beta.md"]);
  for (const p of found) assert.ok(!isAbsolute(p), `list must return root-relative paths, got '${p}'`);
});

test("list scopes to a subdirectory", () => {
  const v = openVault(seed());
  const found = v.list("projects", { ext: ".md" }).sort();
  assert.deepEqual(found, ["projects/alpha.md", "projects/client/beta.md"]);
});

test("list filters by extension, and returns everything when ext is omitted", () => {
  const v = openVault(seed());
  assert.ok(!v.list("", { ext: ".md" }).includes("notes.txt"));
  assert.ok(v.list("").includes("notes.txt"));
});

test("list returns [] for a missing scope rather than throwing", () => {
  const v = openVault(seed());
  assert.deepEqual(v.list("nope"), []);
});

test("list applies .cortexignore to directories and files", () => {
  const root = seed();
  mkdirSync(join(root, "vendor"), { recursive: true });
  writeFileSync(join(root, "vendor", "dep.md"), "vendored\n");
  writeFileSync(join(root, "scratch.tmp.md"), "scratch\n");
  writeFileSync(join(root, ".cortexignore"), "vendor/\n*.tmp.md\n");

  const found = openVault(root).list("", { ext: ".md" });
  assert.ok(!found.some((p) => p.startsWith("vendor/")), "an ignored directory is pruned");
  assert.ok(!found.includes("scratch.tmp.md"), "an ignored file glob is skipped");
  assert.ok(found.includes("notes.md"));
});

test("list always skips node_modules and .git, even with a .cortexignore present", () => {
  const root = seed();
  writeFileSync(join(root, ".cortexignore"), "nothing-real/\n");
  for (const d of ["node_modules", ".git"]) {
    mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, d, "junk.md"), "junk\n");
  }
  const found = openVault(root).list("", { ext: ".md" });
  assert.ok(!found.some((p) => p.startsWith("node_modules/") || p.startsWith(".git/")));
});

test("without a .cortexignore, list falls back to skipping archives and README", () => {
  const root = seed();
  mkdirSync(join(root, "archives"), { recursive: true });
  writeFileSync(join(root, "archives", "old.md"), "old\n");
  writeFileSync(join(root, "README.md"), "readme\n");
  const found = openVault(root).list("", { ext: ".md" });
  assert.ok(!found.some((p) => p.startsWith("archives/")), "pre-1.1 recall behaviour is preserved");
  assert.ok(!found.includes("README.md"));
});

// --- The refusals. This is what the module is for. ---

for (const escape of ["../escape.md", "../../etc/passwd", "projects/../../escape.md"]) {
  test(`every operation refuses an escaping path: ${escape}`, () => {
    const v = openVault(seed());
    assert.throws(() => v.abs(escape), OutsideRootError);
    assert.throws(() => v.read(escape), OutsideRootError);
    assert.throws(() => v.write(escape, "x"), OutsideRootError);
    assert.throws(() => v.append(escape, "x"), OutsideRootError);
    assert.throws(() => v.exists(escape), OutsideRootError);
  });
}

test("exists refuses rather than answering false for an escaping path", () => {
  // Answering "false" would be a disclosure channel: it confirms the path is outside the root, and
  // it teaches callers that exists() is safe to call on untrusted input. Refusing is the answer.
  const v = openVault(seed());
  assert.throws(() => v.exists("../escape.md"), (e) => e.code === "outside_root");
});

test("list never escapes the root via a scope argument", () => {
  const v = openVault(seed());
  assert.throws(() => v.list(".."), OutsideRootError);
});

// --- remove. The one operation that destroys, so the one whose refusals matter most. ---

test("remove deletes one file and leaves its neighbours", () => {
  const root = seed();
  const v = openVault(root);
  const gone = v.remove("projects/alpha.md");
  assert.ok(isAbsolute(gone));
  assert.equal(existsSync(join(root, "projects", "alpha.md")), false);
  assert.equal(existsSync(join(root, "projects", "client", "beta.md")), true);
  assert.equal(existsSync(join(root, "notes.md")), true);
});

for (const escape of ["../escape.md", "../../etc/passwd", "projects/../../escape.md"]) {
  test(`remove refuses an escaping path and deletes nothing: ${escape}`, () => {
    const base = tempDir("vault-rm-");
    const root = join(base, "vault");
    mkdirSync(join(root, "projects"), { recursive: true });
    writeFileSync(join(base, "escape.md"), "outside the root\n");
    assert.throws(() => openVault(root).remove(escape), OutsideRootError);
    assert.equal(readFileSync(join(base, "escape.md"), "utf8"), "outside the root\n");
  });
}

test("remove refuses a directory — it deletes a file, never a tree", () => {
  const root = seed();
  assert.throws(() => openVault(root).remove("projects/client"), (e) => e.code === "not_a_file");
  assert.throws(() => openVault(root).remove("projects"), (e) => e.code === "not_a_file");
  assert.throws(() => openVault(root).remove(""), (e) => e.code === "not_a_file");
  assert.equal(existsSync(join(root, "projects", "client", "beta.md")), true);
});

test("remove says a missing file is missing rather than succeeding", () => {
  assert.throws(() => openVault(seed()).remove("projects/ghost.md"), (e) => e.code === "not_found");
});

test("remove refuses a path that leaves the root through a linked directory", (t) => {
  // A junction needs no admin rights on Windows, so this case runs on every platform — unlike a
  // file symlink, which is the next test. A string-prefix check passes this path; the realpath in
  // core/paths.js is what refuses it.
  const base = tempDir("vault-rm-link-");
  const root = join(base, "vault");
  const outside = join(base, "outside");
  mkdirSync(join(root, "projects"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.md"), "outside the root\n");
  try {
    symlinkSync(outside, join(root, "projects", "linked"), "junction");
  } catch {
    t.skip("directory links are not permitted in this environment");
    return;
  }
  assert.throws(() => openVault(root).remove("projects/linked/secret.md"), OutsideRootError);
  assert.equal(readFileSync(join(outside, "secret.md"), "utf8"), "outside the root\n");
});

test("remove refuses a file symlink, wherever it points", (t) => {
  const base = tempDir("vault-rm-sym-");
  const root = join(base, "vault");
  mkdirSync(join(root, "projects"), { recursive: true });
  writeFileSync(join(base, "secret.md"), "outside the root\n");
  writeFileSync(join(root, "projects", "real.md"), "inside\n");
  try {
    symlinkSync(join(base, "secret.md"), join(root, "projects", "out.md"));
    symlinkSync(join(root, "projects", "real.md"), join(root, "projects", "in.md"));
  } catch {
    t.skip("symlink creation not permitted in this environment");
    return;
  }
  const v = openVault(root);
  assert.throws(() => v.remove("projects/out.md"), OutsideRootError);
  // A link that stays inside the root is still not the file it names: removing "in.md" must not
  // be a way to delete through it.
  assert.throws(() => v.remove("projects/in.md"), (e) => e.code === "not_a_file");
  assert.equal(readFileSync(join(base, "secret.md"), "utf8"), "outside the root\n");
  assert.equal(readFileSync(join(root, "projects", "real.md"), "utf8"), "inside\n");
});

test("texts gives the files list names, with the text read gives, and applies the same refusals", () => {
  const root = tempDir("vault-texts-");
  const outside = tempDir("vault-texts-out-");
  writeFileSync(join(outside, "secret.md"), "secret");
  mkdirSync(join(root, "a", "b"), { recursive: true });
  mkdirSync(join(root, "vendor"));
  for (const [f, t] of [["top.md", "1"], ["a/x.md", "2"], ["a/b/y.md", "3"], ["a/z.md", "4"], ["a/n.txt", "5"], ["vendor/v.md", "6"]]) writeFileSync(join(root, f), t);
  writeFileSync(join(root, ".cortexignore"), "vendor/\n");
  try { symlinkSync(outside, join(root, "link"), "junction"); } catch { /* no links on this host */ }
  const vault = openVault(root);
  const got = [...vault.texts("", { ext: ".md" })];
  assert.deepEqual(got.map((g) => g.rel), vault.list("", { ext: ".md" }));
  assert.deepEqual(got.map((g) => g.text), got.map((g) => vault.read(g.rel)));
  assert.deepEqual(got.map((g) => g.text).sort(), ["1", "2", "3", "4"]);
  assert.deepEqual([...vault.texts("a", { ext: ".md", keep: (r) => r.endsWith("x.md") })], [{ rel: "a/x.md", text: "2" }]);
  assert.throws(() => [...vault.texts("..")], OutsideRootError);
});
