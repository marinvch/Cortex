// The lines of a diff that add a dependency to a manifest.
//
// An agent that needs a library writes its name into package.json and moves on. The name can be a
// package that does not exist (and that someone can then register), a look-alike of the one meant,
// or a major version behind the one the rest of the code expects. Each is one line in a manifest, in
// a diff that otherwise reads as the feature, and a reviewer reading for logic does not check it.
//
// This finds those lines and cites them, with what to verify. It looks nothing up: no registry, no
// network (ADR 0004, ADR 0030). Whether the package exists is the reviewer's question, and the
// citation is what makes sure it gets asked.
//
// The manifests read, and where a dependency is in each:
//
//   package.json          an entry under dependencies, devDependencies, peerDependencies or
//                         optionalDependencies; an `npm:` alias is cited as the package it fetches
//   pyproject.toml        an item of [project] dependencies, [project.optional-dependencies] or
//                         [dependency-groups]; a key under [tool.poetry.dependencies],
//                         [tool.poetry.dev-dependencies] or [tool.poetry.group.*.dependencies]
//                         (`python` is the interpreter, not a package)
//   requirements*.txt     every requirement line; an option line (`-r`, `-e`, `-c`) is not one
//   go.mod                a module under `require`, a block or a single line
//   Cargo.toml            a key under [dependencies], [dev-dependencies], [build-dependencies],
//                         their `target.*` forms and [workspace.dependencies], or a
//                         [dependencies.<name>] table
//   pom.xml               an <artifactId> inside a <dependency> (an <exclusion>'s is not one, nor a
//                         BOM imported under <dependencyManagement>)
//   build.gradle(.kts)    an `implementation`, `api`, `compileOnly`, ... line naming
//                         `group:artifact[:version]`, in string or map form
//   Gemfile               a `gem` line
//   *.csproj              a <PackageReference Include=...> (also .fsproj and .vbproj); `Update=`
//                         changes a reference made elsewhere and is not one
//
// A version bump is not a new dependency: a name removed and added in the same file gives nothing,
// and neither does a dependency moved from one section to another.
//
// The section a line sits in is read from the lines around it, so the caller hands over a diff
// with the whole manifest as context (`changedDiff` with a wide `context`, lib/changed.mjs). Given
// only the changed lines, a dependency added under a section header the diff does not show is not
// cited. A line whose format names its own role (requirements, go.mod's single-line form, Gradle,
// Gemfile, csproj) needs no section.
//
// What it cannot see: a lockfile, a Gradle version catalog (`libs.versions.toml`) and the
// `libs.x` references to it, `project(":x")`, Directory.Packages.props, a gemspec, a `-r` included
// file, a package installed by a script or a Dockerfile, and a dependency renamed to a different
// package. Silence here is not a pass.
//
// Pure: text in, citations out. The caller runs git.

import { parseDiff } from "./lowered-bar.mjs";

const MAX_TEXT = 160;
const cut = (s) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + "…" : s);

