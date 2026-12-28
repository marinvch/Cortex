import { test } from "node:test";
import assert from "node:assert/strict";
import { proposeSkills, partitionExisting, pathsLine, SKILL_CANDIDATES } from "../lib/skills.mjs";

const ix = (stack = {}, stats = {}) => ({
  stack: { languages: [], frameworks: [], data: [], services: [], test: [], delivery: [], manifests: [], ...stack },
  stats: { files: 50, tests: 0, ...stats },
});

const ids = (r) => r.map((p) => p.id);

test("a Next.js + Prisma + Stripe repo with no tests gets the skills that stack implies", () => {
  const r = proposeSkills(ix(
    { languages: ["typescript"], frameworks: ["next", "react"], data: ["prisma"], services: ["stripe", "nextauth"], manifests: ["package.json"] },
    { files: 193, tests: 0 },
  ));
  assert.deepEqual(ids(r), ["write-first-test", "verify-webhook", "add-migration", "add-route", "check-auth", "type-check"]);
});

test("a different stack gets different skills — this is the whole point", () => {
  // The bug this module exists to fix: every repo got the same two skills. If a Go repo and a
  // Next.js repo ever propose the same set again, that regression is back.
  const nextish = proposeSkills(ix({ frameworks: ["next"], data: ["prisma"], services: ["stripe"] }));
  const goish = proposeSkills(ix({ languages: ["go"], delivery: ["docker"] }, { tests: 12 }));
  assert.notDeepEqual(ids(nextish), ids(goish));
  assert.ok(ids(nextish).includes("verify-webhook"), "Stripe repo gets the webhook skill");
  assert.ok(!ids(goish).includes("verify-webhook"), "a repo with no Stripe does not");
  assert.ok(ids(goish).includes("ship-it"), "a Docker repo gets the delivery skill");
});

test("no webhook skill without a payment provider", () => {
  assert.ok(!ids(proposeSkills(ix({ frameworks: ["next"] }))).includes("verify-webhook"));
});

test("a repo WITH tests is asked to extend them, not to start over", () => {
  const r = proposeSkills(ix({ test: ["vitest"] }, { tests: 40 }));
  assert.ok(ids(r).includes("add-test"));
  assert.ok(!ids(r).includes("write-first-test"), "do not propose a first test to a tested repo");
});

test("a repo with a runner and zero tests is told to write the first one, accurately", () => {
  // A scaffold that ships jest in devDependencies and no test files — create-expo-app, CRA, most
  // starters. This case fell between the two candidates: add-test fired and told the reader
  // "jest already set up — new work should extend it", when there was no convention to extend.
  //
  // The earlier version of this test forbade write-first-test here, and it was right about the
  // reason: its title said "Set up a test runner", which is visibly wrong to someone whose manifest
  // already names one, and a report wrong on the part you CAN check is not trusted on the parts you
  // cannot. The fix was to make the offer honest rather than to withhold it — so the assertion now
  // pins the wording instead of the absence.
  const r = proposeSkills(ix({ test: ["jest"] }, { tests: 0 }));
  assert.ok(ids(r).includes("write-first-test"), "zero tests is the trigger, runner or not");
  assert.ok(!ids(r).includes("add-test"), "there is no existing convention to extend");

  const first = r.find((c) => c.id === "write-first-test");
  assert.match(first.why, /Jest/, "the evidence names the runner it actually found");
  assert.doesNotMatch(first.why, /no test runner/, "and never claims the runner is missing");
  assert.doesNotMatch(first.title, /[Ss]et up a test runner/, "nor does the title");
});

test("a tiny repo is not lectured about tests", () => {
  const r = proposeSkills(ix({}, { files: 3, tests: 0 }));
  assert.ok(!ids(r).includes("write-first-test"), "a 3-file repo has nothing to test yet");
});

test("an empty stack proposes nothing rather than guessing", () => {
  assert.deepEqual(proposeSkills(ix({}, { files: 2, tests: 0 })), []);
});

test("an index with no stack at all does not throw", () => {
  // Indexes written before stack detection existed have no `stack` key. Reading one must degrade
  // to "propose nothing", never crash the caller.
  assert.deepEqual(proposeSkills({ stats: { files: 10, tests: 0 } }), []);
  assert.deepEqual(proposeSkills({}), []);
});

test("every proposal carries evidence naming what was detected", () => {
  const r = proposeSkills(ix(
    { languages: ["typescript"], frameworks: ["next"], data: ["prisma"], services: ["stripe"], delivery: ["docker"] },
    { files: 100, tests: 0 },
  ));
  for (const p of r) {
    assert.ok(p.why && p.why.length > 15, `${p.id} must say why it was surfaced`);
    assert.ok(p.brief && p.brief.length > 40, `${p.id} must tell the writer what belongs in the body`);
    assert.ok(p.title, `${p.id} must have a title`);
  }
});

