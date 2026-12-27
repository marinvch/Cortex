#!/usr/bin/env node
// cortex-plugin-build.mjs — assemble the plugin an install needs, without the rest of the repository.
//
//   node tools/cortex-plugin-build.mjs --out <dir>   # write it; <dir> must be new or empty, outside this repo
//   node tools/cortex-plugin-build.mjs --check       # build in memory and judge it; writes nothing
//   node tools/cortex-plugin-build.mjs --list        # the files it would hold, one per line
//
// The marketplace entry's source is `./`, so an install copies this whole repository: tests, evals,
// screenshots and a changelog past 256 KiB. That works, and this tool does not change it. It exists
// for the two places the size matters: an organisation that reviews and deploys a copy, and the
// plugin directory, which holds a plugin for a person to look at when it has more than 512 files or a
// text file of 256 KiB (claude.com/docs/plugins/pre-submission-checklist, read on 2026-12-26).
//
// What goes in:
//   - `core/`, `index/`, `mcp/`, `skills/`, `agents/`, `templates/`, `references/`, `plugins/`, whole
//     except their `test/` folders. `core/` and `index/` must stay whole: a stamped workflow compares
//     a clone with a digest of them (ADR 0028), so a file missing here would fail every PR it reviews;
//   - `tools/`, except its tests and the maintainer-only scripts in MAINTAINER;
//   - `docs/*.md`, `docs/adr/`, `docs/reference/`, and any other doc one of the files above links to;
//   - the manifests, the icon, README, licence, notices, security policy and VERSION;
//   - `.gitattributes`, because an organisation commits the build and clones it: without the rules in
//     it, a Windows checkout turns every script and template to CRLF, and those are stamped into repos.
//
// The files git tracks are copied as they are on disk, text as LF, so a clean checkout of one commit
// gives the same bytes on every machine. Only README.md and `docs/` are edited, and only in one way: a relative link to a file that
// stayed behind becomes that file's address on the release, the way a role pack does it (`_pack.mjs`).
//
// It fails, and writes nothing, when the result breaks a limit or names a path that is not in it.
// Exit codes: 1 for a refused or failed build, 2 for a bad argument. It never deletes anything.
//
// Maintainer and administrator tool; it needs the git checkout and does not ship in its own output.

import "../core/stdout.js";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MAX_FILES = 512; // exclusive
export const MAX_BYTES = 256 * 1024; // exclusive

