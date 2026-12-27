// Import extraction, per language family. Regex-based on purpose: a context manager must run on
// any repo without installing a parser toolchain per ecosystem. The cost is that dynamic or
// computed imports are missed — that is a known, documented limit, not a silent one.
//
// The statements one pattern cannot hold (Python, Go, Rust, PHP) are read in lib/import-scan.mjs.

import { goImports, phpImports, pythonImports, rustImports } from "./import-scan.mjs";
import { byText } from "./order.mjs";
import { parseJson } from "../../core/read-text.js";

const JS_PATTERNS = [
  /\bimport\s+[^'"()]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bexport\s+[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

const SHELL_PATTERNS = [/^\s*(?:\.|source)\s+["']?([^\s"';]+)/gm];

// A shell script names its library through a variable far more often than by literal path — the
// portable idiom is `LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_cortex-lib.sh"` and then
// `. "$LIB"`. The specifier reaching the resolver is `$LIB`, which matches no file, so every script
// in a repo that uses it draws as isolated. In this repo six scripts source one library and the
// graph showed none of those edges: 28 of 30 shell files had no edge at all.
//
// One hop, same file, literal right-hand sides. Nothing is executed and nothing is chased: an
// assignment whose value is itself just another variable expands to that variable and stops there.
const SHELL_ASSIGN =
  /^[ \t]*(?:export[ \t]+|readonly[ \t]+|local[ \t]+|declare[ \t]+-\w+[ \t]+)?([A-Za-z_]\w*)=(.+?)[ \t]*$/gm;

/**
 * Variable → literal value, for the assignments a shell script makes to itself.
 * First assignment wins. A script that reassigns the same name is choosing between two files this
 * cannot tell apart, and the definition is nearly always the first one; picking deterministically
 * matters more than picking cleverly.
 */
export function shellAssignments(text) {
  const out = new Map();
  SHELL_ASSIGN.lastIndex = 0;
  let m;
  while ((m = SHELL_ASSIGN.exec(text)) !== null) if (!out.has(m[1])) out.set(m[1], m[2]);
  return out;
}

// Only a specifier that is ENTIRELY one variable. `$HERE/_helpers.sh` already resolves by prefix
// stripping, and a partial substitution there would replace a working answer with a guess.
function expandShellSpec(spec, assigns) {
  const m = spec.match(/^\$\{?([A-Za-z_]\w*)\}?$/);
  if (!m) return spec;
  const value = assigns.get(m[1]);
  if (!value) return spec;
  return value.replace(/^["']/, "").replace(/["']$/, "");
}

// `import a.b.C;` and `import static a.b.C.member;`. The static form names a member, not a file, so
// resolution shortens the path until it lands on one — same problem Rust `use` has.
const JAVA_PATTERNS = [/^\s*import\s+(?:static\s+)?([\p{L}\p{N}_$.]+)\s*;/gmu];

// `import a.b.*;` names a package, and `import static a.b.C.*;` a class's members. The second is an
// edge to C. The first is not an edge to every class in the package: it becomes one per class the
// code names, and only where the file's own package has no class of that name, because Java lets the
// same package win over an on-demand import.
const JAVA_WILDCARD = /^\s*import\s+(static\s+)?([\p{L}\p{N}_$.]+)\.\*\s*;/gmu;

// A class in the same package is used with no import at all, so the import lines alone miss every
// edge between a service and the repository, mapper and DTOs sitting beside it — 0 of 58 such
// references on a three-service Spring workspace. Those names are read off the code instead.
//
// Tight by construction, because a name that merely *appears* is not a dependency. Comments and
// literals are blanked first; a name after a `.` is a qualified reference into another package or
// a member, never a sibling; a name the file imports or declares itself is not the sibling of the
// same name. What survives is only a candidate — the resolver keeps it when `<dir>/Name.java`
// exists, which is what stops `String` or `List` becoming an edge.
const JAVA_STATEMENT = /\b(?:package|import)\s+(?:static\s+)?[\p{L}\p{N}_$.]+(?:\.\*)?\s*;/gu;
const JAVA_DECLARED = /\b(?:class|interface|enum|record)\s+(\p{Lu}[\p{L}\p{N}_$]*)/gu;
const JAVA_TYPE_NAME = /(?<![\p{L}\p{N}_$.])(\p{Lu}[\p{L}\p{N}_$]*)/gu;

/**
 * Java source with every comment, string, char and text-block literal replaced by a space.
 * Exported for `isEntrySource` in `lib/langs.mjs`, which reads Kotlin through it too: the comment
 * and literal forms it blanks are the same in both languages, and an entry point named only in a
 * comment is not one.
 */
export function javaCode(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && text[i] !== "\n") i++;
      out += " ";
    } else if (c === "/" && d === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      out += " ";
    } else if (text.startsWith('"""', i)) {
      // A text block may hold a bare `"`; only an unescaped `"""` ends it.
      let j = i + 3;
      while (j < n && !text.startsWith('"""', j)) j += text[j] === "\\" ? 2 : 1;
      i = Math.min(n, j + 3);
      out += " ";
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      i = j + 1;
      out += " ";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// Capitalised names used bare in the code, minus the ones the file imports or declares, in the
// order the code first names them. `imports` are the specifiers the import lines already yielded.
function javaSamePackageNames(text, imports) {
  const code = javaCode(text).replace(JAVA_STATEMENT, " ");
  const excluded = new Set(imports.map((s) => s.slice(s.lastIndexOf(".") + 1)));
  for (const m of code.matchAll(JAVA_DECLARED)) excluded.add(m[1]);
  const names = new Set();
  for (const m of code.matchAll(JAVA_TYPE_NAME)) if (!excluded.has(m[1])) names.add(m[1]);
  return [...names];
}

// `require_relative 'x'` is path-relative; `require 'sinatra/base'` searches the load path, which in
// practice is lib/. Both are captured here and told apart at resolution by the leading marker.
const RUBY_PATTERNS = [
  /^\s*require_relative\s+['"]([^'"]+)['"]/gm,
  /^\s*require\s+['"]([^'"]+)['"]/gm,
];

function collect(text, patterns) {
  const out = [];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) if (m[1]) out.push(m[1]);
  }
  return out;
}

// Re-exports only: `export * from`, `export * as ns from`, `export { a, b as c } from` and their
// `type` forms. Deliberately tighter than JS_PATTERNS' export line, whose `[^'"]*?` may run from an
// `export const` across lines into a later import's `from` — harmless when all that is wanted is
// the specifier, wrong when the question is WHICH statement brought it in. Coverage follows these
// edges out of a tested barrel (lib/coverage.mjs), so a plain import misread as a re-export would
// invent coverage, the direction that tells someone a risk is verified when it is not. `[^}]*`
// cannot cross the brace that closes an `export { … }` with no `from`.
const JS_REEXPORT_STAR = /\bexport\s+(?:type\s+)?\*\s*(?:as\s+([\w$]+)\s*)?from\s*['"]([^'"]+)['"]/g;
const JS_REEXPORT_NAMED = /\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;

// The names a named re-export gives the barrel: `a, b as c, type D` → a, c, D. `default` re-exported
// under its own name is imported under ANY name (`import Button from './Button'`), so it cannot be
// looked for and makes the whole statement a wildcard.
function reexportedNames(list) {
  const names = [];
  for (const raw of list.split(",")) {
    const part = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").trim().replace(/^type\s+/, "");
    if (!part) continue;
    const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
    if (!m) return null; // a shape this cannot read is treated as "everything", like `export *`
    const name = m[2] ?? m[1];
    if (name === "default") return null;
    names.push(name);
  }
  return names.length ? names : null;
}

/**
 * The specifiers a file RE-EXPORTS, each with the names it gives them — `null` for "every name",
 * which is what `export *` and a re-exported `default` mean. JS/TS only; else empty.
 */
export function extractReexports(text, lang) {
  if (!["javascript", "typescript", "vue", "svelte"].includes(lang)) return [];
  const out = [];
  JS_REEXPORT_STAR.lastIndex = 0;
  for (const m of text.matchAll(JS_REEXPORT_STAR)) out.push({ spec: m[2], names: m[1] ? [m[1]] : null });
  JS_REEXPORT_NAMED.lastIndex = 0;
  for (const m of text.matchAll(JS_REEXPORT_NAMED)) out.push({ spec: m[2], names: reexportedNames(m[1]) });
  return out;
}

/** Raw import specifiers, exactly as written in the source. Resolution happens separately. */
export function extractImports(text, lang) {
  switch (lang) {
    case "javascript":
    case "typescript":
    case "vue":
    case "svelte":
      return collect(text, JS_PATTERNS);
    case "python":
      return pythonImports(text);
    case "go":
      return goImports(text);
    case "rust":
      return rustImports(text);
    case "java": {
      // Same-package names are tagged `./Name` — "beside this file", as Ruby's require_relative is —
      // so the resolver can tell them from a dotted import without a second channel.
      const imports = collect(text, JAVA_PATTERNS);
      const names = javaSamePackageNames(text, imports);
      const wild = [...text.matchAll(JAVA_WILDCARD)];
      return [
        ...imports,
        ...wild.filter((m) => m[1]).map((m) => m[2]),
        ...names.map((name) => `./${name}`),
        ...new Set(wild.filter((m) => !m[1]).flatMap((m) => names.map((name) => `${m[2]}.*:${name}`))),
      ];
    }
    case "php":
      return phpImports(text);
    case "ruby": {
      // Tagged so the resolver can tell a path-relative require_relative from a load-path require;
      // `require 'x'` and `require_relative 'x'` mean different files from the same directory.
      const rel = collect(text, [RUBY_PATTERNS[0]]).map((x) => `./${x}`);
      const abs = collect(text, [RUBY_PATTERNS[1]]);
      return [...rel, ...abs.filter((a) => !rel.includes(`./${a}`))];
    }
    case "shell": {
      const assigns = shellAssignments(text);
      return collect(text, SHELL_PATTERNS).map((s) => expandShellSpec(s, assigns));
    }
    default:
      return [];
  }
}

// `.d.ts` comes LAST in both lists: a repo holding x.ts and x.d.ts means x.ts. Without it a shared
// types module written as declaration files — taxonomy's types/index.d.ts, imported as "types" — was
// reachable only by a specifier spelling the whole extension, which nobody writes, and read as an
// orphan.
const JS_EXT = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".d.ts"];
const JS_INDEX = ["/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.d.ts"];

function normalize(parts) {
  const out = [];
  for (const p of parts) {
    if (p === "." || p === "") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out;
}

/**
 * A relative specifier joined to the importing file. A `..` that climbs out of the root stays in the
 * answer, so it matches no file: dropping it, which this did, turned `../../shared/x` in an app
 * indexed on its own into an edge to that app's own `shared/x`.
 */
export function joinRel(fromPath, spec) {
  const out = [];
  for (const p of [...fromPath.split("/").slice(0, -1), ...spec.split("/")]) {
    if (p === "." || p === "") continue;
    if (p === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

/**
 * Join a root-relative DIRECTORY with a relative specifier, staying root-relative. "" is the root.
 *
 * The tsconfig side needs this twice — once to follow an `extends`/`references` link to a sibling
 * or parent config, and once to place a `paths` target under the config's own directory — and the
 * two had grown separate copies of the same three lines, in two files.
 */
export function normalizeRel(dir, spec) {
  return normalize([...String(dir).split("/"), ...String(spec).split("/")]).join("/");
}

/**
 * Parse a tsconfig/jsconfig. They are JSON with Comments — every generator TypeScript ships writes
 * `//` lines into them, and a real one in the wild had a trailing comma after its last `paths`
 * entry. `JSON.parse` rejects all of that, and a config Cortex cannot read is a repo whose graph is
 * mostly missing, so tolerate both rather than lose the file.
 *
 * Deliberately small: strings are respected so a `//` inside one survives, and nothing else is
 * interpreted. This is not a JSON parser, it is a preprocessor in front of one.
 */
export function parseJsonc(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      out += c;
      i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          out += text[i] + (text[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += text[i];
        if (text[i] === '"') { i++; break; }
        i++;
      }
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  // Trailing commas, once the strings that might contain one are already past.
  out = out.replace(/,(\s*[}\]])/g, "$1");
  try {
    return parseJson(out);
  } catch {
    return null;
  }
}

// Longest literal prefix first: "@/payload-types" must beat "@/*", or the umbrella swallows it.
// One comparator, because `mergeAliasTables` re-sorts a combined list and a second copy of this
// rule would rank the same two keys differently the day one of them changed.
const byKeySpecificity = (a, b) => b.key.replace("*", "").length - a.key.replace("*", "").length;

/**
 * Turn one parsed tsconfig into an alias table rooted at the repo.
 *
 * `configDir` is the tsconfig's own directory, root-relative ("" at the root). TypeScript resolves
 * `paths` against `baseUrl`, and against the config's own directory when there is no `baseUrl`
 * (allowed since TS 4.1). `baseUrl` alone also makes bare specifiers resolvable, which is why it is
 * returned even when `paths` is empty — `hasBaseUrl` records whether it was *declared*, which is
 * what a merge needs to know, since the default is indistinguishable from `baseUrl: "."`.
 */
export function tsAliasTable(json, configDir = "") {
  const co = json?.compilerOptions ?? {};
  const under = (p) => normalizeRel(configDir, p);
  const baseUrl = co.baseUrl ? under(co.baseUrl) : configDir;
  const entries = [];
  for (const [key, targets] of Object.entries(co.paths ?? {})) {
    const list = [].concat(targets).map((t) => {
      const s = String(t);
      // A target starting with "./" or "../" is relative to the config; anything else hangs off
      // baseUrl. Both end up root-relative here, so the matcher never has to know which it was.
      return s.startsWith(".") ? under(s) : normalizeRel(baseUrl, s);
    });
    entries.push({ key, targets: list, star: key.includes("*") });
  }
  entries.sort(byKeySpecificity);
  return { dir: configDir, baseUrl, hasBaseUrl: Boolean(co.baseUrl), entries };
}

/**
 * Combine two tables that govern the *same* directory into one.
 *
 * Solution-style repos put several configs side by side — the Vite React-TS template ships
 * `tsconfig.json` (references only), `tsconfig.app.json` (which declares `paths`) and
 * `tsconfig.node.json` (which does not). All three sit at the root, so a lookup that returns the
 * first table matching a directory has to pick one, and picking `tsconfig.node.json` hides every
 * alias the repo declared. Merging is the only answer that cannot depend on declaration order.
 *
 * `a` is the nearer claim and wins: its entries are tried first, and its `baseUrl` stands unless it
 * never declared one. Tables for *different* directories are never merged — nearest-config-wins is
 * what keeps one package in a monorepo from resolving through another's aliases.
 */
export function mergeAliasTables(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  const takeB = !a.hasBaseUrl && b.hasBaseUrl;
  return {
    dir: a.dir,
    baseUrl: takeB ? b.baseUrl : a.baseUrl,
    hasBaseUrl: a.hasBaseUrl || b.hasBaseUrl,
    // Stable sort, so equally specific keys keep `a` ahead of `b`.
    entries: [...a.entries, ...b.entries].sort(byKeySpecificity),
  };
}

// Try every extension and index form for an already root-relative base. Shared by the relative and
// the aliased paths so the two cannot drift into resolving differently.
function tryJsPath(base, fileSet) {
  for (const ext of JS_EXT) {
    if (fileSet.has(base + ext)) return base + ext;
  }
  for (const idx of JS_INDEX) {
    if (fileSet.has(base + idx)) return base + idx;
  }
  if (base.endsWith(".js")) {
    const stem = base.slice(0, -3);
    for (const ext of [".ts", ".tsx", ".mts"]) if (fileSet.has(stem + ext)) return stem + ext;
  }
  return null;
}

/**
 * Resolve a bare specifier through a tsconfig alias table, or null.
 *
 * Without this, a Next.js repo reads as an empty graph: on a real one, 428 imports were written
 * `@/components/…` against 104 relative ones, so the indexer saw about a fifth of the edges and
 * called 154 files orphans. The alias is declared in the repo, exactly like go.mod's module path
 * and composer.json's PSR-4 prefixes — reading it is not a guess.
 */
export function resolveTsAlias(spec, fileSet, table) {
  if (!spec || !table) return null;
  for (const { key, targets, star } of table.entries) {
    if (star) {
      const [head, tail = ""] = key.split("*");
      if (!spec.startsWith(head) || !spec.endsWith(tail)) continue;
      const captured = spec.slice(head.length, spec.length - tail.length);
      for (const t of targets) {
        const hit = tryJsPath(t.replace("*", captured), fileSet);
        if (hit) return hit;
      }
    } else if (spec === key) {
      for (const t of targets) {
        const hit = tryJsPath(t, fileSet);
        if (hit) return hit;
      }
    }
  }
  // `baseUrl` with no matching alias: TypeScript still resolves a bare specifier from it. Tried
  // last, so a real package is only shadowed when a file of that name genuinely exists in the repo.
  if (table.baseUrl !== undefined && !spec.startsWith(".")) {
    const base = normalizeRel(table.baseUrl, spec);
    return tryJsPath(base, fileSet);
  }
  return null;
}

/**
 * The package globs a JS monorepo declares: `pnpm-workspace.yaml`'s `packages:` list and
 * `package.json`'s `workspaces` (an array, or yarn's `{ packages }`). Literal text in, patterns out,
 * `!`-negations included. Either argument may be null. Line endings are stripped here, not trusted:
 * a Windows checkout hands over `packages/*\r`, a glob that matches nothing.
 */
export function workspaceGlobs(pnpmYaml, rootPackageJson) {
  const out = [];
  const push = (item) => {
    const v = String(item).trim().replace(/^["']|["']$/g, "").trim();
    if (v) out.push(v);
  };
  if (pnpmYaml) {
    let inPackages = false;
    for (const raw of String(pnpmYaml).split("\n")) {
      const line = raw.replace(/\r$/, "").replace(/\s+#.*$/, "");
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const head = line.match(/^packages\s*:\s*(.*)$/);
      if (head) {
        const flow = head[1].match(/^\[(.*)\]$/);
        if (flow) flow[1].split(",").forEach(push);
        inPackages = !flow;
        continue;
      }
      if (/^\S/.test(line)) inPackages = false;
      const item = inPackages && line.match(/^\s*-\s*(.+)$/);
      if (item) push(item[1]);
    }
  }
  if (rootPackageJson) {
    try {
      const ws = parseJson(rootPackageJson).workspaces;
      const list = Array.isArray(ws) ? ws : ws?.packages;
      if (Array.isArray(list)) for (const g of list) if (typeof g === "string") push(g);
    } catch {
      // A root manifest that does not parse declares no workspace; it costs nothing else.
    }
  }
  return out;
}

/** A workspace glob as a regex over root-relative directories: `*` is one segment, `**` any depth. */
export function workspaceGlobRegex(glob) {
  const clean = glob.replace(/^\.\//, "").replace(/\/+$/, "");
  let re = "";
  for (let i = 0; i < clean.length; i++) {
    if (clean.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 2;
    } else if (clean.startsWith("**", i)) {
      re += ".*";
      i += 1;
    } else if (clean[i] === "*") re += "[^/]*";
    else re += clean[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// The order a bundler reads export conditions in, for picking among an `exports` entry's leaves.
// Every leaf is only a candidate — the first one that is a file in the repo wins — so this decides
// ties between files that all exist, not whether an edge is drawn.
const EXPORT_CONDITIONS = ["import", "module", "default", "types", "require", "node", "browser"];

function exportLeaves(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(exportLeaves);
  if (!value || typeof value !== "object") return [];
  const keys = Object.keys(value);
  const ordered = [...EXPORT_CONDITIONS.filter((k) => keys.includes(k)), ...keys.filter((k) => !EXPORT_CONDITIONS.includes(k))];
  return ordered.flatMap((k) => exportLeaves(value[k]));
}

// Candidate targets an `exports` field gives for one subpath (`.` or `./x`), exact key first, then
// the longest matching `*` pattern.
function exportTargets(exp, key) {
  if (exp === null || exp === undefined) return [];
  const keys = typeof exp === "object" && !Array.isArray(exp) ? Object.keys(exp) : [];
  // A string, an array, or an object of conditions only is sugar for `{ ".": … }`.
  if (!keys.some((k) => k.startsWith("."))) return key === "." ? exportLeaves(exp) : [];
  if (Object.prototype.hasOwnProperty.call(exp, key)) return exportLeaves(exp[key]);
  const out = [];
  for (const k of keys.filter((x) => x.includes("*")).sort((a, b) => b.length - a.length || byText(a, b))) {
    const [pre, post] = [k.slice(0, k.indexOf("*")), k.slice(k.indexOf("*") + 1)];
    if (key.length >= pre.length + post.length && key.startsWith(pre) && key.endsWith(post)) {
      const star = key.slice(pre.length, key.length - post.length);
      out.push(...exportLeaves(exp[k]).map((t) => t.split("*").join(star)));
    }
  }
  return out;
}

/**
 * Resolve a bare specifier naming a workspace package — `@acme/ui` or `@acme/ui/forms/Field` — to a
 * file in the repo, or null. `packages` maps each declared package's `name` to `{ dir, manifest }`.
 *
 * The package root tries `exports`, `module`, `main`, `types`, then `src/index.*`, then `index.*`;
 * a subpath tries `exports`, then the path under the package, then under its `src/`. Each is
 * probed like a relative import, and the first that is a file in the index wins — so an entry
 * pointing at an uncommitted `dist/` falls through to the source it is built from.
 */
export function resolveWorkspaceImport(spec, fileSet, packages) {
  if (!spec || !packages?.size || spec.startsWith(".") || spec.startsWith("/")) return null;
  const segs = spec.split("/");
  const width = spec.startsWith("@") ? 2 : 1;
  const pkg = packages.get(segs.slice(0, width).join("/"));
  if (!pkg) return null;
  const sub = segs.slice(width).join("/");
  const m = pkg.manifest;
  const candidates = sub
    ? [...exportTargets(m.exports, `./${sub}`), sub, `src/${sub}`]
    : [...exportTargets(m.exports, "."), m.module, m.main, m.types, m.typings, "src/index", "index"];
  for (const rel of candidates) {
    if (typeof rel !== "string" || !rel) continue;
    const hit = tryJsPath(normalizeRel(pkg.dir, rel), fileSet);
    if (hit) return hit;
  }
  return null;
}

/**
 * Resolve a Python import: `a.b`, `.a`, `.`, or `a.b:name` for `from a.b import name`.
 *
 * The `:name` form asks one question, whether `name` is a module inside that package, and it is
 * answered beside the package the import really reached. A `name` that is a function or a class has
 * no file and gives nothing. Without it `from shop import models` drew an edge to
 * `shop/__init__.py` alone, so `models.py` read as unreferenced and as safe to change: a sample
 * of public Python repos that was 272 of the 320 modules imported this way.
 */
export function resolvePythonImport(spec, fromPath, fileSet) {
  const colon = spec.indexOf(":");
  const name = colon < 0 ? null : spec.slice(colon + 1);
  const pkg = colon < 0 ? spec : spec.slice(0, colon);
  const at = (...parts) => parts.filter(Boolean).join("/");
  // A package directory beats a module of the same name, as Python's own finder has it.
  const module = (base) => [at(base, "__init__.py"), base && `${base}.py`].find((c) => c && fileSet.has(c)) ?? null;
  const dirs = fromPath.split("/").slice(0, -1);

  if (pkg.startsWith(".")) {
    const up = pkg.match(/^\.+/)[0].length - 1;
    if (up > dirs.length) return null; // climbs out of the repo
    const base = at(...dirs.slice(0, dirs.length - up), pkg.slice(up + 1).replace(/\./g, "/"));
    if (name === null) return module(base);
    if (base && !fileSet.has(at(base, "__init__.py")) && fileSet.has(`${base}.py`)) return null;
    return module(at(base, name));
  }

  // Where an absolute import may start: the repo root, `src/`, and the nearest ancestor that is not
  // itself a package (no `__init__.py`), which is where a project whose packages sit in a
  // subdirectory — `backend/app/…`, imported as `app.…` — runs from. Only such a directory is tried:
  // inside a package, Python 3 has no implicit relative import, so `import logging` there is the
  // standard library, never a `logging.py` beside it (#630).
  const asPath = pkg.replace(/\./g, "/");
  const roots = ["", "src"];
  for (let i = dirs.length; i > 0; i--) {
    const root = dirs.slice(0, i).join("/");
    if (fileSet.has(`${root}/__init__.py`)) continue;
    roots.push(root);
    break;
  }
  for (const root of roots) {
    const base = at(root, asPath);
    if (name === null) {
      const hit = module(base);
      if (hit) return hit;
      continue;
    }
    // The first root holding the package answers for its names; another root's package is another one.
    const owner = module(base);
    if (owner === `${base}.py`) return null;
    const hit = module(at(base, name));
    if (hit || owner) return hit;
  }
  return null;
}

/**
 * Resolve a specifier to a path inside the repo, or null when it is external (a package) or
 * unresolvable. `fileSet` is a Set of every root-relative path in the index.
 */
export function resolveImport(spec, fromPath, fileSet, lang) {
  if (!spec) return null;

  if (lang === "javascript" || lang === "typescript" || lang === "vue" || lang === "svelte") {
    if (!spec.startsWith(".")) return null; // bare specifier → external package
    const base = joinRel(fromPath, spec);
    for (const ext of JS_EXT) {
      const cand = base + ext;
      if (fileSet.has(cand)) return cand;
    }
    // A directory import resolves to its index file.
    for (const idx of JS_INDEX) {
      if (fileSet.has(base + idx)) return base + idx;
    }
    // TS source imported as .js — the common ESM-on-TypeScript case.
    if (base.endsWith(".js")) {
      const stem = base.slice(0, -3);
      for (const ext of [".ts", ".tsx", ".mts"]) if (fileSet.has(stem + ext)) return stem + ext;
    }
    return null;
  }

  if (lang === "python") return resolvePythonImport(spec, fromPath, fileSet);

  if (lang === "shell") {
    const cleaned = spec.replace(/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\//, "");
    for (const cand of cleaned === spec ? [spec] : [cleaned, spec]) {
      if (fileSet.has(cand)) return cand;
      const rel = joinRel(fromPath, cand);
      if (fileSet.has(rel)) return rel;
    }
    // A computed prefix — `$(cd "$(dirname …)" && pwd)/lib.sh` — cannot be resolved as written, but
    // the tail after the last slash is a real filename and in this idiom it is anchored to the
    // sourcing script's own directory. Tried last, and ONLY against that directory: a bare basename
    // matched against the whole repo would happily connect two unrelated `setup.sh` files.
    const tail = spec.slice(spec.lastIndexOf("/") + 1);
    if (/[$(]/.test(spec) && tail && tail !== spec) {
      const rel = joinRel(fromPath, tail);
      if (fileSet.has(rel)) return rel;
    }
    return null;
  }

  // Go is resolved by the caller, which has the module path from go.mod — see resolveGoImport.
  // Rust still resolves through a module system Cortex does not model, so only a same-repo
  // path-like specifier is attempted and anything else is external.
  if (fileSet.has(spec)) return spec;
  return null;
}

/**
 * Languages whose imports Cortex extracts but cannot resolve to files.
 *
 * This is the difference between *I found no importers* and *I cannot read this language's
 * imports*, and it matters because every consumer of the graph phrases its output as the first.
 * Pointed at a real Rust workspace, the orphan finding called 59 of 130 files unreferenced and
 * `/change-impact` said nothing imported the crate's central type. Both were technically hedged
 * and both were useless — the report has to say it is blind rather than say it looked.
 */
// JS/TS, Python, Go, Rust, Java, PHP and Ruby all resolve. The next language whose imports are not
// resolved must land here, or its reports will say "nothing depends on this" when they mean "I did
// not look". Kotlin is the first: `extractImports` has no case for it, so every `.kt` file had no
// edge at all, and on spring-petclinic-kotlin 22 of its 24 code files were called unreferenced
// (#465). C#, Swift, Scala, Elixir, C and C++ had the same gap and are listed with it. Each stays
// here until it has an extractor and a resolver — the report then says it is blind, and
// imports.test.mjs fails if a code language has neither. The rest are the languages of older systems
// and of ecosystems Cortex has no resolver for: counted as "other", a COBOL repo's report looked
// complete. `langs.mjs` calls every name here code, so a blind language is always said aloud.
export const UNRESOLVED_LANGUAGES = new Set([
  "kotlin", "csharp", "swift", "scala", "elixir", "c", "cpp",
  "abap", "ada", "apex", "asp", "assembly", "clojure", "cobol", "coldfusion", "crystal", "dart", "erlang", "fortran", "foxpro",
  "fsharp", "groovy", "haskell", "jcl", "julia", "lisp", "lua", "matlab", "nim", "objective-c", "ocaml", "pascal", "perl",
  "pl1", "plsql", "powerbuilder", "r", "rexx", "rpg", "sas", "solidity", "tcl", "tsql", "visual-basic", "zig",
]);

/** An import as a person reads it: the resolver's own tags off. */
export const plainImport = (spec) => String(spec).replace(/^(?:(?:dynamic|inc|dir|path):|::)/, "");

/**
 * The languages this index's graph says nothing about: those with no resolver at all, and those
 * where this repo held in-repo imports and not one could be followed (`stats.unresolved`).
 *
 * The second half is a fact about the REPO. Go resolves, except where no go.mod names a module; PHP
 * resolves, except where composer.json maps no namespace. Reported as resolved, such a repo told its
 * reader that nothing depends on anything. An index built before the field existed has no rows.
 */
export function blindLanguageSet(index) {
  return new Set([...UNRESOLVED_LANGUAGES, ...(index.stats?.unresolved ?? []).filter((r) => !r.resolved).map((r) => r.lang)]);
}

/** Of those, the ones `files` are written in, sorted. `files` defaults to the whole index. */
export function blindLanguages(index, files = index.files) {
  const blind = blindLanguageSet(index);
  return [...new Set(files.filter((f) => f?.category === "code" && blind.has(f.lang)).map((f) => f.lang))].sort();
}

/**
 * One line naming the in-repo imports no edge was drawn for, or null when there are none. Every
 * report that prints the number of imports prints this beside it.
 */
export function unfollowedLine(index) {
  const rows = index.stats?.unresolved ?? [];
  if (!rows.length) return null;
  const parts = rows.map((r) => `${r.lang} ${r.imports} in ${r.files} file${r.files === 1 ? "" : "s"} (e.g. ${r.examples[0]})`);
  return `In-repo imports not followed: ${parts.join("; ")}`;
}

/** The module path declared by a go.mod, or null. `module github.com/x/y` → `github.com/x/y`. */
export function goModulePath(goModText) {
  if (!goModText) return null;
  const m = goModText.match(/^\s*module\s+(\S+)/m);
  return m ? m[1] : null;
}

/** `use` directories of a go.work and the local `replace` targets of a go.mod or go.work. */
export function goDirectives(text) {
  const uses = [];
  const replaces = [];
  let block = null;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (line === ")") { block = null; continue; }
    const open = /^(\w+)\s*\($/.exec(line);
    if (open) { block = open[1]; continue; }
    const m = block ? [null, block, line] : /^(\w+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const rest = m[2].replace(/["`]/g, "").trim();
    if (m[1] === "use") uses.push(rest);
    const r = m[1] === "replace" ? /^(\S+)(?:\s+\S+)?\s*=>\s*(\.\.?(?:\/\S*)?)$/.exec(rest) : null;
    if (r) replaces.push({ name: r[1], path: r[2] });
  }
  return { uses, replaces };
}

/**
 * Resolve a Go import to the files it pulls in.
 *
 * Go imports name a PACKAGE, and a package is a directory — so unlike every other language here
 * one specifier resolves to many files, and the function returns an array. `byDir` maps a
 * directory to its non-test .go files; the caller builds it once rather than rescanning per import.
 *
 * Only imports inside this module resolve. `github.com/other/pkg` is a real dependency but not a
 * file in this repo, and inventing an edge for it would be a lie the graph cannot distinguish from
 * a real one. Test files are excluded: importing a package does not give you its tests.
 */
export function resolveGoImport(spec, moduleName, byDir) {
  if (!spec || !moduleName) return [];
  let dir;
  if (spec === moduleName) dir = "";
  else if (spec.startsWith(moduleName + "/")) dir = spec.slice(moduleName.length + 1);
  else return []; // external package
  return byDir.get(dir) || [];
}

/**
 * The directory a file's child modules live in.
 *
 * Rust's one real subtlety. A crate root (`lib.rs`, `main.rs`) and a `mod.rs` own the directory
 * they sit in, so `mod color;` in `src/lib.rs` means `src/color.rs`. Any other file owns a
 * subdirectory named after itself: the same line in `src/printer.rs` means `src/printer/color.rs`.
 * Getting this backwards resolves half a crate to the wrong place.
 */
function rustModuleDir(fromPath) {
  const i = fromPath.lastIndexOf("/");
  const dir = i < 0 ? "" : fromPath.slice(0, i);
  const base = fromPath.slice(i + 1).replace(/\.rs$/, "");
  if (base === "lib" || base === "main" || base === "mod") return dir;
  // A file sitting directly in tests/, benches/, examples/ or src/bin/ is its own crate root — cargo
  // compiles each one as a separate binary. So `mod util;` in tests/cli.rs means tests/util.rs, not
  // tests/cli/util.rs. Without this every integration test's helper module resolves to nothing.
  if (/(^|\/)(tests|benches|examples|src\/bin)$/.test(dir)) return dir;
  return dir ? `${dir}/${base}` : base;
}

/**
 * Resolve a Rust `mod x;` or `use crate::a::b` to a file.
 *
 * `crateRoots` is every crate's source directory, longest first — a workspace has one per member
 * (`crates/printer/src`), and `crate::` means the root of the crate the FILE belongs to, not the
 * workspace. Resolving against the workspace would send every crate's imports to the same place.
 *
 * A path is tried longest-first and then shortened, because `use crate::json::Printer` names a
 * TYPE inside `json.rs` — the last segment is usually a symbol, not a file, and only the filesystem
 * can say where the module stops and the item begins.
 *
 * The extractor cannot tell a `mod` from a `use` (both arrive as bare segments), so both readings
 * are tried. Every candidate must exist in `fileSet`, so a wrong reading resolves to nothing rather
 * than to an invented edge.
 */
/**
 * Java: a package IS a directory, so `import com.google.gson.internal.Excluder` is
 * `com/google/gson/internal/Excluder.java` beneath a source root.
 *
 * `sourceRoots` are the `src/main/java`-style prefixes, longest first. Everything outside them is a
 * third-party package: `java.util.List` is real but not a file here, and an invented edge for it is
 * indistinguishable from a true one.
 *
 * `import static a.b.C.method` names a member, so the path is shortened until it lands on a file.
 */
export function resolveJavaImport(spec, fileSet, sourceRoots = []) {
  if (!spec) return null;
  const segs = spec.split(".").filter(Boolean);
  for (let n = segs.length; n > 0; n--) {
    const rel = segs.slice(0, n).join("/") + ".java";
    for (const root of sourceRoots) {
      const cand = root ? `${root}/${rel}` : rel;
      if (fileSet.has(cand)) return cand;
    }
  }
  return null;
}

/** Java: `pkg.*:Name` — the class `Name` in an on-demand imported package, when the repo has it. */
export function resolveJavaWildcard(spec, fromPath, fileSet, sourceRoots = []) {
  const [pkg, name] = spec.split(".*:");
  // The file's own package wins over an on-demand import, and its edge is already drawn.
  if (resolveJavaSamePackage(name, fromPath, fileSet, sourceRoots)) return null;
  const dir = pkg.replace(/\./g, "/");
  // `import a.b.C.*;` takes nested classes out of a class, so the class is the file.
  for (const rel of [`${dir}/${name}.java`, `${dir}.java`]) {
    for (const root of sourceRoots) {
      const cand = root ? `${root}/${rel}` : rel;
      if (fileSet.has(cand)) return cand;
    }
  }
  return null;
}

/**
 * Java: a class named with no import, resolved within the file's own package — the `./Name` the
 * extractor tags. First beside the file; then, because `src/test/java/com/x/FooTest.java` and
 * `src/main/java/com/x/Foo.java` are ONE package, under the other source root of the same module.
 * Never across modules: two modules may hold a package of the same name, and which one a class
 * sees is a build-file question this does not model.
 */
export function resolveJavaSamePackage(name, fromPath, fileSet, sourceRoots = []) {
  if (!/^\p{Lu}[\p{L}\p{N}_$]*$/u.test(name)) return null;
  const cut = fromPath.lastIndexOf("/");
  const dir = cut < 0 ? "" : fromPath.slice(0, cut);
  const beside = dir ? `${dir}/${name}.java` : `${name}.java`;
  if (beside !== fromPath && fileSet.has(beside)) return beside;

  const root = sourceRoots.find((r) => r === dir || (r && dir.startsWith(`${r}/`)));
  const twin = root?.match(/^(.*?)src\/(main|test)\/java$/);
  if (!twin) return null;
  const other = `${twin[1]}src/${twin[2] === "main" ? "test" : "main"}/java`;
  const pkg = dir.slice(root.length);
  const cand = `${other}${pkg}/${name}.java`;
  return fileSet.has(cand) ? cand : null;
}

/** `inc:{ABSPATH}inc/a.php` with its constants filled in, or null when one is not known. */
export function phpConstantPath(spec, constants) {
  let known = true;
  const text = spec.replace(/\{([A-Z_][A-Z0-9_]*)\}/g, (_, name) => {
    const value = constants.get(name);
    if (value === undefined || value === null) known = false;
    return value ?? "";
  });
  if (!known) return null;
  // Only a leading root: is a path; one in the middle is a concatenation that means nothing.
  const path = text.replace(/^inc:(?=root:)/, "");
  return path.indexOf("root:", 1) > 0 ? null : path;
}

const inSet = (path, fileSet) => (fileSet.has(path) ? path : null);

/**
 * PHP: PSR-4 maps a namespace prefix to a directory, and composer.json declares it. Manifest-driven
 * rather than guessed, which is the same reason Go reads go.mod.
 *
 * `prefixes` is [namespacePrefix, dir] pairs, longest prefix first — `Slim\Routing\` must beat
 * `Slim\` when both are declared. A namespace with no declared prefix is a vendor package.
 */
export function resolvePhpImport(spec, fileSet, prefixes = [], fromPath = "", constants = new Map()) {
  if (!spec) return null;
  if (/^(?:dir|inc):.*\{/.test(spec)) {
    const filled = phpConstantPath(spec, constants);
    if (filled === null) return null;
    // A constant that holds a directory of this repo makes the whole path one, from the root.
    if (filled.startsWith("root:")) return inSet(joinRel("", filled.slice(5)), fileSet);
    return resolvePhpImport(filled, fileSet, prefixes, fromPath);
  }
  // `dir:` is anchored to this file (`__DIR__`). `inc:` is not: PHP tries the include path, the
  // working directory, then the including file's own directory. The last is the one the source
  // fixes, so it is tried first, and the repo root stands in for the working directory.
  if (spec.startsWith("dir:")) return inSet(joinRel(fromPath, spec.slice(4)), fileSet);
  if (spec.startsWith("inc:")) {
    const path = spec.slice(4);
    if (path.startsWith("/")) return null;
    return inSet(joinRel(fromPath, path), fileSet) ?? inSet(joinRel("", path), fileSet);
  }
  if (spec.startsWith("dynamic:")) return null;
  const ns = spec.replace(/^\\+/, "");
  for (const [prefix, dir] of prefixes) {
    if (!ns.startsWith(prefix)) continue;
    const rest = ns.slice(prefix.length).split("\\").filter(Boolean);
    if (!rest.length) continue;
    const base = [dir, ...rest].filter(Boolean).join("/");
    if (fileSet.has(`${base}.php`)) return `${base}.php`;
  }
  return null;
}

/**
 * Ruby: `require_relative 'x'` arrives tagged with `./` and resolves against the requiring file.
 * A bare `require 'sinatra/base'` searches the load path — in practice `lib/`, which is what gems
 * put on it — so that is tried, then the repo root. A gem name like `rack` matches neither and is
 * correctly external.
 */
export function resolveRubyImport(spec, fromPath, fileSet, loadPaths = []) {
  if (!spec) return null;
  if (spec.startsWith("./")) {
    const base = joinRel(fromPath, spec);
    return fileSet.has(`${base}.rb`) ? `${base}.rb` : fileSet.has(base) ? base : null;
  }
  for (const lp of loadPaths) {
    const cand = lp ? `${lp}/${spec}.rb` : `${spec}.rb`;
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

/**
 * A `use`, whose first segment says where it starts: `crate::`, `self::`, `super::`, or
 * `::name` for a crate.
 *
 * The path is walked down from there, longest first, because its last segment is usually an item and
 * only the file list knows where the modules stop. When no module matches, the item lives in the
 * module the walk started from: `use super::Config` is an edge to the parent's file, and
 * `use crate::Config` to the crate root's, which is where a crate's most used types tend to sit.
 *
 * `crates` maps a workspace crate's name, from its Cargo.toml, to its root file. Any other
 * `::name` is a dependency.
 */
function resolveRustUse(spec, fromPath, fileSet, crateRoots, crates) {
  const segs = spec.split("::").filter(Boolean);
  const start = spec.startsWith("::") ? "::" : segs.shift();
  const under = (dir, rel) => [dir, rel].filter(Boolean).join("/");
  const down = (dir, path) => {
    for (let n = path.length; n > 0; n--) {
      const base = under(dir, path.slice(0, n).join("/"));
      for (const cand of [`${base}.rs`, `${base}/mod.rs`]) if (fileSet.has(cand)) return cand;
    }
    return null;
  };
  // Two root files in one directory are two crates, and nothing here says which one this module is in.
  const rootFile = (dir) => {
    const found = ["lib.rs", "main.rs"].map((n) => under(dir, n)).filter((c) => fileSet.has(c));
    return found.length === 1 ? found[0] : null;
  };
  const cut = fromPath.lastIndexOf("/");
  const ownDir = cut < 0 ? "" : fromPath.slice(0, cut);

  if (start === "crate") {
    // cargo builds each file directly in tests/, benches/, examples/ and src/bin/ as its own crate.
    const root = /(^|\/)src\/bin$/.test(ownDir) ? ownDir : crateRoots.find((r) => r === "" || fromPath.startsWith(`${r}/`));
    const hit = down(root ?? ownDir, segs);
    return hit ?? (root === undefined || root === ownDir && /(^|\/)src\/bin$/.test(ownDir) ? null : rootFile(root));
  }
  if (start === "::") {
    const crate = crates.get(segs.shift());
    if (!crate) return null;
    const dir = crate.includes("/") ? crate.slice(0, crate.lastIndexOf("/")) : "";
    return down(dir, segs) ?? crate;
  }
  let dir = rustModuleDir(fromPath);
  if (start === "self") return down(dir, segs);
  for (;;) {
    if (crateRoots.includes(dir)) return null; // above the crate root there is nothing
    dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
    if (segs[0] !== "super") break;
    segs.shift();
  }
  const hit = down(dir, segs);
  if (hit) return hit;
  if (crateRoots.includes(dir)) return rootFile(dir);
  return dir ? [`${dir}.rs`, `${dir}/mod.rs`].find((c) => fileSet.has(c)) ?? null : null;
}

export function resolveRustImport(spec, fromPath, fileSet, crateRoots = [], crates = new Map()) {
  if (!spec) return null;
  if (spec.startsWith("path:")) return inSet(joinRel(fromPath, spec.slice(5)), fileSet);
  if (/^(?:::|(?:crate|self|super)(?:::|$))/.test(spec)) return resolveRustUse(spec, fromPath, fileSet, crateRoots, crates);
  const segs = spec.split("::").filter(Boolean);
  if (!segs.length) return null;

  const tryPath = (base) => {
    for (const cand of [`${base}.rs`, `${base}/mod.rs`]) if (fileSet.has(cand)) return cand;
    return null;
  };

  // `mod x;` — a child of the importing file's module directory.
  const modDir = rustModuleDir(fromPath);
  const asMod = tryPath(modDir ? `${modDir}/${segs.join("/")}` : segs.join("/"));
  if (asMod) return asMod;

  // `use crate::…` — from the root of the crate this file belongs to. A file NO crate root contains
  // is its own crate root — tests/, benches/, examples/, src/bin/ — and is rooted at its own
  // directory. Only then: widening this for a file under a real root would resolve `crate::` to the
  // wrong crate. Without it the shortening loop never ran for those files, so ripgrep's
  // `use crate::hay::SHERLOCK` in tests/regression.rs tried tests/hay/SHERLOCK.rs and nothing else.
  const root =
    crateRoots.find((r) => fromPath.startsWith(r + "/")) ??
    fromPath.slice(0, Math.max(0, fromPath.lastIndexOf("/")));
  for (let n = segs.length; n > 0; n--) {
    const rel = segs.slice(0, n).join("/");
    const hit = tryPath(root ? `${root}/${rel}` : rel);
    if (hit) return hit;
  }
  return null;
}
