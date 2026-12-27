// fleet.test.js — `cortex fleet status` and `cortex fleet deliver` (#713), and exceptions (#714).
//
// Real git throughout: bare repositories on disk stand behind `https://github.com/acme/<name>` through
// git's own `insteadOf`, so the addresses are the ones a team writes and nothing reaches the network.
// `gh` is a stand-in named by GH_PATH that keeps its pull requests in a file and logs every call. What
// "changes nothing" means is a fingerprint of every remote and the source, never one symptom.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { entryHash, mergeHooks } from "../lib/fleet-hooks.js";
import { deliveredProblems, fleetDeliver, fleetProblems, fleetStatus, readSetup } from "../lib/fleet.js";
import { policyFor } from "../../core/profile.js";
import { tempDir } from "./tmp.js";

const CLI = fileURLToPath(new URL("../cortex.js", import.meta.url));
const TODAY = "2027-01-15";
const HOOK = (command) => ({ matcher: "Bash", hooks: [{ type: "command", command }] });
const settings = (hooks) => `${JSON.stringify({ hooks }, null, 2)}\n`;

const GH = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const dir = process.env.GH_FAKE_DIR;
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i < 0 ? null : args[i + 1]; };
appendFileSync(dir + "/calls.log", args.slice(0, 2).join(" ") + " " + opt("--repo") + "\\n");
const file = dir + "/prs.json";
const prs = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
if (args[1] === "list") {
  const state = opt("--state");
  console.log(JSON.stringify(prs.filter((p) => p.repo === opt("--repo") && (state === "all" || p.state === "OPEN") && (!opt("--head") || p.headRefName === opt("--head")))));
} else if (args[1] === "create") {
  if (process.env.GH_FAKE_FAIL) { console.error("HTTP 502"); process.exit(1); }
  const pr = { repo: opt("--repo"), number: prs.length + 1, state: "OPEN", headRefName: opt("--head"), base: opt("--base"), isCrossRepository: false, body: readFileSync(0, "utf8") };
  pr.url = "https://" + pr.repo + "/pull/" + pr.number;
  writeFileSync(file, JSON.stringify([...prs, pr]));
  console.log(pr.url);
} else process.exit(9);
`;

/** A world: a setup source, bare remotes, a fake gh, and the environment that joins them. */
function world() {
  const base = tempDir("cortex-fleet-test-");
  const remotes = join(base, "remotes");
  const ghDir = join(base, "gh");
  for (const d of [remotes, ghDir]) mkdirSync(d);
  writeFileSync(join(base, "gh.mjs"), GH);
  const config = join(base, "gitconfig");
  const slash = (p) => p.replace(/\\/g, "/");
  writeFileSync(config, `[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[url "${slash(remotes)}/"]\n\tinsteadOf = https://github.com/acme/\n`);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GH_PATH: join(base, "gh.mjs"), GH_FAKE_DIR: ghDir, HOME: base, USERPROFILE: base };
  for (const k of ["CORTEX_PROFILE", "CORTEX_PII", "CORTEX_DENYLIST", "CORTEX_DESTINATIONS", "CORTEX_ROOT", "AI_OS_ROOT"]) delete env[k];
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString();
  const write = (dir, files) => {
    for (const [rel, body] of Object.entries(files)) {
      const abs = join(dir, rel);
      if (body === null) { rmSync(abs); continue; }
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
  };
  const commit = (dir, files, message = "change") => {
    write(dir, files);
    git(dir, "add", "-Af");
    git(dir, "commit", "-qm", message, "--allow-empty");
  };
  const w = {
    base, env, git, commit, source: join(base, "source"), url: (n) => `https://github.com/acme/${n}`,
    remote: (n) => join(remotes, `${n}.git`),
    repo(name, files) {
      const work = join(base, `seed-${name}`);
      mkdirSync(work);
      git(work, "init", "-q");
      commit(work, files, "init");
      git(base, "clone", "-q", "--bare", work, w.remote(name));
      git(work, "remote", "add", "origin", w.remote(name));
      return w;
    },
    /** Commit to a repository's default branch, as a person would. */
    push(name, files) {
      const work = join(base, `seed-${name}`);
      git(work, "pull", "-q", "origin", "main");
      commit(work, files);
      git(work, "push", "-q", "origin", "main");
    },
    release(tag, files) { commit(w.source, files, tag); git(w.source, "tag", tag); },
    prs: () => (existsSync(join(ghDir, "prs.json")) ? JSON.parse(readFileSync(join(ghDir, "prs.json"), "utf8")) : []),
    setPr(i, state) { const all = w.prs(); all[i].state = state; writeFileSync(join(ghDir, "prs.json"), JSON.stringify(all)); },
    calls: () => (existsSync(join(ghDir, "calls.log")) ? readFileSync(join(ghDir, "calls.log"), "utf8").trim().split("\n") : []),
    merge(name, branch) { git(w.remote(name), "update-ref", "refs/heads/main", `refs/heads/${branch}`); },
    show: (name, ref, path) => git(w.remote(name), "show", `${ref}:${path}`),
    has: (name, ref, path) => spawnSync("git", ["cat-file", "-e", `${ref}:${path}`], { cwd: w.remote(name), env }).status === 0,
    refs: (name) => git(w.remote(name), "for-each-ref", "--format=%(refname) %(objectname)"),
    status: (tag, extra = {}) => fleetStatus(readSetup(w.source, { tag }), { policy: policyFor("home"), env, today: TODAY, ...extra }),
    deliver: (tag, extra = {}) => fleetDeliver(readSetup(w.source, { tag }), { policy: policyFor("home"), env, today: TODAY, ...extra }).repositories,
    /** Deliver one repository from a one-repository list and merge the pull request. */
    settle(tag, ...names) {
      w.deliver(tag);
      for (const n of names) w.merge(n, `chore/cortex-${tag}`);
      w.prs().forEach((_, i) => w.setPr(i, "MERGED"));
    },
    cli: (args, more = {}) => spawnSync(process.execPath, [CLI, "fleet", ...args], { cwd: w.source, env: { ...env, ...more }, encoding: "utf8" }),
  };
  mkdirSync(w.source);
  git(w.source, "init", "-q");
  return w;
}

const list = (w, ...names) => JSON.stringify({ format: 1, repositories: names.map(w.url) });

function fingerprint(root) {
  const h = createHash("sha256");
  const walk = (dir) => {
    for (const n of readdirSync(dir).sort()) {
      const p = join(dir, n);
      h.update(p);
      if (lstatSync(p).isDirectory()) walk(p); else h.update(readFileSync(p));
    }
  };
  walk(root);
  return h.digest("hex");
}

const RULE = "shared/.claude/rules/testing.md";
const SKILL = "shared/.claude/skills/deploy/SKILL.md";
const SCRIPT = "shared/.claude/hooks/check.sh";
const state = (row) => Object.fromEntries(row.items.map((i) => [i.path, i.state]));

/** Three repositories: `api` on v1.1.0, `web` on v1.0.0, `ops` with nothing delivered. */
function threeAtDifferentVersions() {
  const w = world();
  w.repo("web", { "README.md": "web\n" }).repo("api", { "README.md": "api\n" }).repo("ops", { "README.md": "ops\n" });
  w.release("v1.0.0", { "fleet.json": list(w, "web"), [RULE]: "one\n" });
  w.settle("v1.0.0", "web");
  w.release("v1.1.0", { "fleet.json": list(w, "api"), [RULE]: "two\n", [SKILL]: "deploy\n" });
  w.settle("v1.1.0", "api");
  w.commit(w.source, { "fleet.json": list(w, "api", "web", "ops") });
  return w;
}

test("status reports three repositories at different versions, and changes nothing", () => {
  const w = threeAtDifferentVersions();
  w.git(w.remote("web"), "branch", "chore/cortex-v1.1.0");
  const all = w.prs();
  const open = { repo: "github.com/acme/web", number: 9, state: "OPEN", headRefName: "chore/cortex-v1.1.0", isCrossRepository: false, url: "https://github.com/acme/web/pull/9" };
  writeFileSync(join(w.env.GH_FAKE_DIR, "prs.json"), JSON.stringify([...all, open,
    { ...open, number: 10, headRefName: "feature/x" }, { ...open, number: 11, isCrossRepository: true }]));
  const watched = [w.source, join(w.base, "remotes")];
  const before = watched.map(fingerprint);
  const temps = () => readdirSync(dirname(w.base)).filter((n) => /^cortex-fleet-[^t]/.test(n)).length;
  const tempsBefore = temps();

  const [api, web, ops] = w.status(null); // no tag named: the newest release

  assert.deepEqual([api.repository, api.state, api.version, api.items], ["github.com/acme/api", "current", "v1.1.0", []]);
  assert.deepEqual([web.state, web.version, state(web)], ["behind", "v1.0.0", { ".claude/rules/testing.md": "behind", ".claude/skills/deploy/SKILL.md": "missing" }]);
  assert.deepEqual([ops.state, ops.version, state(ops)], ["none", null, { ".claude/rules/testing.md": "missing", ".claude/skills/deploy/SKILL.md": "missing" }]);
  assert.deepEqual(web.prs, [{ number: 9, url: "https://github.com/acme/web/pull/9", branch: "chore/cortex-v1.1.0" }], "only this repository's own delivery branches");
  assert.deepEqual([api.prs, ops.prs], [[], []]);
  assert.deepEqual(watched.map(fingerprint), before, "status changed a remote or the source");
  assert.ok(temps() <= tempsBefore, "a clone was left behind");
  assert.ok(!w.calls().slice(-3).some((c) => c.startsWith("pr create")));
});

test("deliver opens pull requests only where needed, merges none, and a second run does nothing", () => {
  const w = threeAtDifferentVersions();
  const mains = ["api", "web", "ops"].map((n) => w.git(w.remote(n), "rev-parse", "main"));
  const first = w.deliver("v1.1.0");
  assert.deepEqual(first.map((r) => [r.result, r.error]), [["on-version", null], ["opened", null], ["opened", null]]);
  assert.deepEqual(["api", "web", "ops"].map((n) => w.git(w.remote(n), "rev-parse", "main")), mains, "a default branch moved");
  assert.equal(w.show("web", "chore/cortex-v1.1.0", ".claude/rules/testing.md"), "two\n");
  const record = JSON.parse(w.show("ops", "chore/cortex-v1.1.0", ".cortex/delivered.json"));
  assert.deepEqual([record.version, record.commit], ["v1.1.0", w.git(w.source, "rev-parse", "v1.1.0").trim()]);
  assert.deepEqual(w.prs().slice(-1).map((p) => [p.repo, p.base, p.headRefName]), [["github.com/acme/ops", "main", "chore/cortex-v1.1.0"]]);

  const refs = ["api", "web", "ops"].map(w.refs);
  const prs = w.prs().length;
  assert.deepEqual(w.deliver("v1.1.0").map((r) => r.result), ["on-version", "already-open", "already-open"]);
  assert.deepEqual(["api", "web", "ops"].map(w.refs), refs);
  assert.equal(w.prs().length, prs);

  // Merged by a person: on the version. Closed by a person: not asked again.
  w.merge("web", "chore/cortex-v1.1.0");
  w.setPr(prs - 2, "MERGED");
  w.setPr(prs - 1, "CLOSED");
  assert.deepEqual(w.deliver("v1.1.0").map((r) => r.result), ["on-version", "on-version", "declined"]);
  assert.equal(w.prs().length, prs);
  // An older tag is never delivered over a newer one.
  assert.deepEqual(w.deliver("v1.0.0").slice(0, 2).map((r) => r.result), ["ahead", "ahead"]);
});

test("a run that pushed and then failed to open the pull request is finished by the next one", () => {
  const w = world();
  w.repo("api", { "README.md": "x\n" }).release("v1.0.0", { "fleet.json": list(w, "api"), [RULE]: "one\n" });
  const [failed] = w.deliver("v1.0.0", { env: { ...w.env, GH_FAKE_FAIL: "1" } });
  assert.deepEqual([failed.result, /502/.test(failed.error)], ["failed", true]);
  const refs = w.refs("api");
  assert.match(refs, /chore\/cortex-v1\.0\.0/);
  assert.equal(w.deliver("v1.0.0")[0].result, "opened");
  assert.equal(w.refs("api"), refs, "the branch was pushed again");
});

test("a branch of that name holding something else is left alone, and one failure does not stop the rest", () => {
  const w = world();
  w.repo("api", { "README.md": "x\n" }).repo("web", { "README.md": "y\n" });
  w.git(w.remote("api"), "branch", "chore/cortex-v1.0.0");
  w.release("v1.0.0", { "fleet.json": list(w, "api", "gone", "web"), [RULE]: "one\n" });
  const refs = w.refs("api");
  const [api, gone, web] = w.deliver("v1.0.0");
  assert.match(api.error, /does not hold this delivery/);
  assert.equal(w.refs("api"), refs);
  assert.equal(gone.result, "failed");
  assert.equal(web.result, "opened");
  assert.equal(w.status("v1.0.0")[1].state, "unknown");
});

test("a changed file is replaced and named; an excepted one survives delivery, overdue or not", () => {
  const w = world();
  w.repo("api", { "README.md": "x\n" });
  w.release("v1.0.0", { "fleet.json": list(w, "api"), [RULE]: "one\n", [SKILL]: "deploy\n", "shared/.claude/rules/old.md": "old\n", "shared/.claude/rules/kept.md": "k\n" });
  w.settle("v1.0.0", "api");
  w.push("api", {
    ".claude/rules/testing.md": "ours\n", ".claude/skills/deploy/SKILL.md": "our deploy\n", ".claude/rules/kept.md": "edited\n",
    ".cortex/exceptions.json": JSON.stringify({ format: 1, exceptions: [{ item: ".claude/skills/deploy", reason: "Deploys by hand", owner: "api-team", review: "2027-01-01" }] }),
  });
  w.release("v1.1.0", { [RULE]: "two\n", [SKILL]: "deploy 2\n", "shared/.claude/rules/old.md": null, "shared/.claude/rules/kept.md": null });

  const want = { ".claude/rules/testing.md": "changed", ".claude/skills/deploy/SKILL.md": "excepted", ".claude/rules/old.md": "retired", ".claude/rules/kept.md": "left" };
  const [before] = w.status("v1.1.0");
  assert.deepEqual(state(before), want);
  assert.deepEqual(before.expired.map((e) => [e.item, e.owner]), [[".claude/skills/deploy", "api-team"]]);

  const [row] = w.deliver("v1.1.0");
  assert.equal(row.result, "opened", row.error);
  const at = "chore/cortex-v1.1.0";
  assert.equal(w.show("api", at, ".claude/skills/deploy/SKILL.md"), "our deploy\n", "the excepted file was replaced");
  assert.equal(w.show("api", at, ".claude/rules/testing.md"), "two\n");
  assert.equal(w.show("api", at, ".claude/rules/kept.md"), "edited\n");
  assert.equal(w.has("api", at, ".claude/rules/old.md"), false);
  const { body } = w.prs().at(-1);
  assert.match(body, /Replaces this repository's own version[^]*`\.claude\/rules\/testing\.md`/);
  assert.match(body, /Left alone by an exception[^]*owner api-team, review 2027-01-01 \(\*\*passed\*\*\)/);

  // A review date still ahead is not reported.
  assert.deepEqual(w.status("v1.1.0", { today: "2026-12-31" })[0].expired, []);
});

test("an exception with no owner, or a damaged record, stops that repository and nothing is pushed", () => {
  const w = world();
  const entry = { item: ".claude/rules/testing.md", reason: "r", review: "2027-03-01" };
  w.repo("api", { ".cortex/exceptions.json": JSON.stringify({ format: 1, exceptions: [entry] }) })
    .repo("web", { ".cortex/delivered.json": "{}" })
    .repo("ops", { ".claude/rules/testing.md/nested.md": "a directory\n" });
  w.release("v1.0.0", { "fleet.json": list(w, "api", "web", "ops"), [RULE]: "one\n" });
  const refs = ["api", "web", "ops"].map(w.refs);
  const rows = w.deliver("v1.0.0");
  assert.match(rows[0].error, /exception 1 .*has no owner/);
  assert.match(rows[1].error, /delivered\.json/);
  assert.match(rows[2].error, /is a directory there/);
  assert.deepEqual(["api", "web", "ops"].map(w.refs), refs);
  assert.match(w.status("v1.0.0")[0].error, /has no owner/);
  assert.equal(w.prs().length, 0);
});

test("hooks are merged into the team's settings.json, updated by the next version, and recorded for removal", () => {
  const w = world();
  const team = `{\n    "permissions": { "allow": ["Bash(npm test)"] },\n    "hooks": { "PreToolUse": [${JSON.stringify(HOOK("team.sh"))}] }\n}\n`;
  w.repo("api", { ".claude/settings.json": team, ".gitignore": ".claude/\n.cortex/\n" });
  w.release("v1.0.0", { "fleet.json": list(w, "api"), [SCRIPT]: "#!/bin/sh\nexit 0\n", "shared/.claude/settings.json": settings({ PreToolUse: [HOOK("check.sh")], Stop: [HOOK("stop.sh")] }) });
  w.git(w.source, "update-index", "--chmod=+x", SCRIPT);
  w.git(w.source, "commit", "-qm", "exec");
  w.git(w.source, "tag", "-f", "v1.0.0");
  w.settle("v1.0.0", "api");
  const one = w.show("api", "main", ".claude/settings.json");
  assert.ok(one.startsWith(team.slice(0, team.indexOf(', "hooks"') + 1 || 40)), "the team's own lines were reflowed");
  assert.deepEqual(JSON.parse(one).hooks, { PreToolUse: [HOOK("team.sh"), HOOK("check.sh")], Stop: [HOOK("stop.sh")] });
  assert.match(w.git(w.remote("api"), "ls-tree", "main", ".claude/hooks/check.sh"), /^100755/);
  assert.equal(JSON.parse(w.show("api", "main", ".cortex/edits.json")).files[".claude/settings.json"][0].by, "fleet");
  assert.deepEqual(w.status("v1.0.0")[0].items, []);

  w.release("v1.1.0", { "shared/.claude/settings.json": settings({ PreToolUse: [HOOK("check2.sh")] }) });
  w.settle("v1.1.0", "api");
  assert.deepEqual(JSON.parse(w.show("api", "main", ".claude/settings.json")).hooks, { PreToolUse: [HOOK("team.sh"), HOOK("check2.sh")], Stop: [] });
});

test("mergeHooks keeps the team's entry when it equals the source's, and refuses a file it cannot read", () => {
  const same = JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "s", type: "command" }] }] } });
  const wanted = { Stop: [{ hooks: [{ type: "command", command: "s" }] }] };
  assert.deepEqual(mergeHooks(same, wanted), { text: same, added: 0, removed: 0 });
  assert.match(mergeHooks("{ // comment\n}", wanted).problem, /not valid JSON/);
  assert.match(mergeHooks('{"hooks":[]}', wanted).problem, /not an object/);
  // An entry the team wrote is not taken out when the source drops one that never was delivered.
  assert.equal(mergeHooks(same, {}, { Stop: [entryHash({ other: 1 })] }).text, same);
});

