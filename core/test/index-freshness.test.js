// `git ls-files` quotes a non-ASCII path unless it is asked for NUL-separated output, so a changed
// file with a Cyrillic name was looked up under a name that does not exist and never made an index
// stale (F4 of the 3.3.0 audit, the half that lives here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { indexFreshness } from "../index-file.js";
import { tempDir } from "./tmp.js";

test("a changed file with a non-ASCII name makes the index stale", () => {
  const root = tempDir("fresh-");
  const git = (...a) => execFileSync("git", ["-c", "core.quotePath=true", ...a], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  mkdirSync(join(root, ".cortex", "index"), { recursive: true });
  const index = join(root, ".cortex", "index", "index.json");
  writeFileSync(index, "{}");
  const name = "плащане.js";
  writeFileSync(join(root, name), "x\n");
  git("add", name);
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(root, name), later, later);
  assert.deepEqual(indexFreshness(root, index).changedSince, [name]);
});
