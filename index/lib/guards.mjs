// guards.mjs — deny rules and a hook for the actions a session cannot take back (#729).
//
// With auto mode and several sessions running unattended, the question that matters about any one
// command is "if Claude gets this wrong once, can I undo it?". A force push, `git reset --hard`,
// `git clean -f`, `rm -rf`, and a stack's database or infrastructure reset cannot be undone, and a
// `.env` read puts a secret into a transcript. The `guards` loop row offers two layers against them:
//
//   - `permissions.deny` entries in `.claude/settings.json`. Claude Code evaluates deny first, so no
//     allow rule can carve an exception out of one (core/claude-code.js, permission.order.deny-ask-allow).
//     The base list is `templates/loop/settings.guards.json`; a stack's entries are added only where
//     the stack is detected, because a rule for a tool the repo does not use is noise in the file.
//     Two entries name a GitHub MCP server's tools, which no shell rule or hook sees; four more are ask
//     rules, a yes/no of their own (`MCP_ASK`).
//   - a PreToolUse hook on both shell tools, `guard-irreversible.sh`. A Bash rule matches the command as written
//     and "isn't a security boundary around the program" (permission.bash.not-a-boundary): `git -C .
//     push --force` passes `Bash(git push --force *)`. The hook reads every word of the command and
//     refuses the same actions however they are spelled, and the stack ones on every repo, since
//     refusing a command nobody runs costs nothing.
//
// The hook is its own yes/no inside the row, off unless asked (`{ hook: true }`, `--hook`), like
// team-plugin's auto-update. It has a cost the deny rules do not: a /ship or /steward watch "doesn't
// start where a project's hook could approve commands", and the page's example is a PreToolUse hook
// on shell commands in `.claude/settings.json` (core/claude-code.js, ship.watch.no-project-hook-on-shell).
// The deny rules carry no such cost — a watch already refuses to force-push — so they are the row,
// and the hook is the developer's call with that sentence in front of them.
//
// `mergeGuards` is the only writer, with the discipline `shared-plugin.mjs` set for this file: parse
// first and refuse a file that is not a JSON object (or whose `permissions`, `deny`, `hooks` or
// `PreToolUse` is the wrong shape); add only what is missing, as text, in the file's own style;
// parse the result again and require it to equal the original plus exactly the added entries.
//
// Two shell tools. A Bash rule says nothing about the PowerShell tool, and on Windows with Git Bash
// installed a scoped Bash deny rule makes Claude Code turn that tool off for the session, without a
// warning, unless a settings file holds a scoped PowerShell rule too (the tools reference, "Bash deny
// rules also turn off the PowerShell tool"). So every Bash deny rule has a PowerShell one beside it:
// the tool stays on, and the same actions are refused in it. 3.3.0 stamped Bash rules only, and a hook
// on Bash only; the row reopens there, and `mergeGuards` brings a hook the developer already took up to
// date without asking again. It never adds one nobody took.
// Deterministic: no clock, no network.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appendItems, arrayAt, insertMember, memberAt, skipWs, textStyle } from "../../core/json-text.js";
import { SETTINGS_REL, SettingsUnreadable } from "./shared-plugin.mjs";

export { SETTINGS_REL, SettingsUnreadable };

export const GUARD_SCRIPT = "guard-irreversible.sh";
export const GUARD_SCRIPT_REL = `.claude/hooks/${GUARD_SCRIPT}`;
export const GUARD_TEMPLATE = `loop/${GUARD_SCRIPT}`;

