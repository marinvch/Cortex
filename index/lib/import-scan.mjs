// import-scan.mjs — reading the import statements whose shape one regular expression cannot hold.
//
// `imports.mjs` holds a pattern per language, and a pattern is enough while one statement names one
// file. These are the statements where it is not: a Python `from` names a package AND the modules
// taken out of it, a Go import may carry an alias, a Rust `use` is a tree whose `super::` depends on
// the inline module it stands in, and a PHP `include` is an expression. Each reader takes source
// text and returns the specifiers `lib/resolvers.mjs` understands. Nothing here reads a file, knows
// which files exist or decides what an import resolves to.
//
// Specifiers are plain strings, so the ones a path or a name cannot express carry a tag:
//
//   python  `pkg:name`      `from pkg import name`, where `name` may be a module inside `pkg`
//   rust    `crate::` `self::` `super::`    a `use`, relative to the FILE's own module; a crate by
//                           name starts with `::`, as Rust writes it, so no module can be mistaken for it
//           `path:x.rs`     `#[path = "x.rs"] mod y;`      (a bare `a` is still `mod a;`)
//   java    `pkg.*:Name`    `import pkg.*;` in a file whose code names `Name`
//   php     `dir:x` `inc:x` an include anchored to this file, and one that is not
//                           either may hold `{NAME}`, a constant the source defines
//           `dynamic:expr`  an include whose path is computed, so it can only be reported
//
// Identifiers are Unicode: Python, Java, Rust and PHP all allow a module or class named `плащане`,
// and `\w` reads that as no name at all.

const ID = "[\\p{L}_][\\p{L}\\p{M}\\p{N}_]*";

// --- Python --------------------------------------------------------------------------------------

/**
 * Python source with comments and triple-quoted strings blanked, line breaks kept. An import shown
 * in a docstring is an example, and since a `from` now reaches the modules it names, reading one
 * would draw edges a reader could not find in the code.
 */
