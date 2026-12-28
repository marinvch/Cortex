import { join } from "node:path";
import { gitReader, NAME_ARGS, zPaths } from "./changed.mjs";
import { listFiles, MAX_INDEXED_BYTES } from "./walk.mjs";
import { repoText } from "./repo-text.mjs";
import { detectLanguage, categoryOf, isTestPath, isEntryPath, isEntrySource, languageOf, needsTextForLanguage } from "./langs.mjs";
import { extractImports, extractReexports, plainImport } from "./imports.mjs";
import { importResolver } from "./resolvers.mjs";
import { inferAreas } from "./layers.mjs";
import { detectStack } from "./stack.mjs";
import { extractRoutes } from "./routes.mjs";
import { depthOf } from "./depth.mjs";
import { clustersOf } from "./clusters.mjs";
import { buildSymbols, callEdges } from "./symbols.mjs";
import { vendoredPaths, vendoredStats } from "./vendored.mjs";
import { INDEX_VERSION } from "./format.mjs";
import { byText } from "./order.mjs";
import { readTextFile } from "../../core/read-text.js";

// The index format version. It is defined in format.mjs so a consumer can check what it is reading
// without importing the builder, and re-exported here because this is where callers look for it.
export { INDEX_VERSION } from "./format.mjs";

/** `a/b/c.js` → `["a/b", "a"]`. */
const parentDirs = (path) => {
  const out = [];
  for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) out.push(path.slice(0, at));
  return out;
};

/** git's answer, or null when it had none. Through the one runner, whose buffer holds a long history. */
const git = (root, args) => gitReader(root)(args).out ?? null;

/**
 * Commit counts per file, and the window they were counted over.
 *
 * The window is recent by design — churn matters because it is *current*. But a repo whose whole
 * history predates it scored 0 everywhere, and nothing said so: `/write-area-brief`'s "ranked by size,
 * churn and absence of tests" quietly degraded to ranking by size, `/change-impact` lost its
 * tiebreak, and the viewer's hot spots emptied. A real repo with 11 commits hit this — no error, no
 * warning, just a signal that had silently become a constant.
 *
 * So: if the window finds nothing and the repo does have history, count all of it and say which
 * window was used. A stated wider window is honest; a silent zero is not. Absent git entirely,
 * every file scores 0 and `window` is null — the caller can tell "no churn" from "no git", which
 * is the same distinction UNRESOLVED_LANGUAGES exists to preserve for imports.
 *
 * `dirs` counts commits per directory, each commit once however many of its files are inside. A
 * directory's number is never the sum of its files': one commit over 60 files read as 60 commits.
 *
 * Returns `{ counts, dirs, window }`. The window is not decoration: it is printed, so a reader knows
 * whether "12 commits" means twelve this quarter or twelve ever.
 */
export function hotspots(root, { since = "3 months ago" } = {}) {
  let window = since;
  let out = git(root, ["log", `--since=${since}`, ...NAME_ARGS, "--pretty=format:%x01"]);
  if (out !== null && !commitPaths(out).length) {
    const all = git(root, ["log", ...NAME_ARGS, "--pretty=format:%x01"]);
    if (all && commitPaths(all).length) {
      out = all;
      window = "all history";
    }
  }
  const counts = new Map();
  const dirs = new Map();
  if (!out) return { counts, dirs, window: out === null ? null : window };
  for (const paths of commitPaths(out)) {
    const touched = new Set();
    for (const p of paths) {
      counts.set(p, (counts.get(p) || 0) + 1);
      for (const d of parentDirs(p)) touched.add(d);
    }
    for (const d of touched) dirs.set(d, (dirs.get(d) || 0) + 1);
  }
  return { counts, dirs, window };
}

/** The paths of each commit that has any, from a `-z --name-only` log whose format is one \x01. */
const commitPaths = (out) => out.split("\x01").map((c) => zPaths(c.replace(/^\n/, ""))).filter((c) => c.length);

/**
 * Build the deterministic index. No LLM, no network: the same tree always produces the same
 * output, which is what makes it safe to re-run in CI and cheap to run on every install.
 */