// The deny entries every repo gets, and the PreToolUse group that runs the hook. They are what
// `templates/loop/settings.guards.json` holds, and `guards.test.mjs` fails when the two part. Written
// here rather than read from the template at load, so loop.mjs imports cleanly from a copy of index/
// that carries no templates/ beside it.
//
// The three `!` rules carve the committed templates back out of `Read(./.env.*)`: a `!` deny pattern
// "carves the paths it matches out of the `path` or `./path` rules listed before it", so they must
// come after it. Claude has to read `.env.example` before it can edit it, and it holds no secret.
//
// `rm -rf` is denied only for targets nobody deletes on purpose. `Bash(rm -rf *)` would refuse
// `rm -rf node_modules` and `rm -rf dist` every day; judging any other target is the hook's job.
// Remove-Item takes its flags on either side of the target, so each target has a rule for each side, and
// neither names a flag: nobody deletes these without recursing. A rule for the cmdlet matches its aliases
// (`rm`, `ri`, `del`, `rd`), and Claude Code itself denies Remove-Item on a trailing wildcard, a drive
// root and the home directory in every mode, so those need no rule here.
/** The deny entries every repo gets, in the template's order. */
export const BASE_DENY = Object.freeze([
  "Read(./.env)",
  "Read(./.env.*)",
  "Read(!./.env.example)",
  "Read(!./.env.sample)",
  "Read(!./.env.template)",
  "Bash(git push --force *)",
  "Bash(git push -f *)",
  "Bash(git push --force-with-lease *)",
  "Bash(git reset --hard *)",
  "Bash(git clean -f*)",
  "Bash(rm -rf /)",
  "Bash(rm -rf /*)",
  "Bash(rm -rf ~)",
  "Bash(rm -rf ~/*)",
  "Bash(rm -rf .)",
  "Bash(rm -rf ..)",
  "Bash(rm -rf .git)",
  "PowerShell(git push --force *)",
  "PowerShell(git push -f *)",
  "PowerShell(git push --force-with-lease *)",
  "PowerShell(git reset --hard *)",
  "PowerShell(git clean -f*)",
  "PowerShell(Remove-Item / *)",
  "PowerShell(Remove-Item * /)",
  "PowerShell(Remove-Item ~ *)",
  "PowerShell(Remove-Item * ~)",
  "PowerShell(Remove-Item . *)",
  "PowerShell(Remove-Item * .)",
  "PowerShell(Remove-Item .. *)",
  "PowerShell(Remove-Item * ..)",
  "PowerShell(Remove-Item .git *)",
  "PowerShell(Remove-Item * .git)",
  "mcp__*__delete_repository",
  "mcp__*__delete_file",
]);

/**
 * GitHub's MCP tools that change the remote at once: each gets a person's yes, where the developer asked
 * for that (`--ask-mcp`). They are four of the seven tools Anthropic's page on the GitHub connector calls
 * irreversible. The two above are denied outright, on every server, since a file deleted through another
 * server may have no history behind it; the seventh, `pull_request_review_write`, posts a review, and is
 * left alone. The rules are a choice of their own because an ask rule stops an unattended session: it
 * prompts in every mode, auto and bypassPermissions included, and a `claude -p` run with nobody to ask
 * is refused the call. A `*` before the tool's name matches any server, whatever a team called it.
 */
export const MCP_ASK = Object.freeze([
  "mcp__*__merge_pull_request",
  "mcp__*__push_files",
  "mcp__*__create_or_update_file",
  "mcp__*__actions_run_trigger",
]);

