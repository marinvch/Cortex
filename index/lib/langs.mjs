import { UNRESOLVED_LANGUAGES, javaCode } from "./imports.mjs";
import { byText } from "./order.mjs";
import { TEST_DATA_DIRS, inTestSupportDir, isTestData } from "../../core/path-kinds.js";

// The fixture and test-support rules live in `core/path-kinds.js`, because the `graph` MCP tool
// leaves out the same files the graph report does. Re-exported so this stays the module to ask.
export { inTestSupportDir, isTestData };

// Extension → language. Deliberately small: a context manager needs to know what KIND of file
// something is, not to be a linguist. Unknown extensions fall through to "other" and still get
// indexed, because an unrecognised file is still part of the repo's surface.
const BY_EXT = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin",
  cs: "csharp", php: "php", swift: "swift", scala: "scala", ex: "elixir", exs: "elixir",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp",
  sh: "shell", bash: "shell", zsh: "shell", ps1: "powershell",
  sql: "sql", graphql: "graphql", gql: "graphql", proto: "protobuf", prisma: "prisma",
  md: "markdown", mdx: "markdown", rst: "restructuredtext", txt: "text",
  json: "json", yml: "yaml", yaml: "yaml", toml: "toml", ini: "ini", xml: "xml",
  html: "html", css: "css", scss: "scss", sass: "scss", less: "less", vue: "vue", svelte: "svelte",
  tf: "terraform", hcl: "terraform", dockerfile: "dockerfile", gradle: "gradle", bat: "batch", cmd: "batch", tex: "tex",
  // Languages with no resolver (`UNRESOLVED_LANGUAGES`). An extension several languages share is
  // here only when one of them is the usual meaning; `SHARED` below reads the file for the rest.
  cbl: "cobol", cob: "cobol", cpy: "cobol", cobol: "cobol", jcl: "jcl", pli: "pl1", pl1: "pl1", rexx: "rexx", rex: "rexx",
  rpg: "rpg", rpgle: "rpg", sqlrpgle: "rpg", abap: "abap", sas: "sas",
  pas: "pascal", dpr: "pascal", dpk: "pascal", lpr: "pascal",
  vb: "visual-basic", bas: "visual-basic", frm: "visual-basic", ctl: "visual-basic", vbs: "visual-basic",
  f: "fortran", for: "fortran", ftn: "fortran", f77: "fortran", f90: "fortran", f95: "fortran", f03: "fortran", f08: "fortran",
  adb: "ada", ads: "ada", ada: "ada", asm: "assembly", s: "assembly", prg: "foxpro",
  sru: "powerbuilder", srw: "powerbuilder", srd: "powerbuilder", srf: "powerbuilder", srm: "powerbuilder", sra: "powerbuilder",
  tsql: "tsql", plsql: "plsql", pls: "plsql", plb: "plsql", pks: "plsql", pkb: "plsql", pck: "plsql",
  prc: "plsql", fnc: "plsql", trg: "plsql", tps: "plsql", tpb: "plsql",
  pl: "perl", pm: "perl", t: "perl", asp: "asp", asa: "asp", cfm: "coldfusion", cfc: "coldfusion", trigger: "apex",
  lua: "lua", r: "r", dart: "dart", clj: "clojure", cljs: "clojure", cljc: "clojure", hs: "haskell", erl: "erlang", hrl: "erlang",
  groovy: "groovy", m: "objective-c", mm: "objective-c", fs: "fsharp", fsi: "fsharp", fsx: "fsharp", ml: "ocaml", mli: "ocaml",
  jl: "julia", zig: "zig", nim: "nim", cr: "crystal", sol: "solidity", tcl: "tcl", lisp: "lisp", lsp: "lisp", el: "lisp", scm: "lisp",
};

