import { tempDir } from "./tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { listFiles } from "../lib/walk.mjs";

function git(root, ...args) {
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd: root,
    stdio: ["ignore", "ignore", "ignore"],
  });
}

/** A git repo whose bin/ and obj/ hold hand-written source, the way an ops repo does. */
function gitFixture() {
  const root = tempDir("cortex-walk-");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "obj"));
  mkdirSync(join(root, "node_modules", "junk"), { recursive: true });
  writeFileSync(join(root, "bin", "tool.sh"), "#!/bin/sh\necho hi\n");
  writeFileSync(join(root, "obj", "model.cs"), "class Model {}\n");
  writeFileSync(join(root, "node_modules", "junk", "x.js"), "module.exports = 1;\n");
  writeFileSync(join(root, "README.md"), "# fixture\n");
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return root;
}

const paths = (root) => listFiles(root).files.map((f) => f.path);

test("git-tracked source under bin/ and obj/ is indexed, not silently dropped", () => {
  const root = gitFixture();
  const found = paths(root);

  assert.ok(found.includes("bin/tool.sh"), "a tracked bin/ script is source, not build output");
  assert.ok(found.includes("obj/model.cs"), "a tracked obj/ file is source too");
  assert.ok(found.includes("README.md"));
});

test("an untracked file under bin/ is still skipped — only git may override the name", () => {
  const root = gitFixture();
  writeFileSync(join(root, "bin", "compiled"), "binary-ish output\n");
  const found = paths(root);

  assert.ok(!found.includes("bin/compiled"), "bin/ still means build output until git says otherwise");
  assert.ok(found.includes("bin/tool.sh"), "and the tracked sibling survives");
});

test("tracking does not rescue node_modules — that name is never ambiguous", () => {
  const root = gitFixture();

  assert.ok(!paths(root).some((p) => p.startsWith("node_modules/")), "vendored deps stay out even when committed");
});

test("another tool's generated graph is not indexed as the repo's code", () => {
  const root = gitFixture();
  mkdirSync(join(root, "graphify-out"));
  writeFileSync(join(root, "graphify-out", "graph.json"), "{}\n");
  writeFileSync(join(root, "graphify-out", "GRAPH_REPORT.md"), "# report\n");
  const found = paths(root);

  assert.ok(!found.some((p) => p.startsWith("graphify-out/")), "untracked graphify-out/ stays out");
  assert.ok(found.includes("README.md"));
});

test("outside a git repo, bin/ and obj/ are skipped as before", () => {
  const root = tempDir("cortex-walk-nogit-");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "tool.sh"), "#!/bin/sh\necho hi\n");
  writeFileSync(join(root, "README.md"), "# fixture\n");
  const found = paths(root);

  assert.ok(!found.includes("bin/tool.sh"), "with no git to ask, the name is all we have");
  assert.ok(found.includes("README.md"));
});

// A guess the reader never sees is the half of #360 that cost the most: the count looked complete.

test("a file dropped by an ambiguous directory name is reported, not passed over in silence", () => {
  const root = gitFixture();
  writeFileSync(join(root, "bin", "generated.sh"), "#!/bin/sh\necho generated\n");
  writeFileSync(join(root, "bin", "also-generated.sh"), "#!/bin/sh\necho too\n");

  assert.deepEqual(listFiles(root).skipped, [{ dir: "bin", files: 2 }]);
});

test("the report covers the non-git case too, where every ambiguous name is a guess", () => {
  const root = tempDir("cortex-walk-nogit-");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "obj"));
  writeFileSync(join(root, "bin", "tool.sh"), "#!/bin/sh\necho hi\n");
  writeFileSync(join(root, "obj", "model.cs"), "class Model {}\n");
  writeFileSync(join(root, "README.md"), "# fixture\n");

  assert.deepEqual(listFiles(root).skipped, [
    { dir: "bin", files: 1 },
    { dir: "obj", files: 1 },
  ]);
});

test("names Cortex is certain about are not reported — only the guesses are", () => {
  const root = gitFixture();

  assert.deepEqual(listFiles(root).skipped, [], "node_modules/ is not a guess, so it is not a gap");
});

test("a compiled artefact under bin/ is not reported as hidden source", () => {
  const root = gitFixture();
  writeFileSync(join(root, "bin", "tool.exe"), "MZ\n");
  writeFileSync(join(root, "bin", "lib.so"), "ELF\n");

  assert.deepEqual(listFiles(root).skipped, [], "the count must mean readable source, or it is noise");
});

