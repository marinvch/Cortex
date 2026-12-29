// The path-scoped rule that loads a scoped brief in Claude Code (#767, ADR 0038).

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempDir } from "./tmp.mjs";
import { importsOf, rulePath, ruleValues } from "../lib/area-rules.mjs";
import { claudeSetupFindings } from "../lib/claude-setup.mjs";
import { loopPlan } from "../lib/loop.mjs";
import { nextSteps } from "../lib/next.mjs";
import { readStamps, stampStatus, TEMPLATES_DIR } from "../lib/stamps.mjs";

const CLI = fileURLToPath(new URL("../cortex-area-rules.mjs", import.meta.url));
const run = (root, ...args) => spawnSync(process.execPath, [CLI, root, ...args], { encoding: "utf8" });
const BASE = { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": "# shop\n", "src/billing/AGENTS.md": "# billing\n", "web/AGENTS.md": "# web\n", "src/billing/a.js": "" };
function repo(files = BASE) {
  const root = tempDir("cortex-area-rules-");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const text = (root, rel) => readFileSync(join(root, rel), "utf8");
const bucket = (root) => {
  const plan = loopPlan(root);
  return ["missing", "present", "blocked"].find((b) => plan[b].some((r) => r.id === "area-rules")) ?? null;
};

test("a look writes nothing, --write adds one rule for each brief, and a second run adds none", () => {
  const root = repo();
  const look = run(root);
  assert.equal(look.status, 0, look.stderr);
  assert.match(look.stdout, /missing   src\/billing\/AGENTS\.md → \.claude\/rules\/areas\/src\/billing\.md/);
  assert.ok(!existsSync(join(root, ".claude")));
  assert.equal(bucket(root), "missing");

  assert.equal(run(root, "--write").status, 0);
  for (const area of ["src/billing", "web"]) {
    const rel = rulePath(area);
    assert.match(text(root, rel), new RegExp(`^---\\npaths:\\n  - "${area}/\\*\\*"\\n---\\n`));
    assert.deepEqual(importsOf(text(root, rel), rel), [`${area}/AGENTS.md`], "the import leads to the brief");
  }
  const status = stampStatus({ repoRoot: root, record: readStamps(root), templatesDir: TEMPLATES_DIR });
  assert.deepEqual(status.map((s) => [s.path, s.state]), [[rulePath("src/billing"), "current"], [rulePath("web"), "current"]]);
  assert.equal(bucket(root), "present");
  const before = text(root, ".cortex/stamps.json");
  assert.match(run(root, "--write").stdout, /Nothing is missing|has one/);
  assert.equal(text(root, ".cortex/stamps.json"), before);
});

test("a rules file the team wrote is never replaced, and the others are still written", () => {
  const root = repo({ ...BASE, [rulePath("web")]: "Ours.\n" });
  const r = run(root, "--write");
  assert.equal(r.status, 3);
  assert.match(r.stdout, /refused .*areas\/web\.md/);
  assert.equal(text(root, rulePath("web")), "Ours.\n");
  assert.ok(existsSync(join(root, rulePath("src/billing"))));
});

test("files git ignores are never called ready to commit, and the rule that hides them is named", () => {
  const root = repo({ ...BASE, ".gitignore": "node_modules/\n.claude/\n" });
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  assert.match(run(root).stdout, /Warning: 2 of these files are ignored by \.gitignore:2 \(\.claude\/\)/, "said before anything is written");
  const wrote = run(root, "--write");
  assert.equal(wrote.status, 0, wrote.stderr);
  assert.match(wrote.stdout, /ignored by \.gitignore:2/);
  assert.doesNotMatch(wrote.stdout, /Commit them/);

  writeFileSync(join(root, ".gitignore"), "node_modules/\n");
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/AGENTS.md"), "# docs\n");
  const clean = run(root, "--write").stdout;
  assert.match(clean, /Commit them with \.cortex\/stamps\.json/);
  assert.doesNotMatch(clean, /Warning/);
});

test("a team's own rule that imports the brief serves the area", () => {
  const root = repo({ ...BASE, ".claude/rules/pay.md": "@../../src/billing/AGENTS.md\n", ".claude/rules/w.md": "See `@../../web/AGENTS.md`.\n" });
  const s = JSON.parse(run(root, "--json").stdout);
  assert.deepEqual(s.served.map((r) => r.area), ["src/billing"]);
  assert.deepEqual(s.missing.map((r) => r.area), ["web"], "a path in backticks is not an import");
});

test("without a root CLAUDE.md, or without a scoped brief, there is no row", () => {
  const { "CLAUDE.md": _, ...direct } = BASE;
  assert.equal(bucket(repo(direct)), null);
  assert.equal(bucket(repo({ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": "# x\n" })), null);
});

test("a folder name a glob would misread is left to a person", () => {
  const s = JSON.parse(run(repo({ ...BASE, "app/[id]/AGENTS.md": "# id\n" }), "--json").stdout);
  assert.deepEqual(s.unfit.map((r) => r.area), ["app/[id]"]);
});

test("cortex-next says a brief loads through the table only until a rule imports it", () => {
  const root = repo();
  const why = () => nextSteps(root).steps.find((s) => s.id === "brief").why;
  assert.match(why(), /2 scoped briefs load through the routing table only/);
  run(root, "--write");
  assert.doesNotMatch(why(), /routing table only/);
});

test("--json with --write is refused", () => {
  assert.equal(run(repo(), "--json", "--write").status, 1);
});

test("a rule whose import is gone, or whose paths match nothing, is a finding", () => {
  const files = {
    ".claude/rules/areas/old.md": '---\npaths:\n  - "old/**"\n---\n\n@../../../old/AGENTS.md\n',
    ".claude/rules/ok.md": '---\npaths:\n  - "src/**/*.{js,ts}"\n---\n\nA rule.\n',
    ".claude/rules/odd.md": '---\npaths:\n  - "src/[ab]/**"\n---\n\nNot judged.\n',
    ".claude/rules/always.md": "Loads at launch.\n",
    "src/billing/a.js": "",
  };
  const paths = Object.keys(files);
  const index = { files: paths.map((path) => ({ path, category: "docs", isTest: false })) };
  const found = claudeSetupFindings(index, null, { read: (p) => files[p] ?? null, exists: (p) => paths.includes(p), modeOf: () => null });
  const of = (k) => found.find((f) => f.kind === `claude-setup/${k}`)?.evidence;
  assert.deepEqual(of("rule-import-missing"), [".claude/rules/areas/old.md — old/AGENTS.md"]);
  assert.deepEqual(of("rule-paths-match-nothing"), [".claude/rules/areas/old.md — old/**"]);
});

test("the import climbs to the root from any depth", () => {
  assert.equal(ruleValues("web").UP, "../../../");
  assert.equal(ruleValues("a/b/c").UP, "../../../../../");
});
