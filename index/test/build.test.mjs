import { tempDir } from "./tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { buildIndex, hotspots } from "../lib/build.mjs";
import { inferAreas, layerKeyFor, briefCandidates } from "../lib/layers.mjs";

function fixture() {
  const root = tempDir("cortex-idx-");
  mkdirSync(join(root, "src", "billing"), { recursive: true });
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "node_modules", "junk"), { recursive: true });
  writeFileSync(join(root, "src", "index.js"), 'import { charge } from "./billing/charge.js";\ncharge();\n');
  writeFileSync(join(root, "src", "billing", "charge.js"), "export function charge() {}\n");
  writeFileSync(join(root, "src", "billing", "orphan.js"), "export function nobodyCalls() {}\n");
  writeFileSync(join(root, "test", "charge.test.js"), 'import "../src/billing/charge.js";\n');
  writeFileSync(join(root, "README.md"), "# fixture\n");
  writeFileSync(join(root, "node_modules", "junk", "x.js"), "module.exports = 1;\n");
  return root;
}

test("indexes a tree, resolving internal imports and skipping node_modules", () => {
  const root = fixture();
  const idx = buildIndex(root);
  const paths = idx.files.map((f) => f.path);

  assert.ok(paths.includes("src/index.js"));
  assert.ok(paths.includes("src/billing/charge.js"));
  assert.ok(paths.includes("README.md"), "README is source material, not noise");
  assert.ok(!paths.some((p) => p.startsWith("node_modules/")), "node_modules must never be indexed");

  const edge = idx.edges.find((e) => e.from === "src/index.js");
  assert.equal(edge.to, "src/billing/charge.js");
  assert.equal(edge.type, "imports");
});

test("a re-export edge is marked, and an ordinary import beside it is not", () => {
  // Coverage follows `reexport` edges out of a tested barrel (lib/coverage.mjs), so the flag must
  // be exact: marking a plain import would lend a barrel's test coverage to code it merely uses.
  const root = tempDir("cortex-idx-barrel-");
  mkdirSync(join(root, "src", "middleware"), { recursive: true });
  for (const f of ["persist", "devtools", "redux", "ssrSafe", "used", "later"]) {
    writeFileSync(join(root, "src", "middleware", `${f}.ts`), `export const ${f} = 1\n`);
  }
  writeFileSync(join(root, "src", "star.ts"), "export const s = 1\n");
  writeFileSync(
    join(root, "src", "middleware.ts"),
    [
      "export { redux } from './middleware/redux.ts'",
      "export {",
      "  persist,",
      "  type PersistOptions,",
      "} from './middleware/persist.ts'",
      "export type { Devtools } from './middleware/devtools.ts'",
      "export * from './star.ts'",
      "export { ssrSafe as unstable_ssrSafe } from './middleware/ssrSafe.ts'",
      "import { used } from './middleware/used.ts'",
      // The export-pattern trap: an `export` statement followed later by an import's `from`.
      "export const local = used",
      // …and the brace trap: an `export { … }` with no `from`, before a later import's `} from`.
      "export { local as renamed }",
      "import { later } from './middleware/later.ts'",
      "",
    ].join("\n"),
  );
  const idx = buildIndex(root);
  const from = idx.edges.filter((e) => e.from === "src/middleware.ts");
  const marked = from.filter((e) => e.reexport).map((e) => e.to).sort();
  assert.deepEqual(marked, [
    "src/middleware/devtools.ts",
    "src/middleware/persist.ts",
    "src/middleware/redux.ts",
    "src/middleware/ssrSafe.ts",
    "src/star.ts",
  ]);
  const plain = from.filter((e) => !e.reexport).map((e) => e.to).sort();
  assert.deepEqual(plain, ["src/middleware/later.ts", "src/middleware/used.ts"]);
  assert.ok(from.every((e) => e.type === "imports"), "the type stays `imports` — the viewer filters on it");
  // The names the barrel gives each target — aliases, `type` stripped — so coverage can require a
  // test to name one. `export *` has none to give, and says so by carrying no `names` at all.
  const namesOf = (to) => from.find((e) => e.to === to).names;
  assert.deepEqual(namesOf("src/middleware/persist.ts"), ["PersistOptions", "persist"]);
  assert.deepEqual(namesOf("src/middleware/devtools.ts"), ["Devtools"]);
  assert.equal(namesOf("src/star.ts"), undefined);
  assert.deepEqual(namesOf("src/middleware/ssrSafe.ts"), ["unstable_ssrSafe"], "the alias is the name a test uses");
  assert.ok(!("reexport" in from.find((e) => e.to === "src/middleware/used.ts")), "absent, not false: plain edges keep their shape");
});

