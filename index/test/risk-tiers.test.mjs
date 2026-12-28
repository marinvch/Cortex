// The risk table (#732): what a row matches, what the highest one is, and that no row is dropped in
// silence. A dropped row lowers a tier the team set, and nothing downstream could tell.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REVIEWERS, proposeTiers, readTiers, riskLines, riskOf, tierOf, tiersBlock, whoReviews } from "../lib/risk-tiers.mjs";
import { analyse } from "../lib/findings.mjs";
import { textFrom } from "../lib/repo-text.mjs";
import { buildIndex } from "../lib/build.mjs";
import { tempDir } from "./tmp.mjs";

const CORTEX = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TABLE = `# p

## Risk tiers

| glob | tier | reason |
|---|---|---|
| \`src/auth/**\` | 3 | a mistake here lets a stranger in |
| \`src/**\` | 2 | product code |
| \`*.md\` | 1 | prose |

## Next

| not | a | row |
`;

function repo(files) {
  const root = tempDir("cortex-tiers-");
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
const git = (root, ...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const cli = (script, ...a) => spawnSync(process.execPath, [join(CORTEX, "index", script), ...a], { encoding: "utf8" });
const tree = (root) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes(".git")).map((e) => join(e.parentPath, e.name)).sort().map((p) => [p, readFileSync(p, "utf8")]);
const tier = (glob, path) => tierOf(readTiers(`## Risk tiers\n| ${glob} | 3 | r |\n`), [path]).tier;

test("a change takes the highest tier it touches, with the row cited", () => {
  const t = tierOf(readTiers(TABLE), ["README.md", "src/app.js", "src/auth/login.js"]);
  assert.equal(t.tier, 3);
  assert.deepEqual(t.row, { glob: "src/auth/**", tier: 3, reason: "a mistake here lets a stranger in", line: 7 });
  assert.equal(t.file, "src/auth/login.js");
});

test("a change outside every glob is tier 1 and names what no row matched", () => {
  const t = tierOf(readTiers(TABLE), ["tools/x.sh"]);
  assert.equal(t.tier, 1);
  assert.equal(t.row, null);
  assert.deepEqual(t.unmatched, ["tools/x.sh"]);
});

test("the glob forms", () => {
  for (const [glob, path, want] of [
    ["src/*.js", "src/a.js", 3], ["src/*.js", "src/deep/a.js", 1],
    ["src/**/a.js", "src/a.js", 3], ["src/**/a.js", "src/x/y/a.js", 3],
    ["db/", "db/x/y.sql", 3], ["db/", "other/db/y.sql", 1],
    ["*.sql", "deep/down/y.sql", 3], ["/server.js", "server.js", 3], ["/server.js", "a/server.js", 1],
    ["src/{auth,pay}/**", "src/pay/x.js", 3], ["src/{auth,pay}/**", "src/ui/x.js", 1],
    ["src/?.js", "src/a.js", 3], ["src/?.js", "src/ab.js", 1],
    ["app/[id]/x.js", "app/[id]/x.js", 3], ["**/auth/**", "a/auth/b/c.js", 3], ["Auth/**", "auth/x", 1],
  ]) assert.equal(tier(glob, path), want, `${glob} against ${path}`);
});

test("a crafted glob is answered in time that grows with its size", () => {
  const start = Date.now();
  assert.equal(tier(`${"*a".repeat(400)}b`, "a".repeat(2000)), 1);
  assert.equal(tier(`${"**/a/".repeat(60)}b`, `${"a/".repeat(400)}c`), 1);
  assert.equal(readTiers(`## Risk tiers\n| ${"{a,b}".repeat(30)} | 3 | r |\n`).malformed.length, 1);
  assert.ok(Date.now() - start < 3000);
});

test("a malformed row is reported with its line, never dropped", () => {
  const t = readTiers("## Risk tiers\n\n| glob | tier | reason |\n|---|---|---|\n| `a/**` | high | r |\n| `b/**` | 3 | |\n| | 3 | r |\n| `{a` | 3 | r |\n| `{{x}}` | 3 | r |\n| `ok/**` | Tier 2 | r \\| s |\n");
  assert.deepEqual(t.malformed.map((m) => m.line), [5, 6, 7, 8, 9]);
  assert.deepEqual(t.rows, [{ glob: "ok/**", tier: 2, reason: "r | s", line: 10 }]);
});

test("a table with no usable row gives no tier, not tier 1", () => {
  const root = repo({ "AGENTS.md": "## Risk tiers\n\n| glob | tier | reason |\n|---|---|---|\n| a | 9 | r |\n" });
  const r = riskOf(root, ["a"]);
  assert.equal(r.tier, null);
  assert.match(riskLines(r).join("\n"), /not known[\s\S]*AGENTS\.md:5 was not used/);
  assert.equal(readTiers("## Risk tiers\n\nTo do.\n").malformed.length, 1);
});

test("an example table in a code block is not the table", () => {
  assert.equal(readTiers("## Risk tiers\n```\n| x | 3 | r |\n```\n| y | 2 | r |\n").rows.length, 1);
  assert.equal(readTiers("```\n## Risk tiers\n| x | 3 | r |\n```\n").present, false);
});

test("a malformed row is a finding, and a repo with no table gets none", () => {
  const files = { "src/a.js": "export const a = 1;\n", "AGENTS.md": "# p\n\n## Risk tiers\n\n| glob | tier | reason |\n|---|---|---|\n| `a/**` | high | r |\n" };
  const root = repo(files);
  const hit = analyse(buildIndex(root), root).filter((f) => /risk tier/i.test(f.title));
  assert.equal(hit.length, 1);
  assert.match(hit[0].evidence[0], /^AGENTS\.md:7/);
  assert.equal(hit[0].offer, null);
  const clean = repo({ ...files, "AGENTS.md": "# p\n" });
  assert.equal(analyse(buildIndex(clean), clean).filter((f) => /risk tier/i.test(f.title)).length, 0);
});

test("REVIEW.md says who reviews, and its template holds the defaults", () => {
  const stamped = readFileSync(join(CORTEX, "templates", "loop", "REVIEW.md"), "utf8");
  for (const n of [1, 2, 3]) {
    const w = whoReviews(stamped, n);
    assert.equal(w.who, REVIEWERS[n]);
    assert.match(w.from, /^REVIEW\.md:\d+$/);
  }
  assert.equal(whoReviews("## Who reviews\n\n| Tier | Who |\n|---|---|\n| 3 | the security team |\n", 3).who, "the security team");
  assert.deepEqual(whoReviews(null, 2), { who: REVIEWERS[2], from: null });
});

const indexed = (paths, extra = {}) => ({ files: paths.map((path) => ({ path, commits: 0, isTest: false, vendored: false, ...extra[path] })) });

test("proposed rows cite what was found, and cover ordinary code at tier 2", () => {
  const rows = proposeTiers(
    indexed(["src/auth/login.ts", "src/pay/charge.ts", "src/pay/refund.py", "db/migrations/001.sql", "infra/main.tf", "docs/auth/guide.md", "docs/migrations/v2.md", "README.md", "src/auth.test.ts"], {
      "src/auth.test.ts": { isTest: true }, "src/pay/charge.ts": { commits: 9 },
    }),
    { text: textFrom({ "src/pay/charge.ts": 'import Stripe from "stripe";\n', "src/pay/refund.py": "from stripe import Refund\n" }), untested: new Set(["src/pay/charge.ts"]) },
  );
  assert.deepEqual(rows.map((r) => [r.glob, r.tier]), [
    ["db/migrations/**", 3], ["infra/**", 3], ["src/auth/**", 3], ["src/pay/charge.ts", 3], ["src/pay/refund.py", 3], ["src/**", 2],
  ]);
  assert.match(rows.find((r) => r.glob === "src/pay/charge.ts").evidence, /payment SDK stripe/);
  assert.match(rows.find((r) => r.glob === "src/**").evidence, /1 with no test found, changed in 9 commits/);
  assert.ok(rows.every((r) => r.evidence && r.reason));
  const back = readTiers(tiersBlock(rows));
  assert.deepEqual([back.rows.length, back.malformed.length], [rows.length, 0], "what is proposed reads back");
});

test("the CLI: a tier 3 diff cites its row, a repo with no table says so, and nothing is written", () => {
  const root = repo({ "AGENTS.md": TABLE, "src/auth/login.js": "a\n", "tools/x.sh": "a\n" });
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  const before = tree(root);
  const first = cli("cortex-tiers.mjs", root, "src/auth/login.js");
  assert.equal(first.status, 0, "the tier never moves the exit code");
  assert.match(first.stdout, /Risk tier: 3\. Who reviews: two humans[\s\S]*AGENTS\.md:7 {2}\| src\/auth\/\*\* \| 3 \|/);
  assert.equal(JSON.parse(cli("cortex-tiers.mjs", root, "tools/x.sh", "--json").stdout).tier, 1);
  assert.equal(cli("cortex-tiers.mjs", root, "--staged").status, 2, "nothing changed is not tier 1");
  assert.equal(cli("cortex-tiers.mjs", root, "--since", "nope").status, 2);
  assert.deepEqual(tree(root), before);

  mkdirSync(join(root, "docs"));
  git(root, "mv", "src/auth/login.js", "docs/login.js");
  assert.equal(JSON.parse(cli("cortex-tiers.mjs", root, "--staged", "--json").stdout).tier, 3, "a move out of a tier 3 directory is tier 3");
  git(root, "commit", "-qm", "move");
  assert.equal(JSON.parse(cli("cortex-tiers.mjs", root, "--since", "HEAD~1", "--json").stdout).tier, 3);

  const bare = repo({ "AGENTS.md": "# p\n", "a.js": "a\n" });
  const none = cli("cortex-tiers.mjs", bare, "a.js");
  assert.equal(none.status, 0);
  assert.match(none.stdout, /no Risk tiers section/);
  assert.equal(JSON.parse(cli("cortex-tiers.mjs", bare, "a.js", "--json").stdout).present, false);
});

test("--propose prints rows and writes nothing", () => {
  const root = repo({ "AGENTS.md": "# p\n", "src/auth/login.js": "export const a = 1;\n" });
  writeFileSync(join(root, "index.json"), JSON.stringify(buildIndex(root)));
  const before = tree(root);
  const out = cli("cortex-tiers.mjs", root, "--propose", "--index", join(root, "index.json"));
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /src\/auth\/\*\*[\s\S]*## Risk tiers/);
  assert.deepEqual(tree(root), before);
  assert.equal(cli("cortex-tiers.mjs", root, "--propose").status, 2);
});

test("a sign-in screen and the Prisma schema are proposed at tier 3", () => {
  const rows = proposeTiers(indexed(["app/sign-in.tsx", "app/home.tsx", "prisma/schema.prisma", "config/schema.json"]));
  assert.deepEqual(rows.filter((r) => r.tier === 3).map((r) => [r.glob, r.reason]), [["app/sign-in.tsx", "sign-in code"], ["prisma/schema.prisma", "the database schema"]]);
});
