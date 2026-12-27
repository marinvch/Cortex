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
import { BASE_DENY, GUARD_HOOK, GUARD_SCRIPT_REL, MCP_ASK, gitBash, gitBashMissing, guardsStatus, mergeGuards, powershellTwin, wantedDeny } from "../lib/guards.mjs";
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
  assert.deepEqual(t.permissions.ask, [...MCP_ASK]);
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
  assert.match(GUARD_HOOK.hooks[0].command, /^bash "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/guard-irreversible\.sh" \|\| exit 2 # .*Git for Windows/);
  // Both shell tools: where PowerShell is on, Claude Code on Windows routes shell commands through it,
  // and a hook that matches only Bash never fires there.
  assert.equal(GUARD_HOOK.matcher, "Bash|PowerShell");
  // `|| exit 2` covers a crash or a missing script; only onFailure covers a timeout.
  assert.equal(GUARD_HOOK.hooks[0].onFailure, "block");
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
  const wired = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: 'bash "%CLAUDE_PROJECT_DIR%\\.claude\\hooks\\guard-irreversible.sh"', onFailure: "continue" }] }] } });
  assert.equal(mergeGuards(wired, { hook: true }).hook, "kept");
  assert.equal(mergeGuards(wired).hook, "kept", "a hook already wired is reported, never removed, and an onFailure somebody chose is kept");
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
  assert.match(r.e.why, /every shell call is blocked/);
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

// --- PowerShell, and a repo an earlier release stamped -------------------------------------------

test("every Bash deny rule has a PowerShell rule for the same action, on the base list and on each stack's", () => {
  const root = repo({ "main.tf": 'resource "x" "y" {}\n', "manage.py": "import django\n", "bin/rails": "#!ruby\n", "prisma/schema.prisma": "model A { id Int @id }\n" });
  const wanted = wantedDeny(root);
  const bash = wanted.filter((d) => d.startsWith("Bash("));
  assert.ok(bash.length > 15, "the fixture detects every stack");
  for (const d of bash) {
    // PowerShell deletes with Remove-Item (`rm`, `ri`, `del` and `rd` are its aliases, and a rule for
    // the cmdlet matches them), so an rm rule's counterpart names the same target, not the same text.
    const rm = /^Bash\(rm -rf (.+)\)$/.exec(d);
    if (!rm) { assert.ok(wanted.includes(powershellTwin(d)), `${d} has a PowerShell twin`); continue; }
    if (rm[1].includes("*")) continue; // Claude Code itself denies Remove-Item on a trailing wildcard, in every mode
    for (const t of [`PowerShell(Remove-Item ${rm[1]} *)`, `PowerShell(Remove-Item * ${rm[1]})`]) assert.ok(wanted.includes(t), `${d} → ${t}`);
  }
});

const denied = (command) => BASE_DENY.some((r) => r.startsWith("PowerShell(") && bashRuleMatches(r.replace(/^PowerShell/, "Bash"), command));

test("the PowerShell deny rules refuse root, home, the repo and .git with the flags on either side, and leave a build directory alone", () => {
  for (const t of ["/", "~", ".", "..", ".git"]) {
    assert.ok(denied(`Remove-Item -Recurse -Force ${t}`), t);
    assert.ok(denied(`Remove-Item ${t} -Recurse -Force`), t);
    assert.ok(denied(`Remove-Item -Force -Recurse -Path ${t}`), t);
  }
  for (const c of ["Remove-Item -Recurse -Force node_modules", "Remove-Item ./dist -Recurse", "Remove-Item .gitignore", "git push origin main", "git reset --soft HEAD~1"]) {
    assert.ok(!denied(c), `${c} runs`);
  }
  for (const c of ["git push --force", "git push -f origin main", "git reset --hard HEAD~1", "git clean -fdx"]) assert.ok(denied(c), c);
});

// What 3.3.0 wrote: Bash rules only, and a hook on Bash with no onFailure.
const DENY_330 = BASE_DENY.filter((d) => !d.startsWith("PowerShell("));
const HOOK_330 = { matcher: "Bash", hooks: [{ type: "command", command: `bash "\${CLAUDE_PROJECT_DIR}/${GUARD_SCRIPT_REL}" || exit 2` }] };