test("marks tests, entry points, and inbound counts", () => {
  const root = fixture();
  const idx = buildIndex(root);
  const byPath = new Map(idx.files.map((f) => [f.path, f]));

  assert.equal(byPath.get("test/charge.test.js").isTest, true);
  assert.equal(byPath.get("src/index.js").isEntry, true);
  assert.equal(byPath.get("src/billing/charge.js").inbound, 2, "imported by index and by its test");
  assert.equal(byPath.get("src/billing/orphan.js").inbound, 0);
});

test("a JVM class that declares an entry point is marked as one, whatever its path", () => {
  // #459: the path says nothing — a Spring Boot application class sits in a package directory
  // beside every other class — so the builder reads the declaration out of the code it already
  // opened for imports.
  const root = tempDir("cortex-jvm-entry-");
  const pkg = join(root, "src", "main", "java", "com", "example");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(
    join(pkg, "RestServiceApplication.java"),
    "package com.example;\n\n@SpringBootApplication\npublic class RestServiceApplication {\n  public static void main(String[] args) {}\n}\n",
  );
  writeFileSync(join(pkg, "Greeting.java"), "package com.example;\n\npublic record Greeting(long id, String content) {}\n");
  const byPath = new Map(buildIndex(root).files.map((f) => [f.path, f]));
  assert.equal(byPath.get("src/main/java/com/example/RestServiceApplication.java").isEntry, true);
  assert.equal(byPath.get("src/main/java/com/example/Greeting.java").isEntry, false);
});

test("is deterministic — two runs over one tree agree exactly", () => {
  const root = fixture();
  const a = buildIndex(root);
  const b = buildIndex(root);
  assert.deepEqual(a.files, b.files);
  assert.deepEqual(a.edges, b.edges);
  assert.deepEqual(a.areas, b.areas);
  assert.deepEqual(a.clusters, b.clusters);
  // The whole document, as bytes: a section added later falls under this without anyone listing it.
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("every indexed file lands in exactly one layer", () => {
  const root = fixture();
  const idx = buildIndex(root);
  const seen = new Map();
  for (const layer of idx.areas) {
    for (const p of layer.paths) {
      assert.ok(!seen.has(p), `${p} is in two layers`);
      seen.set(p, layer.id);
    }
  }
  assert.equal(seen.size, idx.files.length);
});

test("layer keys look through conventional wrapper directories", () => {
  assert.equal(layerKeyFor("src/billing/charge.js"), "src/billing");
  assert.equal(layerKeyFor("billing/charge.js"), "billing");
  assert.equal(layerKeyFor("README.md"), "root");
  assert.equal(layerKeyFor("src/index.js"), "src");
});

test("inferAreas is sorted and total", () => {
  const layers = inferAreas([
    { path: "z/a.js" },
    { path: "a/b.js" },
    { path: "README.md" },
  ]);
  assert.deepEqual(layers.map((l) => l.name), ["a", "root", "z"]);
});

test("brief candidates surface untested, churning areas first and carry reasons", () => {
  const files = [
    ...Array.from({ length: 8 }, (_, i) => ({ path: `hot/f${i}.js`, category: "code", lines: 200, commits: 9, isTest: false })),
    ...Array.from({ length: 6 }, (_, i) => ({ path: `calm/f${i}.js`, category: "code", lines: 50, commits: 0, isTest: false })),
    { path: "calm/f0.test.js", category: "code", lines: 20, commits: 0, isTest: true },
  ];
  const got = briefCandidates(files);
  assert.equal(got[0].dir, "hot");
  assert.ok(got[0].reasons.some((r) => /no tests/.test(r)));
  assert.ok(got[0].score > got[1].score);
});

test("an area is tested when a test was found for its code, wherever the test lives", () => {
  // #460: Maven and Gradle keep every test in src/test, beside the src/main area it exercises, so
  // counting the tests inside an area called every such src/main untested.
  const main = Array.from({ length: 6 }, (_, i) => ({ path: `src/main/java/x/C${i}.java`, category: "code", lines: 50, isTest: false }));
  const files = [...main, { path: "src/test/java/x/C0Tests.java", category: "code", lines: 50, isTest: true }];
  const noTests = (c) => c.reasons.some((r) => /no tests/.test(r));

  const credited = briefCandidates(files, { tested: new Set(["src/main/java/x/C0.java"]) }).find((c) => c.dir === "src/main");
  assert.equal(noTests(credited), false, "one tested file is not 'no tests in this area'");
  assert.equal(credited.tested, 1);
  assert.equal(credited.tests, 0, "the test still lives where it lives");

  const gap = briefCandidates(files, { tested: new Set() }).find((c) => c.dir === "src/main");
  assert.equal(noTests(gap), true, "a real gap is still called one");
  assert.equal(credited.score, gap.score - 10, "and only the gap carries the untested weight");
});

test("the index reports what an ambiguous directory name cost it", () => {
  const root = fixture();
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "deploy.sh"), "#!/bin/sh\necho deploy\n");

  const idx = buildIndex(root);

  assert.deepEqual(idx.stats.skipped, [{ dir: "bin", files: 1 }]);
  assert.ok(!idx.files.some((f) => f.path.startsWith("bin/")), "and it is still not indexed");
});

