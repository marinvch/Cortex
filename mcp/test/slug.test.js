// What a project name becomes on disk. ASCII names keep the slug they have always had, because a vault
// already holds files under it. A name in another script used to become the empty string, so every
// such project shared `projects/.md` (F4 of the 3.3.0 audit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { slugify } from "../lib/slug.js";
import { capture } from "../lib/capture.js";
import { getProjectContext, listProjects } from "../lib/projects.js";
import { recall } from "../lib/recall.js";
import { teamCloneDir } from "../lib/gitsync.js";
import { tempDir } from "./tmp.js";

const today = "2026-12-26";

test("an ASCII name keeps the slug it always had", () => {
  const before = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  for (const s of ["shop", "My.App", "AI OS", "foo_bar", "--Edge--", "C++", "client/alpha", "123", "x---y", "a (b) c", ""]) {
    assert.equal(slugify(s), before(s), s);
  }
});

test("different names in any script get different slugs, and a slug is its own slug", () => {
  const names = [
    "Плащания", "Лични финанси", "Поръчки", "支付", "支付系统", "決済", "결제", "الدفع", "תשלום", "भुगतान", "भगतन",
    "การชำระเงิน", "Πληρωμές", "Café", "Cafe", "Проект", "Проект 🚀", "Проект 🔥", "🚀", "🔥", "Проект C++", "Проект C#",
    "Проект ❤️", "❤️", "!!!", "???", "Mixed Име", "Mixed Нещо", "mixed", "ж".repeat(200), "ж".repeat(201),
  ];
  const slugs = names.map(slugify);
  assert.equal(new Set(slugs).size, names.length, slugs.join(" | "));
  for (const [i, s] of slugs.entries()) {
    assert.ok(s, `${names[i]} has no slug`);
    assert.equal(slugify(s), s, "the slug a listing returns reaches the same file");
    assert.doesNotMatch(s, /[\s./\\:*?"<>|\u0000-\u001f\u200b-\u202e\ufe00-\ufe0f]/, "safe as one path segment");
    assert.ok(Buffer.byteLength(`${s}.md`) <= 255, "a file system can hold it");
  }
});

test("one name spelt two ways is one slug, as it is for ASCII", () => {
  assert.equal(slugify("ЛИЧНИ  финанси"), slugify("лични-финанси"));
  assert.equal(slugify("Cafe\u0301"), slugify("Caf\u00e9"), "macOS hands back decomposed names");
  assert.equal(slugify("Лични_финанси.v2"), "лични-финанси-v2");
});

test("two projects named in Cyrillic get a file each, and every reader finds them by name", () => {
  const root = tempDir("vault-");
  const a = capture(root, { content: "Плащания: първа бележка", project: "Плащания", tags: ["Идея"], today });
  const b = capture(root, { content: "Лични финанси: втора", project: "Лични финанси", today });
  assert.notEqual(a.path, b.path);
  assert.match(readFileSync(a.path, "utf8"), /#идея/);
  assert.equal(existsSync(join(root, "projects", ".md")), false);
  assert.deepEqual(listProjects(root).map((p) => p.slug).sort(), ["лични-финанси", "плащания"].sort());
  assert.match(getProjectContext(root, "Лични финанси").content, /втора/);
  assert.match(getProjectContext(root, "лични-финанси").content, /втора/);
  assert.deepEqual(recall(root, { query: "бележка", project: "Плащания" }).map((h) => basename(h.path)), ["плащания.md"]);
  assert.deepEqual(recall(root, { query: "финанси втора", project: "Лични финанси" }).map((h) => basename(h.path)), ["лични-финанси.md"]);
});

test("a vault that already holds projects/.md keeps it, untouched and reachable", () => {
  const root = tempDir("vault-");
  mkdirSync(join(root, "projects"));
  const old = join(root, "projects", ".md");
  const text = "---\ntype: brain-note\n---\n\n- 2026-01-01 — плащане\n- 2026-01-02 — финанси\n";
  writeFileSync(old, text);

  const res = capture(root, { content: "нова", project: "Плащания", today });
  assert.equal(readFileSync(old, "utf8"), text, "never written again, never moved");
  assert.match(res.notice, /projects\/\.md/);
  assert.equal(capture(root, { content: "x", project: "shop", today }).notice, undefined, "an ASCII name never went there");

  const row = listProjects(root).find((p) => p.path === old);
  assert.equal(row.slug, "");
  assert.match(row.notice, /mixed/);
  assert.equal(getProjectContext(root, "").content, text);
  assert.throws(() => getProjectContext(root, "Поръчки"), (e) => e.code === "not_found" && /projects\/\.md/.test(e.message));
  assert.equal(recall(root, { query: "финанси" }).length, 1, "recall still finds the old notes");
});

test("a project or team name with no letter, digit or symbol in it is refused, and nothing is written", () => {
  const root = tempDir("vault-");
  for (const project of ["--", "..", " _ "]) assert.throws(() => capture(root, { content: "x", project, today }), (e) => e.code === "invalid_project");
  assert.throws(() => teamCloneDir(root, ".."), (e) => e.code === "invalid_team");
  assert.deepEqual(readdirSync(root), []);
});
