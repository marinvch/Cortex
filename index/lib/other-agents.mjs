// other-agents.mjs — which other coding agents a repo shows, and whether each one's committed config
// already starts Cortex (#708). Reads files and nothing else; the one writer is
// `tools/cortex-setup.mjs`, over `tools/_setup-agents.mjs`.
//
// index/ does not import tools/: this module loads inside a stamped CI run, whose content digest
// covers core/ and index/ only (ADR 0028). So the keep-or-refuse rule of `mergeJsonServer` has a
// second reader here, and `test/other-agents.test.mjs` holds the two to the same answer.
//
// **A file Cortex wrote is no evidence.** A `GEMINI.md` or `copilot-instructions.md` that only
// points at the root brief is what setup itself stamps; counting it would offer the row to every
// repo Cortex has ever served. Text of the team's own counts.
//
// The readers never throw: `next.mjs` swallows a plan that does, and the row would vanish unsaid.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { POINTER_BYTES, pointsAtRootBrief } from "./context-docs.mjs";
import { parseJson, readTextFile } from "../../core/read-text.js";

// The agents with a project config the repo can answer for. Codex is written at user scope and
// nothing is written for Cursor, so neither has one.
const PROJECT_CONFIGS = {
  copilot: { config: ".vscode/mcp.json", key: "servers", shim: ".github/copilot-instructions.md" },
  gemini: { config: ".gemini/settings.json", key: "mcpServers", shim: "GEMINI.md" },
};

// The two inbox lines `setupPaths` looks for, word for word as the writer has them (the same test
// compares them): a brief that holds either gets no second one.
export const INBOX_LINE = "On a team, call the Cortex `inbox` tool at the start of a task.";
export const OLD_INBOX_LINE = "On a team, call the Cortex `inbox` tool (or run `ai-os inbox`) at the start of a task.";

const stat = (abs) => {
  try {
    return statSync(abs);
  } catch {
    return null;
  }
};
const isDir = (root, rel) => Boolean(stat(join(root, rel))?.isDirectory());
const isFile = (root, rel) => Boolean(stat(join(root, rel))?.isFile());

/** A file that says something of its own: not empty, and not only a pointer at the root brief. */
function ownText(root, rel) {
  const abs = join(root, rel);
  const st = stat(abs);
  if (!st?.isFile()) return false;
  if (st.size > POINTER_BYTES) return true;
  try {
    const text = readTextFile(abs);
    return text.trim() !== "" && !pointsAtRootBrief(text);
  } catch {
    return false;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** `{ served, problem }` for one JSON config, by the writer's rule. */
function readConfig(root, label, key) {
  const refused = (problem) => ({ served: false, problem });
  const abs = join(root, label);
  const st = stat(abs);
  if (!st) return { served: false, problem: null };
  if (!st.isFile()) return refused(`${label} is not a file, so Cortex will not write into it`);
  let text;
  try {
    text = readFileSync(abs, "utf8"); // not decoded: the writer reads it this way, and refuses UTF-16
  } catch (e) {
    return refused(`${label} could not be read (${e.code ?? e.message}), so Cortex will not write into it — make it readable and run again`);
  }
  let doc;
  try {
    doc = parseJson(text);
  } catch (e) {
    return refused(`${label} is not plain JSON (${e.message}; comments or trailing commas are not read here), so Cortex will not write into it — add the entry by hand, or remove them and run again`);
  }
  if (!isObject(doc)) return refused(`${label} is not a JSON object at the top, so Cortex will not write into it`);
  if (own(doc, key) && !isObject(doc[key])) return refused(`\`${key}\` is not an object in ${label}, so Cortex will not write into it`);
  return { served: own(doc, key) && own(doc[key], "cortex"), problem: null };
}

/** The files and folders that show each agent is in use here, in the order the agents are named. */
function evidence(root) {
  const found = (checks) => checks.filter(([, there]) => there).map(([name]) => name);
  return {
    copilot: found([
      [".github/copilot-instructions.md", ownText(root, ".github/copilot-instructions.md")],
      [".github/agents/", isDir(root, ".github/agents")],
      [".github/skills/", isDir(root, ".github/skills")],
      [".vscode/mcp.json", isFile(root, ".vscode/mcp.json")],
      [".vscode/", isDir(root, ".vscode")],
    ]),
    gemini: found([
      ["GEMINI.md", ownText(root, "GEMINI.md")],
      [".gemini/", isDir(root, ".gemini")],
    ]),
    codex: found([
      [".agents/skills/", isDir(root, ".agents/skills")],
      [".codex/", isDir(root, ".codex")],
    ]),
    cursor: found([[".cursor/", isDir(root, ".cursor")]]),
  };
}

function cortexHomeHere(env) {
  const value = env.CORTEX_HOME?.trim();
  if (!value) return { state: "unset", value: null };
  return { state: existsSync(join(value, "mcp", "server.js")) ? "ok" : "wrong", value };
}

/**
 * `{ detected, cortexHome, skillsMirror }`. `detected` holds only the agents the repo shows, each as
 * `{ agent, evidence, config, served, problem }`; `config` and `served` are null where the repo
 * cannot answer. `cortexHome` is this machine's, and no row's presence may hang on it.
 */
export function readOtherAgents(root, { cortexHome, env = process.env } = {}) {
  const detected = Object.entries(evidence(root))
    .filter(([, files]) => files.length)
    .map(([agent, files]) => {
      const project = PROJECT_CONFIGS[agent];
      return {
        agent,
        evidence: files,
        config: project?.config ?? null,
        ...(project ? readConfig(root, project.config, project.key) : { served: null, problem: null }),
      };
    });
  return { detected, cortexHome: cortexHome ?? cortexHomeHere(env), skillsMirror: isDir(root, ".agents/skills") };
}

/**
 * The files `cortex-setup` writes inside the repo for the agents detected, once a root `AGENTS.md`
 * is there. Without one it writes the configs alone; they are listed anyway, because in one
 * `/setup-repo` pass the brief row writes it first, and a playback must not name fewer files than
 * the pass writes.
 */
export function setupPaths(root, detected) {
  const out = [];
  for (const { agent, config } of detected) {
    if (!config) continue;
    out.push(config);
    const { shim } = PROJECT_CONFIGS[agent];
    if (!existsSync(join(root, shim))) out.push(shim);
  }
  // On a team's repo setup also puts the inbox line in the root brief.
  if (out.length && isFile(root, ".cortex/connector.json")) {
    let brief = "";
    try {
      brief = readTextFile(join(root, "AGENTS.md"));
    } catch {
      /* no brief yet: the brief row writes it first, and setup then adds the line */
    }
    if (!brief.includes(INBOX_LINE) && !brief.includes(OLD_INBOX_LINE)) out.push("AGENTS.md");
  }
  return out;
}