test("a repo with nothing guessed away reports an empty gap, not a missing field", () => {
  assert.deepEqual(buildIndex(fixture()).stats.skipped, []);
});

test("tsconfig path aliases resolve, including through an extends chain", () => {
  // The failure this covers was invisible in fixtures and obvious on a real repo: a Next.js app
  // wrote 428 of its imports as `@/...` and the index resolved none of them, so four fifths of the
  // graph was missing and 154 files reported as orphans. Splitting options into a base config and
  // extending it is the normal layout, and a resolver that stops at `extends` sees nothing.
  const root = tempDir("cortex-ts-");
  mkdirSync(join(root, "src", "components", "Header"), { recursive: true });
  mkdirSync(join(root, "src", "utils"), { recursive: true });

  writeFileSync(
    join(root, "tsconfig.base.json"),
    `{
      // generators write comments into these, and a real one had a trailing comma
      "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], } }
    }`,
  );
  writeFileSync(join(root, "tsconfig.json"), '{ "extends": "./tsconfig.base.json" }');
  writeFileSync(
    join(root, "src", "app.ts"),
    'import { Header } from "@/components/Header";\nimport { fmt } from "@/utils/fmt";\nimport React from "react";\n',
  );
  writeFileSync(join(root, "src", "components", "Header", "index.tsx"), "export const Header = 1;\n");
  writeFileSync(join(root, "src", "utils", "fmt.ts"), "export const fmt = 1;\n");

  const idx = buildIndex(root);
  const app = idx.files.find((f) => f.path === "src/app.ts");

  assert.deepEqual(app.imports, ["src/components/Header/index.tsx", "src/utils/fmt.ts"]);
  assert.ok(!app.imports.some((p) => p.includes("react")), "a real package stays external");

  // The edge has to reach the graph, not just the file record — orphans and impact read edges.
  assert.ok(idx.edges.some((e) => e.from === "src/app.ts" && e.to === "src/utils/fmt.ts"));
  assert.equal(idx.files.find((f) => f.path === "src/utils/fmt.ts").inbound, 1);
});

