// What `cortex-index.mjs` writes and says: the same bytes on every machine, and only what happened.

import { tempDir } from "./tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeBatches } from "../lib/batch.mjs";
import { buildIndex } from "../lib/build.mjs";
import { extractContract } from "../lib/contract.mjs";

const INDEX_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

function repo(files) {
  const root = tempDir("cortex-output-");
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}
const run = (root, ...args) => execFileSync(process.execPath, [join(INDEX_DIR, "cortex-index.mjs"), root, ...args], { encoding: "utf8" });

test("the index is the same bytes whatever the machine's collation", () => {
  // Czech files `ch` after `h`, Estonian `z` before `t`, and every locale folds case its own way.
  const app = (n) => `import express from "express";\nconst app = express();\napp.get("/${n}", (q, r) => r.end());\nfetch("/api/${n}");\n`;
  const root = repo({
    "package.json": '{ "name": "x", "dependencies": { "express": "4" } }',
    "src/chata.js": app("chata"), "src/hrad.js": app("hrad"), "src/Zed.js": app("Zed"), "src/angel.js": app("angel"), "src/über.js": app("uber"),
    "src/плащане.js": app("p"), "lib/z.js": "import '../src/chata.js';\nimport '../src/Zed.js';\nimport '../src/hrad.js';\n", "Lib2/t.py": "",
  });
  const bytes = () => {
    const index = buildIndex(root);
    return JSON.stringify([index, computeBatches(index), extractContract(index, (p) => readFileSync(join(root, p), "utf8"))]);
  };
  const real = String.prototype.localeCompare;
  const here = bytes();
  try {
    for (const compare of [(a, b) => real.call(a, b, "cs"), (a, b) => -real.call(a, b)]) {
      String.prototype.localeCompare = function (other) { return compare(String(this), other); };
      assert.equal(bytes(), here);
    }
  } finally {
    String.prototype.localeCompare = real;
  }
  assert.deepEqual(buildIndex(root).files.map((f) => f.path), [...buildIndex(root).files.map((f) => f.path)].sort(), "code-unit order");
});

test("--out elsewhere says nothing about a .cortex/ it did not create", () => {
  const root = repo({ "a.js": "1;\n" });
  const out = join(tempDir("cortex-output-to-"), "index.json");
  assert.doesNotMatch(run(root, "--out", out), /Created \.cortex/);
  assert.deepEqual(readdirSync(root), ["a.js"]);
  assert.match(run(root), /Created \.cortex/, "and the run that does create it says so");
  assert.ok(existsSync(join(root, ".cortex", "index", "index.json")));
  assert.doesNotMatch(run(root), /Created \.cortex/);
});

test("the run says what it left out and what it could not follow", () => {
  const root = repo({ "index.php": "<?php\nrequire $x . '/a.php';\n", "dist/b.js": "// generated\n1;\n", "build/c.js": "2;\n" });
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A", "-f"], { cwd: root, stdio: "ignore" });
  const out = run(root);
  assert.match(out, /Left out as build output: 1 file under dist\/ .*-linguist-generated/);
  assert.match(out, /In-repo imports not followed: php 1 in 1 file \(e\.g\. index\.php: \$x \. '\/a\.php'\)/);
  assert.doesNotMatch(out, /Skipped by name/, "that line says tracking a file indexes it, which is not true of dist/");
  const index = JSON.parse(readFileSync(join(root, ".cortex", "index", "index.json"), "utf8"));
  assert.ok(index.files.some((f) => f.path === "build/c.js"));
});
