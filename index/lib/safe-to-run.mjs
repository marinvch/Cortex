// safe-to-run.mjs — the commands Claude may run without asking, and a record of what it was refused (#715).
//
// Teams want the list of shell commands an agent may run unprompted to be explicit, reviewed and per
// repository, and they want to see what the agent tried outside it. The `safe-to-run` loop row gives
// them both halves from ONE list, `safeToRunCommands` in loop.mjs, which holds only commands the repo
// itself defines (package.json scripts, Makefile targets, tox, nox, pytest and ruff config, Cargo, Go,
// the Maven and Gradle lifecycles):
//
//   - a `### Safe to run` subsection at the end of the CLAUDE.md verification block, one bullet per
//     command. It is the list's home: once it exists, a later run reads the commands back from it. A
//     bullet the repo does not define gets no rule, whoever wrote it: CLAUDE.md is not a protected
//     path, and an edit to it must not widen what is allowed. For the same reason a command struck
//     with --drop is recorded as a struck line (`- ~~\`cmd\`~~ ...`), and it stays refused while that
//     line is there, even if a bullet for it is added back.
//   - a command dropped from the list, by deleting its bullet or striking it, is revoked: its exact
//     `Bash(<command>)` entry is `stale`, the row is not served while it is there, and --write removes
//     it. Only that entry, for a command the repo defines; no other allow entry, and never deny or ask.
//   - one `permissions.allow` entry per command in `.claude/settings.json`, `Bash(<command>)` with no
//     wildcard. A rule with no `*` "matches one exact command" (core/claude-code.js,
//     permission.allow.exact-match). A trailing ` *` would also approve `make test deploy` or
//     `./gradlew test publish`, where the extra words name more targets, so none is written, and
//     `assertNarrow` refuses `Bash`, `Bash(*)`, any `*`, and a command whose first word is a shell, an
//     interpreter or a runner such as `npx`, which Claude Code does not strip before matching. Each has
//     a `PowerShell(<command>)` entry beside it, the same text: that tool has its own rules, which take
//     the same shape, and Claude Code on Windows runs commands there. A command a deny or ask rule reaches
//     only in PowerShell keeps its Bash entry alone.
//
// Deny wins. Claude Code evaluates "deny, then ask, then allow" (permission.order.deny-ask-allow), so
// an allow entry under a matching deny or ask rule would never apply. The list drops such a command
// and says so, checking the deny and ask rules already in the file and the guards row's (#729), whose
// entries a later merge would add. The merge adds to `allow` and removes only stale entries from it;
// `deny` and `ask` are never touched.
//
// What an allow rule does not do: `npm run lint` runs whatever the `lint` script says, and no deny
// rule sees inside it. So the user approves the body, not the name: every output shows the script or
// recipe behind each command (`body`, `via`, from safeToRunCommands), and `bodyHazards` flags a body a
// deny rule (the file's or the guards row's) would match in any of its parts, or that pipes into a
// shell, downloads with curl or wget, runs `rm -rf`, `push`, `--force` or `sudo`. A flagged command is
// left out unless the user keeps it (--keep, recorded in its bullet as `(kept ...)`). A later edit to a
// kept or listed script is still a change to what Claude may run unasked; the next run re-reads the
// bodies, and a newly flagged command that is still allowed is stale.
//
// The refusal record is a separate yes (`{ log: true }`, `--log`): a `PermissionDenied` hook on Bash
// and PowerShell, `log-refusal.sh`, appending one line per refusal to `.cortex/refusals.log`,
// gitignored. The hooks page says to "Use PermissionDenied to log denials", and also where it does not
// fire: "when you deny a permission dialog, when a `PreToolUse` hook blocks a call, or when a `deny`
// rule matches" (hook.permission-denied.*). So the log counts auto mode's refusals and nothing else;
// every output that offers it says so. It is not a PreToolUse or PermissionRequest hook, and a
// PermissionDenied hook cannot approve a call, so Cortex reads it as no bar to a /ship or /steward
// watch. That is Cortex's reading: the troubleshooting page names PreToolUse and PermissionRequest
// hooks as examples (ship.watch.no-project-hook-on-shell) and says nothing of this event.
//
// `mergeSafeToRun` is the only settings writer here, with the discipline `guards.mjs` set: parse first
// and refuse a file that is not a JSON object, or whose `permissions`, `allow`, `deny`, `ask`, `hooks`
// or `PermissionDenied` is the wrong shape; add only what is missing and remove only what it was told
// is stale, as text, in the file's own style; parse the result again and require it to equal the
// original plus exactly the added entries, less exactly the removed ones.
// Deterministic: no clock, no network.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appendItems, insertMember, memberAt, removeItems, skipWs, textStyle } from "../../core/json-text.js";
import { SETTINGS_REL, SettingsUnreadable } from "./shared-plugin.mjs";
import { powershellTwin, wantedDeny } from "./guards.mjs";
import { findSections } from "./section.mjs";