test("evidence names the detection in the words the reader is shown, not the internal id", () => {
  // Found by running cortex-skills against a real Next.js app, not by any fixture: the CLI printed
  // "framework   Next.js · React" and, three lines below, "why: next, react" — and the delivery row
  // shipped the raw camelCase identifier, "why: githubActions — the path from a green local run…".
  // stack.mjs already owns the id → label map and the CLI already uses it above; the evidence
  // sentences did not. Four ids differ from their label (next, nest, reactNative, githubActions),
  // so this is a class of defect, not one typo.
  const r = proposeSkills(ix(
    { languages: ["typescript"], frameworks: ["next", "react"], delivery: ["githubActions"], test: ["jest"] },
    { files: 120, tests: 0 },
  ));
  const why = (id) => r.find((p) => p.id === id).why;

  assert.match(why("add-route"), /Next\.js/, "the framework is named the way the reader saw it named");
  assert.doesNotMatch(why("add-route"), /(^|\W)next(\W|$)/, "never the bare id");
  assert.match(why("ship-it"), /GitHub Actions/);
  assert.doesNotMatch(why("ship-it"), /githubActions/, "a camelCase id in prose reads as a bug");

  // An id with no label of its own still comes through — labelsFor falls back to the id, and a
  // signal whose label is just its name (docker, prisma) must not become blank.
  const d = proposeSkills(ix({ delivery: ["docker"] }, { files: 20, tests: 5 }));
  assert.match(d.find((p) => p.id === "ship-it").why, /docker/i);
});

test("ranking is deterministic and drives the interview order", () => {
  // ADR 0006: the wizard walks this top-down, so rank is control flow, not presentation.
  const args = ix({ languages: ["typescript"], frameworks: ["next"], data: ["prisma"], services: ["stripe"] }, { tests: 0 });
  assert.deepEqual(ids(proposeSkills(args)), ids(proposeSkills(args)));
  const r = proposeSkills(args);
  assert.deepEqual([...r].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)).map((p) => p.id), ids(r));
});

test("candidate ids are unique and directory-safe", () => {
  const all = SKILL_CANDIDATES.map((c) => c.id);
  assert.equal(new Set(all).size, all.length, "duplicate id would collide on disk");
  for (const id of all) assert.match(id, /^[a-z][a-z0-9-]*$/, `${id} must be a safe directory name`);
});

test("a predicate that throws drops only its own candidate", () => {
  const bad = { id: "boom", title: "t", rank: 1, when: () => { throw new Error("x"); }, why: () => "w", brief: "b" };
  SKILL_CANDIDATES.unshift(bad);
  try {
    const r = proposeSkills(ix({ languages: ["typescript"] }));
    assert.ok(!ids(r).includes("boom"));
    assert.ok(ids(r).includes("type-check"), "the rest of the proposal survives");
  } finally {
    SKILL_CANDIDATES.shift();
  }
});

test("skills already in the repo are reported, not silently dropped", () => {
  // Filtering them away looks like Cortex judged them unnecessary, when they are the ones already
  // doing their job.
  const r = proposeSkills(ix({ languages: ["typescript"], data: ["prisma"] }));
  const { missing, present } = partitionExisting(r, ["type-check"]);
  assert.deepEqual(ids(present), ["type-check"]);
  assert.ok(!ids(missing).includes("type-check"));
  assert.ok(ids(missing).includes("add-migration"));
});

test("partitionExisting tolerates a missing list", () => {
  const r = proposeSkills(ix({ languages: ["typescript"] }));
  assert.deepEqual(ids(partitionExisting(r, undefined).missing), ids(r));
});

test("a server framework outside the JS world gets the route skill too", () => {
  // stack.mjs learned Spring Boot, ASP.NET Core and Phoenix; this row did not, so the framework
  // became visible and the proposal stayed absent — the exact half-fix worth a test, because
  // nothing about the output said a framework had been detected and ignored.
  for (const [fw, label] of [["spring", "Spring Boot"], ["aspnetcore", "ASP.NET Core"], ["phoenix", "Phoenix"]]) {
    const r = proposeSkills(ix({ frameworks: [fw] }, { files: 120, tests: 20 }));
    assert.ok(ids(r).includes("add-route"), `${fw} is a server framework and earns the route skill`);
    assert.match(r.find((p) => p.id === "add-route").why, new RegExp(label.replace(".", "\.")),
      "and the evidence names it the way the stack block does");
  }
});