// Extensions that name no one language, and what the file has to say for each. The first match wins;
// none leaves the path's own answer. Every pattern starts at a line start or a word and repeats
// nothing twice, so a hostile file costs time in proportion to its size.
const SQL_ROUTINE = /^[ \t]*(?:create|alter)\s+(?:or\s+(?:replace|alter)\s+)?(?:(?:non)?editionable\s+)?(?:proc|procedure|function|package|trigger|type\s+body)\b/im;
const POSTGRES = /\$\w{0,40}\$|\blanguage\s+'?plpgsql/i;
const TSQL = /^[ \t]*go[ \t]?;?\r?$|\bset\s+nocount\b|\bdeclare\s+@\w|\bdbo\./im;
const PLSQL = /^[ \t]*create\s+(?:or\s+replace\s+)?(?:(?:non)?editionable\s+)?package\b|\bvarchar2\b|\bpls_integer\b|\bsys_refcursor\b|\bdbms_\w|%(?:row)?type\b/im;
const routine = (dialect) => (text) => SQL_ROUTINE.test(text) && !POSTGRES.test(text) && dialect.test(text);
const says = (re) => (text) => re.test(text);
const SHARED = {
  cls: [
    ["visual-basic", says(/^VERSION \d|^Attribute VB_/m)],
    ["tex", says(/\\(?:NeedsTeXFormat|ProvidesClass|LoadClass)\b/)],
    ["apex", says(/^[ \t]*(?:@\w+[ \t]+)?(?:public|private|global)\s+(?:(?:virtual|abstract|(?:with|without|inherited)\s+sharing)\s+){0,3}(?:class|interface|enum)\b/im)],
  ],
  // T-SQL and PL/SQL are programs that call each other. A table definition stays `sql`, a schema.
  sql: [["tsql", routine(TSQL)], ["plsql", routine(PLSQL)]],
  m: [["objective-c", says(/^[ \t]*(?:#import|@interface|@implementation|@protocol|@import)\b/m)], ["matlab", says(/^[ \t]*(?:function\b|classdef\b|%)/m)]],
};

const BY_NAME = {
  dockerfile: "dockerfile", makefile: "make", ".gitignore": "config", ".cortexignore": "config",
  ".gitattributes": "config", ".editorconfig": "config", "version": "config",
};

const CODE = new Set([
  "javascript", "typescript", "python", "ruby", "go", "rust", "java",
  "php", "vue", "svelte",
  ...UNRESOLVED_LANGUAGES,
]);
/** Every language `categoryOf` calls code — each needs an import extractor or a place on the blind list. */
export const CODE_LANGUAGES = CODE;
const DOCS = new Set(["markdown", "restructuredtext", "text", "tex"]);
const CONFIG = new Set(["json", "yaml", "toml", "ini", "xml", "config", "prisma"]);
const INFRA = new Set(["dockerfile", "terraform", "make", "gradle"]);
const SCRIPT = new Set(["shell", "powershell", "batch"]);
const SCHEMA = new Set(["sql", "graphql", "protobuf"]);

const extOf = (path) => {
  const name = path.split("/").pop().toLowerCase();
  return name.includes(".") ? name.split(".").pop() : "";
};

export function detectLanguage(path) {
  const name = path.split("/").pop().toLowerCase();
  // Own keys only: a file named `constructor` found Object's member, and its language was a function.
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
  if (name.startsWith("dockerfile")) return "dockerfile";
  const ext = extOf(path);
  return Object.hasOwn(BY_EXT, ext) ? BY_EXT[ext] : "other";
}

/** Whether `languageOf` needs the text of this file to answer. */
export const needsTextForLanguage = (path) => Object.hasOwn(SHARED, extOf(path));

/** Whether the name says what the file is, or its text would: what a reader would call source. */
export const isKnownType = (path) => detectLanguage(path) !== "other" || needsTextForLanguage(path);

/** `detectLanguage`, settled by the file's text where the extension names more than one language. */
export function languageOf(path, text) {
  const rows = needsTextForLanguage(path) && text ? SHARED[extOf(path)] : [];
  return rows.find(([, is]) => is(text))?.[0] ?? detectLanguage(path);
}

// Files nobody expects a graph of: data, assets, settings, and the names a repo carries by custom.
const KNOWN_DATA = new Set([
  "svg", "csv", "tsv", "log", "snap", "map", "env", "example", "sample", "cfg", "conf", "config", "properties", "po", "pot", "resx", "strings",
  "lock", "sum", "mod", "work", "pem", "crt", "cer", "key", "pub", "patch", "diff", "plist", "sln", "csproj", "vbproj", "fsproj", "vcxproj",
  "props", "targets", "dproj", "vbp", "geojson", "jsonl", "ndjson", "json5", "jsonc", "ipynb", "webmanifest", "adoc", "asciidoc", "org", "j2", "tmpl",
]);
const KNOWN_NAME = /^(?:\.|(?:licen[cs]e|copying|notice|authors|contributors|changelog|changes|news|readme|install|todo|codeowners|owners|maintainers|procfile|gemfile|rakefile|podfile|brewfile|vagrantfile|jenkinsfile|justfile|gradlew|mvnw|cname)(?:$|[.-]))/i;

/** `.nsp`, or "no extension", for an indexed file of a type Cortex does not know; else null. */
function unknownExt(f) {
  if (f?.lang !== "other") return null;
  const ext = extOf(f.path);
  if (KNOWN_DATA.has(ext) || KNOWN_NAME.test(f.path.split("/").pop())) return null;
  return ext ? `.${ext}` : "no extension";
}

/** The unknown types among `files`, sorted. */
export const unknownExtensions = (files) => [...new Set(files.map(unknownExt).filter(Boolean))].sort(byText);

/**
 * `{ files, types: [{ ext, files }] }` for the files of no type Cortex knows, or null when they are too
 * few to change what a report means: under 5, or under a tenth of the repo with no type of 50.
 */
export function unknownTypes(files) {
  const counts = new Map();
  let total = 0;
  for (const f of files) {
    const key = unknownExt(f);
    if (!key) continue;
    total++;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const types = [...counts].map(([ext, n]) => ({ ext, files: n })).sort((a, b) => b.files - a.files || byText(a.ext, b.ext));
  if (total < 5 || (total < files.length / 10 && types[0].files < 50)) return null;
  return { files: total, types };
}

/** One line naming the most common of them, or null. */
export function unknownTypesLine(index) {
  const u = unknownTypes(index.files);
  if (!u) return null;
  const shown = u.types.slice(0, 5).map((t) => `${t.ext} ${t.files}`).join(", ");
  return `${u.files} files are of a type Cortex does not know: ${shown}${u.types.length > 5 ? ` and ${u.types.length - 5} more type${u.types.length === 6 ? "" : "s"}` : ""}`;
}

export function categoryOf(lang) {
  if (CODE.has(lang)) return "code";
  if (DOCS.has(lang)) return "docs";
  if (CONFIG.has(lang)) return "config";
  if (INFRA.has(lang)) return "infra";
  if (SCRIPT.has(lang)) return "script";
  if (SCHEMA.has(lang)) return "schema";
  if (lang === "html" || lang === "css" || lang === "scss" || lang === "less") return "markup";
  return "other";
}

// Test detection is convention-based across the ecosystems Cortex is likely to meet. Getting this
// wrong in either direction matters: a missed test file reads as "untested" in the findings report.
//
// Three kinds of pattern, kept apart because two exceptions below turn on which kind matched: a
// test DIRECTORY, a file NAMED as a test, and a name that merely starts with `test-`.
const TEST_DIR_PATTERNS = [/(^|\/)__tests__\//, /(^|\/)tests?\//, /(^|\/)spec\//];
const TEST_NAME_PATTERNS = [
  /\.test\.[a-z]+$/, /\.spec\.[a-z]+$/, /_test\.[a-z]+$/, /_spec\.[a-z]+$/,
  /(^|\/)test_[^/]+\.py$/, /(^|\/)conftest\.py$/,
  // The hyphenated prefix is how shell and ops repos have named tests for decades — `test-foo.sh`
  // next to `foo.sh` — and bats is the other shell convention. Restricted to these extensions on
  // purpose: `src/test-utils.ts` is a helper, not a test.
  /\.bats$/,
  /Test[s]?\.(java|kt|cs|scala|vb|pas|groovy|fs)$/, /Spec\.(kt|scala|groovy)$/,
  // Perl's own suffix, and the name Delphi's DUnit wizard writes.
  /\.t$/, /(^|\/)Test[A-Z_][^/]*\.pas$/,
];
const TEST_PREFIX_PATTERN = /(^|\/)test-[^/]+\.(sh|bash|zsh|py)$/;

// A runner's setup file: its config loads it, and it holds no test. In a test directory it was
// counted because of where it sits (`src/test/setup.ts`, #548). Only these names, and only when the
// directory is the sole reason: `tests/setup.test.js` is a test, `tests/helpers.ts` keeps its status.
const SETUP_FILE = /(^|\/)(?:setup|setup-?tests|test-?setup|(?:vitest|jest|playwright)\.setup|global-?setup|global-?teardown|teardown)\.[a-z]+$/i;

// Agent configuration. A hook or a skill's script under `.claude/` is named for what it guards —
// /setup-repo's own `.claude/hooks/test-paths.sh` fences the Tester — so there only a file NAMED as a
// test is one. Without this, installing the agent team raised the repo's test count by one.
const AGENT_CONFIG = /(^|\/)\.claude\//;

/**
 * Whether a file is the kind of thing that can BE a test: code, a script, or a `.bats` suite.
 *
 * The directory patterns above say where tests live, and a test directory also holds READMEs,
 * fixtures, snapshots and — once `/write-area-brief tests` has run — an `AGENTS.md`. On pmndrs/zustand
 * that brief made the index report 16 tests instead of 15, and because it names
 * `vitest.config.mts`, the coverage mention signal marked the config tested and the untested
 * finding shrank. Cortex's own output changed Cortex's findings. A document cannot run, so it
 * never tests anything; `lib/coverage.mjs` asks this too, so an index built before this rule
 * cannot lend coverage from one either.
 */
export function canBeTest(path, lang = null) {
  if (/\.bats$/.test(path)) return true;
  // The index's answer counts only where the path has none: `tests/pay.sql` may be T-SQL.
  const cat = categoryOf(lang && needsTextForLanguage(path) ? lang : detectLanguage(path));
  return cat === "code" || cat === "script";
}

// Built from the fixture list in `core/path-kinds.js`, so a fixture directory added there is test-like here.
const TEST_LIKE_DIR = new RegExp(`(^|/)(?:tests?|__tests__|spec|examples?|mocks?|${TEST_DATA_DIRS})(/|$)`, "i");

/**
 * Under any directory a test, a fixture, an example or a mock lives in. Wider than `isTestPath` on
 * purpose: it ranks a secret-shaped string as a likely fixture, and it never decides what is a test.
 */
export function inTestPath(path) {
  return TEST_LIKE_DIR.test(path);
}

export function isTestPath(path, lang) {
  if (!canBeTest(path, lang)) return false;
  if (TEST_NAME_PATTERNS.some((re) => re.test(path))) return true;
  if (AGENT_CONFIG.test(path)) return false;
  if (TEST_PREFIX_PATTERN.test(path)) return true;
  return TEST_DIR_PATTERNS.some((re) => re.test(path)) && !SETUP_FILE.test(path);
}

// Common entry points, used so an entry file is never reported as an unreferenced orphan.
const ENTRY_PATTERNS = [
  /^(src\/)?index\.[a-z]+$/, /^(src\/)?main\.[a-z]+$/, /^(src\/)?app\.[a-z]+$/,
  /^(src\/)?server\.[a-z]+$/, /^(src\/)?cli\.[a-z]+$/,
  /^main\.go$/, /(^|\/)cmd\/[^/]+\/main\.go$/, /^(src\/)?lib\.rs$/, /^(src\/)?main\.rs$/,
  /^manage\.py$/, /^wsgi\.py$/, /^asgi\.py$/, /^__main__\.py$/, /^Program\.cs$/,
];

export function isEntryPath(path) {
  return ENTRY_PATTERNS.some((re) => re.test(path));
}

// A JVM entry point is declared in the code, not by the file's name. `RestServiceApplication.java`
// under `src/main/java/com/example/` is where a Spring Boot service starts, and nothing imports it
// because the JVM, not another class, is its caller — so a path rule cannot see it and the orphan
// finding called the one file a service cannot run without "unreferenced" (#459).
//
// Deliberately two declarations and no more: `@SpringBootApplication`, and a `main` the launcher
// can call. Spring also discovers `@Configuration` and `@Component` classes by scanning, but those
// are an ordinary class's annotations, and treating them as entries would hide the dead
// configuration class that genuinely is worth checking. Read through `javaCode`, so a `main`
// quoted in a javadoc or a string is not one. Java 25's instance `void main()` is not recognised.
const JVM_ENTRY = {
  java: [
    /@(?:[\w$]+\.)*SpringBootApplication\b/,
    /\b(?:public\s+static|static\s+public)\s+(?:final\s+)?void\s+main\s*\(\s*(?:final\s+)?(?:java\.lang\.)?String\s*(?:\[\s*\]\s*[\w$]+|\.\.\.\s*[\w$]+|[\w$]+\s*\[\s*\])\s*\)/,
  ],
  kotlin: [
    /@(?:[\w$]+\.)*SpringBootApplication\b/,
    // Top-level `fun main` sits at column 0; a companion object's is marked `@JvmStatic`. An
    // indented `fun main` with neither is a method some class happens to call main.
    /^(?:(?:public|internal|suspend)\s+)*fun\s+main\s*\(/m,
    /@JvmStatic\s+(?:(?:public|suspend)\s+)*fun\s+main\s*\(/,
  ],
};

/** Whether this source declares itself a program entry point — a JVM `main` or a Spring Boot app. */
export function isEntrySource(text, lang) {
  const patterns = JVM_ENTRY[lang];
  if (!patterns || !text) return false;
  const code = javaCode(text);
  return patterns.some((re) => re.test(code));
}