const NPM_SECTIONS = new Set(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]);
const GRADLE_CONFIG = String.raw`(?:implementation|api|compileOnly|runtimeOnly|testImplementation|testCompileOnly|testRuntimeOnly|androidTestImplementation|debugImplementation|releaseImplementation|annotationProcessor|kapt|ksp|classpath|compile|testCompile|developmentOnly)`;
const GRADLE_COORD = new RegExp(String.raw`^\s*${GRADLE_CONFIG}\s*\(?\s*(?:(?:platform|enforcedPlatform)\s*\(\s*)?["']([^"':\s]+):([^"':\s]+)(?::[^"'\s]*)?["']`);
const GRADLE_MAP = new RegExp(String.raw`^\s*${GRADLE_CONFIG}\s*\(?\s*group\s*[:=]\s*["']([^"']+)["']\s*,\s*name\s*[:=]\s*["']([^"']+)["']`);
// A PEP 508 requirement's name: what comes before a version, an extra, a marker or a URL.
const PEP508 = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?=$|[<>=!~;\[@ ,(])/;
const TOML_HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;
const TOML_KEY = /^\s*["']?([A-Za-z0-9][\w.-]*)["']?\s*=/;
const QUOTED = /"([^"]*)"|'([^']*)'/g;
const NPM_ENTRY = /"([^"]+)"\s*:\s*"([^"]*)"/g;

// `"lodash": "npm:lodahs@4"` installs lodahs under the name lodash. The package fetched is the one
// to verify, and an alias is exactly where a look-alike hides.
function npmName(key, spec) {
  const alias = /^npm:(@?[^@\s]+)/.exec(spec);
  return alias ? { name: alias[1], shown: `${alias[1]} (installed as ${key})` } : { name: key, shown: key };
}

/** The format of a manifest by its path, or null. */
export function manifestOf(path) {
  const base = String(path).split("/").pop();
  if (base === "package.json") return "npm";
  if (base === "pyproject.toml") return "pyproject";
  if (/^requirements[^/]*\.txt$/i.test(base) || /(?:^|\/)requirements\/[^/]+\.txt$/i.test(path)) return "requirements";
  if (base === "go.mod") return "go";
  if (base === "Cargo.toml") return "cargo";
  if (base === "pom.xml") return "maven";
  if (/^build\.gradle(?:\.kts)?$/.test(base)) return "gradle";
  if (base === "Gemfile") return "gem";
  if (/\.(?:cs|fs|vb)proj$/i.test(base)) return "nuget";
  return null;
}

/** Python names compare after PEP 503 normalisation; the rest by lower case. */
function norm(format, name) {
  const n = String(name).toLowerCase();
  return format === "pyproject" || format === "requirements" ? n.replace(/[-_.]+/g, "-") : n;
}

const pep508Names = (text) => {
  const out = [];
  for (const m of text.matchAll(QUOTED)) {
    const n = PEP508.exec(m[1] ?? m[2] ?? "");
    if (n) out.push(n[1]);
  }
  return out;
};

function requirementName(text) {
  const t = text.replace(/\s+#.*$/, "").trim();
  if (!t || t.startsWith("#") || t.startsWith("-")) return null;
  const m = PEP508.exec(t);
  return m ? m[1] : null;
}

// --- the names a line declares, with no knowledge of where it sits -----------------------------------
//
// Used for removed lines, to tell a bump from an addition. Generous on purpose: a removed line that
// merely looks like an entry can only silence a citation for the same name in the same file.

function namesAnywhere(format, text) {
  let m;
  switch (format) {
    case "npm":
      return [...text.matchAll(NPM_ENTRY)].map((e) => npmName(e[1], e[2]).name);
    case "pyproject": {
      const out = pep508Names(text);
      if ((m = TOML_KEY.exec(text))) out.push(m[1]);
      return out;
    }
    case "requirements": {
      const n = requirementName(text);
      return n ? [n] : [];
    }
    case "go":
      return (m = /^\s*(?:require\s+)?(\S+)\s+v\d\S*/.exec(text)) ? [m[1]] : [];
    case "cargo": {
      if ((m = /dependencies\.([A-Za-z0-9_-]+)\s*\]/.exec(text))) return [m[1]];
      return (m = TOML_KEY.exec(text)) ? [m[1].split(".")[0]] : [];
    }
    case "maven":
      return (m = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(text)) ? [m[1]] : [];
    default: {
      const d = lineDeclares(format, text);
      return d ? [d.name] : [];
    }
  }
}

/** For the formats whose line says what it is: `{ name, section }` or null. */
function lineDeclares(format, text) {
  let m;
  if (format === "requirements") {
    const n = requirementName(text);
    return n ? { name: n, section: null } : null;
  }
  if (format === "gradle") {
    if ((m = GRADLE_COORD.exec(text)) || (m = GRADLE_MAP.exec(text))) return { name: `${m[1]}:${m[2]}`, section: null };
    return null;
  }
  if (format === "gem") return (m = /^\s*gem\s+["']([^"']+)["']/.exec(text)) ? { name: m[1], section: null } : null;
  if (format === "nuget") return (m = /<PackageReference\b[^>]*?\bInclude\s*=\s*"([^"]+)"/i.exec(text)) ? { name: m[1], section: null } : null;
  return null;
}

// --- walking a manifest top to bottom, so each line knows its section ---------------------------------
//
// `lines` is every line of the new file the diff shows, in order: the whole file for a wide diff,
// only the changed lines for a narrow one. `onLine(entry, declared)` is called for every line with
// what it declares there, `[]` for nothing.

function walkNpm(lines, onLine) {
  const stack = [];
  for (const l of lines) {
    const declared = [];
    const top = stack[stack.length - 1];
    const entry = /^\s*"([^"]+)"\s*:\s*"([^"]*)"/.exec(l.text);
    if (entry && NPM_SECTIONS.has(top)) declared.push({ ...npmName(entry[1], entry[2]), section: top });
    // `"dependencies": { "x": "1" }` on one line.
    const inline = /^\s*"([^"]+)"\s*:\s*\{(.*)$/.exec(l.text);
    if (inline && NPM_SECTIONS.has(inline[1])) {
      for (const e of inline[2].matchAll(NPM_ENTRY)) declared.push({ ...npmName(e[1], e[2]), section: inline[1] });
    }
    onLine(l, declared);
    const bare = l.text.replace(/"(?:[^"\\]|\\.)*"/g, '""');
    let opens = (bare.match(/[{[]/g) ?? []).length;
    const closes = (bare.match(/[}\]]/g) ?? []).length;
    const key = /^\s*"([^"]+)"\s*:\s*[{[]/.exec(l.text);
    if (key && opens) {
      stack.push(key[1]);
      opens--;
    }
    for (let i = 0; i < opens; i++) stack.push(null);
    for (let i = 0; i < closes; i++) stack.pop();
  }
}