test("a repo 3.3.0 stamped reopens the row, and --write alone brings the rules and the hook up to date", () => {
  for (const hook of [false, true]) {
    const old = JSON.stringify({ model: "opus", permissions: { deny: DENY_330 }, ...(hook ? { hooks: { PreToolUse: [HOOK_330] } } : {}) }, null, 2) + "\n";
    const script = "#!/usr/bin/env bash\nexit 0\n";
    const root = repo({ ".claude/settings.json": old, ...(hook ? { [GUARD_SCRIPT_REL]: script } : {}) });
    assert.equal(row(loopPlan(root, null)).bucket, "missing");
    const r = run(root, "--write");
    assert.equal(r.status, 0, r.stderr);
    const s = settingsOf(root);
    assert.deepEqual(s.permissions.deny, [...DENY_330, ...BASE_DENY.filter((d) => !DENY_330.includes(d))], "nothing twice, nothing lost");
    assert.equal(s.model, "opus");
    assert.deepEqual(s.hooks, hook ? { PreToolUse: [GUARD_HOOK] } : undefined, "the hook is updated where it was taken, and never added where it was not");
    assert.equal(row(loopPlan(root, null)).bucket, "present");
    if (hook) {
      assert.equal(readFileSync(join(root, GUARD_SCRIPT_REL), "utf8"), script, "a script Cortex has no record of is not written over");
      assert.match(r.stdout, /guard-irreversible\.sh was left as it is/);
    }
    const once = fingerprint(root);
    assert.equal(run(root, "--write").status, 0);
    assert.deepEqual(fingerprint(root), once, "a second run changes nothing");
  }
});

test("a hook that covers Bash among other things gets a PowerShell group beside it, and its own group is not touched", () => {
  const theirs = { matcher: "Bash|WebFetch", hooks: [{ type: "command", command: "bash ours.sh" }, { ...HOOK_330.hooks[0], onFailure: "continue" }] };
  const m = mergeGuards(JSON.stringify({ hooks: { PreToolUse: [theirs] } }, null, 2));
  assert.equal(m.hook, "updated");
  const pre = JSON.parse(m.text).hooks.PreToolUse;
  assert.deepEqual(pre[0], theirs);
  assert.deepEqual(pre[1], { ...GUARD_HOOK, matcher: "PowerShell" });
  assert.equal(mergeGuards(m.text).hook, "kept");
});

test("upgrading what 3.3.0 merged keeps the record exact: cortex remove gives back the bytes from before Cortex", async () => {
  const { writeTracked } = await import("../../core/edit-record.js");
  const { recordStamp, writeStamps } = await import("../lib/stamps.mjs");
  const before = '{\r\n  "model": "opus"\r\n}\r\n';
  const root = repo({ ".claude/settings.json": before });
  const old = JSON.stringify({ model: "opus", permissions: { deny: DENY_330 }, hooks: { PreToolUse: [HOOK_330] } }, null, 2).replace(/\n/g, "\r\n") + "\r\n";
  writeTracked(root, ".claude/settings.json", old, { before, by: "guards", version: "3.3.0" });
  mkdirSync(join(root, ".claude/hooks"), { recursive: true });
  const script = "#!/usr/bin/env bash\n# as 3.3.0 wrote it\n";
  writeFileSync(join(root, GUARD_SCRIPT_REL), script);
  writeStamps(root, recordStamp(null, { path: GUARD_SCRIPT_REL, template: "loop/guard-irreversible.sh", version: "3.3.0", templateText: script, fileText: script, values: {} }));

  const r = run(root, "--write");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Stamped again \.claude\/hooks\/guard-irreversible\.sh/, "an untouched script moves with the hook that runs it");
  assert.deepEqual(settingsOf(root).hooks.PreToolUse, [GUARD_HOOK]);
  const { applyRemoval, planRemoval } = await import("../../core/delivery.js");
  applyRemoval(root, planRemoval(root));
  assert.equal(readFileSync(join(root, ".claude/settings.json"), "utf8"), before);
  assert.ok(!existsSync(join(root, GUARD_SCRIPT_REL)));
});
// --- GitHub's MCP tools, which no shell rule sees ---------------------------------------------------