// #529: `vendor/` is somebody else's code by Linguist's default. It is left out and counted, and the
// repo — not git tracking, which a committed Go tree also has — says when it is the team's own.

/** A git repo with a committed Go-style vendor/ tree and the team's own code beside it. */
function vendorFixture(attributes = null) {
  const root = tempDir("cortex-walk-vendor-");
  mkdirSync(join(root, "vendor", "github.com", "x", "y"), { recursive: true });
  mkdirSync(join(root, "cmd"));
  writeFileSync(join(root, "vendor", "github.com", "x", "y", "y.go"), "package y\n");
  writeFileSync(join(root, "vendor", "github.com", "x", "y", "z.go"), "package y\n");
  writeFileSync(join(root, "vendor", "modules.txt"), "# github.com/x/y\n");
  writeFileSync(join(root, "cmd", "main.go"), "package main\n");
  if (attributes !== null) writeFileSync(join(root, ".gitattributes"), attributes);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return root;
}

test("a tracked vendor/ is left out by default, and counted rather than dropped in silence", () => {
  const root = vendorFixture();
  const { files, skipped } = listFiles(root);

  assert.ok(!files.some((f) => f.path.startsWith("vendor/")), "a committed Go tree is still not the team's code");
  assert.ok(files.some((f) => f.path === "cmd/main.go"));
  assert.deepEqual(skipped, [{ dir: "vendor", files: 3 }]);
});

test("`-linguist-vendored` in .gitattributes indexes vendor/ as the team's own, a subtree at a time", () => {
  const all = vendorFixture("vendor/** -linguist-vendored\n");
  assert.ok(paths(all).includes("vendor/github.com/x/y/y.go"));
  assert.deepEqual(listFiles(all).skipped, []);

  const part = vendorFixture("vendor/github.com/** linguist-vendored=false\n");
  assert.ok(paths(part).includes("vendor/github.com/x/y/z.go"), "linguist-vendored=false says the same");
  assert.ok(!paths(part).includes("vendor/modules.txt"), "what the attribute does not cover stays out");
  assert.deepEqual(listFiles(part).skipped, [{ dir: "vendor", files: 1 }]);
});

test("a nested vendor/ is the same directory, and outside git it is pruned with no count", () => {
  const root = vendorFixture();
  mkdirSync(join(root, "app", "vendor"), { recursive: true });
  writeFileSync(join(root, "app", "vendor", "lib.js"), "module.exports = 1;\n");
  assert.ok(!paths(root).includes("app/vendor/lib.js"));

  const nogit = tempDir("cortex-walk-nogit-");
  mkdirSync(join(nogit, "vendor"));
  writeFileSync(join(nogit, "vendor", "a.go"), "package a\n");
  writeFileSync(join(nogit, "README.md"), "# fixture\n");
  assert.deepEqual(listFiles(nogit), { files: [{ path: "README.md", lines: 2, bytes: 10 }], skipped: [], unread: [] });
});

// F8 of the 3.3.0 audit: `src/build/`, `internal/target/` and an `out/` a team writes by hand were
// dropped with an empty `skipped`. A tracked file there is source unless something says it was
// generated, and whatever is left out is counted.

function tracked(files, untracked = {}) {
  const root = tempDir("cortex-walk-build-");
  const put = (map) => {
    for (const [p, text] of Object.entries(map)) {
      mkdirSync(join(root, p, ".."), { recursive: true });
      writeFileSync(join(root, p), text);
    }
  };
  put(files);
  git(root, "init", "-q");
  git(root, "add", "-A", "-f");
  git(root, "commit", "-qm", "init");
  put(untracked);
  return root;
}

test("tracked source under build, out, target, dist or coverage is indexed", () => {
  const files = {
    "src/build/compile.js": "export const compile = () => 1;\n", "internal/target/target.go": "package target\n",
    "out/report.py": "print('hand written')\n", "coverage/plan.md": "# What we cover\n", "dist/theme.css": "a { color: red }\n",
    // The build scripts of a front-end project, beside a src/ with one namesake.
    "package.json": '{ "main": "src/index.js", "scripts": { "build": "node build" } }\n', "build/index.js": "require('./utils');\n", "build/utils.js": "module.exports = 1;\n", "src/index.js": "1;\n",
  };
  const root = tracked(files);
  assert.deepEqual(paths(root).sort(), Object.keys(files).sort());
  assert.deepEqual(listFiles(root).skipped, []);
});

