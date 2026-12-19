// delivery.test.js — `cortex check` and `cortex remove` on a real install (#717).
//
// The issue's two promises, made executable: install then remove leaves the tree byte-identical, and
// a stamped file the team edited is reported by `check` and kept by `remove`. Every install step runs
// the real CLI a ritual runs (cortex-index, cortex-stamps stamp, cortex-guards, cortex-shared-plugin,
// cortex-section --append, cortex-setup), as a subprocess — this package never imports index/. The
// tree is compared by fingerprint, every file's bytes and every directory, never by one symptom.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { tempDir } from "./tmp.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const CLI = join(REPO, "mcp", "cortex.js");
const tool = (...p) => join(REPO, ...p);

const ENV = { ...process.env };
for (const k of ["CORTEX_PROFILE", "CORTEX_SOURCE", "CORTEX_ROOT", "AI_OS_ROOT", "CORTEX_HOME"]) delete ENV[k];

const node = (args, cwd) => spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: ENV });
const cortex = (root, ...args) => node([CLI, ...args, "--target", root], root);

function fixture(files) {
  const root = tempDir("cortex-delivery-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty");
  return root;
}

/** Every path under root but .git: a directory as `dir/`, a file as its sha256. */
function fingerprint(root) {
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      if (!rel && name === ".git") continue;
      const p = rel ? `${rel}/${name}` : name;
      if (lstatSync(join(root, p)).isDirectory()) { out.push(`${p}/`); walk(p); }
      else out.push(`${p} ${createHash("sha256").update(readFileSync(join(root, p))).digest("hex")}`);
    }
  };
  walk("");
  return out;
}

const ok = (r, what) => assert.equal(r.status, 0, `${what}: ${r.stdout}\n${r.stderr}`);

/** The install a full /setup-repo pass makes through its CLIs. */
function install(root, { other = true } = {}) {
  ok(node([tool("index", "cortex-index.mjs"), "."], root), "index");
  ok(node([tool("index", "cortex-stamps.mjs"), "stamp", ".", "REVIEW.md", "loop/REVIEW.md", "--value", "NIT_CAP=3", "--value", "OUT_OF_SCOPE=", "--value", "DO_NOT_REPORT="], root), "stamp REVIEW.md");
  ok(node([tool("index", "cortex-guards.mjs"), ".", "--write", "--hook"], root), "guards");
  ok(node([tool("index", "cortex-shared-plugin.mjs"), ".", "--write"], root), "team plugin");
  const block = join(tempDir("cortex-block-"), "verification.md");
  writeFileSync(block, "## Verifying your work\n\nRun `npm test` before saying done.\n");
  ok(node([tool("index", "cortex-section.mjs"), ".", "--append", "CLAUDE.md", "--from", block], root), "append");
  if (other) ok(node([tool("tools", "cortex-setup.mjs"), "--agents", "gemini", "--repo", root, "--write"], root), "other agents");
}

const BASE = {
  "package.json": JSON.stringify({ name: "app", scripts: { test: "node --test" } }, null, 2) + "\n",
  ".env": "API_KEY=x\n",
  "AGENTS.md": "# App\n\nThe team's brief.\n",
  "CLAUDE.md": "@AGENTS.md\r\n", // a CRLF checkout
  ".gitignore": "node_modules/\r\ndist/", // CRLF, and no final newline
  ".claude/settings.json": '{\n  "permissions": {\n    "allow": ["Bash(npm test)"]\n  },\n  "env": { "TEAM": "1" }\n}\n',
  "src/index.js": "export const x = 1;\n",
};

test("install then remove leaves the tree byte-identical, and the team's own lines survive", () => {
  const root = fixture(BASE);
  const before = fingerprint(root);
  install(root);
  const installed = fingerprint(root);
  assert.notDeepEqual(installed, before, "the install wrote something");
  assert.match(readFileSync(join(root, ".claude/settings.json"), "utf8"), /Bash\(npm test\)[\s\S]*Bash\(git push --force \*\)[\s\S]*cortex@cortex/);

  const check = cortex(root, "check");
  ok(check, "check on a fresh install");
  assert.match(check.stdout, /^matches$/m);

  const dry = cortex(root, "remove");
  ok(dry, "dry run");
  assert.match(dry.stdout, /Nothing was changed/);
  assert.deepEqual(fingerprint(root), installed, "without --write nothing is touched");

  const rm = cortex(root, "remove", "--write");
  ok(rm, "remove --write");
  assert.deepEqual(fingerprint(root), before, `the tree is as it was before the install\n${rm.stdout}`);
});

