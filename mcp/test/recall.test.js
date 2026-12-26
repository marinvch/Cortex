// mcp/test/recall.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { recall } from "../lib/recall.js";
import { tempDir } from "./tmp.js";
import { bothLayouts, ENTRIES } from "../../core/test/memory-fixture.js";

function seed() {
  const root = tempDir("vault-");
  mkdirSync(join(root, "projects"));
  writeFileSync(join(root, "projects", "shop.md"), "# SHOP\nUNIS uses SSO session cookies for auth. SSO cookies are the key detail.\n");
  writeFileSync(join(root, "projects", "acme.md"), "# ACME\nACME uses OAuth device flow.\n");
  writeFileSync(join(root, "notes.md"), "General note about SSO and cookies.\n");
  return root;
}

test("ranks the most relevant file first", () => {
  const root = seed();
  const hits = recall(root, { query: "SSO cookies" });
  assert.ok(hits.length >= 1);
  assert.match(hits[0].path, /shop\.md$/);
  assert.match(hits[0].snippet, /SSO/);
});

test("project filter restricts results", () => {
  const root = seed();
  const hits = recall(root, { query: "uses", project: "acme" });
  assert.ok(hits.every((h) => /acme/.test(h.path)));
});

test("limit caps result count", () => {
  const root = seed();
  const hits = recall(root, { query: "uses", limit: 1 });
  assert.equal(hits.length, 1);
});

test("respects .cortexignore — vendored/scaffolding files are not knowledge", () => {
  const root = seed();
  // Vendored third-party docs that would otherwise dominate a lexical search.
  mkdirSync(join(root, ".agents", "vendor"), { recursive: true });
  writeFileSync(
    join(root, ".agents", "vendor", "guide.md"),
    "SSO cookies SSO cookies SSO cookies SSO cookies SSO cookies\n",
  );
  writeFileSync(join(root, ".cortexignore"), ".agents/\n");

  const hits = recall(root, { query: "SSO cookies" });
  assert.ok(hits.length >= 1);
  assert.ok(
    hits.every((h) => !/[\\/]\.agents[\\/]/.test(h.path)),
    "ignored paths must not appear even when they score highest",
  );
  assert.match(hits[0].path, /shop\.md$/);
});

test("without .cortexignore, recall still walks the vault (back-compat)", () => {
  const root = seed();
  mkdirSync(join(root, ".agents"), { recursive: true });
  writeFileSync(join(root, ".agents", "guide.md"), "SSO cookies\n");
  const hits = recall(root, { query: "SSO cookies" });
  assert.ok(hits.some((h) => /guide\.md$/.test(h.path)));
});

// --- Characterization: pinned before the Vault module collapse (2026-08-18) ---
// These describe what recall does TODAY. The collapse moves the tree walk behind vault.list(),
// which returns ROOT-RELATIVE paths — so the conversion back to absolute is the exact step most
// likely to be dropped silently. A refactor with no characterization tests is a rewrite.

test("recall returns absolute paths, not root-relative ones", () => {
  const root = seed();
  const hits = recall(root, { query: "SSO cookies" });
  assert.ok(hits.length >= 1);
  for (const h of hits) {
    assert.ok(isAbsolute(h.path), `expected an absolute path, got '${h.path}'`);
    assert.ok(h.path.startsWith(root), `expected a path under the root, got '${h.path}'`);
  }
});

test("recall prunes ignored directories AND ignored files, at any depth", () => {
  const root = seed();
  mkdirSync(join(root, "deep", "nested"), { recursive: true });
  writeFileSync(join(root, "deep", "nested", "buried.md"), "SSO cookies buried deep\n");
  mkdirSync(join(root, "vendor"), { recursive: true });
  writeFileSync(join(root, "vendor", "dep.md"), "SSO cookies vendored\n");
  writeFileSync(join(root, "scratch.tmp.md"), "SSO cookies scratch\n");
  writeFileSync(join(root, ".cortexignore"), "vendor/\n*.tmp.md\n");

  const hits = recall(root, { query: "SSO cookies" });
  const names = hits.map((h) => h.path.split(sep).join("/"));
  assert.ok(names.some((p) => p.endsWith("deep/nested/buried.md")), "recursion must reach any depth");
  assert.ok(!names.some((p) => p.includes("/vendor/")), "an ignored directory is pruned");
  assert.ok(!names.some((p) => p.endsWith("scratch.tmp.md")), "an ignored file glob is skipped");
});