/** The PowerShell rule for the same command text as a `Bash(...)` rule: the two kinds take the same shape. */
export const powershellTwin = (rule) => rule.replace(/^Bash\(/, "PowerShell(");

// A dotenv file that holds secrets, and the committed templates of one that do not. Shared with the
// claude-setup finding's idea of the same thing.
const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
const ENV_EXAMPLE = /\.(example|sample|template|dist|defaults)$/i;

/**
 * A `Read` deny rule for each committed `.env` file below the root. `Read(./.env)` anchors at the
 * root, so a tracked `apps/web/.env` needs a rule of its own. Only what the index lists: a gitignored
 * nested file is invisible to it, which the finding says.
 */
export function nestedEnvRules(index = null) {
  return indexPaths(index)
    .filter((p) => p.includes("/") && ENV_FILE.test(p) && !ENV_EXAMPLE.test(p))
    .sort()
    .map((p) => `Read(./${p})`);
}

/**
 * The PreToolUse group that runs the hook, as the template writes it. The comment at the end is for one
 * reader: Claude Code prints the command when a hook fails, and on Windows without Git Bash it runs this
 * in PowerShell, where it fails and blocks every shell call. `#` opens a comment in both shells.
 */
export const GUARD_HOOK = Object.freeze({
  matcher: "Bash|PowerShell",
  hooks: [{ type: "command", command: `bash "\${CLAUDE_PROJECT_DIR}/${GUARD_SCRIPT_REL}" || exit 2 # on Windows this needs Git for Windows (Git Bash)`, onFailure: "block" }],
});

// The same command as 3.3.0 wrote it, before the comment.
const GUARD_COMMAND_330 = `bash "\${CLAUDE_PROJECT_DIR}/${GUARD_SCRIPT_REL}" || exit 2`;

// --- the shell a stamped hook needs -----------------------------------------------------------------

/**
 * The Git Bash on this Windows machine, or null. Asked in Claude Code's order as far as its docs state
 * one: `CLAUDE_CODE_GIT_BASH_PATH` first, then where Git for Windows installs, then beside a `git.exe` on
 * the PATH. A `bash.exe` on the PATH is not enough, because System32's is WSL's launcher.
 */
export function gitBash({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== "win32") return null;
  const under = (base, ...rest) => (base ? win32.join(base, ...rest) : null);
  const onPath = String(env.Path ?? env.PATH ?? "")
    .split(";")
    .map((d) => d.trim().replace(/^"|"$/g, ""))
    .filter((d) => d && exists(win32.join(d, "git.exe")))
    // `Git\\cmd` and `Git\\bin` sit one level down, `Git\\mingw64\\bin` two.
    .flatMap((d) => [win32.join(d, "..", "bin", "bash.exe"), win32.join(d, "..", "..", "bin", "bash.exe")]);
  const at = [
    env.CLAUDE_CODE_GIT_BASH_PATH,
    under(env.ProgramFiles, "Git", "bin", "bash.exe"),
    under(env["ProgramFiles(x86)"], "Git", "bin", "bash.exe"),
    under(env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"),
    ...onPath,
  ];
  return at.find((p) => p && exists(p)) ?? null;
}

/**
 * Whether this is a Windows machine with no Git Bash. Claude Code runs a shell hook in PowerShell there
 * (the hooks page, "Failed hooks on Windows without Git Bash"), so a hook Cortex stamps cannot run, and
 * the ones that guard block every call they match. Cortex writes none from such a machine. It cannot see
 * a teammate's machine, which is why the offers and the docs state the requirement.
 */
export const gitBashMissing = (opts = {}) => (opts.platform ?? process.platform) === "win32" && !gitBash(opts);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const read = (root, rel) => {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    return null;
  }
};

// --- which stacks are here --------------------------------------------------------------------------

function rootEntries(root) {
  try {
    return readdirSync(root);
  } catch {
    return [];
  }
}

function packageDeps(root) {
  try {
    const pkg = JSON.parse((read(root, "package.json") ?? "null").replace(/^\uFEFF/, ""));
    return { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  } catch {
    return {};
  }
}

const stackIds = (index) => {
  const s = index?.stack ?? {};
  return new Set([...(s.frameworks ?? []), ...(s.data ?? []), ...(s.services ?? []), ...(s.delivery ?? [])]);
};
const indexPaths = (index) => (index?.files ?? []).map((f) => f?.path ?? f).filter((p) => typeof p === "string");

/**
 * The stacks whose resets get deny rules: each with the evidence a reader can check, and its rules.
 * Read off disk, with the index as a second witness, so the row answers the same before an index exists.
 */
export const STACK_GUARDS = [
  {
    id: "prisma",
    label: "Prisma",
    detect: (root, index) =>
      stackIds(index).has("prisma")
        ? "the index lists Prisma"
        : existsSync(join(root, "prisma", "schema.prisma"))
          ? "prisma/schema.prisma"
          : ["prisma", "@prisma/client"].find((d) => own(packageDeps(root), d))
            ? "package.json depends on Prisma"
            : null,
    deny: ["Bash(npx prisma migrate reset *)", "Bash(prisma migrate reset *)"],
  },
  {
    id: "terraform",
    label: "Terraform",
    detect: (root, index) => {
      const tf = [...rootEntries(root), ...indexPaths(index)].find((p) => /\.tf$/.test(p));
      return tf ? `${tf}` : null;
    },
    deny: ["Bash(terraform destroy *)", "Bash(terraform apply -destroy *)"],
  },
  {
    id: "rails",
    label: "Rails",
    detect: (root, index) =>
      stackIds(index).has("rails") ? "the index lists Rails" : existsSync(join(root, "bin", "rails")) ? "bin/rails" : null,
    deny: ["Bash(rails db:drop *)", "Bash(bin/rails db:drop *)", "Bash(rails db:reset *)", "Bash(bin/rails db:reset *)", "Bash(rake db:drop *)"],
  },
  {
    id: "django",
    label: "Django",
    detect: (root, index) =>
      stackIds(index).has("django") ? "the index lists Django" : existsSync(join(root, "manage.py")) ? "manage.py" : null,
    deny: ["Bash(python manage.py flush *)", "Bash(python3 manage.py flush *)", "Bash(./manage.py flush *)", "Bash(django-admin flush *)"],
  },
];

/** `[{ id, label, evidence, deny }]` for every stack detected here. */
export function detectedStacks(root, index = null) {
  return STACK_GUARDS.flatMap((g) => {
    const evidence = g.detect(root, index);
    return evidence ? [{ id: g.id, label: g.label, evidence, deny: [...g.deny, ...g.deny.map(powershellTwin)] }] : [];
  });
}

/** Every deny entry this repo should carry: the base list, then each detected stack's. */
export function wantedDeny(root, index = null) {
  return [...new Set([...BASE_DENY, ...nestedEnvRules(index), ...detectedStacks(root, index).flatMap((s) => s.deny)])];
}

// --- what is on disk --------------------------------------------------------------------------------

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
  if (isObject(doc.permissions) && own(doc.permissions, "deny") && !Array.isArray(doc.permissions.deny)) throw wrong("permissions.deny", "an array");
  if (isObject(doc.permissions) && own(doc.permissions, "ask") && !Array.isArray(doc.permissions.ask)) throw wrong("permissions.ask", "an array");
  if (own(doc, "hooks") && !isObject(doc.hooks)) throw wrong("hooks", "an object");
  if (isObject(doc.hooks) && own(doc.hooks, "PreToolUse") && !Array.isArray(doc.hooks.PreToolUse)) throw wrong("hooks.PreToolUse", "an array");
  return {
    deny: isObject(doc.permissions) && Array.isArray(doc.permissions.deny) ? doc.permissions.deny : [],
    ask: isObject(doc.permissions) && Array.isArray(doc.permissions.ask) ? doc.permissions.ask : [],
    pre: isObject(doc.hooks) && Array.isArray(doc.hooks.PreToolUse) ? doc.hooks.PreToolUse : [],
  };
}

// Whether a matcher selects a tool: absent, empty or `*` match everything; otherwise the docs'
// matcher is a tool name or a regex over tool names.
function matchesTool(matcher, tool) {
  if (matcher === undefined || matcher === null || matcher === "" || matcher === "*") return true;
  if (typeof matcher !== "string") return false;
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool);
  } catch {
    return matcher === tool;
  }
}