test("a repository or a file deleted through any MCP server is denied, and merging or pushing through one asks only on a yes of its own", () => {
  assert.deepEqual(BASE_DENY.filter((d) => d.startsWith("mcp__")), ["mcp__*__delete_repository", "mcp__*__delete_file"]);
  assert.deepEqual([...MCP_ASK], ["mcp__*__merge_pull_request", "mcp__*__push_files", "mcp__*__create_or_update_file", "mcp__*__actions_run_trigger"]);
  const root = repo({ ".claude/settings.json": '{ "permissions": { "ask": ["Bash(npm publish *)"] } }\n' });
  const plain = run(root, "--write");
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(settingsOf(root).permissions.ask, ["Bash(npm publish *)"], "no ask rule without --ask-mcp");
  assert.match(plain.stdout, /--ask-mcp/, "and the output says it can be had");
  assert.equal(row(loopPlan(root, null)).bucket, "present", "declining the ask rules leaves the row served");
  const asked = run(root, "--write", "--ask-mcp");
  assert.equal(asked.status, 0, asked.stderr);
  assert.deepEqual(settingsOf(root).permissions.ask, ["Bash(npm publish *)", ...MCP_ASK]);
  assert.match(asked.stdout, /waits for an answer/, "it says what an unattended session does");
  const once = fingerprint(root);
  assert.equal(run(root, "--write", "--ask-mcp").status, 0);
  assert.deepEqual(fingerprint(root), once);
  assert.equal(run(root, "--ask-mcp").status, 1, "--ask-mcp without --write is a bad argument");
});

test("the ask rules merge into every shape of file, and one that is not an array is refused", () => {
  for (const text of [null, "{}\n", '{ "permissions": {} }\n', '{ "permissions": { "deny": [] } }\n']) {
    const m = mergeGuards(text, { ask: MCP_ASK });
    const p = JSON.parse(m.text).permissions;
    assert.deepEqual([p.deny, p.ask], [[...BASE_DENY], [...MCP_ASK]], String(text));
    assert.deepEqual(m.addedAsk, [...MCP_ASK]);
    assert.equal(m.steps.at(-1), m.text);
  }
  const root = repo({ ".claude/settings.json": '{"permissions": {"ask": "Bash(x)"}}' });
  const before = fingerprint(root);
  assert.equal(run(root, "--write", "--ask-mcp").status, 2);
  assert.deepEqual(fingerprint(root), before);
});

test("cortex remove takes the ask rules out again and gives back the bytes from before", async () => {
  const before = '{\n  "permissions": { "ask": ["Bash(npm publish *)"] }\n}\n';
  const root = repo({ ".claude/settings.json": before });
  assert.equal(run(root, "--write", "--ask-mcp").status, 0);
  const { applyRemoval, planRemoval } = await import("../../core/delivery.js");
  applyRemoval(root, planRemoval(root));
  assert.equal(readFileSync(join(root, ".claude/settings.json"), "utf8"), before);
});

// --- Windows without Git Bash -----------------------------------------------------------------------

// Claude Code runs a shell-form hook in PowerShell there, where `bash` is not found, and the hook
// blocks every call it matches. So the hook is not written from a machine that cannot run it.
test("Git Bash is found where Claude Code is told it is, in its install folders and beside git, and WSL's bash is not it", () => {
  const win = (files, env = {}) => gitBash({ platform: "win32", env, exists: (p) => files.includes(p.replace(/\\/g, "/")) });
  const PF = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local" };
  assert.ok(win(["C:/Program Files/Git/bin/bash.exe"], PF));
  assert.ok(win(["C:/Users/dev/AppData/Local/Programs/Git/bin/bash.exe"], PF), "a per-user install");
  assert.ok(win(["D:/tools/bash.exe"], { CLAUDE_CODE_GIT_BASH_PATH: "D:\\tools\\bash.exe" }), "the path Claude Code is given");
  assert.equal(win([], { CLAUDE_CODE_GIT_BASH_PATH: "D:\\gone\\bash.exe" }), null);
  assert.ok(win(["D:/Git/cmd/git.exe", "D:/Git/bin/bash.exe"], { Path: "C:\\Windows;D:\\Git\\cmd" }), "beside a git on the PATH, whatever its case");
  assert.equal(win(["C:/Windows/System32/bash.exe"], { PATH: "C:\\Windows\\System32" }), null, "WSL's launcher");
  assert.equal(win([], {}), null);
  assert.equal(gitBashMissing({ platform: "win32", env: {}, exists: () => false }), true);
  for (const platform of ["linux", "darwin"]) assert.equal(gitBashMissing({ platform, env: {}, exists: () => false }), false, platform);
});

