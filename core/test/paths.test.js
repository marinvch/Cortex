import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { resolveInRoot, OutsideRootError } from "../paths.js";
import { tempDir } from "./tmp.js";

test("resolves a normal relative path inside root", () => {
  const root = tempDir("jail-");
  const p = resolveInRoot(root, "projects/shop.md");
  assert.ok(p.startsWith(root));
  assert.ok(p.endsWith("shop.md"));
});

test("rejects .. escape", () => {
  const root = tempDir("jail-");
  assert.throws(() => resolveInRoot(root, "../evil.md"), (e) => e instanceof OutsideRootError && e.code === "outside_root");
});

test("rejects absolute path outside root", () => {
  const root = tempDir("jail-");
  assert.throws(() => resolveInRoot(root, "/etc/passwd"), OutsideRootError);
});

test("rejects symlink that escapes root", (t) => {
  const root = tempDir("jail-");
  const outside = tempDir("out-");
  writeFileSync(join(outside, "secret.md"), "x");
  mkdirSync(join(root, "sub"));
  try {
    symlinkSync(outside, join(root, "sub", "link"));
  } catch (e) {
    if (e.code === "EPERM" || e.code === "EACCES" || e.code === "ENOSYS") {
      t.skip("symlink creation not permitted in this environment");
      return;
    }
    throw e;
  }
  assert.throws(() => resolveInRoot(root, "sub/link/secret.md"), OutsideRootError);
});

// ENOTDIR — a file used as a directory. POSIX reports ENOTDIR here, Windows reports ENOENT;
// both mean "the child isn't there", so both must still walk up to the nearest existing
// ancestor. A catch that only forgave ENOENT would throw on POSIX for a legal create target.
test("resolves through a file used as a directory", () => {
  const root = tempDir("jail-");
  writeFileSync(join(root, "afile.txt"), "x");
  const p = resolveInRoot(root, "afile.txt/child");
  assert.ok(p.startsWith(root));
  assert.ok(p.endsWith("child"));
});

// The fail-open case: an error that is not "absent" means we could not answer the question.
// A bare catch walked up past it to an ancestor inside the root and returned success, so the
// guard passed on a path it had never managed to read. A NUL byte is the one such error that
// is reproducible on every platform without admin rights or exotic permissions.
test("rethrows an error that is not 'path absent' instead of walking up", () => {
  const root = tempDir("jail-");
  const poisoned = "bad" + String.fromCharCode(0) + "name/child";
  assert.throws(
    () => resolveInRoot(root, poisoned),
    (e) => !(e instanceof OutsideRootError) && e.code !== "ENOENT" && e.code !== "ENOTDIR",
  );
});

// A link whose target does not exist reads as ENOENT, the same as a file nobody has created yet. The
// guard walked past it to a folder inside the root and answered "inside", so a write through it could
// create the target wherever it points. A directory junction needs no admin rights on Windows, so
// this runs on every platform.
test("a dangling link is judged by where it points, not by the folder it sits in", () => {
  const base = tempDir("jail-");
  const root = join(base, "root");
  mkdirSync(join(root, "sub"), { recursive: true });
  symlinkSync(join(base, "outside-new"), join(root, "out"), "junction");
  symlinkSync(join(root, "sub", "not-yet"), join(root, "in"), "junction");
  symlinkSync(join(root, "out"), join(root, "chain"), "junction");
  for (const rel of ["out", "out/x.md", "out/a/b.md", "chain/x.md"]) {
    assert.throws(() => resolveInRoot(root, rel), OutsideRootError, rel);
  }
  assert.ok(resolveInRoot(root, "in/x.md").endsWith("x.md"), "a dangling link that stays inside is a create target");
});

test("a dangling relative link is read from the folder that holds it", (t) => {
  const base = tempDir("jail-");
  const root = join(base, "root");
  mkdirSync(join(root, "sub"), { recursive: true });
  try {
    symlinkSync(join("..", "..", "gone.md"), join(root, "sub", "up.md"));
    symlinkSync(join("..", "later.md"), join(root, "sub", "ok.md"));
  } catch (e) {
    if (e.code !== "EPERM") throw e;
    return t.skip("symlink creation not permitted in this environment");
  }
  assert.throws(() => resolveInRoot(root, "sub/up.md"), OutsideRootError);
  assert.ok(resolveInRoot(root, "sub/ok.md").endsWith("ok.md"));
});

// macOS keeps its temp folder behind a link, and so does anyone whose projects folder is one. A junction
// needs no permission on Windows, so this runs everywhere.
test("a root reached through a link gives paths under the root as it was written", () => {
  const base = tempDir("jail-");
  const real = join(base, "real");
  const root = join(base, "link");
  mkdirSync(join(real, "notes"), { recursive: true });
  symlinkSync(real, root, "junction");
  assert.equal(resolveInRoot(root, "."), root);
  assert.equal(relative(root, resolveInRoot(root, "notes/new.md")), join("notes", "new.md"));
  for (const spelling of [root, realpathSync(real)]) {
    assert.equal(resolveInRoot(root, join(spelling, "notes")), join(root, "notes"), "an absolute path inside it, in either spelling");
  }
  assert.throws(() => resolveInRoot(root, "../real-evil.md"), OutsideRootError);
  assert.throws(() => resolveInRoot(root, join(base, "other.md")), OutsideRootError);
});