test("a setup that would overwrite a team's own file, or carry a secret, is refused before any clone", () => {
  const w = world();
  w.repo("api", { "README.md": "x\n" });
  const bad = (path, body) => {
    w.release(`v0.0.${w.git(w.source, "tag").split("\n").length}`, { "fleet.json": list(w, "api"), [RULE]: "one\n", [path]: body });
    try { readSetup(w.source); } catch (e) { w.commit(w.source, { [path]: null }); return e.message; }
    return "accepted";
  };
  for (const p of ["CLAUDE.md", "AGENTS.md", ".gitignore", ".cortex/memory/2027-01-01.md", ".github/workflows/ci.yml", ".claude/settings.local.json"]) {
    assert.match(bad(`shared/${p}`, "x\n"), /cannot be delivered/, p);
  }
  assert.match(bad("shared/.claude/settings.json", JSON.stringify({ permissions: {} })), /hooks alone/);

  w.release("v1.0.0", { "fleet.json": list(w, "api"), [RULE]: `token: ${"gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}\n` });
  assert.throws(() => w.deliver("v1.0.0"), (e) => e.name === "RefusedWriteError");
  assert.throws(() => readSetup(w.source, { tag: "v9.9.9" }), /no tag v9\.9\.9/);
  assert.throws(() => readSetup(w.source, { tag: "--upload-pack=x" }), /cannot be used as a version/);
  assert.throws(() => readSetup(w.base), /not a git repository/);
});

