// index/lib/claude-setup.mjs — does this repo's Claude setup follow Anthropic's own docs?
//
// Grades what a repo gives Claude Code — CLAUDE.md and what it imports, skills, subagents, hooks,
// and any direct Messages API calls — against the rules in core/claude-code.js, each of which
// carries the sentence on the official page that states it. Every finding names its rule id and
// source URL, so a reader can check the claim rather than trust it.
//
// These are FINDINGS, never failures (spec D3): a user's repo is theirs, and Cortex reports what
// the docs say and where the repo departs from it. Severity is `medium` for a breach of a stated
// rule and `low` for a Cortex heuristic (emphasis count, a small max_tokens, reasoning phrasing),
// and the detail says which it is. Nothing here writes anything.
//
// Table-driven on purpose: one CHECKS row per finding kind, so a new rule is a row, not a branch.
// Each row returns evidence lines; a row with none produces no finding, and one finding per kind
// lists every file it applies to — forty-four skills with the same unknown key are one fact.

import { existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, posix } from "node:path";
import { rule, limit, triggerPhrasing } from "../../core/claude-code.js";
import { parseJson } from "../../core/read-text.js";
import { textSource } from "./repo-text.mjs";
import { RULES_DIR, importsOf } from "./area-rules.mjs";
import { globMatcher } from "./risk-tiers.mjs";

const PREFIX = "claude-setup/";
const MAX_EVIDENCE = 25;

/** Cortex's own thresholds — judgement calls, not documented numbers, and every finding says so. */
export const EMPHASIS_LINES = 3;
export const MIN_MAX_TOKENS = 4096;

export const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
/** The first word of a command only a Unix shell runs: `bash`, `sh`, a path to either, or a shell script itself. */
const RUNS_BASH = /(?:^|\/)(?:bash|sh|zsh)$|\.(?:sh|bash)$/;
const SCRIPT_EXT = /\.(?:sh|bash|mjs|cjs|js|ts|py|ps1|rb)$/;
/**
 * The events checked for a refusal written as `exit 1` (#731). A chosen subset — the ones where a
 * hook is most often a gate — not every event that can block (PermissionRequest, TeammateIdle and
 * others can too).
 */
const BLOCKING_EVENTS = ["PreToolUse", "Stop", "SubagentStop", "TaskCompleted", "UserPromptSubmit"];

/** Blank out quoted strings and a trailing comment, so only shell words are left to match. */
function shellCode(line) {
  return line
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/(^|\s)#.*$/, "$1");
}

/**
 * The 1-based line of a shell script's first `exit 1` that reads as a refusal, or null. Not a
 * refusal: a heredoc body, a quoted string or comment, a missing-dependency check
 * (`command -v jq || exit 1`), a usage() function — and any `exit 1` at all in a script that also
 * refuses with a real `exit 2`, whose author already knows which code blocks.
 */
