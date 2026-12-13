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
//   - a PreToolUse Bash hook, `guard-irreversible.sh`. A Bash rule matches the command as written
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
// Deterministic: no clock, no network.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appendItems, insertMember, memberAt, skipWs, textStyle } from "../../core/json-text.js";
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
]);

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

/** The PreToolUse group that runs the hook, as the template writes it. */
export const GUARD_HOOK = Object.freeze({
  matcher: "Bash",
  hooks: [{ type: "command", command: `bash "\${CLAUDE_PROJECT_DIR}/${GUARD_SCRIPT_REL}" || exit 2` }],
});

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
    const pkg = JSON.parse(read(root, "package.json") ?? "null");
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
    return evidence ? [{ id: g.id, label: g.label, evidence, deny: [...g.deny] }] : [];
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
  if (own(doc, "hooks") && !isObject(doc.hooks)) throw wrong("hooks", "an object");
  if (isObject(doc.hooks) && own(doc.hooks, "PreToolUse") && !Array.isArray(doc.hooks.PreToolUse)) throw wrong("hooks.PreToolUse", "an array");
  return {
    deny: isObject(doc.permissions) && Array.isArray(doc.permissions.deny) ? doc.permissions.deny : [],
    pre: isObject(doc.hooks) && Array.isArray(doc.hooks.PreToolUse) ? doc.hooks.PreToolUse : [],
  };
}

// Whether a matcher selects the Bash tool: absent, empty or `*` match everything; otherwise the docs'
// matcher is a tool name or a regex over tool names.
function matchesBash(matcher) {
  if (matcher === undefined || matcher === null || matcher === "" || matcher === "*") return true;
  if (typeof matcher !== "string") return false;
  try {
    return new RegExp(`^(?:${matcher})$`).test("Bash");
  } catch {
    return matcher === "Bash";
  }
}

/** Whether a PreToolUse list already runs the guard on Bash, whatever separators its path is written with. */
export function guardWired(pre) {
  return (Array.isArray(pre) ? pre : []).some(
    (g) =>
      matchesBash(g?.matcher) &&
      (Array.isArray(g?.hooks) ? g.hooks : []).some(
        (h) => typeof h?.command === "string" && h.command.replace(/\\+/g, "/").includes(GUARD_SCRIPT_REL),
      ),
  );
}

/**
 * `{ settings: "absent" | "ok" | "unreadable", problem, wanted, missing, hookWired, script, stacks, served }`
 * for this repo. `missing` lists the wanted deny entries the file lacks. `served` is every one of them
 * there, and — only where the hook is wired, since the hook is the developer's own yes/no — its script
 * on disk: a hook naming a missing script blocks every Bash call. `hookBroken` names that case.
 */
export function guardsStatus(root, index = null) {
  const wanted = wantedDeny(root, index);
  const stacks = detectedStacks(root, index);
  const script = existsSync(join(root, ...GUARD_SCRIPT_REL.split("/")));
  const text = read(root, SETTINGS_REL);
  const base = { wanted, stacks, script };
  if (text === null) {
    return { ...base, settings: "absent", problem: null, missing: [...wanted], hookWired: false, hookBroken: false, served: false };
  }
  try {
    const { deny, pre } = shapeOf(parseSettings(text));
    const missing = wanted.filter((d) => !deny.includes(d));
    const hookWired = guardWired(pre);
    const hookBroken = hookWired && !script;
    return { ...base, settings: "ok", problem: null, missing, hookWired, hookBroken, served: missing.length === 0 && !hookBroken };
  } catch (e) {
    if (e.code !== "settings_unreadable") throw e;
    return { ...base, settings: "unreadable", problem: e.message, missing: [], hookWired: false, hookBroken: false, served: false };
  }
}

// --- the merge ----------------------------------------------------------------------------------------

/**
 * Merge `deny` (default: the base list), and the guard hook when `{ hook: true }`, into a
 * `.claude/settings.json` text (`null` when there is no file). Returns `{ text, added, kept, hook }`,
 * with `added` and `kept` as deny entries and `hook` one of "added", "kept" (already wired) or "not
 * asked". Throws `SettingsUnreadable` for a file it will not write into. Pure: the caller writes
 * `text`, and only when something was added.
 */
export function mergeGuards(text, { deny = BASE_DENY, hook = false } = {}) {
  const wanted = [...new Set(deny)];
  if (text === null || text === undefined) {
    const doc = { permissions: { deny: wanted } };
    if (hook) doc.hooks = { PreToolUse: [structuredClone(GUARD_HOOK)] };
    return { text: JSON.stringify(doc, null, 2) + "\n", added: wanted, kept: [], hook: hook ? "added" : "not asked" };
  }

  const doc = parseSettings(text);
  const shape = shapeOf(doc);
  const added = wanted.filter((d) => !shape.deny.includes(d));
  const kept = wanted.filter((d) => shape.deny.includes(d));
  const wired = guardWired(shape.pre);

  const bom = text.startsWith("﻿") ? "﻿" : "";
  let t = text.slice(bom.length);
  const root = skipWs(t, 0);
  const style = textStyle(t, root);
  const expected = structuredClone(doc);

  if (added.length) {
    const perm = memberAt(t, root, "permissions");
    if (!perm) {
      t = insertMember(t, root, "permissions", { deny: added }, style);
      expected.permissions = { deny: added };
    } else {
      const list = memberAt(t, perm.valueStart, "deny");
      if (!list) {
        t = insertMember(t, perm.valueStart, "deny", added, style);
        expected.permissions.deny = added;
      } else {
        t = appendItems(t, list.valueStart, added, style);
        expected.permissions.deny.push(...added);
      }
    }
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
  }

  // The text edit is trusted only once the parser agrees it is exactly the intended merge.
  if (!isDeepStrictEqual(JSON.parse(t), expected)) {
    throw new Error(`merging into ${SETTINGS_REL} produced something other than the intended entries — nothing was written`);
  }
  return { text: bom + t, added, kept, hook: wired ? "kept" : hook ? "added" : "not asked" };
}