test("a solution-style tsconfig resolves the aliases its references declare", () => {
  // The exact three-file layout `npm create vite@latest -- --template react-ts` generates. The root
  // config holds no options at all, so a resolver that only opens files named tsconfig.json sees an
  // empty table and stops; every `paths` entry lives in tsconfig.app.json, whose name fails that
  // check. On a real Vite repo that cost 96 of 109 internal imports and produced 30 orphans.
  //
  // tsconfig.node.json matters here too: it sits in the same directory and declares no `paths`, so
  // a lookup returning the first table for a directory could pick it and hide the app's aliases.
  const root = tempDir("cortex-tssol-");
  mkdirSync(join(root, "src", "shared"), { recursive: true });

  writeFileSync(join(root, "tsconfig.json"), '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }');
  writeFileSync(
    join(root, "tsconfig.app.json"),
    '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }, "include": ["src"] }',
  );
  writeFileSync(join(root, "tsconfig.node.json"), '{ "compilerOptions": { "target": "ES2023" }, "include": ["vite.config.ts"] }');
  writeFileSync(join(root, "src", "main.tsx"), 'import { fmt } from "@/shared/fmt";\nimport React from "react";\n');
  writeFileSync(join(root, "src", "shared", "fmt.ts"), "export const fmt = 1;\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "src/main.tsx").imports, ["src/shared/fmt.ts"]);
  assert.ok(idx.edges.some((e) => e.from === "src/main.tsx" && e.to === "src/shared/fmt.ts"));
});

test("a workspace reference names a directory, and each package keeps its own aliases", () => {
  // TypeScript lets a reference name a directory, meaning that directory's tsconfig.json, and that
  // is the usual form in a workspace. Handling it is not optional: `readFileSync` on a directory
  // throws, so the alternative is a config silently lost inside the catch.
  //
  // The keying is the part most easily got wrong. Both packages declare the same `~/*` key against
  // `./src/*`, so a table keyed where the *referrer* sits would point both at a root `src/` that
  // does not exist — or, worse, at each other's files.
  const root = tempDir("cortex-tsrefdir-");
  mkdirSync(join(root, "packages", "app", "src"), { recursive: true });
  mkdirSync(join(root, "packages", "ui", "src"), { recursive: true });

  writeFileSync(join(root, "tsconfig.json"), '{ "files": [], "references": [{ "path": "./packages/ui" }, { "path": "./packages/app/" }] }');
  const solution = '{ "files": [], "references": [{ "path": "./tsconfig.lib.json" }] }';
  const lib = '{ "compilerOptions": { "paths": { "~/*": ["./src/*"] } } }';
  for (const pkg of ["app", "ui"]) {
    writeFileSync(join(root, "packages", pkg, "tsconfig.json"), solution);
    writeFileSync(join(root, "packages", pkg, "tsconfig.lib.json"), lib);
  }
  writeFileSync(join(root, "packages", "app", "src", "main.ts"), 'import { util } from "~/util";\n');
  writeFileSync(join(root, "packages", "app", "src", "util.ts"), "export const util = 1;\n");
  writeFileSync(join(root, "packages", "ui", "src", "util.ts"), "export const util = 2;\n");
  writeFileSync(join(root, "packages", "ui", "src", "button.ts"), 'import { util } from "~/util";\n');

  const idx = buildIndex(root);
  const imports = (p) => idx.files.find((f) => f.path === p).imports;
  assert.deepEqual(imports("packages/app/src/main.ts"), ["packages/app/src/util.ts"]);
  assert.deepEqual(imports("packages/ui/src/button.ts"), ["packages/ui/src/util.ts"]);
});

test("a referenced config never outranks a nearer or equal config of the repo's own", () => {
  // Two halves of the same rule. At the root, the repo's own `@/*` must beat the one a referenced
  // config declares for the same directory — they are merged, and the nearer claim is tried first.
  // Below it, the package's aliases must still win for the package's files, even though the only
  // config declaring them was reached through a reference.
  const root = tempDir("cortex-tsrank-");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "other"), { recursive: true });
  mkdirSync(join(root, "packages", "app", "src"), { recursive: true });

  writeFileSync(
    join(root, "tsconfig.json"),
    `{
      "compilerOptions": { "paths": { "@/*": ["./src/*"] } },
      "references": [{ "path": "./tsconfig.extra.json" }, { "path": "./packages/app" }]
    }`,
  );
  writeFileSync(join(root, "tsconfig.extra.json"), '{ "compilerOptions": { "paths": { "@/*": ["./other/*"] } } }');
  writeFileSync(join(root, "packages", "app", "tsconfig.json"), '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }');
  writeFileSync(join(root, "packages", "app", "tsconfig.app.json"), '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
  writeFileSync(join(root, "src", "thing.ts"), "export const thing = 1;\n");
  writeFileSync(join(root, "other", "thing.ts"), "export const thing = 2;\n");
  writeFileSync(join(root, "packages", "app", "src", "thing.ts"), "export const thing = 3;\n");
  writeFileSync(join(root, "src", "app.ts"), 'import { thing } from "@/thing";\n');
  writeFileSync(join(root, "packages", "app", "src", "main.ts"), 'import { thing } from "@/thing";\n');

  const idx = buildIndex(root);
  const imports = (p) => idx.files.find((f) => f.path === p).imports;
  assert.deepEqual(imports("src/app.ts"), ["src/thing.ts"]);
  assert.deepEqual(imports("packages/app/src/main.ts"), ["packages/app/src/thing.ts"]);
});