export { SETTINGS_REL, SettingsUnreadable };

export const CLAUDE_MD = "CLAUDE.md";
export const VERIFY_HEADING = "Verifying your work";
export const SECTION_HEADING = "Safe to run";
export const LOG_SCRIPT = "log-refusal.sh";
export const LOG_SCRIPT_REL = `.claude/hooks/${LOG_SCRIPT}`;
export const LOG_TEMPLATE = `loop/${LOG_SCRIPT}`;
/** Where the hook appends, gitignored by the CLI when it wires the hook. */
export const LOG_REL = ".cortex/refusals.log";

/** The PermissionDenied group that runs the log hook, as `templates/loop/settings.safe-to-run.json` holds it. */
export const LOG_HOOK = Object.freeze({
  matcher: "Bash|PowerShell",
  hooks: [{ type: "command", command: `bash "\${CLAUDE_PROJECT_DIR}/${LOG_SCRIPT_REL}"` }],
});

/** A refusal of a file state or a CLAUDE.md the CLI will not write into; `code` is its exit code. */
export class SafeToRunRefused extends Error {
  constructor(message, code = 4) {
    super(message);
    this.name = "SafeToRunRefused";
    this.code = code;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const read = (root, rel) => {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    return null;
  }
};

// --- the rule for a command ---------------------------------------------------------------------------

// A first word that runs whatever follows it. An exact rule for one of these alone is pointless, and
// any rule that starts with one approves the program it is handed.
const RUNNERS = new Set([
  "bash", "sh", "zsh", "dash", "fish", "pwsh", "powershell", "cmd", "cmd.exe",
  "node", "deno", "python", "python3", "py", "ruby", "perl", "php",
  "npx", "pnpx", "bunx", "env", "eval", "exec", "sudo", "xargs", "command", "builtin",
  "direnv", "devbox", "mise", "docker", "uv", "uvx", "poetry", "pipx",
]);
// A tool that, given no subcommand, does something nobody reviewed.
const BARE = new Set(["npm", "pnpm", "yarn", "bun", "make", "go", "cargo", "mvn", "./mvnw", "gradle", "./gradlew", "git", "rm"]);

/**
 * Throws unless `rule` is a Bash or PowerShell rule for one exact command that is narrow by construction: no `*`
 * anywhere, a command of printable characters with no shell operator, and neither a shell, an
 * interpreter or runner in front nor a bare tool on its own.
 */
export function assertNarrow(rule) {
  const m = /^(?:Bash|PowerShell)\((.+)\)$/.exec(String(rule));
  if (!m) throw new Error(`${rule} is not a Bash or PowerShell rule for one command`);
  const command = m[1];
  if (command.includes("*")) throw new Error(`${rule} holds a wildcard; a safe-to-run rule names one exact command`);
  if (/[;&|<>`$()\n\r\\]/.test(command)) throw new Error(`${rule} holds a shell operator or substitution`);
  const words = command.trim().split(/\s+/);
  if (RUNNERS.has(words[0])) throw new Error(`${rule} starts with ${words[0]}, which runs whatever it is handed`);
  if (words.length === 1 && BARE.has(words[0])) throw new Error(`${rule} is ${words[0]} on its own`);
  return rule;
}

/** The allow rule for one command: `Bash(<command>)`, exact. Throws for a command `assertNarrow` refuses. */
export const ruleFor = (command) => assertNarrow(`Bash(${String(command).trim()})`);

/**
 * Whether a `Bash(...)` rule matches `command`, as the permissions page describes the shape: the text
 * before the first `*` as written, `*` for any text, and a trailing ` *` (or `:*`) that is the rule's
 * only wildcard also matching the bare command. A bare `Bash` matches everything. With `tool`
 * "PowerShell", the same for a `PowerShell(...)` rule, which matches whatever the letter case.
 */
export function bashRuleMatches(rule, command, tool = "Bash") {
  if (rule === tool) return true;
  const m = /^(Bash|PowerShell)\((.*)\)$/s.exec(String(rule));
  if (!m || m[1] !== tool) return false;
  let spec = m[2];
  if (tool === "PowerShell") { spec = spec.toLowerCase(); command = command.toLowerCase(); }
  if (spec.endsWith(":*") && spec.indexOf("*") === spec.length - 1) spec = `${spec.slice(0, -2)} *`;
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`^${spec.split("*").map(esc).join(".*")}$`, "s").test(command)) return true;
  const stars = (spec.match(/\*/g) ?? []).length;
  return stars === 1 && spec.endsWith(" *") && command === spec.slice(0, -2);
}

/**
 * What Claude Code decides for `command` under these rule lists, in its order: "deny", then "ask",
 * then "allow"; null when no rule matches and the call would prompt. The order, not specificity,
 * decides (core/claude-code.js, permission.order.deny-ask-allow). `tool` is the shell tool it is run with.
 */
export function decide({ deny = [], ask = [], allow = [] } = {}, command, tool = "Bash") {
  for (const [verdict, rules] of [["deny", deny], ["ask", ask], ["allow", allow]]) {
    if (rules.some((r) => typeof r === "string" && bashRuleMatches(r, command, tool))) return verdict;
  }
  return null;
}

/**
 * `rules` with the PowerShell rule for the same command after each Bash one, unless one of `deny` or
 * `ask` reaches it in PowerShell, where the entry would never apply.
 */
export function withPowerShell(rules, { deny = [], ask = [] } = {}) {
  return [...new Set(rules.flatMap((r) => {
    const m = /^Bash\((.+)\)$/.exec(r);
    return m && decide({ deny, ask }, m[1], "PowerShell") === null ? [r, powershellTwin(r)] : [r];
  }))];
}

// --- what a command's body runs ---------------------------------------------------------------------

// What makes a body worth a second look before an allow rule approves it by name. Deliberately
// broad: a false flag costs one --keep, a missed one costs an unprompted `curl … | sh`.
const HAZARDS = [
  [/\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b/, "pipes into a shell"],
  [/\b(?:curl|wget)\b/, "downloads with curl or wget"],
  [/\brm\s+(?:-[A-Za-z]*r[A-Za-z]*f|-[A-Za-z]*f[A-Za-z]*r|-r\s+-f|-f\s+-r|--recursive)/, "deletes recursively (rm -rf)"],
  [/\bpush\b/, "pushes (push)"],
  [/(?:^|\s)--force\b/, "forces (--force)"],
  [/\bsudo\b/, "runs sudo"],
];

/**
 * Why `body` deserves a second look, as plain sentences; empty when nothing matched. Each part of the
 * body, split at `&&`, `||`, `;`, `|` and line breaks, is checked against `deny` the way Claude Code
 * would check it as a command of its own — which it never does for a script behind `npm run` — and the
 * whole body against `HAZARDS`.
 */
export function bodyHazards(body, deny = []) {
  if (typeof body !== "string" || !body.trim()) return [];
  const out = [];
  for (const part of body.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean)) {
    if (decide({ deny }, part) === "deny") out.push(`a deny rule matches "${part}"`);
  }
  for (const [re, why] of HAZARDS) if (re.test(body)) out.push(why);
  return [...new Set(out)];
}

/** `bodyHazards` over a command's body and everything it sets off (`via`), each named. */
export function commandHazards(c, deny = []) {
  const out = [...bodyHazards(c.body, deny)];
  for (const v of Array.isArray(c.via) ? c.via : []) for (const h of bodyHazards(v.body, deny)) out.push(`in ${v.name}, which it also runs: ${h}`);
  return out;
}

// --- the CLAUDE.md subsection -------------------------------------------------------------------------

const SECTION_LEAD =
  "Claude runs these without asking: `.claude/settings.json` allows each one exactly as written, as " +
  "`Bash(<command>)` and `PowerShell(<command>)`, and checks its deny rules first. Anything else asks. Each command runs what the " +
  "repo's own script or target says, so a change to one of those is a change to this list. To take a " +
  "command off, delete its bullet, or strike it with `--write --drop`: the next `cortex-safe-to-run.mjs " +
  "--write` removes its allow entry. A struck line (`~~`) keeps the command refused until you delete " +
  "that line. A bullet marked `(kept ...)` was kept although its body was flagged.";

const BULLET = /^(\s*[-*]\s+)`([^`]+)`(.*)$/;
const STRUCK = /^\s*[-*]\s+~~`([^`]+)`~~/;
const KEPT = /\(kept\b/i;

const struckLine = (indent, command) =>
  `${indent}~~\`${command}\`~~ struck: no allow entry while this line is here, even if the command is listed again`;

/**
 * The `### Safe to run` block for `list` (`[{ command, kind, source, kept, hazards }]`), and a struck
 * line for each command in `struck`, LF-separated, no trailing newline.
 */
export function renderSection(list, { struck = [] } = {}) {
  const lines = [`### ${SECTION_HEADING}`, "", SECTION_LEAD, ""];
  for (const c of list) {
    const why = [c.kind, c.source].filter(Boolean).join(", ");
    const kept = c.kept ? ` (kept, although its body was flagged: ${(c.hazards ?? []).join("; ").replace(/`/g, "'")})` : "";
    lines.push(`- \`${c.command}\`${why ? ` (${why})` : ""}${kept}`);
  }
  if (!list.length) lines.push("No command is listed.");
  for (const s of struck) lines.push(struckLine("- ", s));
  return lines.join("\n");
}

/**
 * The subsection in a CLAUDE.md text: `{ state: "absent" | "present" | "duplicate", commands, struck,
 * kept }`. `commands` is the backticked bullets of the one section, in order; `struck` the commands
 * of its struck lines (`- ~~\`cmd\`~~`), which a bullet never matches; `kept` the bullets marked
 * `(kept ...)`. Read at any heading level, so a team that promoted it to `##` keeps its list.
 */
export function readSection(text) {
  const found = findSections(text, SECTION_HEADING);
  if (found.length === 0) return { state: "absent", commands: [], struck: [], kept: [] };
  if (found.length > 1) return { state: "duplicate", commands: [], struck: [], kept: [] };
  const body = text.slice(found[0].start, found[0].end);
  const commands = [];
  const struck = [];
  const kept = [];
  const once = (list, v) => { if (!list.includes(v)) list.push(v); };
  for (const line of body.split(/\r?\n/)) {
    const s = STRUCK.exec(line);
    if (s) { once(struck, s[1].trim()); continue; }
    const m = BULLET.exec(line);
    if (!m) continue;
    once(commands, m[2].trim());
    if (KEPT.test(m[3])) once(kept, m[2].trim());
  }
  return { state: "present", commands, struck, kept };
}

/**
 * `text` with lines of its one Safe to run section edited in place: each bullet for a command in
 * `strike` becomes a struck line, and each bullet for a command in `keep` gains ` (kept)`. Every other
 * byte stays where it was, and the result must read back as that one section with exactly those
 * marks. Throws `SafeToRunRefused` (code 1) for a command with no bullet there, code 4 for no
 * section or two.
 */
export function markSection(text, { strike = [], keep = [] } = {}) {
  const found = findSections(text ?? "", SECTION_HEADING);
  if (found.length !== 1) throw new SafeToRunRefused(`${CLAUDE_MD} has ${found.length || "no"} "${SECTION_HEADING}" section${found.length > 1 ? "s" : ""}, so Cortex will not edit one`);
  const { start, end } = found[0];
  const parts = text.slice(start, end).split(/(\r?\n)/);
  const done = new Set();
  for (let i = 0; i < parts.length; i += 2) {
    const m = BULLET.exec(parts[i]);
    if (!m) continue;
    const command = m[2].trim();
    if (strike.includes(command)) {
      parts[i] = struckLine(m[1], command);
      done.add(command);
    } else if (keep.includes(command)) {
      if (!KEPT.test(m[3])) parts[i] = `${parts[i].replace(/\s+$/, "")} (kept)`;
      done.add(command);
    }
  }
  const absent = [...strike, ...keep].filter((c) => !done.has(c));
  if (absent.length) throw new SafeToRunRefused(`${absent.join(", ")} has no bullet in ${CLAUDE_MD} § ${SECTION_HEADING}`, 1);
  const out = text.slice(0, start) + parts.join("") + text.slice(end);
  const back = readSection(out);
  const before = readSection(text);
  const tail = text.length - end;
  const ok =
    back.state === "present" &&
    out.slice(0, start) === text.slice(0, start) &&
    out.slice(out.length - tail) === text.slice(end) &&
    strike.every((c) => back.struck.includes(c) && !back.commands.includes(c)) &&
    keep.every((c) => back.kept.includes(c)) &&
    before.commands.filter((c) => !strike.includes(c)).every((c) => back.commands.includes(c));
  if (!ok) throw new Error(`editing ${CLAUDE_MD} § ${SECTION_HEADING} did not read back as exactly those marks — nothing was written`);
  return out;
}

/**
 * `text` with `block` inserted at the end of its one `## Verifying your work` section, after one
 * blank line, in the section's own line endings; every other byte where it was. Throws
 * `SafeToRunRefused` (code 4) for no verification section, two of them, or a `Safe to run` section
 * already there; an Error when the result does not read back as exactly that insertion.
 */
export function insertSection(text, block) {
  const verify = findSections(text ?? "", VERIFY_HEADING);
  if (verify.length === 0) {
    throw new SafeToRunRefused(`${CLAUDE_MD} has no "## ${VERIFY_HEADING}" section, and the list lives under it — write the verification block first`);
  }
  if (verify.length > 1) throw new SafeToRunRefused(`${CLAUDE_MD} has ${verify.length} "${VERIFY_HEADING}" sections, so Cortex will not guess which one the list goes under`);
  if (findSections(text, SECTION_HEADING).length) throw new SafeToRunRefused(`${CLAUDE_MD} already has a "${SECTION_HEADING}" section`);
  const [v] = verify;
  const eol = v.eol;
  const lf = block.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
  const inserted = eol + eol + lf.split("\n").join(eol);
  const out = text.slice(0, v.end) + inserted + text.slice(v.end);
  const back = findSections(out, SECTION_HEADING);
  if (back.length !== 1 || out.slice(0, v.end) !== text.slice(0, v.end) || out.slice(v.end + inserted.length) !== text.slice(v.end)) {
    throw new Error(`inserting the "${SECTION_HEADING}" section into ${CLAUDE_MD} did not read back as that one insertion — nothing was written`);
  }
  return out;
}

// --- what is on disk ----------------------------------------------------------------------------------

function parseSettings(text) {
  const body = text.startsWith("﻿") ? text.slice(1) : text;
  let doc;
  try {
    doc = JSON.parse(body);
  } catch (e) {
    throw new SettingsUnreadable(`${SETTINGS_REL} is not valid JSON (${e.message}), so Cortex will not write into it — fix it and run again`);
  }
  if (!isObject(doc)) throw new SettingsUnreadable(`${SETTINGS_REL} is not a JSON object at the top, so Cortex will not write into it`);
  return doc;
}

/** The shape checks a merge needs; throws `SettingsUnreadable` naming the key that is wrong. */
function shapeOf(doc) {
  const wrong = (key, what) => new SettingsUnreadable(`\`${key}\` is not ${what} in ${SETTINGS_REL}, so Cortex will not write into it`);
  if (own(doc, "permissions") && !isObject(doc.permissions)) throw wrong("permissions", "an object");
  const perm = isObject(doc.permissions) ? doc.permissions : {};
  for (const k of ["allow", "deny", "ask"]) if (own(perm, k) && !Array.isArray(perm[k])) throw wrong(`permissions.${k}`, "an array");
  if (own(doc, "hooks") && !isObject(doc.hooks)) throw wrong("hooks", "an object");
  if (isObject(doc.hooks) && own(doc.hooks, "PermissionDenied") && !Array.isArray(doc.hooks.PermissionDenied)) {
    throw wrong("hooks.PermissionDenied", "an array");
  }
  return {
    allow: Array.isArray(perm.allow) ? perm.allow : [],
    deny: Array.isArray(perm.deny) ? perm.deny : [],
    ask: Array.isArray(perm.ask) ? perm.ask : [],
    denied: isObject(doc.hooks) && Array.isArray(doc.hooks.PermissionDenied) ? doc.hooks.PermissionDenied : [],
  };
}

/** Whether a PermissionDenied list already runs the log hook, whatever separators its path is written with. */
export function logWired(groups) {
  return (Array.isArray(groups) ? groups : []).some((g) =>
    (Array.isArray(g?.hooks) ? g.hooks : []).some(
      (h) => typeof h?.command === "string" && h.command.replace(/\\+/g, "/").includes(LOG_SCRIPT_REL),
    ),
  );
}

/**
 * Sort `candidates` (`[{ command, kind, source, body, via }]`) against the rules: `commands` keeps
 * each whose rule is narrow, that no deny or ask rule reaches, and whose body nothing flags — or that
 * is in `kept`, carried with `kept: true` and its `hazards`; `flagged` the ones `commandHazards` turned
 * up and nobody kept, with `hazards`; `denied` and `asked` the ones a rule would overrule; `refused`
 * the ones `assertNarrow` turned down, with why.
 */
export function sortCandidates(candidates, { deny = [], ask = [], kept = [] } = {}) {
  const out = { commands: [], flagged: [], denied: [], asked: [], refused: [] };
  for (const c of candidates) {
    try {
      ruleFor(c.command);
    } catch (e) {
      out.refused.push({ ...c, why: e.message });
      continue;
    }
    const verdict = decide({ deny, ask }, c.command);
    if (verdict === "deny") { out.denied.push(c); continue; }
    if (verdict === "ask") { out.asked.push(c); continue; }
    const hazards = commandHazards(c, deny);
    if (!hazards.length) out.commands.push(c);
    else if (kept.includes(c.command)) out.commands.push({ ...c, kept: true, hazards });
    else out.flagged.push({ ...c, hazards });
  }
  return out;
}

/**
 * The allow entries to revoke: the exact rules for each command the repo defines (`detected`), Bash and
 * PowerShell, that are in `allow` and not in `keep` — the list being written. Nothing else in `allow` is
 * ever named.
 */
export function staleRules(detected, allow, keep) {
  const out = [];
  for (const d of detected) {
    let rule;
    try {
      rule = ruleFor(d.command);
    } catch {
      continue;
    }
    for (const r of [rule, powershellTwin(rule)]) if (allow.includes(r) && !keep.includes(r) && !out.includes(r)) out.push(r);
  }
  return out;
}

/**
 * Where this repo stands, for the loop row and the CLI. `detected` is `safeToRunCommands(root)`.
 *
 * `{ settings: "absent" | "ok" | "unreadable", problem, section: "absent" | "present" | "duplicate",
 *    verification, from: "detected" | "section", detected, foreign, struck, relisted, commands, flagged,
 *    denied, asked, refused, rules, missing, stale, bashOnly, allowed, logWired, logBroken, script, served }`
 *
 * `commands` is the list a write would use: the section's bullets that the repo defines once the
 * section exists, else what was detected, either way less what a deny or ask rule overrules — the
 * file's own and the guards row's — less what a struck line refuses, and less a flagged body nobody
 * kept. `foreign` names the bullets the repo does not define; `struck` the commands of struck lines
 * the repo defines, and `relisted` those of them that also have a bullet. `stale` is the allow entries
 * of commands the repo defines that are not on the list (`staleRules`), counted only once the section
 * exists; `bashOnly` the listed commands a deny or ask rule reaches in PowerShell only, which get no
 * entry there; `allowed` the allow entries already there for commands the repo defines, which the CLI
 * reads to work out what a write with --drop or --keep leaves stale. `served` is the section there, every one of its commands allowed, nothing stale, and no log
 * hook naming a script that is not on disk.
 */
export function safeToRunStatus(root, detected = [], { index = null } = {}) {
  const claude = read(root, CLAUDE_MD);
  const sec = readSection(claude ?? "");
  const verification = findSections(claude ?? "", VERIFY_HEADING).length === 1;
  const script = existsSync(join(root, ...LOG_SCRIPT_REL.split("/")));
  const guardsDeny = wantedDeny(root, index);
  const fromSection = sec.state === "present";
  const defines = (c) => detected.some((d) => d.command === c);
  // Only commands the repo defines, whatever the list says: a bullet nothing defines is named, not
  // allowed; and a struck line outranks a bullet for the same command.
  const candidates = fromSection ? detected.filter((d) => sec.commands.includes(d.command) && !sec.struck.includes(d.command)) : detected;
  const foreign = fromSection ? sec.commands.filter((c) => !defines(c)) : [];
  const struck = fromSection ? sec.struck.filter(defines) : [];
  const relisted = struck.filter((c) => sec.commands.includes(c));
  const base = { section: sec.state, verification, from: fromSection ? "section" : "detected", detected, foreign, struck, relisted, script };

  const text = read(root, SETTINGS_REL);
  let shape = { allow: [], deny: [], ask: [], denied: [] };
  let settings = "absent";
  let problem = null;
  if (text !== null) {
    try {
      shape = shapeOf(parseSettings(text));
      settings = "ok";
    } catch (e) {
      if (e.code !== "settings_unreadable") throw e;
      settings = "unreadable";
      problem = e.message;
    }
  }
  const deny = [...new Set([...shape.deny, ...guardsDeny])];
  const sorted = sortCandidates(candidates, { deny, ask: shape.ask, kept: sec.kept });
  const rules = withPowerShell(sorted.commands.map((c) => ruleFor(c.command)), { deny, ask: shape.ask });
  const missing = settings === "unreadable" ? [] : rules.filter((r) => !shape.allow.includes(r));
  const stale = settings === "ok" && fromSection ? staleRules(detected, shape.allow, rules) : [];
  const wired = logWired(shape.denied);
  const logBroken = wired && !script;
  return {
    ...base,
    settings,
    problem,
    ...sorted,
    rules,
    missing,
    stale,
    bashOnly: sorted.commands.map((c) => c.command).filter((c) => !rules.includes(powershellTwin(ruleFor(c)))),
    allowed: settings === "ok" ? staleRules(detected, shape.allow, []) : [],
    logWired: wired,
    logBroken,
    served: settings === "ok" && fromSection && missing.length === 0 && stale.length === 0 && !logBroken,
  };
}

// --- the merge ----------------------------------------------------------------------------------------

/**
 * Merge `allow` rules, and the log hook when `{ log: true }`, into a `.claude/settings.json` text
 * (`null` when there is no file), and take the `remove` rules (`staleRules`) out of `allow`. A Bash rule
 * in `allow` brings its PowerShell one with it (`withPowerShell`, against the file's own rules). Returns
 * `{ text, added, kept, removed, log }`, `log` one of "added", "kept" or "not asked". Every rule must
 * pass `assertNarrow`, and a rule may not be in both lists. Throws `SettingsUnreadable` for a file it
 * will not write into. `deny`, `ask` and every other key read back exactly as they were.
 */
export function mergeSafeToRun(text, { allow = [], remove = [], log = false } = {}) {
  let wanted = withPowerShell(allow);
  wanted.forEach(assertNarrow);
  const unwanted = [...new Set(remove)];
  unwanted.forEach(assertNarrow);
  const both = unwanted.filter((r) => wanted.includes(r));
  if (both.length) throw new Error(`${both.join(", ")} is both to add and to remove`);
  if (text === null || text === undefined) {
    const doc = { permissions: { allow: wanted } };
    if (log) doc.hooks = { PermissionDenied: [structuredClone(LOG_HOOK)] };
    return { text: JSON.stringify(doc, null, 2) + "\n", added: wanted, kept: [], removed: [], log: log ? "added" : "not asked" };
  }

  const doc = parseSettings(text);
  const shape = shapeOf(doc);
  wanted = withPowerShell(allow, shape);
  const added = wanted.filter((r) => !shape.allow.includes(r));
  const kept = wanted.filter((r) => shape.allow.includes(r));
  const removed = unwanted.filter((r) => shape.allow.includes(r));
  const wired = logWired(shape.denied);

  const bom = text.startsWith("﻿") ? "﻿" : "";
  let t = text.slice(bom.length);
  const root = skipWs(t, 0);
  const style = textStyle(t, root);
  const expected = structuredClone(doc);

  if (removed.length) {
    const perm = memberAt(t, root, "permissions");
    const list = memberAt(t, perm.valueStart, "allow");
    t = removeItems(t, list.valueStart, removed);
    expected.permissions.allow = expected.permissions.allow.filter((r) => !removed.includes(r));
  }

  if (added.length) {
    const perm = memberAt(t, root, "permissions");
    if (!perm) {
      t = insertMember(t, root, "permissions", { allow: added }, style);
      expected.permissions = { allow: added };
    } else {
      const list = memberAt(t, perm.valueStart, "allow");
      if (!list) {
        t = insertMember(t, perm.valueStart, "allow", added, style);
        expected.permissions.allow = added;
      } else {
        t = appendItems(t, list.valueStart, added, style);
        expected.permissions.allow.push(...added);
      }
    }
  }

  if (log && !wired) {
    const group = structuredClone(LOG_HOOK);
    const hooks = memberAt(t, root, "hooks");
    if (!hooks) {
      t = insertMember(t, root, "hooks", { PermissionDenied: [group] }, style);
      expected.hooks = { PermissionDenied: [group] };
    } else {
      const list = memberAt(t, hooks.valueStart, "PermissionDenied");
      if (!list) {
        t = insertMember(t, hooks.valueStart, "PermissionDenied", [group], style);
        expected.hooks.PermissionDenied = [group];
      } else {
        t = appendItems(t, list.valueStart, [group], style);
        expected.hooks.PermissionDenied.push(group);
      }
    }
  }

  // The text edit is trusted only once the parser agrees it is exactly the intended merge.
  if (!isDeepStrictEqual(JSON.parse(t), expected)) {
    throw new Error(`merging into ${SETTINGS_REL} produced something other than the intended entries — nothing was written`);
  }
  return { text: bom + t, added, kept, removed, log: wired ? "kept" : log ? "added" : "not asked" };
}

