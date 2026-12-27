// Two links out of a spec or a plan: a criterion to its test (#737), and the plan to the intent it was
// built on (#738). Git decides the second, so its fixtures are real repositories.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { builtOn, staleReport, traceCriteria } from "../lib/plans.mjs";
import { buildIndex } from "../lib/build.mjs";
import { tempDir } from "./tmp.mjs";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = (script, ...a) => spawnSync(process.execPath, [join(INDEX, script), ...a], { encoding: "utf8" });
const put = (root, p, body) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};
const git = (root, ...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (root, message) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "--short", "HEAD");
};
function repo(files) {
  const root = tempDir("cortex-plans-");
  git(root, "init", "-q");
  for (const [p, body] of Object.entries(files)) put(root, p, body);
  return root;
}

const PLAN = "# Login\n\n- AC-login-1: a wrong password is refused\n- AC-login-2: five tries lock the account\n- AC-login-10: the lock ends after an hour\n";

test("three criteria, two of them named by a test: the third is reported, and so is an ID nobody defined", () => {
  const root = repo({
    "docs/plans/login.md": PLAN,
    "src/login.js": "export const a = 1; // AC-login-10\n",
    "test/login.test.js": 'test("AC-login-1 refuses", () => {});\n// ac-login-2\ntest("AC-signup-4", () => {});\n',
  });
  const t = traceCriteria(root, buildIndex(root));
  assert.deepEqual(t.uncovered, [{ id: "AC-login-10", at: "docs/plans/login.md:5", tests: [] }], "a comment in the code is not a test");
  assert.deepEqual(t.undefined, [{ id: "AC-signup-4", at: ["test/login.test.js:3"] }]);
  assert.deepEqual(t.criteria.map((c) => c.id), ["AC-login-1", "AC-login-2", "AC-login-10"]);

  const out = cli("cortex-trace.mjs", root);
  assert.equal(out.status, 0, "advisory");
  assert.match(out.stdout, /2 of 3[\s\S]*No test names:\n {2}AC-login-10 {2}docs\/plans\/login\.md:5[\s\S]*AC-signup-4/);
  assert.equal(cli("cortex-trace.mjs", root, "--strict").status, 1);
  assert.deepEqual(JSON.parse(cli("cortex-trace.mjs", root, "--json").stdout), t);
});

test("a plan with no IDs gives one line", () => {
  const root = repo({ "docs/plans/a.md": "# A\n\n- it works\n", "test/a.test.js": "x\n" });
  assert.match(cli("cortex-trace.mjs", root).stdout, /^No traceable criteria: [^\n]+\n$/);
});

test("what is not an ID, and what is an example", () => {
  const root = repo({
    "docs/specs/a.md": "AC-<slug>-<n>, AC-12, MAC-a-1, AC-a-1b, AC-a-1-b\n```\n- AC-example-1: x\n```\nAC-real-thing-3.\n",
    "intent/idea.md": "AC-idea-1\n",
  });
  assert.deepEqual(traceCriteria(root, buildIndex(root)).criteria.map((c) => c.id), ["AC-idea-1", "AC-real-thing-3"]);
});

test("a plan built on A is stale with A..B once the intent changes in B", () => {
  const root = repo({ "intent/login.md": "one\n", "intent/other.md": "x\n" });
  const a = commit(root, "A");
  put(root, "docs/plans/login.md", `# Plan\n\nBuilt on: intent/login.md @ ${a}\n`);
  put(root, "docs/specs/other.md", `# Spec\n\n**Built on:** \`intent/other.md\` @ \`${a}\`\n`);
  put(root, "docs/specs/old.md", "# Old\n");
  commit(root, "plans");
  assert.deepEqual(staleReport(root).map((r) => [r.path, r.state]), [["docs/plans/login.md", "current"], ["docs/specs/old.md", "unknown"], ["docs/specs/other.md", "current"]]);

  put(root, "intent/login.md", "two\n");
  const b = commit(root, "B");
  const stale = staleReport(root).filter((r) => r.state === "stale");
  assert.deepEqual(stale.map((r) => [r.path, r.line, r.range]), [["docs/plans/login.md", 3, `${a}..${b}`]]);

  const out = cli("cortex-stale.mjs", root);
  assert.equal(out.status, 0);
  assert.ok(out.stdout.includes(`docs/plans/login.md:3  intent/login.md changed since: git diff ${a}..${b} -- intent/login.md`), out.stdout);
  assert.match(out.stdout, /docs\/specs\/old\.md {2}no Built on line/);
  assert.equal(JSON.parse(cli("cortex-stale.mjs", root, "--json").stdout).stale.length, 1);

  // The sequence names it, and its one-line form asks git nothing.
  const next = cli("cortex-next.mjs", root);
  assert.match(next.stdout, /docs\/plans\/login\.md:3/);
  assert.doesNotMatch(next.stdout, /docs\/specs\/old\.md/, "a plan with no line is unknown, not stale");
  assert.equal(JSON.parse(cli("cortex-next.mjs", root, "--json").stdout).open.stalePlans.length, 1);
  assert.equal(cli("cortex-next.mjs", root, "--line").stdout.trim().split("\n").length, 1);

  put(root, "intent/login.md", "one\n");
  commit(root, "taken back");
  assert.equal(staleReport(root).filter((r) => r.state === "stale").length, 0, "the text is the one the plan was built on");
  put(root, "intent/login.md", "three\n");
  assert.deepEqual(staleReport(root).filter((r) => r.state === "stale").map((r) => r.why), ["intent/login.md has edits that are not committed"]);
  rmSync(join(root, "intent/login.md"));
  commit(root, "gone");
  assert.equal(staleReport(root).filter((r) => r.state === "stale").length, 1, "a removed intent changed");
});

test("what git cannot answer is unknown, with the reason", () => {
  const root = repo({ "intent/a.md": "a\n" });
  const a = commit(root, "A");
  const why = (line) => {
    put(root, "docs/plans/p.md", `${line}\n`);
    const [r] = staleReport(root);
    assert.equal(r.state, "unknown", line);
    return r.why;
  };
  assert.match(why("Built on: intent/a.md @ deadbeef"), /no commit deadbeef/);
  assert.match(why(`Built on: intent/b.md @ ${a}`), /not in commit/);
  assert.match(why("Built on: intent/a.md @ <commit>"), /does not read/);
  assert.match(why(`Built on: intent/../x.md @ ${a}`), /does not read/);
  assert.match(why(`\`\`\`\nBuilt on: intent/a.md @ ${a}\n\`\`\``), /no Built on line/);
  const bare = tempDir("cortex-plans-nogit-");
  put(bare, "docs/plans/p.md", `Built on: intent/a.md @ ${a}\n`);
  assert.equal(staleReport(bare)[0].state, "unknown");
});

test("two intents are two rows, and a repo root below the top of the checkout is answered too", () => {
  assert.equal(builtOn("Built on: intent/a.md @ abcdef1\nBuilt on: intent/b.md @ abcdef2\n").length, 2);
  const top = repo({ "apps/web/intent/a.md": "a\n" });
  const a = commit(top, "A");
  put(top, "apps/web/docs/plans/p.md", `Built on: intent/a.md @ ${a}\n`);
  put(top, "apps/web/intent/a.md", "b\n");
  commit(top, "B");
  assert.equal(staleReport(join(top, "apps/web"))[0].state, "stale");
});