test("a reference cycle costs a config, never the run", () => {
  const root = tempDir("cortex-tscycle-");
  mkdirSync(join(root, "src"), { recursive: true });

  writeFileSync(
    join(root, "tsconfig.json"),
    '{ "files": [], "references": [{ "path": "./tsconfig.a.json" }] }',
  );
  writeFileSync(
    join(root, "tsconfig.a.json"),
    '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } }, "references": [{ "path": "./tsconfig.b.json" }] }',
  );
  writeFileSync(join(root, "tsconfig.b.json"), '{ "references": [{ "path": "./tsconfig.a.json" }, { "path": "./tsconfig.json" }] }');
  writeFileSync(join(root, "src", "a.ts"), 'import { b } from "@/b";\n');
  writeFileSync(join(root, "src", "b.ts"), "export const b = 1;\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "src/a.ts").imports, ["src/b.ts"]);
});

test("a malformed referenced config loses its own aliases and nothing else", () => {
  // Same discipline the extends walk already keeps: a config that cannot be parsed costs its
  // aliases, never the index. The sibling reference must still be read.
  const root = tempDir("cortex-tsbad-");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "lib"), { recursive: true });

  writeFileSync(
    join(root, "tsconfig.json"),
    '{ "files": [], "references": [{ "path": "./tsconfig.broken.json" }, { "path": "./tsconfig.ok.json" }] }',
  );
  writeFileSync(join(root, "tsconfig.broken.json"), '{ "compilerOptions": { "paths": { "#lib/*": ["./lib/*"] } }');
  writeFileSync(join(root, "tsconfig.ok.json"), '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
  writeFileSync(join(root, "src", "a.ts"), 'import { b } from "@/b";\nimport { c } from "#lib/c";\n');
  writeFileSync(join(root, "src", "b.ts"), "export const b = 1;\n");
  writeFileSync(join(root, "lib", "c.ts"), "export const c = 1;\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "src/a.ts").imports, ["src/b.ts"]);
});

test("a reference to a config that is not there costs nothing", () => {
  const root = tempDir("cortex-tsmissing-");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } }, "references": [{ "path": "./packages/gone" }, {}] }',
  );
  writeFileSync(join(root, "src", "a.ts"), 'import { b } from "@/b";\n');
  writeFileSync(join(root, "src", "b.ts"), "export const b = 1;\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "src/a.ts").imports, ["src/b.ts"]);
});

test("a repo with no tsconfig resolves exactly as before", () => {
  // Alias resolution is strictly additive: it runs only after the relative resolver returns null,
  // so a repo that declares nothing can never see a different graph because of it.
  const root = tempDir("cortex-nots-");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.js"), 'import "./b.js";\nimport "@/ghost";\n');
  writeFileSync(join(root, "src", "b.js"), "export const b = 1;\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "src/a.js").imports, ["src/b.js"]);
});

test("a go import names a package, so one specifier reaches every file in that directory", () => {
  // The one language whose specifier resolves to many files, and the reason `resolve` returns an
  // array for everyone. The alias tests above cover JS twelve times over; this side of the seam had
  // no end-to-end coverage at all, which is where both known resolver bugs lived.
  const root = tempDir("cortex-go-");
  mkdirSync(join(root, "cmd", "serve"), { recursive: true });
  writeFileSync(join(root, "go.mod"), "module github.com/acme/tool\n\ngo 1.22\n");
  writeFileSync(
    join(root, "main.go"),
    'package main\n\nimport (\n\t"fmt"\n\t"github.com/acme/tool/cmd/serve"\n\t"github.com/spf13/cobra"\n)\n',
  );
  writeFileSync(join(root, "cmd", "serve", "serve.go"), "package serve\n");
  writeFileSync(join(root, "cmd", "serve", "flags.go"), "package serve\n");
  writeFileSync(join(root, "cmd", "serve", "serve_test.go"), "package serve\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "main.go").imports, [
    "cmd/serve/flags.go",
    "cmd/serve/serve.go",
  ]);
  assert.equal(
    idx.files.find((f) => f.path === "cmd/serve/serve_test.go").inbound,
    0,
    "importing a package does not give you its tests",
  );
  assert.ok(!idx.edges.some((e) => e.to.includes("cobra")), "another module is a dependency, not a file here");
});