test("fleet.json refuses a credential, a relative path, an option and a repeat, and never repeats the address", () => {
  const p = (...repositories) => fleetProblems({ format: 1, repositories }).join("; ");
  const secret = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  assert.equal(p("https://github.com/acme/api", "git@github.com:acme/web.git"), "");
  assert.match(p(`https://x:${secret}@github.com/acme/api`), /carries a credential/);
  assert.ok(!p(`https://x:${secret}@github.com/acme/api`).includes(secret));
  assert.match(p("../api"), /relative/);
  assert.match(p("--upload-pack=x"), /not a git address/);
  assert.match(p("ext::sh -c x"), /not a git address/);
  assert.match(p("https://github.com/acme/api", "git@github.com:Acme/api.git"), /listed twice/);
  assert.match(deliveredProblems({ format: 1, version: "v1", files: { "../x": "a".repeat(64) }, hooks: {} })[0], /not a delivered file/);
});

test("work reaches approved destinations only, and lab delivers nothing", () => {
  const w = world();
  w.repo("api", { "README.md": "x\n" }).release("v1.0.0", { "fleet.json": list(w, "api"), [RULE]: "one\n" });
  const refs = w.refs("api");
  assert.throws(() => w.deliver("v1.0.0", { policy: policyFor("lab") }), /lab profile sends nothing/);
  const work = { policy: policyFor("work") };
  const [refused] = w.deliver("v1.0.0", work);
  assert.match(refused.error, /refusing to reach github\.com\/acme\/api \(git remote\)/);
  assert.match(w.status("v1.0.0", work)[0].prsUnknown, /refusing to reach api\.github\.com/);
  assert.deepEqual(w.calls(), [], "gh was asked before the destination was");
  // git approved and the API not: the clone may happen, the pull request may not, and nothing is pushed.
  const allowed = join(w.base, "allowed");
  const env = { ...w.env, CORTEX_DESTINATIONS: allowed };
  writeFileSync(allowed, "git: github.com/acme\n");
  assert.match(w.deliver("v1.0.0", { ...work, env })[0].error, /api\.github\.com/);
  assert.equal(w.refs("api"), refs);
  writeFileSync(allowed, "git: github.com/acme\nhttps: api.github.com\n");
  assert.equal(w.deliver("v1.0.0", { ...work, env })[0].result, "opened");
});