function refusesWithExit1(body) {
  if (typeof body !== "string") return null;
  const code = [];
  let heredoc = null;
  let inUsage = false; // inside a usage() function body
  let opened = false; // its `{` has been seen
  let depth = 0;
  for (const raw of body.split(/\r?\n/)) {
    if (heredoc) {
      if (raw.replace(/^\t+/, "") === heredoc) heredoc = null;
      code.push("");
      continue;
    }
    const hd = raw.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (hd) heredoc = hd[2];
    let l = shellCode(raw);
    if (!inUsage && /^\s*(function\s+usage\b|usage\s*\(\s*\))/.test(l)) {
      inUsage = true;
      opened = false;
      depth = 0;
    }
    if (inUsage) {
      const opens = (l.match(/\{/g) ?? []).length;
      depth += opens - (l.match(/\}/g) ?? []).length;
      if (opens) opened = true;
      if (opened && depth <= 0) inUsage = false;
      l = "";
    }
    if (/\b(command\s+-v|which|hash|type)\s/.test(l)) l = "";
    code.push(l);
  }
  if (code.some((l) => /(^|[\s;&|{(])exit\s+2\b/.test(l))) return null;
  const at = code.findIndex((l) => /(^|[\s;&|{(])exit\s+1\b/.test(l));
  return at === -1 ? null : at + 1;
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

const unquote = (v) => {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
};

/**
 * A tolerant reader for the YAML frontmatter real repos write: top-level keys, one-line scalars,
 * block scalars (`|`, `>`), lists (`- x`) and nested maps. It reads what a check needs — the keys
 * present and the scalar/list values — and is not a YAML parser. A BOM and CRLF line endings are
 * normalised first, since both are ordinary in a repo edited on Windows.
 *
 * Returns { state: "none" } when the file opens without `---`, { state: "broken", reason } when it
 * opens one and never closes it or an unquoted colon breaks it, else
 * { state: "ok", keys, data, loose, fragile, body }. `fragile` is the reason a block that parses
 * with LF endings stops parsing with CRLF, or undefined.
 *
 * `loose` marks a block with an unindented line that is not a key, or a key given twice — prose
 * pasted into a description without indenting it, as some published plugins do. A strict YAML
 * parser rejects that; what Claude Code makes of it is not documented. So the key checks skip a
 * loose block rather than report its prose lines ("Context", "user") as unknown keys.
 */
export function readFrontmatter(src) {
  const text = src.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  if (lines[0].trim() !== "---") return { state: "none", keys: [], data: {}, body: text };
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  if (end < 0) return { state: "broken", reason: "opens with --- and never closes it" };

  const keys = [];
  const data = {};
  let loose = false;
  let fragile;
  for (let i = 1; i < end; i++) {
    const m = lines[i].match(/^([A-Za-z_][\w-]*)\s*:(.*)$/);
    if (!m) {
      if (!lines[i].trim() || /^\s*#/.test(lines[i])) continue;
      // An unindented line that is neither a key nor a list item is prose pasted under a
      // description. The validator rejects it. A line that could be a key the pattern above does
      // not cover, a quoted one say, stays loose because nothing was learned about it.
      if (/^[^\s\-\]}"']/.test(lines[i]) && !/:(\s|$)/.test(lines[i])) {
        return { state: "broken", reason: `line ${i + 1} is neither a key nor indented under one` };
      }
      loose = true;
      continue;
    }
    const key = m[1];
    if (keys.includes(key)) loose = true;
    const raw = m[2].trim();
    keys.push(key);
    // Collect the indented continuation, whatever it is.
    const cont = [];
    while (i + 1 < end && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) cont.push(lines[++i]);
    const block = cont.map((l) => l.trim()).filter(Boolean);
    if (/^[|>][+-]?\d*$/.test(raw)) {
      data[key] = block.join(raw.startsWith(">") ? " " : "\n");
    } else if (raw === "" && block.length && block.every((l) => l.startsWith("- "))) {
      data[key] = block.map((l) => unquote(l.slice(2)));
    } else if (block.length && !raw.endsWith("]") && /^\[[\s\S]*\]$/.test([raw, ...block].join(" ").trim())) {
      // A flow list broken over lines, the way a formatter writes a long `tools: [...]`. One real
      // repo's `tools:` read as a nested map, so its agent looked as if it granted no tool at all.
      data[key] = [raw, ...block].join(" ").trim().slice(1, -1).split(",").map(unquote).filter(Boolean);
    } else if (raw === "") {
      data[key] = block.length ? { nested: true } : "";
    } else if (raw.startsWith("[") && raw.endsWith("]")) {
      data[key] = raw.slice(1, -1).split(",").map(unquote).filter(Boolean);
    } else {
      // An unquoted value holding a colon reads as a second mapping. `claude plugin validate`
      // (2.1.296) was asked about each shape: a value that ends in ":" and a continuation line
      // holding ": " are rejected everywhere, and the whole block is lost, not the one field. A
      // one-line value holding ": " is repaired when the file has LF endings and rejected when it
      // has CRLF. Cortex shipped an agent like that: on a Windows checkout it loaded with no
      // description and every tool. That shape is reported and the block is still read, because
      // on LF it parses and the other checks apply.
      if (!/^["'{[]/.test(raw)) {
        const bare = (l) => l.replace(/\s#.*$/, "");
        if (/:$/.test(bare(raw)) || block.some((l) => /:(\s|$)/.test(bare(l)))) {
          return { state: "broken", reason: `${key} holds an unquoted colon at a line end or on a continuation line, which YAML reads as a second key` };
        }
        if (/:\s/.test(bare(raw))) fragile ??= `${key} holds an unquoted ": ", which stops the block parsing on a checkout with CRLF line endings, the Windows default`;
      }
      data[key] = unquote([raw, ...block].join(" "));
    }
  }
  return { state: "ok", keys, data, loose, fragile, body: lines.slice(end + 1).join("\n") };
}

/** A tools field — "Read, Grep", a YAML list, or absent — as a list of tool names. */
export function toolList(v) {
  if (v === undefined) return null;
  const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\s]+/) : [];
  return items.map((t) => t.replace(/\(.*$/, "").trim()).filter(Boolean);
}

/** Markdown with fenced blocks and inline code removed, line count preserved. */
function prose(md) {
  let fenced = false;
  return md
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => {
      if (/^\s*(```|~~~)/.test(l)) {
        fenced = !fenced;
        return "";
      }
      return fenced ? "" : l.replace(/`[^`]*`/g, "");
    });
}

const lineCount = (s) => {
  const t = s.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return t === "" ? 0 : t.split("\n").length;
};

/** Split a hook command into shell words: quotes removed, `"$X"/rest` kept as one word. */
function shellWords(cmd) {
  const out = [];
  const re = /\s*((?:"[^"]*"|'[^']*'|[^\s"']+)+)/g;
  let m;
  while ((m = re.exec(cmd))) out.push(m[1].replace(/"([^"]*)"|'([^']*)'/g, "$1$2"));
  return out;
}

// ---------------------------------------------------------------------------------------------
// What the repo has
// ---------------------------------------------------------------------------------------------

function defaultModeOf(root) {
  return (rel) => {
    try {
      const out = execFileSync("git", ["ls-files", "-s", "-z", "--", rel], {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).split("\0")[0];
      if (out) return out.split(/\s+/)[0];
    } catch { /* not a git repo — fall through */ }
    // Untracked: the filesystem only knows the bit on a system that has one.
    if (process.platform === "win32") return null;
    try {
      return statSync(join(root, rel)).mode & 0o111 ? "100755" : "100644";
    } catch {
      return null;
    }
  };
}

function gather(index, root, opts) {
  const paths = (index?.files ?? []).map((f) => f.path).sort();
  const known = new Set(paths);
  const text = opts.read ? null : textSource(root, { index });
  const read = opts.read ?? ((p) => text.read(p));
  const exists = opts.exists ?? ((p) => known.has(p) || (root ? existsSync(join(root, p)) : false));
  const modeOf = opts.modeOf ?? (root ? defaultModeOf(root) : () => null);
  const byPath = new Map((index?.files ?? []).map((f) => [f.path, f]));

  // Plugin roots: every directory holding a `.claude-plugin/` manifest — the repo root for a single
  // plugin, `plugins/<name>/` in a marketplace repo, which is where most public plugins live.
  // A plugin a marketplace lists by relative path is one too, with or without a manifest of its
  // own (`plugin.manifest.optional`); the path starts at the directory holding `.claude-plugin/`
  // (`marketplace.source.relative-root`). Any other source is a plugin that lives somewhere else.
  const listed = [];
  for (const p of paths.filter((p) => /(^|\/)\.claude-plugin\/marketplace\.json$/.test(p))) {
    const marketRoot = posix.dirname(posix.dirname(p));
    let entries;
    try {
      entries = JSON.parse((read(p) ?? "").replace(/^\uFEFF/, ""))?.plugins;
    } catch {
      continue; // not JSON: `claude plugin validate` is what reports that
    }
    for (const entry of Array.isArray(entries) ? entries : []) {
      const source = entry?.source;
      if (typeof source !== "string" || !source.startsWith("./") || source.split("/").includes("..")) continue;
      listed.push(posix.normalize(posix.join(marketRoot, source)).replace(/\/$/, ""));
    }
  }
  const pluginRoots = [
    ...new Set([
      ...paths
        .filter((p) => /(^|\/)\.claude-plugin\/(plugin|marketplace)\.json$/.test(p))
        .map((p) => posix.dirname(posix.dirname(p))),
      ...listed,
    ]),
  ];
  /** The plugin root a path ships in (`.` for the repo root), or null when it is not plugin content. */
  const pluginRootOf = (p, shape) => {
    for (const pr of pluginRoots) {
      const rel = pr === "." ? p : p.startsWith(`${pr}/`) ? p.slice(pr.length + 1) : null;
      if (rel !== null && shape.test(rel)) return pr;
    }
    return null;
  };
  const PLUGIN_SKILL = /^skills\/[^/]+\/SKILL\.md$/;
  // Agent directories are scanned recursively, a plugin's included: "Claude Code scans
  // `.claude/agents/` and `~/.claude/agents/` recursively" and "Plugin `agents/` directories are also
  // scanned recursively" (code.claude.com/docs/en/sub-agents). A subfolder only organises them.
  const PLUGIN_AGENT = /^agents\/.+\.md$/;
  const PLUGIN_HOOKS = /^hooks\/hooks\.json$/;

  const claudeMd = paths.filter((p) => /(^|\/)CLAUDE(\.local)?\.md$/.test(p));
  const skills = paths.filter(
    (p) => /(^|\/)\.claude\/skills\/[^/]+\/SKILL\.md$/.test(p) || pluginRootOf(p, PLUGIN_SKILL) !== null,
  );
  const agents = paths.filter((p) => /(^|\/)\.claude\/agents\/.+\.md$/.test(p) || pluginRootOf(p, PLUGIN_AGENT) !== null);
  const settings = paths.filter(
    (p) => /(^|\/)\.claude\/settings(\.local)?\.json$/.test(p) || pluginRootOf(p, PLUGIN_HOOKS) !== null,
  );
  const code = paths.filter((p) => {
    const f = byPath.get(p);
    return f && (f.category === "code" || f.category === "script") && !f.isTest;
  });
  const plugin = {
    skill: (p) => pluginRootOf(p, PLUGIN_SKILL),
    agent: (p) => pluginRootOf(p, PLUGIN_AGENT),
    hooks: (p) => pluginRootOf(p, PLUGIN_HOOKS),
  };
  // `.env` files: from the index, and from the root directory on disk, because the walker asks git and
  // a gitignored `.env` — the normal case — never reaches the index. `opts.list` stands in for the
  // directory listing in a test.
  const listRoot = opts.list ?? (() => {
    if (!root) return [];
    try {
      return readdirSync(root);
    } catch {
      return [];
    }
  });
  const envFiles = [...new Set([...paths, ...listRoot()].filter((p) => ENV_FILE.test(p) && !ENV_EXAMPLE.test(p)))].sort();
  // The two settings files whose permissions apply to a session started at the root.
  const rootSettings = [".claude/settings.json", ".claude/settings.local.json"];
  const gemini = exists(".gemini/settings.json") ? ".gemini/settings.json" : null;
  return { paths, read, exists, modeOf, plugin, claudeMd, skills, agents, settings, code, envFiles, rootSettings, gemini };
}

// A dotenv file, and the committed templates of one that hold no secret.
const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
const ENV_EXAMPLE = /\.(example|sample|template|dist|defaults)$/i;

/** The `permissions.deny` entries of one settings text, or [] for a file that is absent or does not parse. */
function readDenyRules(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  try {
    const deny = JSON.parse(text.replace(/^﻿/, ""))?.permissions?.deny;
    return Array.isArray(deny) ? deny.filter((d) => typeof d === "string") : [];
  } catch {
    return [];
  }
}

/** A gitignore-style glob as a regex over a repo-relative path: `**` crosses directories, `*` and `?` do not. */
function globRegex(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/**
 * Whether the `Read` deny rules in `deny`, in order, cover repo path `rel` (permissions page, "Read and
 * Edit"): a bare `Read` denies every read; `./x`, `x/y` and a single leading `/` anchor at the root; a
 * name with no slash matches at any depth; `//**` anchors at the filesystem root and so reaches here;
 * a `!` rule carves out what the rules before it matched. `~/` and other absolute paths cannot be
 * placed in the repo and are not counted, so the answer errs toward "not covered".
 */
function readDenied(deny, rel) {
  let covered = false;
  for (const entry of deny) {
    if (entry === "Read") { covered = true; continue; }
    const m = /^Read\((.+)\)$/.exec(entry);
    if (!m) continue;
    let spec = m[1].trim();
    const negate = spec.startsWith("!");
    if (negate) spec = spec.slice(1);
    let re;
    if (spec.startsWith("//")) {
      const rest = spec.slice(2);
      if (!rest.startsWith("**/")) continue;
      re = globRegex(rest);
    } else if (spec.startsWith("~")) continue;
    else if (spec.startsWith("./")) re = globRegex(spec.slice(2));
    else if (spec.startsWith("/")) re = globRegex(spec.slice(1));
    else if (!spec.includes("/")) re = globRegex(`**/${spec}`);
    else re = globRegex(spec);
    if (re.test(rel)) covered = !negate;
  }
  return covered;
}

/** `${CLAUDE_PLUGIN_ROOT}/rest` inside plugin root `pr`, as a repo path. */
const inPlugin = (pr, rest) => posix.normalize(pr === "." ? rest : `${pr}/${rest}`);

/** Every file CLAUDE.md loads: each CLAUDE.md, and its @imports up to five hops, deduplicated. */
function loadedMemory(r) {
  const seen = new Map(); // path → { from }
  const missing = [];
  const visit = (p, depth, from) => {
    if (seen.has(p) || depth > 5) return;
    seen.set(p, { from });
    const src = r.read(p);
    if (typeof src !== "string") return;
    prose(src).forEach((line, i) => {
      for (const m of line.matchAll(/(?:^|\s)@([^\s)\]>,;]+)/g)) {
        const target = m[1].replace(/[.:]+$/, "");
        if (!/[/.]/.test(target) || /[{<*$]/.test(target) || target.startsWith("~") || target.startsWith("/")) continue;
        if (!/\.\w+$/.test(target) && !target.includes("/")) continue;
        const resolved = posix.normalize(posix.join(posix.dirname(p), target));
        if (resolved.startsWith("..")) continue; // outside the repo — Claude Code asks, we cannot see
        if (!r.exists(resolved)) missing.push({ at: `${p}:${i + 1}`, target });
        else visit(resolved, depth + 1, p);
      }
    });
  };
  for (const p of r.claudeMd) visit(p, 0, null);
  return { files: [...seen.keys()].sort(), missing };
}

/** Every file under the root's .claude/rules/, with its text. */
const ruleTexts = (r) => r.paths.filter((p) => p.startsWith(`${RULES_DIR}/`) && p.endsWith(".md")).map((p) => ({ p, src: r.read(p) })).filter((x) => typeof x.src === "string");

function frontmatterOf(r, p) {
  const src = r.read(p);
  if (typeof src !== "string") return null;
  return readFrontmatter(src);
}

// ---------------------------------------------------------------------------------------------
// The checks — one row per finding kind
// ---------------------------------------------------------------------------------------------

// What the agent does: these can only describe the agent, wherever they stand.
const READ_ONLY_ACT =
  /\bchanges? nothing\b|\bmakes? no changes\b|\bdiagnoses only\b|\bnever (?:edits?|modif(?:y|ies)) anything\b|\bdoes not (?:edit|modify) (?:any|the code)/gi;
// An adjective, which can describe anything — so it counts only where the agent is described.
const READ_ONLY_ADJ = /\bread[- ]only\b|\breport[- ]only\b/gi;

// A conditional opens the sentence or a clause before the match ("If the brief is wrong, change
// nothing"), or follows it ("change nothing until it is approved").
const CONDITION_BEFORE = /(?:^|[,;]\s*|\b(?:and|then)\s+)(?:if|when|whenever|unless|otherwise|in case)\b/i;
const CONDITION_AFTER = /^\s*,?\s*(?:if|when|whenever|unless|until|otherwise)\b/i;

/** The sentence `text` is in up to `at`: back to the last sentence end, blank line or list item. */
function sentenceTo(text, at) {
  let start = 0;
  for (const m of text.slice(0, at).matchAll(/[.!?:;](?=\s)|\n\s*\n|\n\s*(?:[-*+]|\d+\.)\s/g)) start = m.index + m[0].length;
  return text.slice(start, at).replace(/\s+/g, " ").replace(/^[\s*_>#-]+/, "");
}

/** The opening statement of an agent's role: the body's first paragraph, headings skipped. */
function openingOf(body) {
  const lines = prose(body);
  const prose_ = (l) => !/^\s*$/.test(l) && !/^\s*#/.test(l);
  const from = lines.findIndex(prose_);
  if (from === -1) return "";
  const to = lines.findIndex((l, i) => i > from && !prose_(l));
  return lines.slice(from, to === -1 ? undefined : to).join("\n");
}

/**
 * Does the agent claim to be read-only? "Change nothing" and its kin describe what the agent does,
 * so they count anywhere in the body. "Read-only" and "report-only" are adjectives, and below the
 * description and the opening statement of its role they describe something else: a CSP's
 * report-only mode, read-only workflow state, operations a policy should not gate. Reading them
 * from the whole body reported 8 agents in wshobson/agents, all 8 wrong (#523). Code is stripped,
 * and two mentions never count:
 * - a negated one — "marks destructive, not read-only" is an agent that edits saying so. Found on
 *   this repo's own docs-owner, which the first version of this check reported as read-only;
 * - a conditional one — "if the brief cannot be verified, change nothing" guards one failure in an
 *   agent built to edit. Found on four editing agents in one real repo, all four reported (#523).
 */
export function claimsReadOnly(description, body = "") {
  const claims = (text, re) => {
    const plain = prose(text).join("\n");
    return [...plain.matchAll(re)].some((m) => {
      if (/\b(?:not|no|never|isn't|aren't)\s+$/i.test(plain.slice(Math.max(0, m.index - 12), m.index))) return false;
      if (CONDITION_BEFORE.test(sentenceTo(plain, m.index))) return false;
      return !CONDITION_AFTER.test(plain.slice(m.index + m[0].length));
    });
  };
  const head = `${description ?? ""}\n\n`;
  return claims(head + openingOf(body), READ_ONLY_ADJ) || claims(head + body, READ_ONLY_ACT);
}
const REASONING =
  // "your" and not "the": "explain the reasoning so the model understands" is advice to a skill
  // author, found in a published skill-creator, and asks the model to reveal nothing.
  /\b(?:write out|show|explain|include|output|print)\s+your\s+(?:full\s+|entire\s+|step[- ]by[- ]step\s+)?(?:reasoning|chain[- ]of[- ]thought|thought process)\b|\b(?:reason|think) (?:out loud|aloud)\b|\bshow your work\b/i;
const ANTHROPIC = /anthropic|\/v1\/messages|messages\.create|\bclaude-(?:opus|sonnet|haiku|fable)/i;
const EMPHASIS = /\b(?:IMPORTANT|CRITICAL|MUST|NEVER|ALWAYS)\b/;

// "At the top" has to be a number to be checked. Forty lines is a title, an introduction and the
// list itself; the number is Cortex's, and the finding says so.
const CONTENTS_WITHIN = 40;

/** Does a reference file open with a table of contents: a "Contents" heading, or three in-page links? */
function hasContents(md) {
  const head = prose(md).slice(0, CONTENTS_WITHIN);
  if (head.some((l) => /^#{1,6}\s+(?:table of )?contents\s*$/i.test(l.trim()))) return true;
  return head.join("\n").match(/\]\(#[^)\s]+\)/g)?.length >= 3;
}

const CHECKS = [
  // --- CLAUDE.md and what it loads ------------------------------------------------------------
  {
    kind: "claude-md-too-long",
    rule: "claude-md.max-lines",
    severity: "medium",
    title: (n) => `${n} memory file${n === 1 ? "" : "s"} over ${limit("claude-md.max-lines")} lines`,
    what: "Every CLAUDE.md and every file it imports loads on every turn. Past this length adherence drops — move what only one area needs into a scoped file or a skill.",
    run: (r, mem) =>
      mem.files.flatMap((p) => {
        const src = r.read(p);
        const n = typeof src === "string" ? lineCount(src) : 0;
        return n > limit("claude-md.max-lines") ? [`${p} — ${n} lines`] : [];
      }),
  },
  {
    kind: "claude-md-emphasis",
    rule: "claude-md.emphasis-not-the-fix",
    severity: "low",
    title: (n) => `${n} memory file${n === 1 ? "" : "s"} shouting on many lines`,
    what: `Emphasis does not make a line stick. A rule that cannot bend belongs in a hook or a deny rule, and a line that keeps getting lost means the file is too long. Current models follow a plain line, and piled-on emphasis makes them over-apply it. Flagged above ${EMPHASIS_LINES} lines with an uppercase IMPORTANT / CRITICAL / MUST / NEVER / ALWAYS — Cortex's threshold, not a documented number.`,
    run: (r, mem) =>
      mem.files.flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string") return [];
        const n = prose(src).filter((l) => EMPHASIS.test(l)).length;
        return n > EMPHASIS_LINES ? [`${p} — ${n} emphasised lines`] : [];
      }),
  },
  {
    kind: "claude-md-import-missing",
    rule: "claude-md.imports",
    severity: "medium",
    title: (n) => `${n} @import${n === 1 ? "" : "s"} to a file that does not exist`,
    what: "An @path import loads the file at launch; one that names no file loads nothing and says nothing about it.",
    run: (r, mem) => mem.missing.map((m) => `${m.at} — @${m.target}`),
  },

  {
    kind: "rule-import-missing",
    rule: "claude-md.imports",
    severity: "medium",
    title: (n) => `${n} rule import${n === 1 ? "" : "s"} of a file that does not exist`,
    what: "A file in .claude/rules/ imports a file that is not in the repo, usually a brief that moved or was removed. The rule loads without it and nothing says so.",
    run: (r) => ruleTexts(r).flatMap(({ p, src }) => importsOf(src, p).filter((t) => !r.exists(t)).map((t) => `${p} — ${t}`)),
  },
  {
    kind: "rule-paths-match-nothing",
    rule: "rules.paths",
    severity: "medium",
    title: (n) => `${n} path-scoped rule${n === 1 ? "" : "s"} no file matches`,
    what: "Every pattern under paths: matches no file in the repo, so the rule never loads.",
    run: (r) => ruleTexts(r).flatMap(({ p, src }) => {
      const paths = readFrontmatter(src)?.data?.paths;
      const globs = (Array.isArray(paths) ? paths : typeof paths === "string" ? paths.split(",") : []).map((g) => String(g).trim()).filter(Boolean);
      const seen = globs.map((g) => globMatcher(g));
      if (!globs.length || seen.includes(null) || r.paths.some((f) => seen.some((m) => m(f)))) return [];
      return [`${p} — ${globs.join(", ")}`];
    }),
  },

  // --- skills ---------------------------------------------------------------------------------
  {
    kind: "skill-frontmatter-unreadable",
    rule: "skill.frontmatter.malformed",
    severity: "medium",
    title: (n) => `${n} skill${n === 1 ? "" : "s"} with frontmatter that cannot be read`,
    what: "A frontmatter block that never closes, or one an unquoted colon breaks, does not parse, so the skill keeps working by name while the router never sees its description.",
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        return fm?.state === "broken" ? [`${p} — ${fm.reason}`] : fm?.fragile ? [`${p} — ${fm.fragile}`] : [];
      }),
  },
  {
    kind: "skill-description-too-long",
    rule: "skill.description.max-chars",
    severity: "medium",
    title: (n) => `${n} skill description${n === 1 ? "" : "s"} over ${limit("skill.description.max-chars").toLocaleString("en-US")} characters`,
    what: "The skill listing truncates description + when_to_use at this length, so whatever sits past it never reaches the router. Counted in characters, not bytes.",
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (fm?.state !== "ok") return [];
        const text = [fm.data.description, fm.data.when_to_use].filter((v) => typeof v === "string").join("");
        const n = [...text].length;
        return n > limit("skill.description.max-chars") ? [`${p} — ${n} characters`] : [];
      }),
  },
  {
    kind: "skill-body-too-long",
    rule: "skill.body.max-lines",
    severity: "medium",
    title: (n) => `${n} SKILL.md bod${n === 1 ? "y" : "ies"} over ${limit("skill.body.max-lines")} lines`,
    what: "Move detailed reference material into supporting files the skill points at.",
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (!fm || fm.state === "broken") return [];
        const n = lineCount(fm.body);
        return n > limit("skill.body.max-lines") ? [`${p} — ${n} lines`] : [];
      }),
  },
  {
    kind: "skill-unknown-key",
    rule: "skill.frontmatter.keys",
    severity: "medium",
    title: (n) => `${n} skill${n === 1 ? "" : "s"} with frontmatter keys Claude Code does not recognise`,
    what: "An unrecognised key is ignored without an error. Custom data belongs under `metadata:`.",
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (fm?.state !== "ok" || fm.loose) return [];
        const unknown = fm.keys.filter((k) => !limit("skill.frontmatter.keys").includes(k));
        return unknown.length ? [`${p} — ${unknown.join(", ")}`] : [];
      }),
  },
  {
    kind: "skill-user-invoked-with-triggers",
    rule: "skill.disable-model-invocation",
    severity: "medium",
    title: (n) => `${n} user-invoked skill${n === 1 ? "" : "s"} still carrying trigger phrases`,
    what: "With disable-model-invocation: true, Claude never loads the skill on its own, so trigger phrasing in its description only costs listing space.",
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (fm?.state !== "ok" || String(fm.data["disable-model-invocation"]).trim() !== "true") return [];
        const hit = triggerPhrasing(String(fm.data.description ?? ""));
        return hit ? [`${p} — "${hit}"`] : [];
      }),
  },
  {
    kind: "skill-name-not-portable",
    rule: "skill.name.charset",
    severity: "low",
    title: (n) => `${n} skill name${n === 1 ? "" : "s"} the Agent Skills format refuses`,
    what: `Claude Code still loads these. The Agent Skills format, which the API and a claude.ai upload read, takes a name of at most ${limit("skill.name.max-chars")} characters, in ${limit("skill.name.charset")}, holding neither of ${limit("skill.name.reserved-words").map((w) => `"${w}"`).join(" and ")} (\`skill.name.max-chars\`, \`skill.name.reserved-words\`). It matters only for a skill that is meant to move there.`,
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (!fm || fm.state === "broken") return [];
        // With no `name`, Claude Code names the skill after its directory.
        const name = typeof fm.data?.name === "string" && fm.data.name.trim() ? fm.data.name.trim() : posix.basename(posix.dirname(p));
        const why = [];
        if (!/^[a-z0-9-]+$/.test(name)) why.push("characters other than lowercase letters, numbers and hyphens");
        if ([...name].length > limit("skill.name.max-chars")) why.push(`${[...name].length} characters`);
        for (const w of limit("skill.name.reserved-words")) if (name.toLowerCase().includes(w)) why.push(`contains the reserved word "${w}"`);
        return why.length ? [`${p} — "${name}": ${why.join("; ")}`] : [];
      }),
  },
  {
    kind: "skill-description-not-portable",
    rule: "skill.description.portable-max-chars",
    severity: "low",
    title: (n) => `${n} skill description${n === 1 ? "" : "s"} over the Agent Skills format's ${limit("skill.description.portable-max-chars").toLocaleString("en-US")} characters`,
    what: `Claude Code still loads these and truncates later, at ${limit("skill.description.max-chars").toLocaleString("en-US")}. The Agent Skills format, which the API and a claude.ai upload read, stops at this length. It matters only for a skill that is meant to move there.`,
    run: (r) =>
      r.skills.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (fm?.state !== "ok" || typeof fm.data.description !== "string") return [];
        const n = [...fm.data.description].length;
        return n > limit("skill.description.portable-max-chars") ? [`${p} — ${n} characters`] : [];
      }),
  },
  {
    kind: "skill-reference-no-contents",
    rule: "skill.reference.contents-over-lines",
    severity: "low",
    title: (n) => `${n} long reference file${n === 1 ? "" : "s"} with no table of contents`,
    what: `A skill's reference file can be previewed with a partial read. Over ${limit("skill.reference.contents-over-lines")} lines, a contents list at the top is what lets Claude see everything the file holds before deciding to read on. Looked for in the first ${CONTENTS_WITHIN} lines: a "Contents" heading, or three links to headings in the file.`,
    run: (r) =>
      r.skills.flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string") return [];
        const dir = posix.dirname(p);
        const out = [];
        for (const line of prose(src)) {
          for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
            const target = m[1].split("#")[0];
            if (!/\.md$/i.test(target) || /^[a-z]+:/i.test(target) || /[{<*$]/.test(target)) continue;
            let ref;
            try {
              ref = posix.normalize(posix.join(dir, decodeURI(target)));
            } catch {
              continue;
            }
            // A reference file is one the skill ships, so it is inside the skill's own directory. A
            // link out to the repo's docs is somebody else's file.
            if (!ref.startsWith(dir + "/")) continue;
            const body = r.read(ref);
            if (typeof body !== "string") continue;
            const n = lineCount(body);
            if (n > limit("skill.reference.contents-over-lines") && !hasContents(body)) out.push(`${ref} — ${n} lines`);
          }
        }
        return out;
      }),
  },
  {
    kind: "skill-reference-missing",
    rule: "skill.supporting-files.referenced",
    severity: "medium",
    title: (n) => `${n} skill reference${n === 1 ? "" : "s"} to a file that does not exist`,
    what: "A skill points Claude at supporting files by path; a path to nothing sends it looking for a file that is not there.",
    run: (r) =>
      r.skills.flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string") return [];
        const dir = posix.dirname(p);
        const pr = r.plugin.skill(p);
        const out = [];
        prose(src).forEach((line, i) => {
          for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
            const target = m[1].split("#")[0];
            // A file reference has an extension or a directory; `[Title](URL)` in an example does not.
            if (!/[./]/.test(target) || /^[a-z]+:/i.test(target) || target.startsWith("/") || /[{<*$]/.test(target)) continue;
            let resolved, fromRoot;
            try {
              resolved = posix.normalize(posix.join(dir, decodeURI(target)));
              fromRoot = posix.normalize(decodeURI(target));
            } catch {
              continue;
            }
            if (resolved.startsWith("..") || r.exists(resolved)) continue;
            // A project skill runs with the repo root as Claude's working directory, so a link written
            // from the root is followed too (#522). A plugin skill's working directory is the user's
            // project, never the plugin, so a link only the plugin's root can resolve stays reported.
            if (pr === null && !fromRoot.startsWith("..") && r.exists(fromRoot)) continue;
            out.push(`${p}:${i + 1} — ${target}`);
          }
        });
        if (pr !== null) {
          src.replace(/\r\n?/g, "\n").split("\n").forEach((line, i) => {
            for (const m of line.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s`"'),\]]+)/g)) {
              const target = m[1].replace(/[.:;]+$/, "");
              if (/[{<*$]/.test(target)) continue;
              if (!r.exists(inPlugin(pr, target))) out.push(`${p}:${i + 1} — \${CLAUDE_PLUGIN_ROOT}/${target}`);
            }
          });
        }
        return out;
      }),
  },

  // --- subagents ------------------------------------------------------------------------------
  {
    kind: "subagent-frontmatter-unreadable",
    rule: "subagent.frontmatter.malformed",
    severity: "medium",
    title: (n) => `${n} subagent${n === 1 ? "" : "s"} with frontmatter that cannot be read`,
    what: "A frontmatter block that never closes, or one an unquoted colon breaks, does not parse, and a subagent whose frontmatter does not parse is not loaded at all.",
    run: (r) =>
      r.agents.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        return fm?.state === "broken" ? [`${p} — ${fm.reason}`] : fm?.fragile ? [`${p} — ${fm.fragile}`] : [];
      }),
  },
  {
    kind: "subagent-missing-required",
    rule: "subagent.frontmatter.required",
    severity: "medium",
    title: (n) => `${n} subagent${n === 1 ? "" : "s"} missing name or description`,
    what: "Claude Code needs both to load a subagent and decide when to delegate to it.",
    run: (r) =>
      r.agents.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (!fm || fm.state === "broken") return [];
        const missing = limit("subagent.frontmatter.required").filter((k) => !String(fm.data[k] ?? "").trim());
        return missing.length ? [`${p} — no ${missing.join(", no ")}`] : [];
      }),
  },
  {
    kind: "subagent-unknown-key",
    rule: "subagent.frontmatter.keys",
    severity: "medium",
    title: (n) => `${n} subagent${n === 1 ? "" : "s"} with frontmatter keys Claude Code does not recognise`,
    what: "Subagent keys are camelCase and must match the reference table exactly; anything else is ignored silently.",
    run: (r) =>
      r.agents.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (fm?.state !== "ok" || fm.loose) return [];
        const unknown = fm.keys.filter((k) => !limit("subagent.frontmatter.keys").includes(k));
        return unknown.length ? [`${p} — ${unknown.join(", ")}`] : [];
      }),
  },
  {
    kind: "subagent-name-colon",
    rule: "subagent.name.no-colon",
    severity: "medium",
    title: (n) => `${n} subagent name${n === 1 ? "" : "s"} containing ':'`,
    what: "':' is reserved for plugin-scoped names; a file whose name contains one is not loaded.",
    run: (r) =>
      r.agents.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        return fm?.state === "ok" && String(fm.data.name ?? "").includes(":") ? [`${p} — name: ${fm.data.name}`] : [];
      }),
  },
  {
    kind: "subagent-plugin-ignored-key",
    rule: "plugin.agent.ignored-keys",
    severity: "medium",
    title: (n) => `${n} plugin subagent${n === 1 ? "" : "s"} setting keys a plugin agent ignores`,
    what: "hooks, mcpServers, permissionMode and initialPrompt are ignored when the agent ships in a plugin — the protection they look like they give is not there.",
    run: (r) =>
      r.agents
        .filter((p) => r.plugin.agent(p) !== null)
        .flatMap((p) => {
          const fm = frontmatterOf(r, p);
          if (fm?.state !== "ok") return [];
          const hit = fm.keys.filter((k) => limit("plugin.agent.ignored-keys").includes(k));
          return hit.length ? [`${p} — ${hit.join(", ")}`] : [];
        }),
  },
  {
    kind: "subagent-read-only-can-edit",
    rule: "subagent.tools.inherit-when-omitted",
    severity: "medium",
    title: (n) => `${n} subagent${n === 1 ? "" : "s"} described as read-only that can still edit`,
    what: "The prose says it changes nothing, but its tool list — or no list at all, which inherits every tool — still grants Edit or Write. Add them to disallowedTools, or list only read tools.",
    run: (r) =>
      r.agents.flatMap((p) => {
        const fm = frontmatterOf(r, p);
        if (fm?.state !== "ok") return [];
        if (!claimsReadOnly(fm.data.description, fm.body)) return [];
        const tools = toolList(fm.data.tools);
        const denied = new Set(toolList(fm.data.disallowedTools) ?? []);
        const canEdit = (tools ?? EDIT_TOOLS).filter((t) => EDIT_TOOLS.includes(t) && !denied.has(t));
        if (!canEdit.length) return [];
        return [`${p} — ${tools ? `tools grant ${canEdit.join(", ")}` : `no tools: line, so it inherits ${canEdit.join(", ")}`}`];
      }),
  },

  // --- hooks ----------------------------------------------------------------------------------
  {
    kind: "settings-not-json",
    rule: "hook.settings.json",
    severity: "medium",
    title: (n) => `${n} settings file${n === 1 ? "" : "s"} that is not valid JSON`,
    what: "Nothing in a settings file that does not parse takes effect — no hook in it runs, and none of them reports that it did not.",
    run: (r, _m, hooks) => hooks.unreadable,
  },
  {
    kind: "hook-script-missing",
    rule: "hook.exit.other-codes-non-blocking",
    severity: "medium",
    title: (n) => `${n} hook command${n === 1 ? "" : "s"} naming a script that does not exist`,
    what: "The shell exits non-zero when the script is not there, and a non-zero exit other than 2 does not block — the hook fails on every event without stopping anything, so nothing surfaces it. A hook that sets `onFailure: \"block\"` blocks every matching action instead.",
    run: (r, _m, hooks) => hooks.missing,
  },
  {
    kind: "hook-script-not-executable",
    rule: "hook.script.executable",
    severity: "medium",
    title: (n) => `${n} hook script${n === 1 ? "" : "s"} run directly without its executable bit`,
    what: "Run as the command itself, a script without the bit fails with 'permission denied' — a non-blocking error, so the hook silently does nothing, or with `onFailure: \"block\"` blocks every matching action. Invoke it through its interpreter (`bash \"…\"`) or commit it as 100755.",
    run: (r, _m, hooks) => hooks.notExecutable,
  },
  {
    kind: "blocking-hook-exit-1",
    rule: "hook.exit.one-does-not-block",
    severity: "medium",
    title: (n) => `${n} hook${n === 1 ? "" : "s"} on a blocking event that refuse${n === 1 ? "s" : ""} with exit 1`,
    what: "On PreToolUse, Stop, SubagentStop, TaskCompleted and UserPromptSubmit, exit 1 is a non-blocking error: the action goes ahead and the refusal only shows as a hook-failed notice. To refuse, exit 2. On PreToolUse and UserPromptSubmit, `onFailure: \"block\"` also makes exit 1 block; on Stop, SubagentStop and TaskCompleted that field has no effect (`hook.on-failure.no-effect`), so exit 2 is the only fix. Each line below names the fix for its event.",
    run: (r, _m, hooks) => hooks.blockingExit1,
  },
  {
    kind: "bash-hook-no-git-bash",
    rule: "hook.windows.no-git-bash-can-block",
    severity: "low",
    title: (n) => `${n} Bash hook${n === 1 ? "" : "s"} that can block every matching call on Windows without Git Bash`,
    what: "Claude Code no longer needs Git for Windows to start, and without it runs a hook like this in PowerShell, where a Bash command fails. On these events that failure stops the call, so a teammate with such a machine cannot use the tool at all; everywhere else the same failure lets the call through. Say which you mean: `onFailure: \"block\"` for a guard, with Git for Windows named as a requirement in the README, or `onFailure: \"continue\"` for a hook that only advises. A hook that must run on both can be a Node script in exec form (`command`: `node`, the path in `args`), where every developer has Node.",
    run: (r, _m, hooks) => hooks.needsGitBash,
  },
  {
    kind: "post-tool-use-exit-2",
    rule: "hook.post-tool-use.cannot-block",
    severity: "medium",
    title: (n) => `${n} PostToolUse hook${n === 1 ? "" : "s"} that exit 2 expecting to block`,
    what: "PostToolUse runs after the tool already ran; exit 2 there only shows stderr to Claude. A guard that must stop an edit belongs in PreToolUse.",
    run: (r, _m, hooks) => hooks.postExit2,
  },

  // --- permission rules and settings a project file cannot set --------------------------------
  {
    kind: "permission-rule-never-matched",
    rule: "permission.file-rules.tools",
    severity: "medium",
    title: (n) => `${n} permission rule${n === 1 ? "" : "s"} with a path that Claude Code never consults`,
    what: "A path rule is matched for Edit and Read only. One written for Write, NotebookEdit, MultiEdit or Glob is accepted and then never checked, so a deny rule in that shape protects nothing. Write Edit(path) in place of the first three and Read(path) in place of Glob.",
    run: (r, _m, hooks) => hooks.neverMatched,
  },
  {
    kind: "default-mode-ignored-in-project",
    rule: "settings.default-mode.not-from-project",
    severity: "medium",
    title: (n) => `${n} project settings file${n === 1 ? "" : "s"} setting a default mode Claude Code ignores there`,
    what: "permissions.defaultMode takes auto or bypassPermissions from user or managed settings only. In a project or local file the value does nothing, so the team does not get the mode the file names.",
    run: (r, _m, hooks) => hooks.modeIgnored,
  },
  {
    kind: "claudeignore-no-effect",
    rule: "permission.claudeignore.no-effect",
    severity: "medium",
    title: (n) => `${n} .claudeignore file${n === 1 ? "" : "s"}, which Claude Code does not read`,
    what: "Nothing listed in it is kept from Claude. Move each entry into a Read deny rule under permissions.deny in .claude/settings.json.",
    run: (r) => r.paths.filter((p) => posix.basename(p) === limit("permission.claudeignore.no-effect")),
  },
  {
    kind: "env-file-readable",
    rule: "permission.read-deny.blocks-file",
    severity: "medium",
    title: (n) => `${n} .env file${n === 1 ? "" : "s"} that no Read deny rule covers`,
    what: "Claude's file tools can read it, and whatever it reads lands in the transcript. Add Read(./.env) and Read(./.env.*) to permissions.deny in .claude/settings.json for the root; they are anchored there, so a committed .env below the root needs a Read(./<its path>) rule of its own. The guards row of /setup-repo writes both, for the files the index lists. A gitignored .env below the root is not seen here. Example, sample and template files are not counted.",
    run: (r) => {
      const deny = r.rootSettings.flatMap((p) => readDenyRules(r.read(p)));
      return r.envFiles
        .filter((f) => !readDenied(deny, f))
        .map((f) =>
          f.includes("/")
            ? `${f} — no Read deny rule in .claude/settings.json covers it; Read(./.env) is anchored at the root, so it needs Read(./${f})`
            : `${f} — no Read deny rule in .claude/settings.json covers it`,
        );
    },
  },

  // --- the same instructions, loaded through two paths (#716) ---------------------------------
  {
    kind: "instructions-loaded-twice",
    rule: "agents-md.session-start-hook.second-copy",
    severity: "medium",
    title: (n) => `${n} SessionStart hook${n === 1 ? "" : "s"} printing instructions Claude Code already loads`,
    what: "What a SessionStart hook prints goes into the context, and Claude Code loads this file at the start of the session too, so every session pays for it twice. Remove the hook.",
    run: (r) => twiceInClaude(r),
  },
  {
    kind: "gemini-instructions-loaded-twice",
    // Not an Anthropic rule, so it carries its own citation instead of an id in core/claude-code.js.
    cite: {
      name: "Gemini CLI's GEMINI.md page",
      source: "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md",
      evidence: "It loads various context files from several locations, concatenates the contents of all found files, and sends them to the model with every prompt.",
    },
    severity: "low",
    title: () => "Gemini CLI loads the same instructions twice",
    what: "context.fileName in .gemini/settings.json lists two files and one imports the other, so the imported text arrives inside the first and again on its own. Leave the file that holds the text in the list and take the one that imports it out. The page does not say a repeated file is dropped, and Gemini CLI's loader (packages/core/src/utils/memoryDiscovery.ts, read 2026-12-26) drops only a path found twice.",
    run: (r) => twiceInGemini(r),
  },

  // --- mods -----------------------------------------------------------------------------------
  {
    kind: "mod-modules-not-one",
    rule: "mod.hooks-json.modules",
    severity: "medium",
    title: (n) => `${n} mod${n === 1 ? "" : "s"} whose modules key is not one path`,
    what: "A mod's hooks.json names its hooks module as an array holding one path. Anything else is not the shape the reference describes.",
    run: (r, _m, hooks) => hooks.modNotOne,
  },
  {
    kind: "mod-module-missing",
    rule: "mod.hooks-json.modules",
    severity: "medium",
    title: (n) => `${n} mod${n === 1 ? "" : "s"} naming a hooks module that does not exist`,
    what: "The path is relative to hooks.json. A mod whose module is not there has no entry point, so none of its hooks is registered.",
    run: (r, _m, hooks) => hooks.modMissing,
  },
  {
    kind: "mod-module-extension",
    rule: "mod.module.extensions",
    severity: "medium",
    title: (n) => `${n} hooks module${n === 1 ? "" : "s"} with an extension a mod cannot use`,
    what: "A hooks module is an ES module with one of the listed JavaScript or TypeScript extensions.",
    run: (r, _m, hooks) => hooks.modExtension,
  },
  {
    kind: "mod-present",
    rule: "mod.not-sandboxed",
    severity: "low",
    title: (n) => `${n} mod${n === 1 ? "" : "s"} shipped from this repo`,
    what: `Not a defect: a statement of what installing this plugin grants. A mod's handlers run inside Claude Code with the user's permissions, on Claude Code v${limit("mod.min-version")} or later. Run "claude plugin validate <plugin dir>" to list the events it handles and the calls it makes; Cortex does not read the module's code.`,
    run: (r, _m, hooks) => hooks.modPresent,
  },

  // --- direct Messages API use ----------------------------------------------------------------
  {
    kind: "api-first-block-as-text",
    rule: "model.response.read-by-block-type",
    severity: "medium",
    title: (n) => `${n} Messages API call${n === 1 ? "" : "s"} reading content[0] as the text`,
    what: "A model that thinks can open its response with a thinking block, so the first block is not the text. Select the block whose type is text.",
    run: (r) =>
      r.code.flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string" || !ANTHROPIC.test(src)) return [];
        return linesMatching(src, /\bcontent\s*\[\s*0\s*\]\s*(?:\??\.\s*text\b|\[\s*["']text["']\s*\])/).map((n) => `${p}:${n}`);
      }),
  },
  {
    kind: "api-max-tokens-small",
    rule: "model.thinking.counts-toward-max-tokens",
    severity: "low",
    title: (n) => `${n} Messages API request${n === 1 ? "" : "s"} with a small max_tokens`,
    what: `Thinking counts toward max_tokens, so a limit sized for the reply alone can end the turn before any text is written. Flagged under ${MIN_MAX_TOKENS.toLocaleString("en-US")} — Cortex's threshold, not a documented number.`,
    run: (r) =>
      r.code.flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string" || !ANTHROPIC.test(src)) return [];
        const out = [];
        src.replace(/\r\n?/g, "\n").split("\n").forEach((line, i) => {
          for (const m of line.matchAll(/\bmax_tokens["']?\s*[:=]\s*(\d[\d_]*)/g)) {
            const v = Number(m[1].replace(/_/g, ""));
            if (v < MIN_MAX_TOKENS) out.push(`${p}:${i + 1} — max_tokens ${v}`);
          }
        });
        return out;
      }),
  },
  {
    kind: "api-thinking-disabled",
    rule: "model.thinking.cannot-disable",
    severity: "medium",
    title: (n) => `${n} request${n === 1 ? "" : "s"} disabling thinking`,
    what: "Opus 5.5 and later do not accept thinking disabled; lower the effort level instead.",
    run: (r) =>
      r.code.flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string" || !ANTHROPIC.test(src)) return [];
        const lines = src.replace(/\r\n?/g, "\n").split("\n");
        const out = [];
        lines.forEach((line, i) => {
          if (!/["']?type["']?\s*:\s*["']disabled["']/.test(line)) return;
          const near = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
          if (/thinking/.test(near)) out.push(`${p}:${i + 1}`);
        });
        return out;
      }),
  },
  {
    kind: "prompt-asks-for-reasoning",
    rule: "model.prompt.no-reasoning-in-response",
    severity: "low",
    title: (n) => `${n} prompt${n === 1 ? "" : "s"} asking the model to write out its reasoning`,
    what: "A prompt that pushes the model to reproduce its reasoning in the response can be declined. Read summarized thinking instead. A phrase match, so worth checking rather than certain.",
    run: (r, mem) => {
      const agentFacing = [...mem.files, ...r.skills, ...r.agents];
      const apiCode = r.code.filter((p) => {
        const src = r.read(p);
        return typeof src === "string" && ANTHROPIC.test(src);
      });
      return [...new Set([...agentFacing, ...apiCode])].sort().flatMap((p) => {
        const src = r.read(p);
        if (typeof src !== "string") return [];
        const body = p.endsWith(".md") ? prose(src).join("\n") : src;
        return linesMatching(body, REASONING).map((n) => `${p}:${n}`);
      });
    },
  },
];

// A command that prints whole files, its arguments, and what follows it: `cat a.md | jq …` still
// prints the text, `cat a.md | wc -l` and `cat a.md > b` do not.
const PRINTS = /(?:^|[\s;&|(])(?:cat|type|bat|gc|Get-Content)\s+([^|;&<>()\n]+)(\|\s*[\w.-]+|>)?/gi;

/** The root-relative files the shell text `src` prints whole. */
function printedFiles(src) {
  const out = [];
  for (const m of src.matchAll(PRINTS)) {
    if (m[2] && !/^\|\s*jq$/.test(m[2])) continue;
    for (const w of shellWords(m[1])) {
      out.push(posix.normalize(w.replace(/^(?:\$\{?CLAUDE_PROJECT_DIR\}?|\$env:CLAUDE_PROJECT_DIR)[\\/]/i, "").replace(/\\/g, "/")));
    }
  }
  return out;
}

/** The instruction files a Claude Code session at the root loads by itself, and through which file. */
function loadedAtRoot(r) {
  const counting = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"].filter((p) => r.exists(p));
  const via = new Map();
  if (!counting.length) {
    if (r.exists("AGENTS.md")) via.set("AGENTS.md", "Claude Code reads it on its own");
    return via;
  }
  for (const c of counting) {
    for (const p of loadedMemory({ ...r, claudeMd: [c] }).files) {
      if (!via.has(p)) via.set(p, p === c ? "Claude Code reads it on its own" : `${c} imports it`);
    }
  }
  return via;
}

/** SessionStart hooks that print a file the session loads anyway, inline or in a script of the repo. */
function twiceInClaude(r) {
  const out = [];
  let loaded = null;
  for (const p of r.rootSettings) {
    let groups;
    try {
      groups = parseJson(r.read(p) ?? "")?.hooks?.SessionStart;
    } catch {
      continue; // reported by settings-not-json
    }
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        if (h?.type !== "command" || typeof h.command !== "string") continue;
        const command = [h.command, ...(Array.isArray(h.args) ? h.args : [])].join(" ");
        const printed = printedFiles(command).map((f) => ({ f, at: command }));
        for (const w of shellWords(command)) {
          if (!SCRIPT_EXT.test(w)) continue;
          const rel = posix.normalize(w.replace(/^\$\{?CLAUDE_PROJECT_DIR\}?\//, ""));
          const body = /^(?:\.\.|[/~$]|[A-Za-z]:)/.test(rel) ? null : r.read(rel);
          if (typeof body !== "string") continue;
          const code = body.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
          printed.push(...printedFiles(code).map((f) => ({ f, at: `${command} (${rel})` })));
        }
        if (!printed.length) continue;
        loaded ??= loadedAtRoot(r);
        for (const { f, at } of printed) if (loaded.has(f)) out.push(`${p} → SessionStart: ${at} — prints ${f}, and ${loaded.get(f)}`);
      }
    }
  }
  return out;
}

/** Context files Gemini CLI is told to load where one's imports reach another. */
function twiceInGemini(r) {
  let names;
  try {
    names = parseJson(r.gemini === null ? "" : r.read(r.gemini) ?? "")?.context?.fileName;
  } catch {
    return []; // absent, or holding comments: nothing to say
  }
  const listed = [...new Set((Array.isArray(names) ? names : []).filter((n) => typeof n === "string" && r.exists(n)))];
  const out = [];
  for (const a of listed) {
    const reached = loadedMemory({ ...r, claudeMd: [a] }).files;
    for (const b of listed) if (a !== b && reached.includes(b)) out.push(`${r.gemini} — context.fileName lists ${a} and ${b}, and ${a} imports ${b}`);
  }
  return out;
}

function linesMatching(src, re) {
  const out = [];
  src.replace(/\r\n?/g, "\n").split("\n").forEach((line, i) => {
    if (re.test(line)) out.push(i + 1);
  });
  return out;
}

const noHooks = () => ({
  unreadable: [], missing: [], notExecutable: [], postExit2: [], blockingExit1: [], needsGitBash: [], neverMatched: [], modeIgnored: [],
  modNotOne: [], modMissing: [], modExtension: [], modPresent: [],
});

/**
 * A plugin's `hooks/hooks.json` that names a hooks module is a mod. Only what a file listing proves
 * is judged here — the shape of `modules`, that the path names a file, and its extension. What the
 * module's code handles and calls is `claude plugin validate`'s to say, and a regex copy of it
 * would disagree with the real one.
 */
function inspectMod(res, r, p, modules) {
  const one = Array.isArray(modules) && modules.length === 1 && typeof modules[0] === "string";
  if (!one) {
    const got = Array.isArray(modules) ? `${modules.length} entries` : `a ${modules === null ? "null" : typeof modules}`;
    res.modNotOne.push(`${p} — modules is ${got}`);
  }
  const named = (Array.isArray(modules) ? modules : []).filter((m) => typeof m === "string");
  let sound = one;
  for (const m of named) {
    const rel = posix.normalize(posix.join(posix.dirname(p), m));
    if (rel.startsWith("..")) continue; // outside the repo — cannot be seen from here
    if (!r.exists(rel)) {
      res.modMissing.push(`${p} → ${m} — ${rel} not found`);
      sound = false;
    } else if (!limit("mod.module.extensions").includes(posix.extname(rel))) {
      res.modExtension.push(`${p} → ${m} — ${posix.extname(rel) || "no extension"}`);
      sound = false;
    }
  }
  if (sound) res.modPresent.push(`${p} → ${modules[0]}`);
}

/**
 * The `permissions` block of a project or local settings file. A tool-name rule with no path, such
 * as a deny for `Write`, is matched at the tool level and is not reported.
 */
function inspectPermissions(res, p, permissions) {
  if (!permissions || typeof permissions !== "object") return;
  const fileTools = limit("permission.file-rules.tools");
  for (const list of ["allow", "ask", "deny"]) {
    for (const entry of Array.isArray(permissions[list]) ? permissions[list] : []) {
      const m = typeof entry === "string" ? entry.match(/^([A-Za-z]+)\((.+)\)$/) : null;
      if (!m || fileTools.includes(m[1])) continue;
      if ([...EDIT_TOOLS, "Glob"].includes(m[1])) res.neverMatched.push(`${p} — permissions.${list}: ${entry}`);
    }
  }
  const mode = permissions.defaultMode;
  if (limit("settings.default-mode.not-from-project").includes(mode)) res.modeIgnored.push(`${p} — permissions.defaultMode: ${mode}`);
}

/** Walk every hook command once; the hook rows read the result. */
function inspectHooks(r) {
  const res = noHooks();
  for (const p of r.settings) {
    const src = r.read(p);
    if (typeof src !== "string") continue;
    let json;
    try {
      json = JSON.parse(src.replace(/^﻿/, ""));
    } catch (e) {
      res.unreadable.push(`${p} — ${String(e.message).split("\n")[0]}`);
      continue;
    }
    // A plugin's hooks resolve against its plugin root; a settings file's against the project dir,
    // which for `<dir>/.claude/settings.json` is `<dir>`.
    const pr = r.plugin.hooks(p);
    const modules = limit("mod.hooks-json.modules");
    if (pr !== null && json && typeof json === "object" && modules in json) inspectMod(res, r, p, json[modules]);
    if (pr === null) inspectPermissions(res, p, json?.permissions);
    const hooks = json && typeof json === "object" ? json.hooks : null;
    if (!hooks || typeof hooks !== "object") continue;
    const project = pr ?? posix.dirname(posix.dirname(p));
    for (const [event, groups] of Object.entries(hooks)) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
          if (h?.type !== "command" || typeof h.command !== "string") continue;
          const words = shellWords(h.command);
          if (
            limit("hook.windows.no-git-bash-can-block").includes(event) &&
            !["args", "shell", "onFailure"].some((k) => k in h) &&
            !limit("hook.async.cannot-block").some((k) => h[k] === true) &&
            RUNS_BASH.test(words[0] ?? "")
          ) {
            res.needsGitBash.push(`${p} → ${event}: ${h.command}`);
          }
          words.forEach((w, i) => {
            if (!SCRIPT_EXT.test(w)) return;
            let rel = null;
            const projectVar = w.match(/^\$\{?CLAUDE_PROJECT_DIR\}?\/(.+)$/);
            const pluginVar = w.match(/^\$\{?CLAUDE_PLUGIN_ROOT\}?\/(.+)$/);
            if (projectVar) rel = inPlugin(project, projectVar[1]);
            else if (pluginVar) rel = pr !== null ? inPlugin(pr, pluginVar[1]) : null;
            else if (!/^[~/$%]|^[A-Za-z]:/.test(w)) rel = inPlugin(project, w.replace(/^\.\//, ""));
            if (!rel || rel.startsWith("..")) return;
            const where = `${p} → ${event}: ${h.command}`;
            if (!r.exists(rel)) {
              res.missing.push(`${where} — ${rel} not found`);
              return;
            }
            if (i === 0) {
              const mode = r.modeOf(rel);
              if (mode && !/755$|775$|777$|711$|751$/.test(mode)) res.notExecutable.push(`${where} — ${rel} is ${mode}`);
            }
            if (event === "PostToolUse") {
              const body = r.read(rel);
              const exits2 = (l) => !/^\s*#/.test(l) && /(^|[\s;&|])exit\s+2\b/.test(l);
              if (typeof body === "string" && body.split(/\r?\n/).some(exits2)) res.postExit2.push(`${where} — ${rel} exits 2`);
            }
            // A refusal written as `exit 1` lets the action through on an event that can block.
            // A background hook cannot block at all, so it is not judged. `onFailure: "block"`
            // makes exit 1 block — except on the events where the field has no effect.
            const background = limit("hook.async.cannot-block").some((k) => h[k] === true);
            const onFailureBlocks = h.onFailure === "block" && !limit("hook.on-failure.no-effect").includes(event);
            if (BLOCKING_EVENTS.includes(event) && !background && !onFailureBlocks) {
              const line = refusesWithExit1(r.read(rel));
              if (line) {
                const fix = limit("hook.on-failure.no-effect").includes(event)
                  ? `use exit 2 (onFailure has no effect on ${event})`
                  : `use exit 2, or set onFailure: "block"`;
                res.blockingExit1.push(`${where} — ${rel}:${line} exits 1; ${fix}`);
              }
            }
          });
        }
      }
    }
  }
  return res;
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

function detailFor(check, evidenceCount) {
  const extra = evidenceCount > MAX_EVIDENCE ? ` The first ${MAX_EVIDENCE} of ${evidenceCount} are listed.` : "";
  if (check.cite) return `${check.what} ${check.cite.name} (${check.cite.source}): "${check.cite.evidence}"${extra}`;
  const r = rule(check.rule);
  return `${check.what} Rule \`${r.id}\` (${r.source}): "${r.evidence}"${extra}`;
}

/**
 * Findings about this repo's Claude setup. `opts.read(path) → string|null` supplies file text
 * (defaults to reading `root`); `opts.exists(path)` and `opts.modeOf(path) → "100755"|"100644"|null`
 * answer file-state questions (default: the index, the filesystem, and git's recorded mode).
 */
export function claudeSetupFindings(index, root, opts = {}) {
  const r = gather(index, root, opts);
  const mem = loadedMemory(r);
  const hooks = inspectHooks(r);
  const out = [];
  for (const check of CHECKS) {
    const evidence = [...new Set(check.run(r, mem, hooks))].sort();
    if (!evidence.length) continue;
    out.push({
      severity: check.severity,
      kind: PREFIX + check.kind,
      title: check.title(evidence.length),
      detail: detailFor(check, evidence.length),
      evidence: evidence.slice(0, MAX_EVIDENCE),
      offer: null,
    });
  }
  return out;
}

/**
 * The same checks, one subagent at a time — for `agents.mjs`, which grades each agent before it maps
 * it to a role (spec T6). Every row runs against a view of the repo holding that one agent and
 * nothing else, so a finding here is exactly the line `claudeSetupFindings` would list for the file,
 * with no evidence cap and no second copy of any rule.
 *
 * Returns `[{ path, plugin, text, frontmatter, findings: [{ kind, rule, severity, evidence }] }]`
 * for every file the checker counts as a subagent, sorted by path.
 */
export function subagentGrades(index, root, opts = {}) {
  const r = gather(index, root, opts);
  const none = { files: [], missing: [] };
  const empty = noHooks();
  return r.agents.map((p) => {
    const one = { ...r, agents: [p], skills: [], claudeMd: [], code: [], settings: [], envFiles: [], rootSettings: [], gemini: null };
    const findings = CHECKS.flatMap((check) => {
      const evidence = [...new Set(check.run(one, none, empty))].sort();
      return evidence.length ? [{ kind: PREFIX + check.kind, rule: check.rule, severity: check.severity, evidence }] : [];
    });
    const text = r.read(p);
    return {
      path: p,
      plugin: r.plugin.agent(p) !== null,
      text: typeof text === "string" ? text : null,
      frontmatter: typeof text === "string" ? readFrontmatter(text) : null,
      findings,
    };
  });
}

/** The kinds this module can report — for the docs, the view and the tests. */
export const CLAUDE_SETUP_KINDS = CHECKS.map((c) => PREFIX + c.kind);