const hooksOf = (g) => (Array.isArray(g?.hooks) ? g.hooks : []);
const runsGuard = (h) => typeof h?.command === "string" && h.command.replace(/\\+/g, "/").includes(GUARD_SCRIPT_REL);
const covers = (pre, tool) => (Array.isArray(pre) ? pre : []).some((g) => matchesTool(g?.matcher, tool) && hooksOf(g).some(runsGuard));

/** Whether a PreToolUse list already runs the guard on Bash, whatever separators its path is written with. */
export const guardWired = (pre) => covers(pre, "Bash");

// A group that runs the guard on Bash and nothing else, as 3.3.0 wrote it. It is brought up to date in
// place. Any other group is one the team shaped, and is never edited.
const guardOnBashOnly = (g) => g?.matcher === "Bash" && hooksOf(g).length === 1 && runsGuard(g.hooks[0]);

/** Whether a wired guard is behind this release: PowerShell calls do not reach it. */
export const guardOutdated = (pre) => guardWired(pre) && !covers(pre, "PowerShell");

/**
 * `{ settings: "absent" | "ok" | "unreadable", problem, wanted, missing, hookWired, hookOutdated, hookBroken, script, stacks, served }`
 * for this repo. `missing` lists the wanted deny entries the file lacks. `served` is every one of them
 * there, and — only where the hook is wired, since the hook is the developer's own yes/no — its script on
 * disk and PowerShell calls reaching it. A hook naming a missing script blocks every shell call
 * (`hookBroken`); one 3.3.0 wired runs on Bash only (`hookOutdated`).
 */