test("the CLI: a dry run opens nothing, a misspelt flag is refused, and status and deliver print rows", () => {
  const w = world();
  w.repo("api", { "README.md": "x\n" }).release("v1.0.0", { "fleet.json": list(w, "api"), [RULE]: "one\n" });
  const refs = w.refs("api");
  const dry = w.cli(["deliver", "v1.0.0", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would open[^]*testing\.md: missing/);
  for (const args of [["deliver"], ["deliver", "v1.0.0", "--dryrun"], ["deliver", "--dry-run", "v1.0.0"], ["merge"], ["status", "--tag"]]) {
    const r = w.cli(args);
    assert.deepEqual([r.status, /usage: cortex fleet/.test(r.stderr)], [2, true], args.join(" "));
  }
  assert.equal(w.refs("api"), refs);
  assert.equal(w.prs().length, 0);
  const real = w.cli(["deliver", "v1.0.0", "--json"]);
  assert.equal(JSON.parse(real.stdout).repositories[0].result, "opened", real.stderr);
  const status = w.cli(["status"]);
  assert.match(status.stdout, /acme\/api: nothing delivered yet[^]*open delivery: https:\/\/github\.com\/acme\/api\/pull\/1[^]*Nothing was changed/);
  assert.equal(w.cli(["status"], { CORTEX_PROFILE: "works" }).status, 1);
});