test("generated output under those names is left out and counted, whatever gives it away", () => {
  const long = `var a=${"1+".repeat(2000)}1;\n`;
  const cases = {
    "a header": { "dist/gen.js": "// Copyright\n// generated bundle\nexport const x = 1;\n" },
    "do not edit": { "build/api.go": "// Code generated by protoc. DO NOT EDIT.\npackage api\n" },
    "a bundler": { "dist/index.js": "(() => {\n var __webpack_modules__ = ({});\n function __webpack_require__(m) {}\n})();\n" },
    "compiled TypeScript": { "out/a.js": '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\n' },
    "a minified line": { "dist/app.js": long },
    "a source map": { "dist/x.js": "export const x = 1;\n", "dist/x.js.map": "{}\n" },
    "the source it mirrors": { "dist/a.js": "export const a = 1;\n", "dist/sub/b.js": "export const b = 1;\n", "src/a.ts": "", "src/sub/b.ts": "" },
    "a package that ships it and builds it": { "dist/lib.js": "export const a = 1;\n", "dist/lib.css": "a {}\n" },
    "declarations beside their scripts": { "out/a.js": "1;\n", "out/a.d.ts": "", "out/b.js": "2;\n", "out/b.d.ts": "" },
    "a coverage report": { "coverage/lcov.info": "TN:\n", "coverage/index.html": "<html></html>\n" },
    "a cargo target": { "target/CACHEDIR.TAG": "x\n", "target/debug/build.rs": "fn main() {}\n" },
  };
  for (const [name, files] of Object.entries(cases)) {
    const root = tracked({
      "README.md": "# r\n",
      ...(/ships/.test(name) ? { "package.json": '{ "main": "./dist/lib.js", "scripts": { "build": "rollup -c" } }\n' } : {}),
      ...files,
    });
    const { files: kept, skipped } = listFiles(root);
    const out = Object.keys(files).filter((p) => !p.startsWith("src/"));
    assert.ok(!kept.some((f) => out.includes(f.path)), `${name}: ${kept.map((f) => f.path)}`);
    assert.deepEqual(skipped, [{ dir: out[0].split("/")[0], files: out.length, why: "generated" }], name);
  }
});

test("one sign on one file does not condemn a directory a team writes in", () => {
  // A package that happens to be called `build`, with hand-written types beside its entry point.
  const typed = tracked({ "packages/build/index.js": "1;\n", "packages/build/index.d.ts": "", "packages/build/lib/run.js": "2;\n", "packages/build/lib/plan.js": "3;\n" });
  assert.equal(paths(typed).length, 4, String(paths(typed)));
  const mapped = tracked({ "build/a.js": "1;\n", "build/a.js.map": "{}\n", "build/b.js": "2;\n", "build/c.js": "3;\n" });
  assert.deepEqual(paths(mapped), ["build/b.js", "build/c.js"]);
  const even = tracked({ "build/hand.js": "1;\n", "build/gen.js": "// @generated\n2;\n", "build/notes.md": "x\n" });
  assert.deepEqual(paths(even), ["build/hand.js", "build/notes.md"]);
});

test("one generated file does not hide the hand-written ones beside it", () => {
  const root = tracked({ "build/a.js": "1;\n", "build/b.js": "2;\n", "build/c.js": "3;\n", "build/gen.js": "// @generated\n4;\n" });
  assert.deepEqual(paths(root), ["build/a.js", "build/b.js", "build/c.js"]);
  assert.deepEqual(listFiles(root).skipped, [{ dir: "build", files: 1, why: "generated" }]);
});

test("linguist-generated in .gitattributes settles it, both ways", () => {
  const files = { "dist/a.js": "// generated\n1;\n", "build/b.js": "2;\n" };
  assert.deepEqual(paths(tracked({ ...files, ".gitattributes": "dist/** -linguist-generated\nbuild/** linguist-generated\n" })), [".gitattributes", "dist/a.js"]);
});

test("an untracked file is output, and is counted where the directory holds source", () => {
  const root = tracked({ "src/build/a.js": "1;\n" }, { "src/build/new.js": "2;\n", "dist/out.js": "3;\n" });
  assert.deepEqual(paths(root), ["src/build/a.js"]);
  assert.deepEqual(listFiles(root).skipped, [{ dir: "build", files: 1 }], "dist/ holds nothing but output here");
});