test("recall skips node_modules and .git even with a .cortexignore present", () => {
  const root = seed();
  writeFileSync(join(root, ".cortexignore"), "nothing-real/\n");
  for (const d of ["node_modules", ".git"]) {
    mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, d, "junk.md"), "SSO cookies SSO cookies SSO cookies\n");
  }
  const hits = recall(root, { query: "SSO cookies" });
  const names = hits.map((h) => h.path.split(sep).join("/"));
  assert.ok(!names.some((p) => /\/(node_modules|\.git)\//.test(p)), "always-skip dirs are never knowledge");
});

// Repo mode, both memory layouts (plan step 4.1). Recall walks every .md under .cortex/ through the
// Vault, so a file in a day directory needs no code of its own to be found. This pins that, because
// the path in the result is the only thing that tells the reader whose entry it is.
test("recall in repo mode finds an entry in a day directory, and its path names the author", () => {
  const repo = tempDir("cortex-repo-");
  const cortex = bothLayouts(join(repo, ".cortex"));

  const hits = recall(cortex, { query: "authorbravo" });
  assert.equal(hits.length, 1, "the word is in one author's file and nowhere else");
  assert.ok(hits[0].path.split(sep).join("/").endsWith(".cortex/memory/2026-08-15/dev-b.md"));
  assert.ok(hits[0].snippet.includes(ENTRIES.devB));

  for (const [word, file] of [
    ["authoralpha", "memory/2026-08-15/dev-a.md"],
    ["oldmorning", "memory/2026-08-15.md"],
    ["oldafternoon", "memory/2026-08-15.md"],
    ["daybefore", "memory/2026-08-14.md"],
  ]) {
    const found = recall(cortex, { query: word }).map((h) => h.path.split(sep).join("/"));
    assert.equal(found.length, 1, `${word} is found once`);
    assert.ok(found[0].endsWith(file), `${word} is in ${file}`);
  }
});

// F4 of the 3.3.0 audit: the tokeniser kept [a-z0-9] only, so a query in any other script had no terms.
test("recall finds a word in any script, whatever its case or normal form", () => {
  const root = tempDir("vault-");
  const notes = {
    "bg.md": "Решихме да ползваме Stripe за ПЛАЩАНЕ.",
    "el.md": "Η ΠΛΗΡΩΜΉ έγινε. ΟΔΟΣ",
    "ar.md": "قررنا استخدام الدفع عبر الإنترنت",
    "hi.md": "हमने भुगतान प्रणाली चुनी",
    "fr.md": "Le cafe\u0301 est pre\u0302t",
    "ko.md": "결제를 새로 만들었다",
    "tr.md": "İstanbul ofisi taşındı",
  };
  for (const [f, text] of Object.entries(notes)) writeFileSync(join(root, f), text);
  const found = (query) => recall(root, { query }).map((h) => h.path.split(sep).pop());
  assert.deepEqual(found("плащане"), ["bg.md"]);
  assert.deepEqual(found("πληρωμή"), ["el.md"]);
  assert.deepEqual(found("οδοσ"), ["el.md"], "a final sigma is a sigma");
  assert.deepEqual(found("الدفع"), ["ar.md"]);
  assert.deepEqual(found("भुगतान"), ["hi.md"]);
  assert.deepEqual(found("café"), ["fr.md"]);
  assert.deepEqual(found("결제"), ["ko.md"]);
  assert.deepEqual(found("istanbul"), ["tr.md"]);
  assert.match(recall(root, { query: "taşındı" })[0].snippet, /^İstanbul ofisi/);
});

test("recall matches a phrase in a script without spaces, and ranks the whole phrase first", () => {
  const root = tempDir("vault-");
  writeFileSync(join(root, "exact.md"), "我们决定重写支付系统。");
  writeFileSync(join(root, "near.md"), "支付的新系统已经上线。");
  writeFileSync(join(root, "other.md"), "登录页面的颜色。");
  writeFileSync(join(root, "ja.md"), "決済システムを作り直した。");
  writeFileSync(join(root, "th.md"), "เราเลือกระบบชำระเงินใหม่");
  const found = (query) => recall(root, { query }).map((h) => h.path.split(sep).pop());
  assert.deepEqual(found("支付系统"), ["exact.md", "near.md"]);
  assert.deepEqual(found("決済システム"), ["ja.md"]);
  assert.deepEqual(found("ชำระเงิน"), ["th.md"]);
  assert.deepEqual(found("色"), ["other.md"]);
});

test("a snippet never starts or ends inside a character", () => {
  const root = tempDir("vault-");
  for (let pad = 0; pad < 4; pad++) {
    writeFileSync(join(root, "e.md"), "x".repeat(pad) + "😀".repeat(60) + " плащане " + "😀".repeat(200));
    assert.ok(recall(root, { query: "плащане" })[0].snippet.isWellFormed());
  }
});