test("--hook on a Windows machine with no Git Bash is refused with nothing written, and the deny rules still go in", { skip: process.platform !== "win32" && "reads this machine as Windows" }, () => {
  const root = repo({ ".env": "A=1\n" });
  const before = fingerprint(root);
  const bare = { SystemRoot: process.env.SystemRoot, PATH: "C:\\Windows\\System32", TEMP: process.env.TEMP, TMP: process.env.TMP };
  const go = (...args) => spawnSync(process.execPath, [CLI, root, ...args], { encoding: "utf8", env: bare });
  const r = go("--write", "--hook");
  assert.equal(r.status, 4, r.stdout + r.stderr);
  assert.match(r.stderr, /Git for Windows/);
  assert.match(r.stderr, /CLAUDE_CODE_GIT_BASH_PATH/);
  assert.deepEqual(fingerprint(root), before);
  assert.equal(go("--write").status, 0);
});

// With Bash alone in the matcher, a machine that has only the PowerShell tool never runs the hook. Adding
// PowerShell there would block every shell call of the person who ran a plain --write.
test("a plain --write on a Windows machine with no Git Bash does not extend a 3.3.0 hook to PowerShell", { skip: process.platform !== "win32" && "reads this machine as Windows" }, () => {
  const old = { matcher: "Bash", hooks: [{ type: "command", command: `bash "\${CLAUDE_PROJECT_DIR}/${GUARD_SCRIPT_REL}" || exit 2` }] };
  const root = repo({ ".claude/settings.json": JSON.stringify({ hooks: { PreToolUse: [old] } }, null, 2) + "\n", [GUARD_SCRIPT_REL]: "#!/usr/bin/env bash\nexit 0\n" });
  const bare = { SystemRoot: process.env.SystemRoot, PATH: "C:\\Windows\\System32", TEMP: process.env.TEMP, TMP: process.env.TMP };
  const go = (...args) => spawnSync(process.execPath, [CLI, root, ...args], { encoding: "utf8", env: bare });
  assert.match(go().stdout, /no Git Bash/, "the report does not promise that --write extends it");
  const r = go("--write");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(settingsOf(root).hooks.PreToolUse, [old]);
  assert.match(r.stdout, /no Git Bash/, "and says why");
  assert.ok(settingsOf(root).permissions.deny.includes("mcp__*__delete_file"), "the deny rules still go in");
  const merged = mergeGuards(readFileSync(join(root, ".claude/settings.json"), "utf8"));
  assert.equal(merged.hook, "updated", "a machine that has it extends the hook");
});

test("the loop waits with every hook row on a Windows machine with no Git Bash, and says what it needs", () => {
  const root = repo({ "package-lock.json": "{}", "package.json": JSON.stringify({ scripts: { test: "node --test", lint: "eslint ." } }) });
  const index = { files: [{ path: "src/a.js" }], stats: { files: 1 } };
  const ids = ["hooks", "task-tests", "stop-check"];
  const find = (plan, bucket) => plan[bucket].filter((e) => ids.includes(e.id));
  assert.equal(find(loopPlan(root, index, { gitBashMissing: false }), "missing").length, 3);
  const waiting = find(loopPlan(root, index, { gitBashMissing: true }), "blocked");
  assert.deepEqual(waiting.map((e) => e.id), ids);
  for (const e of waiting) assert.match(e.needs.join(" "), /Git for Windows/, e.id);
  const row = loopPlan(root, index, { gitBashMissing: false }).missing.find((e) => e.id === "hooks");
  assert.match(row.effect, /every edit is blocked/, "the offer says what it asks of a teammate on Windows");
});
