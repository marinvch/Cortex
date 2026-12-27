import { parseJson } from "../../core/read-text.js";
// build-output.mjs — is a committed file under `dist/` or `build/` written by hand, or by a build?
//
// The five names below mean build output nearly everywhere, and a package somewhere: `src/build/`,
// Go's `internal/target/`, an ops repo's `out/`. The walker used to drop all of it and say nothing.
// Git tracking alone does not settle it, as it does for `bin/`, because a published library or a
// GitHub Action commits its `dist/` on purpose. So a tracked file there is source unless something
// says otherwise, in the repo's own words first (`linguist-generated`, or a package.json that ships the
// directory and has a script to build it), then in what a build leaves: a map or a declaration file
// beside a script, a report's fixed file names, a mirror of `src/`, or marks in the file itself.
//
// A file with no such sign is indexed. That is the safe direction: an indexed bundle is a wrong row a
// reader can see, and a dropped source file is a dependency nobody knows is missing.

/** Directory names that mean build output unless git tracks the file and nothing marks it generated. */
export const BUILD_DIRS = new Set(["dist", "build", "out", "target", "coverage"]);

// `dist` is hardly ever anything else; the other four are ordinary words.
const isDist = (dir) => /(^|\/)dist$/.test(dir);

/** The build directory a path sits in, from the root down to the first such name, or null. */
export function buildDirOf(rel) {
  const parts = rel.split("/");
  const at = parts.slice(0, -1).findIndex((p) => BUILD_DIRS.has(p));
  return at < 0 ? null : parts.slice(0, at + 1).join("/");
}

// What one tool writes under a fixed name, and nobody writes by hand.
const TOOL_FILES =
  /(^|\/)(CACHEDIR\.TAG|\.rustc_info\.json|CMakeCache\.txt|lcov\.info|coverage-final\.json|coverage-summary\.json|clover\.xml|cobertura(?:-coverage)?\.xml|asset-manifest\.json|[^/]*\.tsbuildinfo)$|(^|\/)(lcov-report|_next|maven-status|surefire-reports)\//;
const CODE = /\.(?:[cm]?[jt]sx?|css|vue|svelte|py|go|rs|java|kt|php|rb|cs|c|cc|cpp|h|hpp)$/i;
const COMPILED_FROM = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "vue", "svelte", "scss", "sass", "less", "coffee"];

const HEADER = [
  /^\s*(?:\/\/|\/?\*+|#|--|;|<!--)[^\n]*\bdo not (?:edit|modify)\b/im,
  /^\s*(?:\/\/|\/?\*+|#|--|;|<!--)\W*@generated\b/im,
  /^\s*(?:\/\/|\/?\*+|#|--|;|<!--)\W*(?:(?:this|the) (?:file|code|bundle)(?: is| was| has been)? )?(?:code )?(?:auto(?:matically)?[- ]?|machine[- ]?)?generated\b/im,
];

/** Whether a file's own text says a build wrote it. */
export function looksGenerated(rel, text) {
  if (/\.map$|\.min\.[a-z]+$|[.-](?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{8,}\.(?:js|css|mjs)$/i.test(rel)) return true;
  const head = text.slice(0, 1500);
  if (HEADER.some((re) => re.test(head))) return true;
  if (!CODE.test(rel)) return false;
  if (/Object\.defineProperty\(exports, ?["']__esModule["']/.test(head)) return true;
  if (/\b__(?:webpack|nccwpck)_require__\b/.test(text)) return true;
  if (/\/[/*]# sourceMappingURL=\S+\s*(?:\*\/)?\s*$/.test(text.slice(-400))) return true;
  return text.length > 1000 && text.length / text.split("\n").length > 500;
}

/** Whether the package.json beside the directory both ships it and says how it is built. */
function declaredOutput(dir, read) {
  const cut = dir.lastIndexOf("/");
  let pkg;
  try {
    pkg = parseJson(read(`${dir.slice(0, cut + 1)}package.json`) ?? "null");
  } catch {
    return false; // a manifest that does not parse says nothing
  }
  if (!pkg || typeof pkg !== "object") return false;
  const name = dir.slice(cut + 1);
  const { main, module, types, typings, browser, bin, exports: exp, files } = pkg;
  const ships = new RegExp(`"(?:\\./)?${name}(?:/|")`).test(JSON.stringify([main, module, types, typings, browser, bin, exp, files]));
  return ships && Object.keys(pkg.scripts ?? {}).some((s) => /^(?:pre|post)?(?:build|bundle|compile|package|pack|prepare|prepublish|dist)/i.test(s));
}

/** Whether the files' names alone show the whole directory is output. */
function outputByName(dir, files, all, most) {
  if (files.some((f) => TOOL_FILES.test(f.slice(dir.length)))) return true;
  const has = new Set(files);
  // A compiler writes `a.d.ts` beside `a.js`. So does a person, for an entry point, so it has to be
  // the rule in the directory and not one file.
  const scripts = files.filter((f) => /\.[cm]?js$/.test(f));
  const typed = scripts.filter((f) => has.has(f.replace(/\.([cm]?)js$/, ".d.$1ts")) || has.has(f.replace(/\.[cm]?js$/, ".d.ts")));
  if (typed.length >= (isDist(dir) ? 1 : 2) && most(typed.length, scripts.length)) return true;
  // `dist/a.js` beside `src/a.ts`. For the names a team is likelier to use itself, one shared
  // `index` is a coincidence, so there it takes two.
  const code = files.filter((f) => CODE.test(f));
  const parent = dir.includes("/") ? `${dir.slice(0, dir.lastIndexOf("/"))}/` : "";
  const mirrored = code.filter((f) => {
    const stem = f.slice(dir.length + 1).replace(/^(?:esm|cjs|es|umd|types|src)\//, "").replace(/(?:\.d)?\.[^./]+$/, "");
    return COMPILED_FROM.some((ext) => all.has(`${parent}src/${stem}.${ext}`));
  }).length;
  return mirrored >= (isDist(dir) ? 1 : 2) && most(mirrored, code.length);
}

/**
 * Which of `rels`, tracked files under a build directory, are generated.
 *
 * `all` is every tracked path, `read(rel)` a file's text or null, and `declared(rel)` what
 * `.gitattributes` says: true, false or undefined. When most of a directory's code carries a mark, the
 * rest of it, the HTML and the manifests, came out of the same build. For `dist` half is enough.
 */
export function generatedFiles(rels, { all, read, declared }) {
  const out = new Set();
  const groups = new Map();
  for (const rel of rels) {
    const said = declared(rel);
    if (said === true) out.add(rel);
    if (said !== undefined) continue;
    const dir = buildDirOf(rel);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(rel);
  }
  for (const [dir, files] of groups) {
    const most = (n, of) => (isDist(dir) ? n * 2 >= of : n * 2 > of);
    if (outputByName(dir, files, all, most) || declaredOutput(dir, read)) {
      for (const f of files) out.add(f);
      continue;
    }
    const has = new Set(files);
    const marked = files.filter((f) => has.has(`${f}.map`) || looksGenerated(f, read(f) ?? ""));
    const code = (list) => list.filter((f) => CODE.test(f)).length;
    const whole = code(marked) > 0 && most(code(marked), code(files));
    for (const f of whole ? files : marked) out.add(f);
  }
  return out;
}