const CODE = ["agents", "core", "index", "mcp", "plugins", "references", "skills", "templates", "tools"];
const TOP = [".claude-plugin/icon.png", ".claude-plugin/marketplace.json", ".claude-plugin/plugin.json", ".gitattributes", "LICENSE", "README.md", "SECURITY.md", "THIRD_PARTY_NOTICES.md", "VERSION"];
const MAINTAINER = new Set(["claude-docs-seen.json", "cortex-claude-docs.mjs", "cortex-plugin-build.mjs", "cortex-release-notes.mjs", "cortex-release-plan.mjs"].map((f) => `tools/${f}`));
const LINK = /(\]\()([^)\s#]+)((?:#[^)]*)?\))/g;

/** A markdown link's target as a repo path, or null for a URL, a placeholder or a path out of the repo. */
function linkTarget(from, href) {
  if (/^[a-z][a-z0-9+.-]*:|^\/|[<{$]/i.test(href)) return null;
  const p = posix.normalize(posix.join(posix.dirname(from), href)).replace(/\/$/, "");
  return p.startsWith("..") ? null : p;
}

const has = (paths, p) => paths.has(p) || [...paths.keys()].some((f) => f.startsWith(`${p}/`));

/** A build that cannot be made, as a sentence for the person who ran it. */
class Refused extends Error {}

/** The tracked files under `root` that differ from its commit, so a build from them is not that commit's. */
function edited(root) {
  const out = execFileSync("git", ["status", "--porcelain", "--untracked-files=no", "--", "."], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return out.split("\n").filter(Boolean).length;
}

/** What git tracks under `root`: path → is it executable. */
function tracked(root) {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    throw new Refused(`${root} could not be read with git; this tool needs a git checkout of Cortex`);
  }
  const files = new Map();
  for (const row of out.split("\0").filter(Boolean)) {
    const [, mode, path] = /^(\d+) \S+ \d\t([\s\S]+)$/.exec(row);
    if (mode === "120000" || mode === "160000") throw new Refused(`${path} is a symbolic link or a submodule, which a plugin cannot ship`);
    files.set(path, mode === "100755");
  }
  return files;
}

/** The build, in memory: path → `{ body: Buffer, exec }`, sorted by path. */
export function collect(root = REPO_ROOT) {
  const all = tracked(root);
  const picked = new Set();
  for (const p of all.keys()) {
    const parts = p.split("/");
    if (parts.includes("test") && parts[0] !== "skills") continue;
    if (CODE.includes(parts[0]) && parts.length > 1 && !MAINTAINER.has(p)) picked.add(p);
    if (/^docs\/(?:[^/]+|adr\/.+|reference\/.+)\.md$/.test(p)) picked.add(p);
  }
  for (const p of TOP) {
    if (!all.has(p)) throw new Refused(`${p} is not tracked in ${root}`);
    picked.add(p);
  }
  const gone = [...picked].filter((p) => !existsSync(join(root, p)));
  if (gone.length) throw new Refused(`tracked but missing from disk: ${gone.join(", ")}`);
  // One hop: a design spec a skill sends its reader to ships; the specs that spec cites do not.
  for (const p of [...picked].filter((f) => f.endsWith(".md") && CODE.includes(f.split("/")[0]))) {
    for (const [, , href] of readFileSync(join(root, p), "utf8").matchAll(LINK)) {
      const target = linkTarget(p, href);
      if (target && /^docs\/.+\.md$/.test(target) && all.has(target)) picked.add(target);
    }
  }

  const files = new Map();
  for (const p of [...picked].sort()) {
    const raw = readFileSync(join(root, p));
    files.set(p, { body: raw.includes(0) ? raw : Buffer.from(raw.toString("utf8").replace(/\r\n/g, "\n")), exec: all.get(p) });
  }

  const { repository } = JSON.parse(files.get(".claude-plugin/plugin.json").body.toString("utf8"));
  const release = `${repository.replace(/\/$/, "")}/blob/v${files.get("VERSION").body.toString("utf8").trim()}`;
  for (const [p, f] of files) {
    if (p !== "README.md" && !/^docs\/.*\.md$/.test(p)) continue;
    const text = f.body.toString("utf8").replace(LINK, (whole, open, href, close) => {
      const target = linkTarget(p, href);
      if (!target || has(files, target) || !has(all, target)) return whole;
      return `${open}${release}/${target}${/\.(?:png|jpe?g|gif|webp|svg)$/i.test(target) ? "?raw=true" : ""}${close}`;
    });
    f.body = Buffer.from(text);
  }
  return files;
}

/** Every path a shipped file names that is not in the build, as `file names path`. */
export function brokenReferences(files, root = REPO_ROOT) {
  const all = tracked(root);
  const out = [];
  for (const [p, { body }] of files) {
    if (body.includes(0)) continue;
    const text = body.toString("utf8");
    const need = (target) => {
      if (!has(files, target)) out.push(`${p} names ${target}`);
    };
    const top = p.split("/")[0];
    if (["skills", "agents", "templates", "references", ".claude-plugin"].includes(top)) {
      for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]*\w)/g)) need(m[1]);
    }
    // A link that is dead in the repository as well is cortex-skill-links.mjs's to report.
    if (p.endsWith(".md")) {
      for (const [, , href] of text.matchAll(LINK)) {
        const target = linkTarget(p, href);
        if (target && has(all, target)) need(target);
      }
    }
    if (/\.m?js$/.test(p)) {
      for (const m of text.matchAll(/^\s*(?:import|export)\b[^;"]*?from "(\.[^"]+)"|\bimport\("(\.[^"]+)"\)|new URL\("(\.\.?\/[^"]*)", import\.meta\.url\)/gm)) {
        const target = posix.join(posix.dirname(p), m[1] ?? m[2] ?? m[3]).replace(/\/$/, "");
        if (target !== ".") need(target);
      }
    }
  }
  return [...new Set(out)].sort();
}

/** Everything wrong with a build; an empty list is a build that may be written. */
export function problems(files, root = REPO_ROOT) {
  const out = brokenReferences(files, root).map((b) => `${b}, which is not in the build`);
  if (files.size >= MAX_FILES) out.push(`${files.size} files; the limit is under ${MAX_FILES}`);
  for (const [p, { body }] of files) if (body.length >= MAX_BYTES) out.push(`${p} is ${body.length} bytes; the limit is under ${MAX_BYTES}`);
  return out;
}

const USAGE = "usage: node tools/cortex-plugin-build.mjs --out <dir> | --check | --list";

function main(argv) {
  const stop = (text, code) => {
    process.stderr.write(`${text}\n`);
    process.exit(code);
  };
  let mode = null;
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") return void console.log(USAGE);
    if (mode || !["--out", "--check", "--list"].includes(a)) stop(`unexpected argument: ${a}\n${USAGE}`, 2);
    mode = a;
    if (a === "--out") {
      out = argv[++i];
      if (!out || out.startsWith("--")) stop(`--out needs a directory\n${USAGE}`, 2);
    }
  }
  if (!mode) stop(USAGE, 2);

  let dest = null;
  if (out) {
    dest = resolve(out);
    const rel = relative(resolve(REPO_ROOT), dest);
    if (rel === "" || (!/^\.\.(?:[\\/]|$)/.test(rel) && !isAbsolute(rel))) stop(`${dest} is inside this repository; build outside it`, 1);
    if (existsSync(dest) && (!lstatSync(dest).isDirectory() || readdirSync(dest).length)) stop(`${dest} already holds something; give a new or empty directory`, 1);
  }

  let files;
  try {
    files = collect();
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    stop(`${e.message}\nNothing was written.`, 1);
  }
  const dirty = edited(REPO_ROOT);
  if (dirty) process.stderr.write(`Warning: ${dirty} tracked file${dirty === 1 ? " has" : "s have"} uncommitted changes, so this is not the build of any commit.\n`);
  if (mode === "--list") return void console.log([...files.keys()].join("\n"));
  const wrong = problems(files);
  if (wrong.length) stop(`The build is not usable, so nothing was written:\n  ${wrong.join("\n  ")}`, 1);

  const bytes = [...files.values()].reduce((n, f) => n + f.body.length, 0);
  const size = `${files.size} files, ${Math.round(bytes / 1024)} KiB; every path it names is in it`;
  if (mode === "--check") return void console.log(`ok — ${size}.`);
  for (const [p, f] of files) {
    const abs = join(dest, ...p.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.body);
    chmodSync(abs, f.exec ? 0o755 : 0o644);
  }
  console.log(`Wrote the plugin to ${dest} — ${size}.\nTry it for one session, installing nothing: claude --plugin-dir "${dest}"`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