export function guardsStatus(root, index = null) {
  const wanted = wantedDeny(root, index);
  const stacks = detectedStacks(root, index);
  const script = existsSync(join(root, ...GUARD_SCRIPT_REL.split("/")));
  const text = read(root, SETTINGS_REL);
  const base = { wanted, stacks, script };
  if (text === null) {
    return { ...base, settings: "absent", problem: null, missing: [...wanted], hookWired: false, hookOutdated: false, hookBroken: false, served: false };
  }
  try {
    const { deny, pre } = shapeOf(parseSettings(text));
    const missing = wanted.filter((d) => !deny.includes(d));
    const hookWired = guardWired(pre);
    const hookBroken = hookWired && !script;
    const hookOutdated = guardOutdated(pre);
    return { ...base, settings: "ok", problem: null, missing, hookWired, hookOutdated, hookBroken, served: missing.length === 0 && !hookBroken && !hookOutdated };
  } catch (e) {
    if (e.code !== "settings_unreadable") throw e;
    return { ...base, settings: "unreadable", problem: e.message, missing: [], hookWired: false, hookOutdated: false, hookBroken: false, served: false };
  }
}

// --- the merge ----------------------------------------------------------------------------------------

/**
 * Merge `deny` (default: the base list), the guard hook when `{ hook: true }`, and `ask` (default: none)
 * into a `.claude/settings.json` text (`null` when there is no file). Returns
 * `{ text, steps, added, addedAsk, kept, hook }`, with `added` and `kept` as deny entries and `hook` one of "added", "kept" (already wired), "updated"
 * (wired on Bash alone, and now on PowerShell too, asked or not: that yes was given already) or "not
 * asked". `extend: false` leaves such a hook on Bash alone: the CLI passes it on a machine that could not run
 * the hook. `steps` holds the texts to write in order, the last one `text`; the deny rules and the hook are
 * apart, so no recorded edit spans the lines between them. Throws `SettingsUnreadable` for a file it will
 * not write into. Pure: the caller writes `steps`, which is empty when nothing changes.
 */