export function buildIndex(root, opts = {}) {
  const { files: raw, skipped, unread } = listFiles(root, opts);
  const { counts: commits, dirs: dirCommits, window: churnWindow } = hotspots(root, opts);
  const head = (git(root, ["rev-parse", "HEAD"]) || "").trim() || null;

  const files = raw.map((f) => {
    const lang = detectLanguage(f.path);
    return {
      path: f.path,
      lang,
      category: categoryOf(lang),
      lines: f.lines,
      bytes: f.bytes,
      isTest: isTestPath(f.path),
      isEntry: isEntryPath(f.path),
      commits: commits.get(f.path) || 0,
      // Declared in .gitattributes, never inferred from a directory name. A vendored file stays in
      // the index — git-truth is the point — but every consumer that ranks or costs by size can now
      // tell somebody else's code from this team's. Filled in just below, in one git call.
      vendored: false,
      imports: [],
    };
  });

  // Every read of the repo's text from here down — the import scan and the stack manifests — goes
  // through one source with one cap. The cap is the walker's own ceiling, so the builder can never
  // read less than the file list it is building from without saying so.
  const text = repoText(root, { index: { files }, cap: opts.maxBytes ?? MAX_INDEXED_BYTES });

  // The few files whose extension does not settle the language are read for it (lib/langs.mjs).
  for (const f of files) {
    if (!needsTextForLanguage(f.path)) continue;
    f.lang = languageOf(f.path, text.read(f.path));
    f.category = categoryOf(f.lang);
    f.isTest = isTestPath(f.path, f.lang);
  }

  // One `git check-attr` for the whole tree. Per-file calls cost more than the rest of the index.
  const marked = vendoredPaths(root, files.map((f) => f.path));
  for (const f of files) f.vendored = marked.has(f.path);

  // Every language's resolution context, prepared once, behind one seam — see lib/resolvers.mjs.
  // What a language needs precomputed (go.mod's module path, Rust's crate roots, composer.json's
  // PSR-4 prefixes, the tsconfig alias tables) and how it turns one specifier into files are both
  // that language's business, not the builder's. Reading is injected for the same reason it is in
  // repo-text.mjs: it keeps every one of those derivations a pure function of its inputs.
  //
  // Raw reads, not `text.read`: these are the repo's declared manifests, which may sit outside the
  // indexed set entirely — an untracked `go.mod` still names the module every import is measured
  // against.
  const readText = (rel) => {
    try {
      return readTextFile(join(root, rel));
    } catch {
      return null;
    }
  };
  const resolver = importResolver(files, root, readText);

  const edges = [];
  // Imports that name something in this repo and led to no file, per language — see
  // lib/resolvers.mjs, `inRepo`. An edge that is missing reads as "nothing depends on this", so how
  // many are missing has to be in the index.
  const unresolved = new Map();
  const missed = (f, spec) => {
    const row = unresolved.get(f.lang) ?? { lang: f.lang, imports: 0, files: 0, resolved: 0, examples: [], last: null };
    row.imports++;
    if (row.last !== f.path) row.files++;
    row.last = f.path;
    if (row.examples.length < 3) row.examples.push(`${f.path}: ${plainImport(spec)}`);
    unresolved.set(f.lang, row);
  };

  for (const f of files) {
    if (f.category !== "code" && f.category !== "script") continue;
    // One reading rule for the whole product, in lib/repo-text.mjs. A file that cannot be read
    // costs its edges — and since an edge is missing rather than wrong, everything downstream
    // (orphans, impact, depth, the viewer) reads it as a file nothing points at. The source
    // records which file and why, so that loss is countable rather than invisible.
    const body = text.read(f.path);
    if (body === null) continue;
    // A JVM entry point is declared in the code, not by its path — a Spring Boot application class
    // sits in a package directory like any other class (`isEntrySource`, lib/langs.mjs, #459).
    if (!f.isEntry && isEntrySource(body, f.lang)) f.isEntry = true;
    const seen = new Map(); // target → its edge, so a later re-export of it can still mark it
    // Which specifiers this file re-exports, and under which names, so coverage can follow a
    // tested barrel to what it re-exports (lib/coverage.mjs). Both fields are written only when
    // there is something to say: every plain edge keeps the exact shape it had, and a consumer
    // that ignores them reads the graph unchanged. `names` absent on a re-export means every name.
    const reexported = new Map(); // spec → names[] | null
    for (const { spec, names } of extractReexports(body, f.lang)) {
      const prev = reexported.get(spec);
      reexported.set(spec, prev === null || names === null ? null : [...(prev ?? []), ...names]);
    }
    const mark = (edge, spec) => {
      if (!reexported.has(spec)) return;
      const names = reexported.get(spec);
      const wasAll = edge.reexport && !edge.names;
      edge.reexport = true;
      if (names === null || wasAll) delete edge.names;
      else edge.names = [...new Set([...(edge.names ?? []), ...names])].sort();
    };
    for (const spec of new Set(extractImports(body, f.lang))) {
      const targets = resolver.resolve(spec, f);
      if (!targets.length && resolver.inRepo(spec, f)) missed(f, spec);
      for (const target of targets) {
        if (!target || target === f.path) continue;
        if (seen.has(target)) {
          mark(seen.get(target), spec);
          continue;
        }
        const edge = { from: f.path, to: target, type: "imports" };
        mark(edge, spec);
        seen.set(target, edge);
        f.imports.push(target);
        edges.push(edge);
      }
    }
    f.imports.sort();
  }

  const langOf = new Map(files.map((f) => [f.path, f.lang]));
  for (const e of edges) {
    const row = unresolved.get(langOf.get(e.from));
    if (row) row.resolved++;
  }

  // Inbound counts let the findings pass distinguish a genuine orphan from a busy hub.
  const inbound = new Map();
  for (const e of edges) inbound.set(e.to, (inbound.get(e.to) || 0) + 1);
  for (const f of files) f.inbound = inbound.get(f.path) || 0;

  // Needs the finished edge list, so it runs after the import pass rather than beside `areas`.
  const depth = depthOf({ files, edges });
  for (const f of files) {
    const d = depth.byPath.get(f.path);
    if (typeof d === "number") f.depth = d;
  }

  // Definitions and calls, only when the parser add-on was loaded and handed in (lib/parsers.mjs,
  // docs/adr/0029). Loading is asynchronous and this function is not, so the caller loads it;
  // without it nothing below changes and the index says `parser: "regex"`.
  const symbols = opts.parsers
    ? buildSymbols({ files, read: (rel) => text.read(rel), resolve: (spec, f) => resolver.resolve(spec, f), parsers: opts.parsers, cache: opts.symbolCache ?? null })
    : null;

  // Which files form one feature, by Leiden over the same edges (lib/clusters.mjs), and over the
  // calls between files when symbols were built. A file with no in-repo edge carries
  // `cluster: null`, so every file states its answer.
  const { clusters, byPath: clusterOf } = clustersOf({ files, edges: symbols ? [...edges, ...callEdges(symbols.calls)] : edges });
  for (const f of files) f.cluster = clusterOf.get(f.path) ?? null;

  const languages = {};
  const categories = {};
  for (const f of files) {
    languages[f.lang] = (languages[f.lang] || 0) + 1;
    categories[f.category] = (categories[f.category] || 0) + 1;
  }

  return {
    version: INDEX_VERSION,
    root,
    commit: head,
    stats: {
      files: files.length,
      lines: files.reduce((a, f) => a + (f.lines || 0), 0),
      edges: edges.length,
      tests: files.filter((f) => f.isTest).length,
      languages,
      categories,
      // Readable files a directory *name* cost the index, one row per directory. Every other
      // number here describes what was found; this is the only one that describes what was not,
      // and it belongs beside them so a reader cannot see the count without seeing the gap.
      skipped,
      // The other half of what was not found: files that belong here and could not be read as text,
      // by reason. Nothing after this line knows they exist, so no scan has looked at them.
      unread,
      // What the import graph could not follow: per language, the imports that name something in this
      // repo and reached no file, beside the edges that were drawn. A language with `resolved: 0` is one
      // Cortex is blind to HERE (`blindLanguages`, lib/imports.mjs), whatever it can do elsewhere.
      unresolved: [...unresolved.values()].map(({ last, ...row }) => row).sort((a, b) => byText(a.lang, b.lang)),
      // Which window the `commits` numbers were counted over: the recent one, "all history" when
      // the repo is younger than it, or null when there is no git at all. Every consumer prints a
      // sentence about churn, and without this they all print the same sentence whether the number
      // means twelve commits this quarter or twelve ever.
      churnWindow,
      // Commits per directory over that window, for the directories that hold an indexed file.
      dirCommits: Object.fromEntries([...new Set(files.flatMap((f) => parentDirs(f.path)))].filter((d) => dirCommits.has(d)).sort(byText).map((d) => [d, dirCommits.get(d)])),
      // What was declared as somebody else's. Reported beside the totals for the same reason
      // `skipped` is: a reader who sees "13,532 lines" must be able to see that 11,600 of them are
      // vendored, or they will read a number about another team's code as a number about theirs.
      vendored: vendoredStats(files),
    },
    files: files.sort((a, b) => byText(a.path, b.path)),
    edges: edges.sort((a, b) => byText(a.from, b.from) || byText(a.to, b.to)),
    // Directory groupings. Named `areas` because that is what they are — the CLI and the
    // findings report had said so for releases while the field still claimed to be layering.
    areas: inferAreas(files),
    // Actual layering, from the import graph: depth 0 is the foundation, the highest depth is an
    // entry point. A floor, like every other number derived from regex-resolved imports.
    layers: depth.layers,
    cycles: depth.cyclic,
    // Files that import each other more than they import the rest: features, not folders. Beside
    // `areas` rather than instead of it, because an area routes a brief and a cluster shows what
    // changes together. See lib/clusters.mjs.
    clusters,
    // What the repo is built out of, so downstream can pick skills that fit it. Reading is
    // injected rather than done inside detectStack, which keeps that function a pure
    // transform of its inputs and testable from literals — the convention lib/repo-text.mjs
    // now applies to every scanner that reads a repo back.
    stack: detectStack(files, (rel) => text.read(rel)),
    // The route facts of this repo — calls, gateway routes, route handlers — for
    // `cortex-routes.mjs` to join across a workspace. Always present, so "found none" and "an index
    // older than the route map" stay different answers. See lib/routes.mjs.
    // The import resolver goes in too, so a router mounted in another file lends its prefix (#630).
    routes: extractRoutes(files, (rel) => text.read(rel), (spec, from) => resolver.resolve(spec, from)),
    // Which parser read the code: `regex` for imports alone, `tree-sitter@<lock digest>` when the
    // add-on also built `symbols`. Two machines that differ only in the add-on write different
    // indexes, and this is the field that says why (ADR 0029).
    parser: symbols ? symbols.parser : "regex",
    // Kept apart from `files`, so no reader of `files` changes. Present only when built.
    ...(symbols ? { symbols } : {}),
  };
}