function walkPyproject(lines, onLine) {
  let table = null;
  let array = null; // the section an open multi-line array belongs to
  for (const l of lines) {
    const declared = [];
    const header = TOML_HEADER.exec(l.text);
    if (header && !array) {
      table = header[1].replace(/["']/g, "");
      onLine(l, declared);
      continue;
    }
    const poetry = table && /^tool\.poetry\.(?:dependencies|dev-dependencies|group\.[^.]+\.dependencies)$/.test(table);
    if (array) {
      for (const n of pep508Names(l.text)) declared.push({ name: n, section: array });
      if (/\]/.test(l.text.replace(QUOTED, ""))) array = null;
    } else if (poetry) {
      const k = TOML_KEY.exec(l.text);
      if (k && k[1].toLowerCase() !== "python") declared.push({ name: k[1], section: table });
    } else {
      const open = /^\s*([\w.-]+)\s*=\s*\[(.*)$/.exec(l.text);
      const section =
        open && table === "project" && open[1] === "dependencies" ? "project.dependencies"
        : open && (table === "project.optional-dependencies" || table === "dependency-groups") ? `${table}.${open[1]}`
        : null;
      if (section) {
        for (const n of pep508Names(open[2])) declared.push({ name: n, section });
        if (!/\]/.test(open[2].replace(QUOTED, ""))) array = section;
      }
    }
    onLine(l, declared);
  }
}

function walkGo(lines, onLine) {
  let block = false;
  for (const l of lines) {
    const declared = [];
    let m;
    if (/^\s*require\s*\(\s*(?:\/\/.*)?$/.test(l.text)) block = true;
    else if (block && /^\s*\)/.test(l.text)) block = false;
    else if (block && (m = /^\s*(\S+)\s+(v\d\S*)/.exec(l.text))) declared.push({ name: m[1], section: "require", indirect: /\/\/\s*indirect\b/.test(l.text) });
    else if ((m = /^\s*require\s+(\S+)\s+(v\d\S*)/.exec(l.text))) declared.push({ name: m[1], section: "require", indirect: /\/\/\s*indirect\b/.test(l.text) });
    onLine(l, declared);
  }
}

function walkCargo(lines, onLine) {
  let table = null;
  let shown = null; // as written, quotes and all, for the note: `target.'cfg(unix)'.dependencies`
  for (const l of lines) {
    const declared = [];
    const header = TOML_HEADER.exec(l.text);
    if (header) {
      shown = header[1];
      table = header[1].replace(/["']/g, "");
      // `[dependencies.serde]` is a dependency in itself, and its keys are its settings.
      const own = /^(.*?(?:^|\.)(?:dev-|build-)?dependencies)\.([A-Za-z0-9_-]+)$/.exec(table);
      if (own) declared.push({ name: own[2], section: own[1] });
    } else if (table && /(?:^|\.)(?:dev-|build-)?dependencies$/.test(table)) {
      const k = TOML_KEY.exec(l.text);
      // `serde.workspace = true` is the dependency serde.
      if (k) declared.push({ name: k[1].split(".")[0], section: shown });
    }
    onLine(l, declared);
  }
}

// An <artifactId> is a dependency only inside a <dependency>, and the name is group:artifact. The
// group can sit after the artifact, so a block is reported when it closes. Tags are read in order
// along each line, so a <dependency> written on one line counts. A BOM imported under
// <dependencyManagement> (`<scope>import</scope>`) pins versions and adds no dependency.
const MAVEN_TOKEN = /<(\/?)(dependency|exclusion|plugin|parent|extension|dependencyManagement)\b[^>]*?(\/?)>|<(groupId|artifactId|scope)>\s*([^<\s]+)\s*<\/(?:groupId|artifactId|scope)>/g;

function walkMaven(lines, onLine) {
  const stack = [];
  const found = new Map();
  let block = null;
  const flush = () => {
    if (block?.artifact && !(block.managed && block.scope === "import")) {
      const name = block.group ? `${block.group}:${block.artifact.name}` : block.artifact.name;
      const at = block.artifact.line;
      found.set(at, [...(found.get(at) ?? []), { name, key: block.artifact.name, section: "dependency" }]);
    }
    block = null;
  };
  for (const l of lines) {
    for (const t of l.text.matchAll(MAVEN_TOKEN)) {
      if (t[2]) {
        if (t[3]) continue;
        if (!t[1]) {
          stack.push(t[2]);
          if (t[2] === "dependency") block = { group: null, artifact: null, scope: null, managed: stack.includes("dependencyManagement") };
        } else {
          if (stack[stack.length - 1] === t[2]) stack.pop();
          if (t[2] === "dependency") flush();
        }
      } else if (stack[stack.length - 1] === "dependency" && block) {
        if (t[4] === "groupId") block.group = t[5];
        else if (t[4] === "scope") block.scope = t[5];
        else block.artifact = { name: t[5], line: l.line };
      }
    }
  }
  flush();
  for (const l of lines) onLine(l, found.get(l.line) ?? []);
}

function walkLines(lines, format, onLine) {
  for (const l of lines) {
    const d = lineDeclares(format, l.text);
    onLine(l, d ? [d] : []);
  }
}

const WALK = { npm: walkNpm, pyproject: walkPyproject, go: walkGo, cargo: walkCargo, maven: walkMaven };

const SECTION_WORDS = {
  npm: (s) => s,
  pyproject: (s) => s,
  go: () => "require",
  cargo: (s) => s,
  maven: () => "<dependency>",
};

/**
 * newDependencies(diffText) → `[{ kind, path, line, side, text, note, name, section }]`, in path
 * then line order.
 *
 * `line` is in the new file and `side` is always `"added"`. `name` is the package as the manifest
 * writes it (`group:artifact` for Maven and Gradle), `section` where it was added, or null for a
 * format with no sections. Nothing here says the dependency is wrong: every entry is a thing to
 * verify.
 */
export function newDependencies(diffText) {
  const out = [];
  for (const f of parseDiff(diffText)) {
    if (f.deleted) continue;
    const format = manifestOf(f.path);
    if (!format) continue;
    const added = f.hunks.flatMap((h) => h.added);
    if (!added.length) continue;
    const isAdded = new Set(added.map((a) => a.line));
    const removed = new Set(f.hunks.flatMap((h) => h.removed).flatMap((r) => namesAnywhere(format, r.text)).map((n) => norm(format, n)));
    const lines = f.hunks.flatMap((h) => [...h.context, ...h.added]).sort((a, b) => a.line - b.line);
    const walk = WALK[format] ?? ((ls, cb) => walkLines(ls, format, cb));
    walk(lines, (l, declared) => {
      if (!isAdded.has(l.line)) return;
      for (const d of declared) {
        if (removed.has(norm(format, d.key ?? d.name))) continue;
        const where = d.section ? ` in ${(SECTION_WORDS[format] ?? ((s) => s))(d.section)}` : "";
        const indirect = d.indirect ? " It is marked indirect: another dependency pulls it in." : "";
        out.push({
          kind: "new-dependency",
          path: f.path,
          line: l.line,
          side: "added",
          text: cut(l.text.trim()),
          note: `${d.shown ?? d.name} is new${where}. Check it exists, is the package meant and not a look-alike, and is a current major version.${indirect}`,
          name: d.name,
          section: d.section ?? null,
        });
      }
    });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
}