export function mergeGuards(text, { deny = BASE_DENY, hook = false, ask = [], extend = true } = {}) {
  const wanted = [...new Set(deny)];
  if (text === null || text === undefined) {
    const doc = { permissions: { deny: wanted, ...(ask.length ? { ask: [...ask] } : {}) } };
    if (hook) doc.hooks = { PreToolUse: [structuredClone(GUARD_HOOK)] };
    const created = JSON.stringify(doc, null, 2) + "\n";
    return { text: created, steps: [created], added: wanted, addedAsk: [...ask], kept: [], hook: hook ? "added" : "not asked" };
  }

  const doc = parseSettings(text);
  const shape = shapeOf(doc);
  const added = wanted.filter((d) => !shape.deny.includes(d));
  const kept = wanted.filter((d) => shape.deny.includes(d));
  const addedAsk = ask.filter((d) => !shape.ask.includes(d));
  const wired = guardWired(shape.pre);
  const outdated = extend && guardOutdated(shape.pre);
  const steps = [];

  const bom = text.startsWith("﻿") ? "﻿" : "";
  let t = text.slice(bom.length);
  const root = skipWs(t, 0);
  const style = textStyle(t, root);
  const expected = structuredClone(doc);

  for (const [key, items] of [["deny", added], ["ask", addedAsk]]) {
    if (!items.length) continue;
    const perm = memberAt(t, root, "permissions");
    const list = perm && memberAt(t, perm.valueStart, key);
    if (!perm) {
      t = insertMember(t, root, "permissions", { [key]: items }, style);
      expected.permissions = { [key]: [...items] };
    } else if (!list) {
      t = insertMember(t, perm.valueStart, key, items, style);
      expected.permissions[key] = [...items];
    } else {
      t = appendItems(t, list.valueStart, items, style);
      expected.permissions[key].push(...items);
    }
    steps.push(t);
  }

  if (hook && !wired) {
    const group = structuredClone(GUARD_HOOK);
    const hooks = memberAt(t, root, "hooks");
    if (!hooks) {
      t = insertMember(t, root, "hooks", { PreToolUse: [group] }, style);
      expected.hooks = { PreToolUse: [group] };
    } else {
      const pre = memberAt(t, hooks.valueStart, "PreToolUse");
      if (!pre) {
        t = insertMember(t, hooks.valueStart, "PreToolUse", [group], style);
        expected.hooks.PreToolUse = [group];
      } else {
        t = appendItems(t, pre.valueStart, [group], style);
        expected.hooks.PreToolUse.push(group);
      }
    }
    steps.push(t);
  }

  if (outdated) {
    const list = () => memberAt(t, memberAt(t, root, "hooks").valueStart, "PreToolUse").valueStart;
    const pre = expected.hooks.PreToolUse;
    const i = pre.findIndex(guardOnBashOnly);
    if (i === -1) {
      const group = { ...structuredClone(GUARD_HOOK), matcher: "PowerShell" };
      t = appendItems(t, list(), [group], style);
      pre.push(group);
    } else {
      const at = arrayAt(t, list()).items[i].start;
      const matcher = memberAt(t, at, "matcher");
      t = t.slice(0, matcher.valueStart) + JSON.stringify(GUARD_HOOK.matcher) + t.slice(matcher.valueEnd);
      pre[i].matcher = GUARD_HOOK.matcher;
      const only = arrayAt(t, memberAt(t, at, "hooks").valueStart).items[0].start;
      // Exactly what 3.3.0 wrote; a command somebody changed is theirs.
      if (pre[i].hooks[0].command === GUARD_COMMAND_330) {
        const command = memberAt(t, only, "command");
        t = t.slice(0, command.valueStart) + JSON.stringify(GUARD_HOOK.hooks[0].command) + t.slice(command.valueEnd);
        pre[i].hooks[0].command = GUARD_HOOK.hooks[0].command;
      }
      if (!own(pre[i].hooks[0], "onFailure")) {
        t = insertMember(t, only, "onFailure", "block", style);
        pre[i].hooks[0].onFailure = "block";
      }
    }
    steps.push(t);
  }

  // The text edit is trusted only once the parser agrees it is exactly the intended merge.
  if (!isDeepStrictEqual(JSON.parse(t), expected)) {
    throw new Error(`merging into ${SETTINGS_REL} produced something other than the intended entries — nothing was written`);
  }
  return { text: bom + t, steps: steps.map((s) => bom + s), added, addedAsk, kept, hook: outdated ? "updated" : wired ? "kept" : hook ? "added" : "not asked" };
}
