#!/usr/bin/env node
// engine-files.mjs — which files of a repo the retired engine wrote, judged one file at a time.
//
//   node engine-files.mjs [repo]          # the report: delete, ask, keep
//   node engine-files.mjs [repo] --list   # the `delete` paths alone, one per line
//   node engine-files.mjs [repo] --json
//
// The engine wrote into folders that belong to other tools too: .github/agents/, .github/skills/ and
// .github/instructions/ are where GitHub Copilot keeps a team's own files. The migration ritual used
// to take the folder as the proof and delete it whole. The folder proves nothing; the file does:
//
//   delete   the file is byte for byte what the engine recorded writing at that path (line endings
//            aside), or it is one of the engine's own files inside its own two directories
//   ask      it names the engine, or the manifest lists it and does not prove the engine wrote what
//            is there now, or it sits in the engine's directories and is not a file the engine is
//            known to write. A person says.
//   keep     nothing ties it to the engine. It is the team's.
//
// It reads and prints. It deletes nothing, and a doubt is never `delete`.

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const MANIFEST = ".github/ai-os/manifest.json";

/** What the engine is known to have written in its own two directories. */
const OWN = [
  /^\.ai-os\/mcp-server\//,
  /^\.github\/ai-os\/(context|memory|metrics|mcp-server)\//,
  /^\.github\/ai-os\/(config|manifest|tools|context-snapshot)\.json$/,
  /^\.github\/ai-os\/recommendations\.md$/,
];

/** The places it shared with other tools: a directory, and which files in it are worth reading. */
const SHARED = [
  [".github/agents", /./],
  [".github/copilot", /./],
  [".github/instructions", /./],
  [".github/skills", /./],
  [".github/workflows", /^ai-os-[^/]*\.ya?ml$/],
  [".vscode", /^([^/]*\.chatprompt\.md|toolsets\.json)$/],
];

const MARKER = /\.ai-os[/\\]|\.github[/\\]ai-os|\bget_session_context\b|@ai-os\b|\bai-os\b|\bAI OS\b/;

/** Every file under `dir`, repo-relative with `/`. A symlink is listed and never followed. */
function walk(root, dir) {
  let entries;
  try {
    if (!lstatSync(join(root, dir)).isDirectory()) return [dir];
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => (e.isDirectory() ? walk(root, `${dir}/${e.name}`) : [`${dir}/${e.name}`]));
}

/**
 * What the engine's manifest says. A hash in it is not yet proof that the engine wrote the file. The
 * engine keyed what it wrote by absolute path. After each run it also scanned .github/ for every
 * *.agent.md, *.prompt.md and *.instructions.md, and added the ones it had not written, a team's own
 * included, to the same list and the same map under a repo-relative path. So only an absolute key
 * counts, and only for the file at that path: `wrote` is a list of [absolute path, sha256].
 */
function readManifest(root) {
  try {
    const m = JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
    return {
      files: new Set(Array.isArray(m.files) ? m.files : []),
      wrote: Object.entries(m.hashes ?? {})
        .map(([key, hash]) => [key.replaceAll("\\", "/"), hash])
        .filter(([key]) => /^([A-Za-z]:)?\//.test(key)),
    };
  } catch {
    return { files: new Set(), wrote: [] };
  }
}

const sha = (data) => createHash("sha256").update(data).digest("hex");

function judge(root, path, manifest) {
  // The list is one path per line. A name holding a line break would read as two paths.
  if (/[\0-\x1f]/.test(path)) return ["ask", "its name holds a control character; delete it by hand"];
  let bytes;
  try {
    if (!lstatSync(join(root, path)).isFile()) return ["ask", "not a regular file"];
    bytes = readFileSync(join(root, path));
  } catch {
    return ["ask", "could not be read"];
  }
  if (OWN.some((re) => re.test(path))) return ["delete", "the engine's own file"];
  // A Windows checkout can hold CRLF where the engine wrote LF. latin1 keeps every other byte.
  const lf = Buffer.from(bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
  const recorded = manifest.wrote.filter(([key]) => key.endsWith(`/${path}`)).map(([, hash]) => hash);
  if (recorded.includes(sha(bytes)) || recorded.includes(sha(lf))) return ["delete", "unchanged since the engine wrote it"];
  if (recorded.length) return ["ask", "the engine wrote it, and it has changed since"];
  if (manifest.files.has(path)) return ["ask", "the engine's manifest lists it, which it also did for files the team wrote"];
  if (/^\.(ai-os|github\/ai-os)\//.test(path)) return ["ask", "in the engine's directory, and not a file it is known to write"];
  if (MARKER.test(bytes.toString("utf8"))) return ["ask", "names the engine"];
  return ["keep", "nothing in it points at the engine"];
}

export function engineFiles(root) {
  const manifest = readManifest(root);
  const paths = [
    ...walk(root, ".ai-os"),
    ...walk(root, ".github/ai-os"),
    ...SHARED.flatMap(([dir, re]) => walk(root, dir).filter((p) => re.test(p.slice(dir.length + 1)))),
    ...walk(root, ".github").filter((p) => p === ".github/COPILOT_CONTEXT.md"),
  ].sort();
  const out = { delete: [], ask: [], keep: [] };
  for (const path of paths) {
    const [verdict, why] = judge(root, path, manifest);
    out[verdict].push({ path, why });
  }
  return out;
}

const args = process.argv.slice(2);
const unknown = args.find((a) => a.startsWith("--") && !["--list", "--json"].includes(a));
if (unknown) {
  console.error(`engine-files: unknown option ${unknown}`);
  process.exit(1);
}
const result = engineFiles(resolve(args.find((a) => !a.startsWith("--")) ?? "."));
if (args.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else if (args.includes("--list")) {
  process.stdout.write(result.delete.map((f) => `${f.path}\n`).join(""));
} else {
  const heads = { delete: "The engine's, safe to delete once harvested", ask: "Ask about each of these", keep: "The team's, kept" };
  for (const verdict of ["delete", "ask", "keep"]) {
    console.log(`${heads[verdict]} (${result[verdict].length})`);
    for (const f of result[verdict]) console.log(`  ${f.path.replace(/[\0-\x1f]/g, "?")}  — ${f.why}`);
  }
}