export function pythonCode(text) {
  const open = /"""|'''|["'#]/g;
  let out = "";
  let at = 0;
  let m;
  while ((m = open.exec(text)) !== null) {
    const q = m[0];
    const i = m.index;
    if (q === "#") {
      const nl = text.indexOf("\n", i);
      const end = nl < 0 ? text.length : nl;
      out += text.slice(at, i);
      at = open.lastIndex = end;
      continue;
    }
    let j = i + q.length;
    if (q.length === 3) {
      while (j < text.length && !text.startsWith(q, j)) j += text[j] === "\\" ? 2 : 1;
      j = Math.min(text.length, j + 3);
      out += `${text.slice(at, i)}""${text.slice(i, j).replace(/[^\n]+/g, "")}`;
      at = j;
    } else {
      while (j < text.length && text[j] !== q && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      j += 1;
    }
    open.lastIndex = Math.min(j, text.length);
    if (j >= text.length) break;
  }
  return out + text.slice(at);
}

// No two runs of blanks sit side by side in these: one long blank run would then take minutes.
// `(?:import)`, because core/test/install.test.js reads `import(` in any shipped file as a computed load.
const PY_FROM = new RegExp(
  `^[ \\t]*from(?=[ \\t.])[ \\t]*((?:\\.[ \\t]*)*${ID}(?:\\.${ID})*|\\.(?:[ \\t]*\\.)*)[ \\t]*(?:import)(?![\\p{L}\\p{N}_])[ \\t]*(\\([^)]*\\)|(?:[^\\n\\\\;]|\\\\\\r?\\n)*)`,
  "gmu",
);
const PY_IMPORT = new RegExp(`^[ \\t]*import[ \\t]+((?:[^\\n\\\\;]|\\\\\\r?\\n)+)`, "gmu");
const PY_NAME = new RegExp(`^${ID}(?=\\s|$)`, "u");
const PY_DOTTED = new RegExp(`^${ID}(?:\\.${ID})*(?=\\s|$)`, "u");

/** The comma-separated names of an import list, without their `as` aliases. */
const pyList = (list, re) =>
  list.replace(/[()\\]/g, " ").split(",").map((part) => re.exec(part.trim())?.[0]).filter(Boolean);

export function pythonImports(text) {
  const code = pythonCode(text);
  const out = [];
  for (const m of code.matchAll(PY_FROM)) {
    const pkg = m[1].replace(/[ \t]/g, "");
    if (!pkg) continue;
    out.push(pkg, ...pyList(m[2], PY_NAME).map((name) => `${pkg}:${name}`));
  }
  for (const m of code.matchAll(PY_IMPORT)) out.push(...pyList(m[1], PY_DOTTED));
  return out;
}

// --- Go ------------------------------------------------------------------------------------------

/**
 * Go's imports, read from the top of the file. The grammar puts them all before the first
 * declaration, so the reader stops at the first thing that is neither a comment, `package` nor an
 * import: a code template further down cannot be mistaken for one, and a `)` inside a comment does
 * not end the block.
 */
export function goImports(text) {
  const token = /\s+|;|\uFEFF|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"[^"\n]*"|`[^`]*`|[()]|[^\s;()"`/]+|\//y;
  const out = [];
  let state = "top"; // top → import → (one path) | block
  let m;
  while ((m = token.exec(text)) !== null) {
    const t = m[0];
    if (/^(?:\s|;|\uFEFF|\/\/|\/\*)/.test(t)) {
      if (state === "package" && /[\n;]/.test(t)) state = "top";
      continue;
    }
    const path = /^["`]/.test(t) ? t.slice(1, -1) : null;
    if (state === "package") continue;
    if (state === "top") {
      if (t === "package") state = "package";
      else if (t === "import") state = "import";
      else break;
    } else if (state === "import") {
      if (t === "(") state = "block";
      else if (path !== null) {
        out.push(path);
        state = "top";
      } // anything else is the alias, `_` or `.`
    } else if (t === ")") state = "top";
    else if (path !== null) out.push(path);
  }
  return out.filter(Boolean);
}

// --- Rust ----------------------------------------------------------------------------------------

/** Rust source with comments, strings and char literals blanked. A `#[path = "…"]` value is kept. */
export function rustCode(text) {
  const open = /\/\/[^\n]*|\/\*|\bb?r(#*)"|"|'(?:\\[^\n']+|\\'|[^\\'\n])'/gu;
  let out = "";
  let at = 0;
  let m;
  while ((m = open.exec(text)) !== null) {
    const i = m.index;
    let j = open.lastIndex;
    let keep = false;
    if (m[0] === "/*") {
      // Rust block comments nest.
      const edge = /\/\*|\*\//g;
      edge.lastIndex = j;
      let depth = 1;
      let e;
      while (depth && (e = edge.exec(text)) !== null) depth += e[0] === "/*" ? 1 : -1;
      j = depth ? text.length : edge.lastIndex;
    } else if (m[1] !== undefined) {
      const end = text.indexOf(`"${m[1]}`, j);
      j = end < 0 ? text.length : end + 1 + m[1].length;
    } else if (m[0] === '"') {
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      j = Math.min(text.length, j + 1);
      keep = /#\[\s*path\s*=\s*$/.test(text.slice(Math.max(0, i - 40), i));
    }
    out += text.slice(at, i) + (keep ? text.slice(i, j) : " ");
    at = open.lastIndex = j;
  }
  return out + text.slice(at);
}

/** Split on commas that are not inside braces. */
function topLevelParts(s) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (s[i] === "," && depth === 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  out.push(s.slice(from));
  return out.map((p) => p.trim()).filter(Boolean);
}

/** `a::{b::B, c as d, self, *}` → every leaf as its segments: `a::b::B`, `a::c`, `a`, `a`. */
function useLeaves(tree, prefix = []) {
  const brace = tree.indexOf("{");
  const head = (brace < 0 ? tree.replace(/\s+as\s+\S+\s*$/u, "") : tree.slice(0, brace))
    .split("::").map((s) => s.trim().replace(/^r#/, "")).filter(Boolean);
  const path = [...prefix, ...head];
  if (brace < 0) {
    const last = path.at(-1);
    return [last === "*" || (last === "self" && path.length > 1) ? path.slice(0, -1) : path];
  }
  return topLevelParts(tree.slice(brace + 1, tree.lastIndexOf("}"))).flatMap((part) => useLeaves(part, path));
}

// A `use` is bounded, so a file of them with no `;` is not read once per word, nor nested past the stack.
const RUST_TOKEN = new RegExp(
  `#\\[\\s*path\\s*=\\s*"([^"]+)"\\s*\\]|(?<![\\p{L}\\p{N}_#$])mod\\s+(?:r#)?(${ID})\\s*([;{])|(?<![\\p{L}\\p{N}_#$])use\\s+([^;]{1,4000});|[{}]`,
  "gu",
);

/**
 * Rust's `mod x;` and `use …;`, with every `use` made relative to the file's own module.
 *
 * `super::` inside `mod tests { … }` names the file it is written in, not the file above it. Nearly
 * every Rust file ends with such a module and `use super::*;`, so reading it as the parent would
 * draw one false edge per file. The scan therefore tracks which inline modules are open, and a
 * `super` leaves those first.
 *
 * `use util::X` beside a `mod util` is that module, written `self::util::X` here. Only a first segment
 * the file does not declare can be a crate.
 */
export function rustImports(text) {
  const out = [];
  const inline = []; // { name, depth } for each open `mod name {`
  const declared = new Set();
  const named = []; // { within, leaf }: a first segment that is a module here or a crate
  let depth = 0;
  let pathAttr = null;
  for (const m of rustCode(text).matchAll(RUST_TOKEN)) {
    if (m[1] !== undefined) {
      pathAttr = m[1];
      continue;
    }
    if (m[2] !== undefined) {
      if (pathAttr === null) declared.add([...inline.map((x) => x.name), m[2]].join("::"));
      if (m[3] === "{") inline.push({ name: m[2], depth: ++depth });
      else if (pathAttr === null) out.push([...inline.map((x) => x.name), m[2]].join("::"));
      else if (!inline.length) out.push(`path:${pathAttr}`);
    } else if (m[4] !== undefined) {
      if (/^::/.test(m[4])) out.push(...useLeaves(m[4]).map((p) => `::${p.join("::")}`));
      else for (const leaf of useLeaves(m[4])) {
        const [first] = leaf;
        if (!first || !/^[\p{L}_]/u.test(first)) continue; // `$crate::…` in a macro body
        if (first === "crate") out.push(leaf.join("::"));
        else if (first !== "self" && first !== "super") named.push({ within: inline.map((x) => x.name), leaf });
        else {
          const within = inline.map((x) => x.name);
          const rest = [...leaf];
          let supers = 0;
          while (rest[0] === "self" || rest[0] === "super") if (rest.shift() === "super" && within.pop() === undefined) supers++;
          out.push([...(supers ? Array(supers).fill("super") : ["self", ...within]), ...rest].join("::"));
        }
      }
    } else if (m[0] === "{") depth++;
    else {
      if (inline.at(-1)?.depth === depth) inline.pop();
      depth--;
    }
    pathAttr = null;
  }
  for (const { within, leaf } of named) {
    const local = declared.has([...within, leaf[0]].join("::"));
    out.push(local ? ["self", ...within, ...leaf].join("::") : `::${leaf.join("::")}`);
  }
  return out;
}

// --- PHP -----------------------------------------------------------------------------------------

const PHP_ID = "[\\p{L}_][\\p{L}\\p{M}\\p{N}_]*";
const PHP_USE = /^[ \t]*use\s+([^;{(]{0,4000})(\{[^}]{0,4000}\})?/gmu;
const PHP_USE_ITEM = new RegExp(`^(?:function\\s+|const\\s+)?\\\\?(${PHP_ID}(?:\\\\${PHP_ID})*)(?:\\s+as\\s+${PHP_ID})?$`, "u");
const PHP_INCLUDE = /(?<![\w$>:\\'"-])(?:require|include)(?:_once)?(?=[\s('"])/g;

/** The start of an include expression: `__DIR__`, `dirname(__FILE__)`, `dirname(__DIR__, 2)`, nested. */
function phpAnchor(expr) {
  const dir = /^__DIR__\s*/.exec(expr);
  if (dir) return { up: 0, length: dir[0].length };
  const call = /^\\?dirname\s*\(\s*/.exec(expr);
  if (!call) return null;
  let i = call[0].length;
  let up;
  const file = /^__FILE__\s*/.exec(expr.slice(i));
  if (file) {
    up = 0;
    i += file[0].length;
  } else {
    const inner = phpAnchor(expr.slice(i));
    if (!inner) return null;
    up = inner.up + 1;
    i += inner.length;
  }
  const levels = /^,\s*(\d+)\s*/.exec(expr.slice(i));
  if (levels) {
    up += Number(levels[1]) - 1;
    i += levels[0].length;
  }
  const close = /^\)\s*/.exec(expr.slice(i));
  return close && up >= 0 ? { up, length: i + close[0].length } : null;
}

/**
 * One path expression as a specifier: an anchor, literals, DIRECTORY_SEPARATOR and constants joined
 * by `.`. Anything else, a variable or a call, makes the whole path computed. With `bare`, an anchor
 * alone is a value too: `dir:.` for `__DIR__`, `dir:..` for the directory above, with no slash at the end.
 */
function phpPathSpec(expr, { bare = false } = {}) {
  let s = expr.replace(/^[\s(]+/, "");
  const anchor = phpAnchor(s);
  if (anchor) s = s.slice(anchor.length);
  if (bare && anchor && !s) return `dir:${Array(anchor.up).fill("..").join("/") || "."}`;
  let path = "";
  let parts = 0;
  for (;;) {
    if (anchor || parts) {
      const dot = /^\.\s*/.exec(s);
      if (!dot) break;
      s = s.slice(dot[0].length);
    }
    const lit = /^(?:'([^'\\\n]*)'|"([^"\\$\n]*)"|(DIRECTORY_SEPARATOR)|([A-Z_][A-Z0-9_]*)(?![\w(:\\]))\s*/.exec(s);
    if (!lit) return null;
    path += lit[3] ? "/" : lit[4] ? `{${lit[4]}}` : lit[1] ?? lit[2];
    parts++;
    s = s.slice(lit[0].length);
  }
  if (!parts || !path || !/^(?:$|[);,:]|\?>|or\b|\|\||and\b|&&)/.test(s)) return null;
  return anchor ? `dir:${"../".repeat(anchor.up)}${path.replace(/^\/+/, "")}` : `inc:${path}`;
}

/**
 * The path constants a PHP file defines, as `[name, specifier]`. An application of the older kind
 * defines its root once, `define('ABSPATH', __DIR__ . '/')`, and starts every include with it. A
 * `const` counts at the start of a line only: an indented one belongs to a class.
 */
export function phpDefines(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\w$>:])define\s*\(\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*,([^;]{1,200});/g)) {
    out.push([m[1], phpPathSpec(m[2].replace(/\)\s*$/, ""), { bare: true })]);
  }
  for (const m of text.matchAll(/^(?:<\?php[ \t]+)?const[ \t]+([A-Z_][A-Z0-9_]*)\s*=\s*([^;]{1,200});/gm)) {
    out.push([m[1], phpPathSpec(m[2], { bare: true })]);
  }
  return out;
}

/**
 * PHP's `use` statements, plain, grouped or comma-separated, and its `require`/`include` lines.
 *
 * Legacy PHP has no namespaces at all: the includes ARE its dependency graph. A path the source
 * spells out is returned; one built from a variable or a constant comes back as `dynamic:`, which
 * nothing resolves and the index counts, because a missing edge nobody mentions reads as no edge.
 */
export function phpImports(text) {
  // Comments go, but only where `/*` cannot be the tail of a glob in a string.
  const code = text.replace(/(^|[\s;{}(),])\/\*[\s\S]*?\*\//g, "$1 ");
  const out = [];
  for (const m of code.matchAll(PHP_USE)) {
    const head = m[1].trim();
    const grouped = m[2] !== undefined && head.endsWith("\\");
    const base = grouped ? head.replace(/^(?:function|const)\s+/, "") : "";
    for (const item of (grouped ? m[2].slice(1, -1) : head).split(",")) {
      const hit = PHP_USE_ITEM.exec(item.trim().replace(/\s*(?:\/\/|#).*$/s, ""));
      if (hit) out.push(`${base.replace(/^\\/, "")}${hit[1]}`);
    }
  }
  if (!/<\?/.test(code)) return out;
  for (const m of code.matchAll(PHP_INCLUDE)) {
    const line = code.slice(code.lastIndexOf("\n", m.index) + 1, m.index);
    if (/(^|\s)(\/\/|#(?!\[))|^\s*\*/.test(line)) continue;
    const end = code.indexOf(";", m.index);
    const expr = code.slice(m.index + m[0].length, end < 0 ? m.index + 300 : Math.min(end, m.index + 300)).split("?>")[0].trim();
    // Prose in a template says "include" too. Code starts with a quote, a variable, a constant or a call.
    if (!/^[\s(]*(?:['"$]|\\?[A-Za-z_]\w*\s*(?:\.|\(|::)|__DIR__)/.test(expr)) continue;
    out.push(phpPathSpec(expr) ?? `dynamic:${expr.replace(/\s+/g, " ").slice(0, 80)}`);
  }
  return out;
}