test("a repo with no server framework is still not offered a route skill", () => {
  assert.ok(!ids(proposeSkills(ix({ languages: ["rust"] }, { files: 40, tests: 9 }))).includes("add-route"));
});

// --- paths: — a stack skill loads only when the files it is about are touched --------------------
//
// Claude Code's `paths` frontmatter key limits when a skill auto-loads to files matching its globs.
// The globs must come from what the index DETECTED, the same rule as the evidence sentence: Prisma
// detected → the Prisma schema; nothing file-shaped detected → no `paths:` line at all, never an
// empty one, because an empty value is a skill that never loads.

const byId = (r, id) => r.find((p) => p.id === id);
const YAML_INDICATORS = ["@", "`", "[", "{", "*", "&", "!", "%", "|", ">", "'", "\"", "?", "-", ":", ",", "#"];

test("a Prisma repo's migration skill loads only on the schema", () => {
  const mig = byId(proposeSkills(ix({ data: ["prisma"] })), "add-migration");
  assert.deepEqual(mig.paths, ["prisma/**", "**/*.prisma"]);
  assert.equal(mig.pathsLine, "paths: prisma/**, **/*.prisma");
});

test("a candidate with nothing file-shaped detected writes no paths line, not an empty one", () => {
  const first = byId(proposeSkills(ix({}, { tests: 0 })), "write-first-test");
  assert.deepEqual(first.paths, []);
  assert.equal(first.pathsLine, null);
  // A framework with no conventional route file (Express) contributes nothing to add-route.
  const route = byId(proposeSkills(ix({ frameworks: ["express"] })), "add-route");
  assert.deepEqual(route.paths, []);
  assert.equal(route.pathsLine, null);
  assert.equal(pathsLine([]), null);
});

test("globs come from the detected ids only, merged and de-duplicated in a stable order", () => {
  const mig = byId(proposeSkills(ix({ data: ["prisma", "drizzle"] })), "add-migration");
  assert.deepEqual(mig.paths, ["prisma/**", "**/*.prisma", "drizzle/**", "drizzle.config.*"]);
  const tst = byId(proposeSkills(ix({ test: ["vitest", "jest"] }, { tests: 3 })), "add-test");
  assert.deepEqual(tst.paths, ["**/*.test.*", "**/*.spec.*"], "two runners with one convention give one set");
  const spring = byId(proposeSkills(ix({ frameworks: ["spring"] })), "add-route");
  assert.deepEqual(spring.paths, ["**/*Controller.java", "**/*Controller.kt"]);
});

test("a paths value that would open on a YAML indicator is quoted, so the frontmatter still parses", () => {
  // `paths: **/*.ts` is a YAML alias, not a string — the skill would fail to load. Quote it.
  const tc = byId(proposeSkills(ix({ languages: ["typescript"] })), "type-check");
  assert.equal(tc.pathsLine, 'paths: "**/*.ts, **/*.tsx, **/tsconfig*.json"');
  for (const c of proposeSkills(ix({
    languages: ["typescript"], frameworks: ["next", "spring", "nest", "django", "aspnetcore", "phoenix"],
    data: ["prisma", "drizzle"], services: ["stripe", "nextauth", "supabase"], test: ["vitest", "pytest", "cypress"],
    delivery: ["githubActions", "docker"],
  }, { tests: 4 }))) {
    if (!c.pathsLine) continue;
    const value = c.pathsLine.slice("paths: ".length);
    assert.ok(!YAML_INDICATORS.includes(value[0]) || value[0] === "\"", `${c.id}: ${c.pathsLine} opens on a YAML indicator unquoted`);
    for (const g of c.paths) assert.doesNotMatch(g, /[\s,#"]/, `${c.id}: glob "${g}" would break the comma-separated value`);
  }
});

test("every candidate declares its paths the same way, so the table stays enumerable", () => {
  for (const c of SKILL_CANDIDATES) {
    assert.equal(typeof c.paths, "function", `${c.id} declares paths(s), even if it returns []`);
  }
});

test("a retrieval pipeline and Kinde each get their skill", () => {
  assert.ok(ids(proposeSkills(ix({ ai: ["langchain", "pinecone"] }))).includes("change-retrieval"));
  assert.ok(!ids(proposeSkills(ix({ ai: ["openai"] }))).includes("change-retrieval"), "a model call alone retrieves nothing");
  assert.ok(ids(proposeSkills(ix({ services: ["kinde"] }))).includes("check-auth"));
});
