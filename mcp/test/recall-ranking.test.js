// How recall orders what it finds. recall.test.js holds what it finds; this holds which comes first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { recall } from "../lib/recall.js";
import { tempDir } from "./tmp.js";
import { NOTES, QUERIES } from "./recall-queries.js";

function vault(notes) {
  const root = tempDir("rank-");
  for (const [rel, text] of Object.entries(notes)) {
    const p = join(root, ...rel.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return root;
}
const top = (root, query, limit = 3) => recall(root, { query, limit }).map((h) => relative(root, h.path).split(sep).join("/"));

test("the note that answers a question is in the first three, in English and in Bulgarian", () => {
  const root = vault(NOTES);
  for (const [, rel] of QUERIES) assert.ok(NOTES[rel], `the query set names a note that is not there: ${rel}`);
  const missed = QUERIES.map(([q, want]) => ({ q, want, got: top(root, q) })).filter((r) => !r.got.includes(r.want));
  assert.deepEqual(missed, []);
  const first = QUERIES.filter(([q, want]) => top(root, q, 1)[0] === want).length;
  assert.ok(first >= QUERIES.length * 0.8, `only ${first} of ${QUERIES.length} come first`);
});

test("a long note full of filler words does not beat the note about the subject", () => {
  const root = vault({
    "offsite.md": "what is the plan, and the plan is the plan. ".repeat(200),
    "payment-retry.md": "A payment is retried three times. Retry after a day.",
  });
  assert.equal(top(root, "what is the payment retry policy")[0], "payment-retry.md");
});

test("saying a word forty times is not forty times as relevant", () => {
  const root = vault({
    "log.md": "cache ".repeat(40),
    "purge.md": "Purge the edge cache.",
    "other.md": "nothing", "more.md": "nothing",
  });
  assert.equal(top(root, "purge cache")[0], "purge.md");
});

test("a whole word beats the same letters inside another word, which is still found", () => {
  const root = vault({ "a.md": "The carpet is scarce and the cargo is late.", "b.md": "The car is late." });
  assert.deepEqual(top(root, "car"), ["b.md", "a.md"]);
});

test("a title, a frontmatter title and a file name count for more than a mention", () => {
  const filler = "Some words about the week and nothing else here today. ";
  const others = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`x${i}.md`, filler]));
  const root = vault({
    ...others,
    "mention.md": `${filler}Then onboarding came up, and onboarding again.\n`,
    "heading.md": `# Onboarding\n${filler}\n`,
    "front.md": `---\r\ntitle: "Onboarding"\r\n---\r\n${filler}\r\n`,
    "onboarding.md": `${filler}\n`,
  });
  const got = top(root, "onboarding", 8);
  assert.equal(got.length, 4, "the file name alone is enough to be found");
  assert.equal(got[3], "mention.md");
});

test("the snippet shows the word the note was found by, not the first filler word", () => {
  const root = vault({
    "n.md": `The start of the note is about the weather. ${"The day was the same as the day before. ".repeat(20)}Retry the payment twice.`,
    "o.md": "The other note, the one with the weather.", "p.md": "The third.",
  });
  assert.match(recall(root, { query: "the payment" })[0].snippet, /payment twice/);
});

test("equal scores are ordered by the newer note, then by path", () => {
  const root = vault({ "b.md": "same text", "a.md": "same text", "c.md": "same text" });
  const at = (f, s) => utimesSync(join(root, f), s, s);
  at("a.md", 1000); at("b.md", 1000); at("c.md", 2000);
  assert.deepEqual(top(root, "same"), ["c.md", "a.md", "b.md"]);
});

test("a query with no words finds nothing", () => {
  const root = vault({ "a.md": "text ?" });
  for (const q of ["", "  ", "?!", undefined]) assert.deepEqual(recall(root, { query: q ?? "" }), []);
});