test("a rust workspace resolves each crate against its own root, including one with no src/", () => {
  // ripgrep's layout: `crates/core/main.rs` has no src/ directory, so a crate root derived from
  // Cargo.toml + "/src" missed every import in it. And `crate::` must mean the crate the file
  // belongs to — resolving against the workspace points every member at one place.
  const root = tempDir("cortex-rs-");
  mkdirSync(join(root, "crates", "core"), { recursive: true });
  mkdirSync(join(root, "crates", "printer", "src"), { recursive: true });
  writeFileSync(join(root, "crates", "core", "main.rs"), "mod args;\nuse crate::args::Args;\n");
  writeFileSync(join(root, "crates", "core", "args.rs"), "pub struct Args;\n");
  writeFileSync(join(root, "crates", "printer", "src", "lib.rs"), "pub mod color;\nuse crate::color::Printer;\n");
  writeFileSync(join(root, "crates", "printer", "src", "color.rs"), "pub struct Printer;\n");

  const idx = buildIndex(root);
  const imports = (p) => idx.files.find((f) => f.path === p).imports;
  assert.deepEqual(imports("crates/core/main.rs"), ["crates/core/args.rs"]);
  assert.deepEqual(imports("crates/printer/src/lib.rs"), ["crates/printer/src/color.rs"]);
});

test("a pnpm workspace's apps reach its shared packages by name, and the packages stop reading as orphans", () => {
  const root = tempDir("cortex-ws-");
  mkdirSync(join(root, "apps", "web", "src"), { recursive: true });
  mkdirSync(join(root, "packages", "ui", "src"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{ "name": "mono", "private": true }\n');
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - packages/*\n");
  writeFileSync(join(root, "apps", "web", "package.json"), '{ "name": "@mono/web" }\n');
  writeFileSync(
    join(root, "apps", "web", "src", "main.tsx"),
    'import { Button } from "@mono/ui";\nimport { Card } from "@mono/ui/src/Card";\nimport React from "react";\n',
  );
  writeFileSync(join(root, "packages", "ui", "package.json"), '{ "name": "@mono/ui", "exports": { ".": "./src/index.ts" } }\n');
  writeFileSync(join(root, "packages", "ui", "src", "index.ts"), 'export * from "./Button";\n');
  writeFileSync(join(root, "packages", "ui", "src", "Button.tsx"), "export const Button = 1;\n");
  writeFileSync(join(root, "packages", "ui", "src", "Card.tsx"), "export const Card = 1;\n");

  const idx = buildIndex(root);
  assert.deepEqual(idx.files.find((f) => f.path === "apps/web/src/main.tsx").imports, [
    "packages/ui/src/Card.tsx",
    "packages/ui/src/index.ts",
  ]);
  assert.equal(idx.files.find((f) => f.path === "packages/ui/src/index.ts").inbound, 1);
  assert.ok(!idx.edges.some((e) => e.to.includes("react")), "an npm dependency is still not a file here");
  assert.deepEqual(buildIndex(root).edges, idx.edges, "and a second run agrees exactly");
});

test("a java class reaches the classes beside it that it names without an import", () => {
  const root = tempDir("cortex-java-");
  const pkg = join(root, "svc", "src", "main", "java", "com", "acme", "orders");
  const testPkg = join(root, "svc", "src", "test", "java", "com", "acme", "orders");
  mkdirSync(pkg, { recursive: true });
  mkdirSync(testPkg, { recursive: true });
  writeFileSync(
    join(pkg, "OrderService.java"),
    [
      "package com.acme.orders;",
      "",
      "/** Talks to OrderAudit only in this comment. */",
      "@Service",
      "public class OrderService {",
      "  private final OrderRepository repo = new OrderRepository();",
      '  String why = "OrderAudit is mentioned in a string";',
      "  java.util.List<OrderLine> lines() { return OrderMapper.map(repo); }",
      "}",
      "",
    ].join("\n"),
  );
  for (const name of ["OrderRepository", "OrderLine", "OrderMapper", "OrderAudit"]) {
    writeFileSync(join(pkg, `${name}.java`), `package com.acme.orders;\nclass ${name} {}\n`);
  }
  writeFileSync(join(testPkg, "OrderServiceTest.java"), "package com.acme.orders;\nclass OrderServiceTest { OrderService s; }\n");

  const idx = buildIndex(root);
  const at = (name) => `svc/src/main/java/com/acme/orders/${name}.java`;
  assert.deepEqual(idx.files.find((f) => f.path === at("OrderService")).imports, [
    at("OrderLine"),
    at("OrderMapper"),
    at("OrderRepository"),
  ]);
  assert.equal(idx.files.find((f) => f.path === at("OrderAudit")).inbound, 0, "a comment or a string is not a reference");
  assert.deepEqual(idx.files.find((f) => f.path.endsWith("OrderServiceTest.java")).imports, [at("OrderService")]);
});

