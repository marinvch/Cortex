// guards.test.mjs — the guards row (#729): deny rules and a hook for actions that cannot be undone.
//
// The row's promise is a file fact the loop reads back, written by one CLI that merges and refuses.
// These tests run that CLI against real temp repos and read the result the way Claude Code and the
// loop would: the settings must parse and hold every entry, the row must read as served, and the
// claude-setup finding about an unguarded .env must clear. A refusal must leave the tree exactly as
// it was, which is checked by fingerprinting every file, not by looking for one symptom.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { tempDir } from "./tmp.mjs";
import { BASE_DENY, GUARD_HOOK, GUARD_SCRIPT_REL, guardsStatus, mergeGuards, wantedDeny } from "../lib/guards.mjs";
import { loopPlan, readLoopState } from "../lib/loop.mjs";
import { buildIndex } from "../lib/build.mjs";
import { claudeSetupFindings } from "../lib/claude-setup.mjs";

delete process.env.CORTEX_PROFILE;

const CLI = fileURLToPath(new URL("../cortex-guards.mjs", import.meta.url));
const TEMPLATE = fileURLToPath(new URL("../../templates/loop/settings.guards.json", import.meta.url));

function repo(files = {}) {
  const root = tempDir("cortex-guards-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

const run = (root, ...args) => spawnSync(process.execPath, [CLI, root, ...args], { encoding: "utf8" });
const settingsOf = (root) => JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
const row = (plan) => {
  for (const bucket of ["missing", "present", "blocked"]) {
    const e = plan[bucket].find((x) => x.id === "guards");
    if (e) return { bucket, e };
  }
  return null;
};
const envFinding = (root, index = { files: [] }) =>
  claudeSetupFindings(index, root).find((f) => f.kind === "claude-setup/env-file-readable");

function fingerprint(root, rel = "") {
  return readdirSync(join(root, rel), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const at = rel ? `${rel}/${e.name}` : e.name;
      return e.isDirectory() ? [[at + "/"], ...fingerprint(root, at)] : [[at, readFileSync(join(root, at), "base64")]];
    });
}

// --- one source for what is stamped ---------------------------------------------------------------

test("the template and the code hold the same deny list and the same hook", () => {
  const t = JSON.parse(readFileSync(TEMPLATE, "utf8"));
  assert.deepEqual(t.permissions.deny, [...BASE_DENY]);
  assert.deepEqual(t.hooks.PreToolUse, [GUARD_HOOK]);
  assert.deepEqual(Object.keys(t).sort(), ["//", "hooks", "permissions"]);
  // The entries the issue names. `Bash(rm -rf /)` is not one of them any more: it refused
  // `rm -rf node_modules` every day, so only catastrophic targets are denied (below).
  for (const d of ["Read(./.env)", "Read(./.env.*)", "Bash(git push --force *)", "Bash(git push -f *)", "Bash(git push --force-with-lease *)",
    "Bash(git reset --hard *)", "Bash(git clean -f*)"]) {
    assert.ok(BASE_DENY.includes(d), d);
  }
  assert.ok(!BASE_DENY.includes("Bash(rm -rf *)"));
});

// The Bash rule matching the permissions page describes: text before the first `*` as written, `*`
// any text, and a trailing ` *` that is the rule's only wildcard also matching the bare command.
function bashRuleMatches(rule, command) {
  const m = /^Bash\((.*)\)$/.exec(rule);
  if (!m) return false;
  const spec = m[1];
  const re = new RegExp(`^${spec.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  if (re.test(command)) return true;
  return spec.endsWith(" *") && spec.indexOf("*") === spec.length - 1 && command === spec.slice(0, -2);
}
const deniedByRules = (command) => BASE_DENY.some((r) => bashRuleMatches(r, command));

test("the .env templates are carved back out, after the rule they carve from", () => {
  const at = (d) => BASE_DENY.indexOf(d);
  for (const d of ["Read(!./.env.example)", "Read(!./.env.sample)", "Read(!./.env.template)"]) {
    assert.ok(at(d) > at("Read(./.env.*)"), `${d} comes after Read(./.env.*): a ! rule carves only from the rules before it`);
  }
});

test("the deny rules leave a build directory alone and refuse the catastrophic targets", () => {
  for (const c of ["rm -rf node_modules", "rm -rf dist", "rm -rf build", "rm -rf ./coverage"]) assert.ok(!deniedByRules(c), `${c} runs`);
  for (const c of ["rm -rf /", "rm -rf ~", "rm -rf .", "rm -rf ..", "rm -rf .git", "rm -rf /*", "rm -rf ~/*"]) assert.ok(deniedByRules(c), `${c} is denied`);
  // The matcher agrees with the page's own examples.
  assert.ok(bashRuleMatches("Bash(git push --force *)", "git push --force"));
  assert.ok(!bashRuleMatches("Bash(git push --force *)", "git -C . push --force"));
});

test("a committed .env below the root gets a rule of its own, and the finding clears", () => {
  const root = repo({ "apps/web/.env": "A=1\n", "apps/web/.env.example": "A=\n", "src/a.js": "export const a = 1;\n" });
  // The CLI reads the index from disk, as it does once /setup-repo has indexed the repo.
  const built = spawnSync(process.execPath, [fileURLToPath(new URL("../cortex-index.mjs", import.meta.url)), root], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const index = buildIndex(root);
  assert.ok(guardsStatus(root, index).wanted.includes("Read(./apps/web/.env)"));
  assert.ok(!guardsStatus(root, index).wanted.some((d) => d.includes(".env.example") && !d.startsWith("Read(!")), "a template gets no rule");
  assert.match(envFinding(root, index).evidence[0], /needs Read\(\.\/apps\/web\/\.env\)/);
  assert.equal(run(root, "--write").status, 0);
  assert.ok(settingsOf(root).permissions.deny.includes("Read(./apps/web/.env)"));
  assert.equal(envFinding(root, index), undefined);
  assert.equal(row(loopPlan(root, index)).bucket, "present");
  // Run through bash, quoted, and blocking when the script crashes — as every other loop hook is.
  assert.match(GUARD_HOOK.hooks[0].command, /^bash "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/guard-irreversible\.sh" \|\| exit 2$/);
  assert.equal(GUARD_HOOK.matcher, "Bash");
});

// --- the fixture the issue names --------------------------------------------------------------------

test("a repo with .env and package.json: the row is missing, the stamp lands, the row is served and the finding clears", () => {
  const root = repo({ ".env": "API_KEY=x\n", "package.json": JSON.stringify({ name: "app", scripts: { test: "node --test" } }) });
  assert.equal(row(loopPlan(root, null)).bucket, "missing");
  const before = envFinding(root);
  assert.ok(before, "a .env with no Read deny rule is a finding");
  assert.deepEqual(before.evidence, [".env — no Read deny rule in .claude/settings.json covers it"]);

  const r = run(root, "--write");
  assert.equal(r.status, 0, r.stderr);
  const denyOnly = settingsOf(root);
  for (const d of BASE_DENY) assert.ok(denyOnly.permissions.deny.includes(d), `${d} is denied`);
  assert.equal(denyOnly.hooks, undefined, "no hook without --hook: it would stop a /ship watch");
  assert.ok(!existsSync(join(root, GUARD_SCRIPT_REL)) && !existsSync(join(root, ".cortex", "stamps.json")), "and no script, no stamp record");
  assert.ok(existsSync(join(root, ".cortex", "edits.json")), "the merge is recorded, so removal can undo it (#717)");
  assert.match(r.stdout, /\/ship or \/steward watch from starting/, "the output says what the hook would cost");
  assert.equal(row(loopPlan(root, null)).bucket, "present", "the deny entries serve the row; the hook is a yes/no of its own");
  assert.equal(envFinding(root), undefined, "the finding clears once the deny rules exist");

  // The hook, on its own yes.
  const h = run(root, "--write", "--hook");
  assert.equal(h.status, 0, h.stderr);
  const settings = settingsOf(root);
  assert.deepEqual(settings.permissions.deny, denyOnly.permissions.deny, "nothing added twice");
  assert.deepEqual(settings.hooks.PreToolUse, [GUARD_HOOK]);
  assert.ok(existsSync(join(root, GUARD_SCRIPT_REL)), "the hook script landed");
  assert.equal(readFileSync(join(root, GUARD_SCRIPT_REL), "utf8"), readFileSync(new URL("../../templates/loop/guard-irreversible.sh", import.meta.url), "utf8").replace(/\r\n/g, "\n"));
  assert.ok(JSON.parse(readFileSync(join(root, ".cortex/stamps.json"), "utf8")).files[GUARD_SCRIPT_REL], "and is recorded, so a later release can update it");

  assert.equal(row(loopPlan(root, null)).bucket, "present");
  assert.equal(envFinding(root), undefined, "the finding clears once the deny rules exist");
  // Everything the row wrote passes the checker it is graded by.
  assert.deepEqual(claudeSetupFindings(buildIndex(root), root).map((f) => f.kind), []);

  // A second run adds nothing and changes nothing.
  const once = fingerprint(root);
  const again = run(root, "--write", "--hook");
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Nothing to add/);
  assert.deepEqual(fingerprint(root), once);
});

test("a gitignored .env, which the index never lists, is still found and still cleared", () => {
  const root = repo({ ".gitignore": ".env\n.env.*\n", ".env.local": "TOKEN=x\n", "src/a.js": "export const a = 1;\n" });
  execFileSync("git", ["init", "-q"], { cwd: root });
  const index = buildIndex(root);
  assert.ok(!index.files.some((f) => f.path.startsWith(".env")), "the walker skipped it, as git does");
  assert.deepEqual(envFinding(root, index)?.evidence, [".env.local — no Read deny rule in .claude/settings.json covers it"]);
  assert.equal(run(root, "--write").status, 0);
  assert.equal(envFinding(root, buildIndex(root)), undefined);
});

// --- merge, never replace ---------------------------------------------------------------------------

test("existing settings are merged into: every other byte stays, deny and PreToolUse are appended to", () => {
  const original =
    '{\n    "model": "opus",\n    "permissions": {\n        "allow": ["Bash(npm test)"],\n        "deny": [\n            "Read(./secrets/**)"\n        ]\n    },\n' +
    '    "hooks": {\n        "PreToolUse": [\n            {\n                "matcher": "Edit|Write",\n                "hooks": [{ "type": "command", "command": "bash x.sh" }]\n            }\n        ]\n    }\n}\n';
  const root = repo({ ".claude/settings.json": original });
  assert.equal(run(root, "--write", "--hook").status, 0);
  const text = readFileSync(join(root, ".claude/settings.json"), "utf8");
  const s = JSON.parse(text);
  assert.equal(s.model, "opus");
  assert.deepEqual(s.permissions.allow, ["Bash(npm test)"]);
  assert.deepEqual(s.permissions.deny, ["Read(./secrets/**)", ...BASE_DENY]);
  assert.equal(s.hooks.PreToolUse.length, 2);
  assert.equal(s.hooks.PreToolUse[0].matcher, "Edit|Write");
  assert.deepEqual(s.hooks.PreToolUse[1], GUARD_HOOK);
  // The file's own four-space indent, and the untouched lines are the same bytes.
  assert.ok(text.includes('\n            "Read(./.env)"'), "appended at the existing items' indent");
  assert.ok(text.startsWith('{\n    "model": "opus",\n    "permissions": {\n        "allow": ["Bash(npm test)"],'));
});

test("an entry already there is kept and not added twice; a CRLF file stays CRLF", () => {
  const original = '{\r\n  "permissions": { "deny": ["Bash(rm -rf /)"] }\r\n}\r\n';
  assert.equal(mergeGuards(original).hook, "not asked");
  const merged = mergeGuards(original, { hook: true });
  assert.deepEqual(merged.kept, ["Bash(rm -rf /)"]);
  assert.equal(merged.added.length, BASE_DENY.length - 1);
  assert.equal(merged.hook, "added");
  const deny = JSON.parse(merged.text).permissions.deny;
  assert.equal(deny.filter((d) => d === "Bash(rm -rf /)").length, 1);
  assert.ok(!/[^\r]\n/.test(merged.text), "no bare LF in a CRLF file");
  // A hook already wired, written with Windows separators, counts.
  const wired = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'bash "%CLAUDE_PROJECT_DIR%\\.claude\\hooks\\guard-irreversible.sh"' }] }] } });
  assert.equal(mergeGuards(wired, { hook: true }).hook, "kept");
  assert.equal(mergeGuards(wired).hook, "kept", "a hook already wired is reported, never removed");
  // A hook on another matcher does not run for Bash, so it does not count.
  const elsewhere = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "bash .claude/hooks/guard-irreversible.sh" }] }] } });
  assert.equal(mergeGuards(elsewhere, { hook: true }).hook, "added");
});

// --- refuse, and write nothing ---------------------------------------------------------------------

test("settings that do not parse, or hold the wrong shape, are refused with nothing written", () => {
  for (const bad of ["{ not json", "[]", '{"permissions": []}', '{"permissions": {"deny": "Bash(rm -rf /)"}}', '{"hooks": {"PreToolUse": {}}}']) {
    const root = repo({ ".env": "A=1\n", ".claude/settings.json": bad });
    const before = fingerprint(root);
    const r = run(root, "--write");
    assert.equal(r.status, 2, `${bad}: ${r.stdout}`);
    assert.match(r.stderr, /Nothing was written/);
    assert.deepEqual(fingerprint(root), before, `${bad}: no script, no stamp record, no settings change`);
    const plan = loopPlan(root, null);
    assert.equal(row(plan).bucket, "blocked", "the row waits on a file it can read, and says so");
    assert.match(row(plan).e.needs.join(" "), /parses as JSON/);
  }
});

test("a guard script Cortex did not write is refused with exit 3, and settings.json is left alone", () => {
  const root = repo({ [GUARD_SCRIPT_REL]: "#!/usr/bin/env bash\n# ours\n" });
  const before = fingerprint(root);
  const r = run(root, "--write", "--hook");
  assert.equal(r.status, 3, r.stderr);
  assert.deepEqual(fingerprint(root), before);
  assert.equal(run(root, "--write", "--hook", "--force").status, 0, "--force is the developer's yes");
  const st = guardsStatus(root);
  assert.ok(st.served && st.hookWired && st.script);
  assert.equal(run(root, "--write", "--force").status, 1, "--force without --hook is a bad argument");
});

test("a hook wired to a script that is not there holds the row open and says every Bash call is blocked", () => {
  const root = repo({ ".claude/settings.json": mergeGuards(null, { hook: true }).text });
  const r = row(loopPlan(root, null));
  assert.equal(r.bucket, "missing");
  assert.match(r.e.why, /every Bash call is blocked/);
  assert.equal(run(root, "--write", "--hook").status, 0);
  assert.equal(row(loopPlan(root, null)).bucket, "present");
});

test("a stack the index finds in a subdirectory is denied by the CLI as the loop expects", () => {
  const root = repo({ "infra/main.tf": 'resource "x" "y" {}\n', "backend/manage.py": "import django\n", "src/a.js": "export const a = 1;\n" });
  const built = spawnSync(process.execPath, [fileURLToPath(new URL("../cortex-index.mjs", import.meta.url)), root], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const index = buildIndex(root);
  assert.ok(guardsStatus(root, index).wanted.includes("Bash(terraform destroy *)"), "the index is the witness for infra/main.tf");
  assert.equal(row(loopPlan(root, index)).bucket, "missing");
  assert.equal(run(root, "--write").status, 0);
  assert.ok(settingsOf(root).permissions.deny.includes("Bash(terraform destroy *)"));
  assert.equal(row(loopPlan(root, index)).bucket, "present", "the CLI read the same index the loop did");
});

test("without --write it reports and writes nothing", () => {
  const root = repo({ ".env": "A=1\n" });
  const before = fingerprint(root);
  const r = run(root);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--write would add/);
  assert.deepEqual(fingerprint(root), before);
  const json = JSON.parse(run(root, "--json").stdout);
  assert.equal(json.settings, "absent");
  assert.deepEqual(json.missing, [...BASE_DENY]);
});

// --- stacks ------------------------------------------------------------------------------------------

test("a stack's reset is denied only where the stack is detected", () => {
  assert.deepEqual(wantedDeny(repo({ "package.json": "{}" })), [...BASE_DENY]);
  const cases = [
    [{ "prisma/schema.prisma": "model A { id Int @id }\n" }, "Bash(npx prisma migrate reset *)"],
    [{ "package.json": JSON.stringify({ devDependencies: { prisma: "^5" } }) }, "Bash(prisma migrate reset *)"],
    [{ "main.tf": 'resource "x" "y" {}\n' }, "Bash(terraform destroy *)"],
    [{ "bin/rails": "#!/usr/bin/env ruby\n" }, "Bash(rails db:drop *)"],
    [{ "manage.py": "import django\n" }, "Bash(python manage.py flush *)"],
  ];
  for (const [files, entry] of cases) {
    const root = repo(files);
    assert.ok(wantedDeny(root).includes(entry), `${Object.keys(files)[0]} → ${entry}`);
    assert.equal(run(root, "--write").status, 0);
    assert.ok(settingsOf(root).permissions.deny.includes(entry));
    assert.match(row(loopPlan(root, null)).e.why, /detected/);
  }
  // The index is a second witness: a stack it lists counts with nothing on disk.
  const s = readLoopState(repo(), { files: [], stack: { languages: [], frameworks: ["django"], data: [], services: [], test: [], delivery: [], manifests: [] } });
  assert.ok(s.guards.wanted.includes("Bash(django-admin flush *)"));
});

// --- the hooks row is not served by the guard -----------------------------------------------------

test("the guard's hook block alone does not make the hooks row served", () => {
  const root = repo({ "package-lock.json": "{}" });
  assert.equal(run(root, "--write", "--hook").status, 0);
  const plan = loopPlan(root, { files: [{ path: "src/a.js" }], stats: { files: 1 } });
  const hooks = plan.missing.find((e) => e.id === "hooks");
  assert.ok(hooks, `hooks should still be missing: ${JSON.stringify(plan.present.map((e) => e.id))}`);
});
