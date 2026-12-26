// Import forms a single pattern cannot hold (lib/import-scan.mjs), asserted on the finished graph.
//
// Each fixture is a repo whose real dependencies are known, and the whole edge list is compared. A
// missing edge reads downstream as "nothing depends on this", and an invented one as a dependency
// nobody can find in the code, so both directions are the test.

import { tempDir } from "./tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildIndex } from "../lib/build.mjs";
import { analyse, render } from "../lib/findings.mjs";
import { blindLanguages, extractImports } from "../lib/imports.mjs";
import { findOrphans } from "../lib/orphans.mjs";

function repo(files) {
  const root = tempDir("cortex-forms-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, index: buildIndex(root) };
}
const edgesOf = (files) => repo(files).index.edges.map((e) => `${e.from} -> ${e.to}`);
const graph = (files, want) => assert.deepEqual(edgesOf(files), want);
const row = (index, lang) => index.stats.unresolved.find((r) => r.lang === lang);

// --- Python ------------------------------------------------------------------------------------------

test("python: `from package import module` reaches the module, relative and absolute", () => {
  const files = {
    "shop/__init__.py": "", "shop/views.py": "x = 1\n", "shop/models.py": "y = 1\n", "shop/admin/__init__.py": "",
    "shop/urls.py": "from . import views\nfrom shop import models as m, admin\n",
    "shop/admin/site.py": "from .. import (\n    views,  # the (old) views\n    models,\n)\n",
  };
  graph(files, [
    "shop/admin/site.py -> shop/__init__.py", "shop/admin/site.py -> shop/models.py", "shop/admin/site.py -> shop/views.py",
    "shop/urls.py -> shop/__init__.py", "shop/urls.py -> shop/admin/__init__.py", "shop/urls.py -> shop/models.py", "shop/urls.py -> shop/views.py",
  ]);
  const { index, root } = repo(files);
  assert.deepEqual(findOrphans(index, root), [], "a module somebody imports is not unreferenced");
});

test("python: every module of an `import` list, across a continued line and an alias", () => {
  graph(
    { "a.py": "import b, c as see, \\\n    d\nimport os, sys\n", "b.py": "", "c.py": "", "d.py": "" },
    ["a.py -> b.py", "a.py -> c.py", "a.py -> d.py"],
  );
});

test("python: a name that is an attribute draws no edge, however tempting a file elsewhere", () => {
  graph({
    // `helper` is defined in the package; the root helper.py and the other `lib` are other modules.
    "lib/__init__.py": "helper = 1\n", "helper.py": "", "tool/lib/helper.py": "", "tool/run.py": "from lib import helper\n",
    // `store.py` is a module, so nothing imported from it is a file, not even store/item.py's namesake.
    "app/__init__.py": "", "app/store.py": "item = 1\n", "app/store_test/item.py": "", "app/main.py": "from .store import item\nfrom app.store import item\n",
  }, ["app/main.py -> app/store.py", "tool/run.py -> lib/__init__.py"]);
});

test("python: an import shown in a docstring or a comment is not one", () => {
  graph({
    "a.py": '"""Usage:\n\n    from b import c\n    import d\n"""\n# import d\nx = "it\'s"\ny = \'"""\'\nimport e\n',
    "b/c.py": "", "d.py": "", "e.py": "",
  }, ["a.py -> e.py"]);
});

test("python: a package with no __init__.py is still a package, and a package beats a module", () => {
  graph({ "main.py": "from ns import part\nfrom both import x\n", "ns/part.py": "", "both.py": "", "both/__init__.py": "", "both/x.py": "" },
    ["main.py -> both/__init__.py", "main.py -> both/x.py", "main.py -> ns/part.py"]);
});

test("a relative import that climbs out of the indexed root matches nothing inside it", () => {
  // Both files exist under the names a dropped `..` would leave behind.
  graph({
    "src/a.py": "from ....shared import x\n", "shared.py": "", "shared/x.py": "",
    "web/a.js": "import '../../shared/y.js';\n", "shared/y.js": "",
    "p/a.php": "<?php require __DIR__ . '/../../shared/z.php';\n", "shared/z.php": "<?php\n",
  }, []);
});

test("a Go replace or a PHP root constant that points above the indexed root matches nothing in it", () => {
  graph({
    "go.mod": "module example.com/m\n\nreplace example.com/q => ../q\n", "a.go": 'package m\nimport "example.com/q/k"\n', "q/k/k.go": "package k\n",
    "boot.php": "<?php\ndefine('ABOVE', dirname(__DIR__) . '/');\nrequire ABOVE . 'inc/a.php';\n", "inc/a.php": "<?php\n",
  }, []);
});

test("identifiers are not only ASCII", () => {
  graph({
    "магазин/__init__.py": "", "магазин/плащане.py": "", "main.py": "from магазин import плащане\n",
    "src/main/java/x/A.java": "package x;\nimport y.Плащане;\nclass A { Кошница k; }\n",
    "src/main/java/x/Кошница.java": "package x;\nclass Кошница {}\n", "src/main/java/y/Плащане.java": "package y;\npublic class Плащане {}\n",
  }, [
    "main.py -> магазин/__init__.py", "main.py -> магазин/плащане.py",
    "src/main/java/x/A.java -> src/main/java/x/Кошница.java", "src/main/java/x/A.java -> src/main/java/y/Плащане.java",
  ]);
});

// --- Go ----------------------------------------------------------------------------------------------

test("go: a module below the root, and a single-line import with an alias", () => {
  graph({
    "backend/go.mod": "module example.com/be\n",
    "backend/main.go": 'package main\n\nimport st "example.com/be/store"\nimport _ "example.com/be/side"\nimport "fmt"\n',
    "backend/store/s.go": "package store\n", "backend/side/s.go": "package side\n",
  }, ["backend/main.go -> backend/side/s.go", "backend/main.go -> backend/store/s.go"]);
});

test("go: a parenthesis in a comment does not end the block, and a commented import is not one", () => {
  graph({
    "go.mod": "module example.com/m\n", "a/a.go": "package a\n", "b/b.go": "package b\n", "c/c.go": "package c\n",
    "main.go": '/* Package main.\n\n   import "example.com/m/c"\n*/\npackage main\n\nimport (\n\t"example.com/m/a" // for a.Do()\n\t// "example.com/m/c"\n\tbb "example.com/m/b"\n)\n\nconst tpl = `\nimport "example.com/m/c"\n`\n',
  }, ["main.go -> a/a.go", "main.go -> b/b.go"]);
});

test("go: go.work and a local replace say where a module is; an ambiguous name draws nothing", () => {
  const files = {
    "go.work": "go 1.22\n\nuse (\n\t./app // the service\n\t./lib\n)\n",
    "app/go.mod": "module example.com/app\n\nrequire example.com/fork v1.0.0\n\nreplace example.com/fork => ../third/fork\n",
    "app/main.go": 'package main\nimport (\n "example.com/lib/x"\n "example.com/fork/y"\n)\n',
    "lib/go.mod": "module example.com/lib\n", "lib/x/x.go": "package x\n",
    "old/lib/go.mod": "module example.com/lib\n", "old/lib/x/x.go": "package x\n",
    "third/fork/go.mod": "module example.com/original\n", "third/fork/y/y.go": "package y\n",
  };
  graph(files, ["app/main.go -> lib/x/x.go", "app/main.go -> third/fork/y/y.go"]);
  const { "go.work": _, ...noWork } = files;
  graph(noWork, ["app/main.go -> third/fork/y/y.go"]);
});

test("go: a module's own packages win over another module that carries the same name", () => {
  const tree = (d) => ({ [`${d}/go.mod`]: "module example.com/demo\n", [`${d}/main.go`]: 'package main\nimport "example.com/demo/x"\n', [`${d}/x/x.go`]: "package x\n" });
  graph({ ...tree("one"), ...tree("two") }, ["one/main.go -> one/x/x.go", "two/main.go -> two/x/x.go"]);
});

// --- Java --------------------------------------------------------------------------------------------

test("java: a wildcard import reaches the classes the code names, and only those", () => {
  const j = "src/main/java";
  graph({
    [`${j}/x/A.java`]: "package x;\nimport y.*;\nimport static z.Consts.*;\nclass A { B b; Local l; /* Unused */ }\n",
    [`${j}/x/Local.java`]: "package x;\nclass Local {}\n",
    [`${j}/y/B.java`]: "package y;\npublic class B {}\n", [`${j}/y/Unused.java`]: "package y;\npublic class Unused {}\n",
    // The file's own package wins over an on-demand import, so this one is not what `Local` names.
    [`${j}/y/Local.java`]: "package y;\npublic class Local {}\n",
    [`${j}/z/Consts.java`]: "package z;\npublic class Consts {}\n",
  }, [`${j}/x/A.java -> ${j}/x/Local.java`, `${j}/x/A.java -> ${j}/y/B.java`, `${j}/x/A.java -> ${j}/z/Consts.java`]);
});

// --- Rust --------------------------------------------------------------------------------------------

test("rust: grouped uses, super:: and self::, down to the module that owns the item", () => {
  graph({
    "src/lib.rs": "mod a;\nmod b;\nmod c;\npub struct Config;\n",
    "src/a.rs": "use crate::{b::{B, self}, c as see, Config};\nmod inner;\n",
    "src/a/inner.rs": "use super::super::c::C;\nuse super::Helper;\n",
    "src/b.rs": "use super::c::C;\n",
    "src/c.rs": "use self::nothing::X;\n",
  }, [
    "src/a.rs -> src/a/inner.rs", "src/a.rs -> src/b.rs", "src/a.rs -> src/c.rs", "src/a.rs -> src/lib.rs",
    "src/a/inner.rs -> src/a.rs", "src/a/inner.rs -> src/c.rs", "src/b.rs -> src/c.rs",
    "src/lib.rs -> src/a.rs", "src/lib.rs -> src/b.rs", "src/lib.rs -> src/c.rs",
  ]);
});

test("rust: super:: inside an inline module names the file it is written in, not the one above", () => {
  graph({
    "src/lib.rs": "mod a;\nmod helper;\n",
    "src/helper.rs": "",
    // `'}'`, the lifetime and the raw string would each put the brace count out if read as code.
    "src/a.rs": "fn f<'a>(x: &'a str) -> char { '}' }\nconst S: &str = r#\"} \" }\"#; /* } /* } */ } */\n#[cfg(test)]\nmod tests {\n    use super::*;\n    use super::helper::X;\n    use super::super::helper;\n}\n",
  }, ["src/a.rs -> src/helper.rs", "src/lib.rs -> src/a.rs", "src/lib.rs -> src/helper.rs"]);
  assert.deepEqual(extractImports("mod tests { use super::*; use super::helper::X; }\nuse super::y;\n", "rust"), ["self", "self::helper::X", "super::y"]);
});

test("rust: a workspace crate is reached by the name its Cargo.toml gives it; a dependency is not", () => {
  graph({
    "crates/my-core/Cargo.toml": '[package]\nname = "my-core"\n\n[dependencies]\nname = "decoy"\n',
    "crates/my-core/src/lib.rs": "pub mod parse;\n", "crates/my-core/src/parse.rs": "",
    "crates/cli/Cargo.toml": '[package]\nname = "cli"\n',
    "crates/cli/src/main.rs": "use my_core::{parse::P, Config};\nuse serde::Deserialize;\n", "crates/cli/src/serde.rs": "",
    "crates/my-core/tests/it.rs": "use my_core::parse;\n#[path = \"support/util.rs\"]\nmod util;\n", "crates/my-core/tests/support/util.rs": "",
  }, [
    "crates/cli/src/main.rs -> crates/my-core/src/lib.rs", "crates/cli/src/main.rs -> crates/my-core/src/parse.rs",
    "crates/my-core/src/lib.rs -> crates/my-core/src/parse.rs",
    "crates/my-core/tests/it.rs -> crates/my-core/src/parse.rs", "crates/my-core/tests/it.rs -> crates/my-core/tests/support/util.rs",
  ]);
});

test("rust: a module may be called ext, path or anything else a tag could be", () => {
  graph({ "src/lib.rs": "mod ext;\nmod path;\nuse ext::thing;\n", "src/ext.rs": "", "src/path.rs": "use crate::ext::Y;\n" },
    ["src/lib.rs -> src/ext.rs", "src/lib.rs -> src/path.rs", "src/path.rs -> src/ext.rs"]);
});

test("rust: std's own crates, and a registry crate, are not the workspace member of that name", () => {
  const lib = (name) => ({ [`crates/${name}/Cargo.toml`]: `[package]\nname = "${name}"\n`, [`crates/${name}/src/lib.rs`]: "" });
  graph({
    ...lib("core"), ...lib("log"), ...lib("util"),
    "crates/a/Cargo.toml": '[package]\nname = "a"\n\n[dependencies]\nlog = "0.4"\nutil = { path = "../util" }\n',
    "crates/a/src/lib.rs": "use core::fmt;\nuse log::info;\nuse util::X;\n",
    // Declared, `core` is the member: a dependency's name wins over std's.
    "crates/b/Cargo.toml": '[package]\nname = "b"\n\n[dependencies.core]\npath = "../core"\n',
    "crates/b/src/lib.rs": "use core::Thing;\n",
    // Said once for the workspace, and taken from there.
    "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n\n[workspace.dependencies]\nlog = { version = "0.4", features = ["std"] }\nutil = { path = "crates/util" }\n',
    "crates/c/Cargo.toml": '[package]\nname = "c"\n\n[dev-dependencies]\nlog.workspace = true\nutil = { workspace = true }\n',
    "crates/c/src/lib.rs": "use log::info;\nuse util::X;\n",
  }, ["crates/a/src/lib.rs -> crates/util/src/lib.rs", "crates/b/src/lib.rs -> crates/core/src/lib.rs", "crates/c/src/lib.rs -> crates/util/src/lib.rs"]);
});

test("rust: a module the file declares wins over a crate of that name, and is followed inside", () => {
  graph({
    "src/main.rs": "use util::deep::X;\nmod util;\n", "src/util.rs": "pub mod deep;\n", "src/util/deep.rs": "",
    "util/Cargo.toml": '[package]\nname = "util"\n', "util/src/lib.rs": "",
  }, ["src/main.rs -> src/util.rs", "src/main.rs -> src/util/deep.rs", "src/util.rs -> src/util/deep.rs"]);
});

test("one hostile file costs its own imports, never the index", () => {
  const n = 30_000;
  const started = Date.now();
  const edges = edgesOf({
    "src/lib.rs": `mod a;\nuse ${"{".repeat(n)}a${"}".repeat(n)};\n`, "src/a.rs": "use a ".repeat(n),
    "b.py": `from ${" ".repeat(n * 8)}`, "c.py": `from .${" ".repeat(n * 8)}`, "d.php": "use x{\n".repeat(n),
  });
  assert.deepEqual(edges, ["src/lib.rs -> src/a.rs"]);
  assert.ok(Date.now() - started < 15_000, "and is read in time that grows with its size");
});

// --- PHP ---------------------------------------------------------------------------------------------

test("php: require and include, bare and anchored to the file", () => {
  graph({
    "index.php": "<?php\nrequire_once 'inc/db.php';\ninclude __DIR__ . '/inc/header.php';\n// include 'inc/dead.php';\n/*\n include 'inc/dead.php';\n*/\n",
    "admin/page.php": "<?php\n(include dirname(__FILE__) . \"/menu.php\") or die();\nrequire(dirname(__DIR__) . DIRECTORY_SEPARATOR . 'inc/db.php');\nif ($x) include_once('inc/header.php');\nrequire dirname(__DIR__, 1) . '/inc/' . 'more.php';\n",
    "admin/menu.php": "<p>Please include 'the form' below; it's required.</p>\n<?php include '../inc/footer.php' ?>\n",
    "inc/db.php": "<?php\n", "inc/header.php": "<?php\n", "inc/dead.php": "<?php\n", "inc/footer.php": "<?php\n", "inc/more.php": "<?php\n",
  }, [
    "admin/menu.php -> inc/footer.php",
    "admin/page.php -> admin/menu.php", "admin/page.php -> inc/db.php", "admin/page.php -> inc/header.php", "admin/page.php -> inc/more.php",
    "index.php -> inc/db.php", "index.php -> inc/header.php",
  ]);
});

test("php: a path constant the source defines once is followed, and one it defines twice is not", () => {
  graph({
    "load.php": "<?php\ndefined('ROOT') || define( 'ROOT', __DIR__ . '/' );\ndefine('INC', 'includes');\ndefine('LIB', ROOT . INC . '/lib');\n",
    // The same directory said another way is the same value.
    "admin/a.php": "<?php\ndefine('ROOT', dirname(__DIR__) . '/');\nrequire ROOT . 'includes/x.php';\nrequire_once ROOT . INC . '/y.php';\nrequire LIB . '/z.php';\nrequire THEME . '/x.php';\nrequire ROOT . $name;\n",
    "one.php": "<?php\ndefine('THEME', __DIR__ . '/includes');\n", "two.php": "<?php\ndefine('THEME', __DIR__ . '/other');\n",
    "includes/x.php": "<?php\n", "includes/y.php": "<?php\n", "includes/lib/z.php": "<?php\n", "other/x.php": "<?php\n",
  }, ["admin/a.php -> includes/lib/z.php", "admin/a.php -> includes/x.php", "admin/a.php -> includes/y.php"]);
});

test("php: grouped and comma-separated use, and PSR-0's namespace in the path", () => {
  graph({
    "composer.json": '{"autoload":{"psr-4":{"App\\\\":"src/"},"psr-0":{"Old\\\\":"legacy/"}}}',
    "src/A.php": "<?php\nnamespace App;\nuse App\\M\\{B, Sub\\C as See, function f};\nuse App\\D, App\\E as F;\nuse Old\\Thing;\n$f = function () use ($x) {};\n",
    "src/M/B.php": "<?php\n", "src/M/Sub/C.php": "<?php\n", "src/D.php": "<?php\n", "src/E.php": "<?php\n", "legacy/Old/Thing.php": "<?php\n",
  }, ["src/A.php -> legacy/Old/Thing.php", "src/A.php -> src/D.php", "src/A.php -> src/E.php", "src/A.php -> src/M/B.php", "src/A.php -> src/M/Sub/C.php"]);
});

test("php: a root constant holding a bare directory, and one declared with const", () => {
  graph({
    "boot.php": "<?php\ndefine('ROOT', __DIR__);\ndefine('UP', dirname(__FILE__));\nconst BASE = __DIR__ . '/lib/';\nconst OTHER = 1, NAME = 'x';\n",
    // `ROOT . 'inc/d.php'` has no separator, so PHP reads a path beside the directory, not inside it.
    "web/x.php": "<?php\nrequire ROOT . '/inc/a.php';\nrequire UP . '/inc/b.php';\nrequire BASE . 'c.php';\nrequire ROOT . 'inc/d.php';\n",
    "inc/a.php": "<?php\n", "inc/b.php": "<?php\n", "inc/d.php": "<?php\n", "lib/c.php": "<?php\n",
  }, ["web/x.php -> inc/a.php", "web/x.php -> inc/b.php", "web/x.php -> lib/c.php"]);
});

test("php: a class constant is not a path constant", () => {
  graph({
    "a/K.php": "<?php\nclass K {\n  const ROOT = __DIR__ . '/';\n}\n", "x.php": "<?php\nrequire ROOT . 'b.php';\n", "a/b.php": "<?php\n",
  }, []);
});

// --- what is still not resolved is said ------------------------------------------------------------------

test("an in-repo import that reached no file is counted, and a dependency is not", () => {
  const { index } = repo({
    "app.php": "<?php\nrequire 'lib.php';\nrequire $dir . '/db.php';\nrequire ABSPATH . 'wp-load.php';\nrequire __DIR__ . '/vendor/autoload.php';\n", "lib.php": "<?php\n",
    "go.mod": "module example.com/m\n", "main.go": 'package main\nimport (\n "fmt"\n "github.com/x/y"\n "example.com/m/gen"\n "example.com/m/ok"\n)\n', "ok/o.go": "package ok\n",
    "src/lib.rs": "mod gone;\nmod here;\nuse serde::X;\nuse self::here::Y;\n", "src/here.rs": "",
    "p/__init__.py": "", "p/a.py": "import os\nfrom .gone import z\nfrom .sub import part, other\nfrom . import nothing\n", "p/sub/part.py": "",
  });
  const got = Object.fromEntries(index.stats.unresolved.map((r) => [r.lang, [r.imports, r.files, r.examples]]));
  assert.deepEqual(got, {
    go: [1, 1, ["main.go: example.com/m/gen"]],
    php: [2, 1, ["app.php: $dir . '/db.php'", "app.php: {ABSPATH}wp-load.php"]],
    python: [1, 1, ["p/a.py: .gone"]],
    rust: [1, 1, ["src/lib.rs: gone"]],
  });
  assert.deepEqual(blindLanguages(index), [], "a language with edges is partly covered, not blind");
  assert.match(render(index, [], { day: "2026-01-01" }), /not followed: go 1 in 1 file .*php 2 in 1 file \(e\.g\. app\.php: \$dir/);
});

test("a language none of whose in-repo imports resolved is reported blind, not unreferenced", () => {
  // Go from before modules: the import path is right and nothing in the repo says what it means.
  const { index, root } = repo({
    "main.go": 'package main\nimport "github.com/me/tool/store"\nfunc main() {}\n', "store/s.go": "package store\n", "store/other.go": "package store\n",
    "A.php": "<?php\nuse Acme\\B;\n", "B.php": "<?php\nnamespace Acme;\nclass B {}\n",
  });
  assert.equal(row(index, "go").resolved, 0);
  assert.deepEqual(blindLanguages(index), ["go", "php"]);
  assert.deepEqual(findOrphans(index, root), []);
  assert.match(analyse(index, root).find((f) => /does not cover/.test(f.title)).title, /go, php/);
});

test("an index from before the count is read as having none", () => {
  const { index, root } = repo({ "a.py": "import b\n", "b.py": "" });
  delete index.stats.unresolved;
  assert.deepEqual(blindLanguages(index), []);
  assert.doesNotMatch(render(index, analyse(index, root), { day: "2026-01-01" }), /not followed/);
});