// --- churn window ------------------------------------------------------------------------------

function gitRepo(build) {
  const root = tempDir("cortex-churn-");
  execFileSync("git", ["init", "-q", "."], { cwd: root });
  execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
  execFileSync("git", ["config", "user.name", "t"], { cwd: root });
  build(root);
  return root;
}

function commitAt(root, date) {
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "c"], {
    cwd: root,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
}

test("churn falls back to all history rather than silently scoring every file zero", () => {
  // A real repo with 11 commits, all older than the window, reported commits: 0 for all 120 files.
  // Nothing said so, and /write-area-brief's "ranked by size, churn and absence of tests" quietly
  // became ranked by size. A silent constant is worse than a wider window that names itself.
  const root = gitRepo((r) => writeFileSync(join(r, "a.js"), "export const a = 1;\n"));
  commitAt(root, "2020-01-01T00:00:00");

  const { counts, window } = hotspots(root);
  assert.equal(window, "all history", "the window says it widened");
  assert.equal(counts.get("a.js"), 1, "and the file actually has churn");

  const idx = buildIndex(root);
  assert.equal(idx.stats.churnWindow, "all history", "the index carries it, so reports can say it");
  assert.ok(idx.files.find((f) => f.path === "a.js").commits > 0);
});

test("a repo with recent history keeps the recent window", () => {
  // The window is recent by design — churn matters because it is current. The fallback must not
  // quietly turn every repo into an all-time count.
  const root = gitRepo((r) => writeFileSync(join(r, "a.js"), "export const a = 1;\n"));
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "now"], { cwd: root });

  const { window } = hotspots(root);
  assert.equal(window, "3 months ago");
});

test("no git at all is distinguishable from no churn", () => {
  // The same distinction UNRESOLVED_LANGUAGES keeps for imports: "I looked and found nothing" and
  // "I could not look" must not print the same sentence.
  const root = tempDir("cortex-nogit-");
  writeFileSync(join(root, "a.js"), "export const a = 1;\n");
  const { counts, window } = hotspots(root);
  assert.equal(window, null, "null means there was nothing to ask");
  assert.equal(counts.size, 0);
});

test("a directory's commits are commits, not the sum of its files' counts", () => {
  // Two commits over a real repo of 62 changed files read as "changed in 62 commits".
  const root = gitRepo((r) => {
    mkdirSync(join(r, "src", "ui"), { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(r, "src", "ui", `f${i}.js`), `export const a = ${i};\n`);
  });
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "one"], { cwd: root });
  writeFileSync(join(root, "src", "ui", "f0.js"), "export const a = 9;\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "two"], { cwd: root });

  const { counts, dirs } = hotspots(root);
  assert.equal(counts.get("src/ui/f0.js"), 2);
  assert.deepEqual([dirs.get("src"), dirs.get("src/ui")], [2, 2]);
  const idx = buildIndex(root);
  assert.deepEqual(idx.stats.dirCommits, { src: 2, "src/ui": 2 });
  const [b] = briefCandidates(idx.files, { stats: idx.stats });
  assert.equal(b.commits, 2);
  assert.ok(b.reasons.includes("2 commits in the last three months"));
});
