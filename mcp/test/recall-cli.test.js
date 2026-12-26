// `cortex recall`: the search without the server, for a machine whose policy starts no local MCP server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recall } from "../lib/recall.js";
import { recallFrom } from "../lib/recall-from.js";
import { UNTRUSTED_NOTE } from "../lib/tools.js";
import { tempDir } from "./tmp.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "cortex.js");
const ESC = "\u001b";

function vault() {
  const root = tempDir("recall-cli-");
  mkdirSync(join(root, "projects"));
  writeFileSync(join(root, "projects", "shop.md"), "# Shop\nThe refund window is thirty days.\n");
  writeFileSync(join(root, "note.md"), `Връщане на пари: ${ESC}[31mдо тридесет дни.\n`);
  return root;
}
function repo({ cortex = true } = {}) {
  const dir = tempDir("recall-repo-");
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir }).status, 0);
  if (cortex) {
    mkdirSync(join(dir, ".cortex", "memory", "2026-01-02"), { recursive: true });
    writeFileSync(join(dir, ".cortex", "memory", "2026-01-02", "dev-a.md"), "# 2026-01-02 · dev-a\n\nThe refund window moved to sixty days.\n");
  }
  writeFileSync(join(dir, "README.md"), "refund\n");
  return dir;
}
const cli = (args, { cwd, root = "" }) =>
  spawnSync(process.execPath, [CLI, "recall", ...args], { cwd, encoding: "utf8", env: { ...process.env, CORTEX_ROOT: root, AI_OS_ROOT: "", CORTEX_PROFILE: "home" } });

test("it answers what the recall tool answers", () => {
  const root = vault();
  const r = cli(["refund", "window", "--json"], { cwd: root, root });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), recall(root, { query: "refund window" }));
  assert.equal(JSON.parse(cli(["--json", "refund", "--project", "shop", "--limit", "1"], { cwd: root, root }).stdout).length, 1);
});

test("for a person: each path and its snippet, no control characters, and the note that it is data", () => {
  const root = vault();
  const r = cli(["връщане на пари"], { cwd: root, root });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /note\.md/);
  assert.match(r.stdout, /до тридесет дни/);
  assert.ok(!r.stdout.includes(ESC));
  assert.ok(r.stdout.includes(UNTRUSTED_NOTE));
});

test("a file name is somebody's text too: no control character in it reaches the terminal", () => {
  const root = vault();
  const CSI = "\u009b"; // the one-character form of ESC [, which a file name can hold on Windows too
  writeFileSync(join(root, `zebra${CSI}31m.md`), "zebra\n");
  const r = cli(["zebra"], { cwd: root, root });
  assert.match(r.stdout, /zebra31m\.md/);
  assert.ok(!r.stdout.includes(CSI));
});

test("with no root it searches the repo's committed memory, and nothing else in the repo", () => {
  const dir = repo();
  mkdirSync(join(dir, "src"));
  const r = cli(["refund", "--json"], { cwd: join(dir, "src") });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).map((h) => h.snippet), ["# 2026-01-02 · dev-a The refund window moved to sixty days."]);
});

test("nothing found is said, with where it looked, and is not a failure", () => {
  const root = vault();
  const r = cli(["zebra"], { cwd: root, root });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^Nothing found/);
  assert.ok(r.stdout.includes(root));
});

test("a question it cannot take is refused, with the usage", () => {
  const root = vault();
  for (const args of [[], ["?!"], ["refund", "--limit", "0"], ["refund", "--limit", "many"], ["refund", "--project"], ["--query"]]) {
    const r = cli(args, { cwd: root, root });
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /usage: cortex recall/, JSON.stringify(args));
  }
});

test("no root and no memory to read says so", () => {
  const nowhere = tempDir("recall-nowhere-");
  assert.throws(() => recallFrom(null, { query: "x" }, { cwd: nowhere, top: () => null }), /not inside a git repository/);
  assert.throws(() => recallFrom(null, { query: "x" }, { cwd: nowhere, top: () => repo({ cortex: false }) }), /no \.cortex\//);
});