test("safe-to-run's writes, its removals included, are recorded, checked and taken out exactly", () => {
  const pkg = JSON.stringify({ name: "app", scripts: { test: "node --test", lint: "eslint .", build: "tsc -p ." } }, null, 2) + "\n";
  const root = fixture({ ...BASE, "package.json": pkg });
  const before = fingerprint(root);
  install(root, { other: false });
  const safe = (...a) => ok(node([tool("index", "cortex-safe-to-run.mjs"), ".", "--write", ...a], root), `safe-to-run --write ${a.join(" ")}`);
  safe();
  // Striking npm test removes the team's own exact entry for it, and --log adds a hook and a script.
  safe("--drop", "npm test");
  safe("--log");
  const settings = readFileSync(join(root, ".claude/settings.json"), "utf8");
  assert.match(settings, /Bash\(npm run lint\)/);
  assert.doesNotMatch(settings, /Bash\(npm test\)/);
  assert.match(readFileSync(join(root, "CLAUDE.md"), "utf8"), /### Safe to run/);

  const edits = JSON.parse(readFileSync(join(root, ".cortex/edits.json"), "utf8"));
  assert.ok(edits.files["CLAUDE.md"].some((e) => e.by === "safe-to-run"), "the CLAUDE.md list is recorded");
  assert.ok(edits.files[".claude/settings.json"].some((e) => e.by === "safe-to-run"), "the allow entries are recorded");
  const recorded = JSON.stringify(edits.files[".claude/settings.json"].flatMap((e) => e.hunks));
  assert.ok(!recorded.includes("TEAM"), "no hunk copies the team's own keys into the record");

  const check = cortex(root, "check");
  ok(check, "check after safe-to-run");
  assert.match(check.stdout, /^matches$/m);
  const rm = cortex(root, "remove", "--write");
  ok(rm, "remove --write");
  assert.deepEqual(fingerprint(root), before, `the tree is as it was, the team's Bash(npm test) back in place\n${rm.stdout}`);
});

test("a hand-edited stamped file is reported by check and kept by remove; the rest is removed", () => {
  const root = fixture(BASE);
  const before = fingerprint(root);
  install(root, { other: false });
  const review = join(root, "REVIEW.md");
  const edited = readFileSync(review, "utf8") + "\nOur own rule.\n";
  writeFileSync(review, edited);

  const check = cortex(root, "check");
  assert.equal(check.status, 1, check.stdout);
  assert.match(check.stdout, /REVIEW\.md — was edited after Cortex wrote it/);
  assert.doesNotMatch(check.stdout, /^matches$/m);
  assert.equal(JSON.parse(cortex(root, "check", "--json").stdout).files.find((f) => f.path === "REVIEW.md").state, "edited");

  const rm = cortex(root, "remove", "--write");
  assert.equal(rm.status, 1, rm.stdout);
  assert.match(rm.stdout, /kept\s+REVIEW\.md — it was edited after Cortex stamped it/);
  assert.equal(readFileSync(review, "utf8"), edited, "the team's edit is kept, byte for byte");
  const left = JSON.parse(readFileSync(join(root, ".cortex/stamps.json"), "utf8"));
  assert.deepEqual(Object.keys(left.files), ["REVIEW.md"], "the record now holds only what was kept");
  const now = fingerprint(root).filter((p) => !p.startsWith("REVIEW.md ") && !p.startsWith(".cortex"));
  assert.deepEqual(now, before.filter((p) => !p.startsWith(".cortex")), "everything else is as it was");
});

test("check names drift in a merged file; remove leaves that file alone and names Cortex's lines", () => {
  const root = fixture(BASE);
  install(root, { other: false });
  const settings = join(root, ".claude/settings.json");
  const drifted = readFileSync(settings, "utf8").replace('"env": {', '"model": "x",\n  "env": {');
  writeFileSync(settings, drifted);

  const check = cortex(root, "check");
  assert.equal(check.status, 1);
  assert.match(check.stdout, /\.claude\/settings\.json — changed after Cortex last wrote to it \(merged by guards, team-plugin, changed\)/);

  const rm = cortex(root, "remove", "--write");
  assert.equal(rm.status, 1);
  assert.equal(readFileSync(settings, "utf8"), drifted, "a merged file changed since is never modified");
  assert.match(rm.stdout, /Cortex added these, to take out by hand:[\s\S]*Bash\(git push --force \*\)/);
  // The hook script the kept settings still runs is kept too.
  assert.ok(existsSync(join(root, ".claude/hooks/guard-irreversible.sh")));
  assert.match(rm.stdout, /kept\s+\.claude\/hooks\/guard-irreversible\.sh — \.claude\/settings\.json still runs it/);
});

test("a kept shared file can be finished: take Cortex's lines out, clear its entry as told, run again", () => {
  const root = fixture(BASE);
  install(root, { other: false });
  const settings = join(root, ".claude/settings.json");
  writeFileSync(settings, readFileSync(settings, "utf8").replace('"env": {', '"model": "x",\n  "env": {'));
  const rm = cortex(root, "remove", "--write");
  assert.equal(rm.status, 1);
  const told = rm.stdout.match(/delete "\.claude\/settings\.json" from "files" in \.cortex\/edits\.json/);
  assert.ok(told, `the person is told how to finish once the lines are out\n${rm.stdout}`);

  // The person takes Cortex's lines out by hand, keeping their own, then does what the message says.
  const cleaned = BASE[".claude/settings.json"].replace('"env": {', '"model": "x",\n  "env": {');
  writeFileSync(settings, cleaned);
  const edits = JSON.parse(readFileSync(join(root, ".cortex/edits.json"), "utf8"));
  delete edits.files[".claude/settings.json"];
  writeFileSync(join(root, ".cortex/edits.json"), JSON.stringify(edits, null, 2) + "\n");
  const again = cortex(root, "remove", "--write");
  ok(again, "the second run finishes");
  assert.equal(readFileSync(settings, "utf8"), cleaned, "the file is left as the person made it");
  assert.ok(!existsSync(join(root, ".cortex")), "nothing of Cortex's is left");
});

test("a stamped script still run by a hand-merged hook entry is kept", () => {
  const root = fixture({ ...BASE });
  ok(node([tool("index", "cortex-stamps.mjs"), "stamp", ".", ".claude/hooks/protected-paths.sh", "loop/protected-paths.sh", "--value", "PROTECTED_PATTERNS="], root), "stamp");
  const settings = join(root, ".claude/settings.json");
  writeFileSync(settings, readFileSync(settings, "utf8").replace('"env"', '"hooks": { "PreToolUse": [{ "matcher": "Edit", "hooks": [{ "type": "command", "command": "bash .claude/hooks/protected-paths.sh || exit 2" }] }] },\n  "env"'));
  const rm = cortex(root, "remove", "--write");
  assert.equal(rm.status, 1);
  assert.ok(existsSync(join(root, ".claude/hooks/protected-paths.sh")), "deleting it would block every edit");
  // The entry is one /setup-repo's model merged by hand: the message says so, and claims no record it does not have.
  assert.match(rm.stdout, /protected-paths\.sh — \.claude\/settings\.json still runs it[^\n]*merged by hand/);
});

test("a hook block merged by hand into a recorded settings file is named as that, not as someone's edit", () => {
  const root = fixture(BASE);
  install(root, { other: false });
  ok(node([tool("index", "cortex-stamps.mjs"), "stamp", ".", ".claude/hooks/protected-paths.sh", "loop/protected-paths.sh", "--value", "PROTECTED_PATTERNS="], root), "stamp");
  const settings = join(root, ".claude/settings.json");
  const text = readFileSync(settings, "utf8");
  // What /setup-repo step 7 has the model do: merge the hooks block by hand, with no record of it.
  writeFileSync(settings, text.replace('"PreToolUse": [', '"PreToolUse": [{ "matcher": "Edit", "hooks": [{ "type": "command", "command": "bash .claude/hooks/protected-paths.sh || exit 2" }] }, '));
  const rm = cortex(root, "remove");
  assert.match(rm.stdout, /keep\s+\.claude\/settings\.json — [^\n]*block merged by hand/);
  assert.doesNotMatch(rm.stdout, /someone's edit/);
  assert.match(rm.stdout, /keep\s+\.claude\/hooks\/protected-paths\.sh — \.claude\/settings\.json still runs it[^\n]*changed after Cortex's last recorded write/);
});

test("a stamped script that a kept agent file runs from its frontmatter is kept", () => {
  const root = fixture(BASE);
  const stamp = (path, template) => ok(node([tool("index", "cortex-stamps.mjs"), "stamp", ".", path, template], root), `stamp ${path}`);
  stamp(".claude/agents/tester.md", "team/tester.md");
  stamp(".claude/hooks/test-paths.sh", "team/test-paths.sh");
  const tester = join(root, ".claude/agents/tester.md");
  writeFileSync(tester, readFileSync(tester, "utf8") + "\nOur own note.\n");

  const rm = cortex(root, "remove", "--write");
  assert.equal(rm.status, 1, rm.stdout);
  assert.ok(existsSync(tester), "the edited agent file is kept");
  assert.ok(existsSync(join(root, ".claude/hooks/test-paths.sh")), "deleting the script would make the kept Tester's hook fail on every edit");
  assert.match(rm.stdout, /kept\s+\.claude\/hooks\/test-paths\.sh — \.claude\/agents\/tester\.md still runs it/);

  // Once the agent file goes, the script is Cortex's to take out again.
  rmSync(tester);
  const again = cortex(root, "remove", "--write");
  ok(again, "a second run finishes");
  assert.ok(!existsSync(join(root, ".claude/hooks/test-paths.sh")));
});

test("no record: check says so and exits 2, remove changes nothing; adopted files are never deleted", () => {
  const root = fixture({ ...BASE, "REVIEW.md": "# Review\n" });
  const before = fingerprint(root);
  const check = cortex(root, "check");
  assert.equal(check.status, 2);
  assert.match(check.stdout, /No record of what Cortex delivered here/);
  assert.equal(cortex(root, "remove", "--write").status, 2);
  assert.deepEqual(fingerprint(root), before);

  ok(node([tool("index", "cortex-stamps.mjs"), "adopt", "."], root), "adopt");
  const rm = cortex(root, "remove", "--write");
  assert.match(rm.stdout, /kept\s+REVIEW\.md — it was adopted from before the record/);
  assert.equal(readFileSync(join(root, "REVIEW.md"), "utf8"), "# Review\n");
});

test("a file stamped with --force over the team's own is kept, never deleted, until theirs is back", () => {
  const root = fixture({ ...BASE, "REVIEW.md": "# Our review\n\nThe team's own rules.\n" });
  ok(node([tool("index", "cortex-stamps.mjs"), "stamp", ".", "REVIEW.md", "loop/REVIEW.md", "--value", "NIT_CAP=3", "--value", "OUT_OF_SCOPE=", "--value", "DO_NOT_REPORT=", "--force"], root), "stamp --force");
  const stamped = readFileSync(join(root, "REVIEW.md"), "utf8");
  assert.ok(!JSON.stringify(JSON.parse(readFileSync(join(root, ".cortex/edits.json"), "utf8"))).includes("The team's own rules"), "the record holds hashes, never the team's text");

  const check = JSON.parse(cortex(root, "check", "--json").stdout);
  assert.ok(!check.merged.some((m) => m.path === "REVIEW.md"), "a replaced file is a stamped file, not a merge");

  const rm = cortex(root, "remove", "--write");
  assert.equal(rm.status, 1, rm.stdout);
  assert.equal(readFileSync(join(root, "REVIEW.md"), "utf8"), stamped, "deleting it would leave nothing where the team's file was");
  assert.match(rm.stdout, /kept\s+REVIEW\.md — [^\n]*--force/);

  // The team puts its own file back: removal sees that and finishes, touching nothing.
  writeFileSync(join(root, "REVIEW.md"), "# Our review\n\nThe team's own rules.\n");
  const again = cortex(root, "remove", "--write");
  ok(again, "a second run finishes");
  assert.equal(readFileSync(join(root, "REVIEW.md"), "utf8"), "# Our review\n\nThe team's own rules.\n");
  assert.ok(!existsSync(join(root, ".cortex/edits.json")) && !existsSync(join(root, ".cortex/stamps.json")));
});

test("a stamp record with no edit record is not a clean match: earlier merged lines are not recorded", () => {
  const root = fixture(BASE);
  install(root, { other: false });
  // What an install made before the edit record looks like: the stamps, and no .cortex/edits.json.
  rmSync(join(root, ".cortex/edits.json"));
  const check = cortex(root, "check");
  assert.equal(check.status, 1, check.stdout);
  assert.doesNotMatch(check.stdout, /^matches$/m);
  assert.match(check.stdout, /no \.cortex\/edits\.json/i);
  assert.match(check.stdout, /not recorded/);
  const json = JSON.parse(cortex(root, "check", "--json").stdout);
  assert.equal(json.matches, false);
  assert.equal(json.editsMissing, true);
});

test("a damaged record is refused with exit 2 and nothing is touched", () => {
  const root = fixture(BASE);
  install(root, { other: false });
  writeFileSync(join(root, ".cortex/edits.json"), "{ not json");
  const before = fingerprint(root);
  for (const args of [["check"], ["remove", "--write"]]) {
    const r = cortex(root, ...args);
    assert.equal(r.status, 2, `${args}: ${r.stdout}`);
    assert.match(r.stderr, /edits\.json/);
  }
  assert.deepEqual(fingerprint(root), before);
});

test("a worktree under .claude/worktrees/ does not keep the main checkout's hook script", () => {
  const root = fixture(BASE);
  ok(node([tool("index", "cortex-stamps.mjs"), "stamp", ".", ".claude/hooks/test-paths.sh", "team/test-paths.sh"], root), "stamp");
  // A worktree is a whole checkout, holding its own copy of settings that name the same script.
  mkdirSync(join(root, ".claude/worktrees/x/.claude"), { recursive: true });
  writeFileSync(join(root, ".claude/worktrees/x/.claude/settings.json"), '{ "hooks": { "PreToolUse": [{ "hooks": [{ "type": "command", "command": "bash .claude/hooks/test-paths.sh" }] }] } }\n');
  const rm = cortex(root, "remove", "--write");
  assert.ok(!existsSync(join(root, ".claude/hooks/test-paths.sh")), `a worktree's file runs its own copy, not this one\n${rm.stdout}`);
});
