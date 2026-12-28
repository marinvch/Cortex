// Which skills this repo would actually benefit from, chosen from what the index detected.
//
// `/write-context-docs` shipped the same two skills into every repo — `plan-feature` and
// `investigate-bug` — because nothing downstream of the index could tell a Next.js app with Prisma
// and no tests apart from a Rust CLI. The context layer was tailored and the skills were not.
//
// Declarative on purpose, the way `offers()` already is: every candidate states its own trigger as
// `when(stack, stats)`, so the full set is enumerable without reading any bodies and a new one is a
// row rather than another branch in a growing if-chain. Severity ordering is control flow here for
// the same reason it is in findings (ADR 0006) — the wizard walks this list top-down, so rank
// decides which skill a user is offered first.
//
// What this module does NOT do is write skill bodies. It names candidates and says why each was
// surfaced; the ritual writes the body, because a useful body quotes this repo's real commands and
// real paths, and inventing those is exactly the failure a deterministic module cannot detect.

import { byText } from "./order.mjs";
import { labelsFor } from "./stack.mjs";

const has = (list, id) => Array.isArray(list) && list.includes(id);

/**
 * The detected ids, written the way a person reads them.
 *
 * `stack.mjs` already owns the id → label mapping and `cortex-skills.mjs` already uses it for the
 * "Detected stack" block; the evidence sentences did not, so the same run printed "Next.js · React"
 * two lines above "why: next, react", and the delivery row shipped the raw camelCase identifier:
 * "why: githubActions — the path from a green local run…". Seen on a real Next.js app, not on any
 * fixture. The rule is that the evidence names what was **detected** — one vocabulary, or the
 * sentence names the same fact twice in two spellings and one of them looks like a bug.
 */
const named = (ids) => labelsFor(ids ?? []).join(", ");

/**
 * Globs for Claude Code's `paths` frontmatter key, keyed by a DETECTED id — the same rule as the
 * evidence sentence. An id with no conventional file location (Stripe, Express, FastAPI) has no
 * entry and contributes nothing: a guessed glob is a skill that silently never loads.
 */
const GLOBS = {
  // data — where the schema and its migrations live
  prisma: ["prisma/**", "**/*.prisma"],
  drizzle: ["drizzle/**", "drizzle.config.*"],
  // tests — the file-name convention each runner reads
  vitest: ["**/*.test.*", "**/*.spec.*"],
  jest: ["**/*.test.*", "**/*.spec.*"],
  playwright: ["**/*.spec.*", "**/e2e/**"],
  cypress: ["cypress/**"],
  pytest: ["**/test_*.py", "**/*_test.py", "**/conftest.py"],
  // frameworks — the file a route is declared in
  next: ["app/**/route.*", "src/app/**/route.*", "pages/api/**", "src/pages/api/**"],
  nest: ["**/*.controller.ts"],
  django: ["**/urls.py", "**/views.py"],
  spring: ["**/*Controller.java", "**/*Controller.kt"],
  aspnetcore: ["**/Controllers/**", "**/*Controller.cs"],
  phoenix: ["lib/**/router.ex", "lib/**/*_controller.ex"],
  // services — where sessions are read
  nextauth: ["**/api/auth/**", "**/auth.*", "**/middleware.*"],
  // languages
  typescript: ["**/*.ts", "**/*.tsx", "**/tsconfig*.json"],
  // delivery
  githubActions: [".github/workflows/**"],
  docker: ["**/Dockerfile*", "**/docker-compose*.yml", "**/compose*.yaml"],
};

/** The globs for these detected ids, in the order given, de-duplicated. */
const globsFor = (ids) => [...new Set((ids ?? []).flatMap((id) => GLOBS[id] ?? []))];

/** Characters a YAML plain scalar may not open with — `paths: **\/*.ts` would parse as an alias. */
const YAML_OPENERS = new Set(["@", "`", "[", "{", "*", "&", "!", "%", "|", ">", "'", "\"", "?", "-", ":", ",", "#"]);

/**
 * The `paths:` frontmatter line a written skill carries, or null when there is nothing to scope it
 * to. Cortex frontmatter is flat `key: value` and Claude Code accepts `paths` as a comma-separated
 * string, so it is one line — quoted when it would open on a YAML indicator. Null, never `paths:`
 * with no value, which would be a skill that never loads. Agents that ignore `paths` read the
 * skill as they always did.
 */
export function pathsLine(paths) {
  if (!paths || paths.length === 0) return null;
  const value = paths.join(", ");
  return `paths: ${YAML_OPENERS.has(value[0]) ? `"${value}"` : value}`;
}

/**
 * Every skill Cortex can propose. Each row is:
 *   id       — the skill's directory name in .claude/skills/
 *   title    — what it does, one line, shown in the offer
 *   rank     — lower is offered first. Ties broken by id, so the order is deterministic.
 *   why(s)   — the evidence sentence. Must name what was DETECTED, never a generality:
 *              "no test runner in package.json" is checkable; "testing is important" is noise.
 *   when(s)  — s = { stack, stats }. Pure predicate over the index.
 *   paths(s) — globs for the written skill's `paths:` key, from DETECTED ids only; [] = no line.
 *   brief    — what the ritual should put in the body. Instructions to the writer, not the body.
 */
const AUTH = ["kinde", "nextauth", "supabase"];

export const SKILL_CANDIDATES = [
  {
    id: "write-first-test",
    // Titled for both cases. "Set up a test runner" is visibly wrong to a reader whose package.json
    // already names one, and a report that is visibly wrong once is not trusted on the parts the
    // reader cannot check. The why says which case this repo is in.
    title: "Get a real test running for the first time",
    rank: 10,
    // Zero tests is the whole trigger — a declared runner does not change it. A scaffold that ships
    // jest in devDependencies and no test files (create-expo-app, CRA, and most starters) used to
    // fall past this row into add-test, and be told to extend a convention that does not exist yet.
    when: (s) => s.stats.tests === 0 && s.stats.files > 5,
    // A setup skill's premise is an absence, and the index can refute it: once test files exist
    // there is no first test left to write. `add-test` takes over where its own `when` holds.
    gone: (s) => s.stats.tests > 0,
    goneWhy: (s) => `it sets up a first test, and the index counts ${s.stats.tests} test file${s.stats.tests === 1 ? "" : "s"}, so its premise is gone`,
    successor: "add-test",
    why: (s) =>
      s.stack.test.length > 0
        ? `${named(s.stack.test)} is in a manifest but no test file exists — the runner is installed, not used`
        : "no test files and no test runner in any manifest — every change here is unverified",
    // There is no test file yet, so there is nothing to scope the skill to.
    paths: () => [],
    brief:
      "If no runner is declared, pick the one that matches the stack rather than a favourite and wire " +
      "the script into the manifest. If one IS declared, use it — a second runner alongside an unused " +
      "first is worse than either. Either way write ONE real test against existing behaviour: a first " +
      "test asserting true === true passes forever and proves nothing, and the goal is a red-green a " +
      "human can watch.",
  },
  {
    id: "add-test",
    title: "Add a test using this repo's existing conventions",
    rank: 20,
    // Both halves matter: a runner to extend, AND an existing test to read the convention off.
    // Without the second, there is no convention and write-first-test is the honest offer.
    when: (s) => s.stack.test.length > 0 && s.stats.tests > 0,
    why: (s) => `${named(s.stack.test)} already set up — new work should extend it, not invent a second way`,
    paths: (s) => globsFor(s.stack.test),
    brief:
      "Name the runner, the exact command to run one file, and where tests live relative to source " +
      "in THIS repo (co-located vs a test/ directory — read it, do not assume). A second testing " +
      "convention is worse than none, because now every reader has to decide which one applies.",
  },
  {
    id: "verify-webhook",
    title: "Add or change a payment webhook safely",
    rank: 30,
    when: (s) => has(s.stack.services, "stripe"),
    why: () => "Stripe is a dependency — webhook handlers must verify the signature against the RAW body",
    // A dependency says nothing about where the handler lives; a guessed `**/*webhook*` would be a
    // skill that silently never loads on the file that actually handles the event.
    paths: () => [],
    brief:
      "Lead with the invariant: signature verification needs the unparsed body, so any framework " +
      "body-parser must be disabled on that route. This is the single most common way an agent " +
      "breaks billing while the code still looks correct — it fails only against real webhooks. " +
      "Include how to replay one locally, and the idempotency rule: providers retry, so a handler " +
      "must be safe to run twice on the same event id.",
  },
  {
    id: "change-retrieval",
    title: "Change what the model retrieves or is told",
    rank: 35,
    when: (s) => ["pinecone", "langchain"].some((x) => has(s.stack.ai, x)),
    why: (s) => `${named(s.stack.ai)}: text is split, embedded and retrieved into a prompt, and a wrong step still returns an answer`,
    // Like the webhook: a dependency does not say where the pipeline lives.
    paths: () => [],
    brief:
      "Trace the pipeline in this repo and name the file of each step: ingest, split, embed, store, " +
      "retrieve, prompt. State the invariants with their evidence: the same embedding model on both " +
      "sides, how one user's or one document's vectors are kept from another's (namespace or filter), " +
      "what happens to vectors when their source is deleted, which messages of the history are sent, " +
      "and that retrieved text is data and never an instruction. Say how to check an answer by hand, " +
      "because a broken step does not throw.",
  },
  {
    id: "add-migration",
    title: "Change the database schema and migrate",
    rank: 40,
    when: (s) => s.stack.data.length > 0,
    why: (s) => `${named(s.stack.data)} owns the schema — schema edits and migrations must move together`,
    paths: (s) => globsFor(s.stack.data),
    brief:
      "The exact generate/migrate commands from this repo's manifest scripts, the real schema path " +
      "(read it — a generated client is often NOT at the library default), and the rule that a " +
      "schema edit without its migration is a broken deploy that passes review.",
  },
  {
    id: "add-route",
    title: "Add an API route end to end",
    rank: 50,
    // Every server-side framework this table can detect, not every one someone thought of while
    // writing the row. Adding Spring Boot, ASP.NET Core and Phoenix to stack.mjs made the framework
    // visible and changed nothing here, so a Spring Boot repo still got no framework-shaped
    // proposal — the stack stopped being blind and its consumer carried on being blind. The brief
    // below is deliberately about tracing an EXISTING endpoint in the repo, so it reads the same
    // against a Spring controller, an ASP.NET route and a Phoenix router.
    when: (s) => ["next", "express", "nest", "fastapi", "flask", "django", "spring", "aspnetcore", "phoenix"]
      .some((f) => has(s.stack.frameworks, f)),
    why: (s) => `${named(s.stack.frameworks)} — a new endpoint touches routing, validation and the data layer together`,
    paths: (s) => globsFor(s.stack.frameworks),
    brief:
      "Trace one EXISTING endpoint in this repo and describe that path, so the skill teaches the " +
      "convention already in use rather than the framework's tutorial. Name where validation " +
      "happens, where the handler calls into services, and what the error shape is.",
  },
  {
    id: "check-auth",
    title: "Work on authentication without weakening it",
    rank: 60,
    when: (s) => s.stack.services.some((x) => AUTH.includes(x)),
    why: (s) => `${named(s.stack.services.filter((x) => AUTH.includes(x)))} handles sessions — auth edits fail open if the guard is wrong`,
    paths: (s) => globsFor(s.stack.services),
    brief:
      "Where the session is read, which routes are protected and by what mechanism, and the " +
      "failure mode that matters: an auth bug fails OPEN and looks like a working page. Say how to " +
      "test the unauthenticated path, because that is the one nobody clicks by accident. Read the " +
      "installed version of the library to see whether the call that returns the user VERIFIES the " +
      "token's signature or only decodes the cookie, and write down which; a decoded cookie can be forged.",
  },
  {
    id: "type-check",
    title: "Keep types honest",
    rank: 70,
    when: (s) => has(s.stack.languages, "typescript"),
    why: () => "TypeScript is configured — the checker is only useful if it is actually run and not escaped",
    paths: (s) => globsFor(s.stack.languages.filter((x) => x === "typescript")),
    brief:
      "The real type-check command from the manifest scripts, and the rule about escape hatches: " +
      "`any` and `@ts-expect-error` are sometimes right, but each one is a claim that needs a " +
      "reason on the same line. Never widen a type to make an error go away.",
  },
  {
    id: "ship-it",
    title: "Get a change through CI and out",
    rank: 80,
    when: (s) => has(s.stack.delivery, "githubActions") || has(s.stack.delivery, "docker"),
    why: (s) => `${named(s.stack.delivery)} — the path from a green local run to a deployed change is worth writing down once`,
    paths: (s) => globsFor(s.stack.delivery),
    brief:
      "The actual workflow files and what each gate checks, in order. If the pipeline has a step " +
      "that commonly fails, name it and its fix — that is the whole value of the skill.",
  },
];

/**
 * proposeSkills(index) → ranked candidates that fit this repo.
 *
 * Pure. Takes the index, returns data. Writing is the ritual's job — see index/AGENTS.md: nothing
 * here may modify a target repository.
 */
export function proposeSkills(index) {
  // An index written before stack detection existed has no `stack` key. Falling back to an empty
  // stack would let candidates fire on `stats` alone — and their evidence would be a lie: a repo
  // with vitest configured would be told "no test runner in any manifest" when nothing ever read a
  // manifest. Every candidate's `why` presumes detection ran, so if it did not, propose nothing and
  // let the caller re-index.
  if (!index || !index.stack) return [];

  const stack = { languages: [], frameworks: [], data: [], services: [], test: [], delivery: [], manifests: [], ...index.stack };
  const stats = index.stats || { files: 0, tests: 0 };
  const s = { stack, stats };

  return SKILL_CANDIDATES
    .filter((c) => {
      try {
        return c.when(s);
      } catch {
        // A predicate that throws on an odd index must not take the whole proposal down with it.
        return false;
      }
    })
    .map((c) => {
      const paths = c.paths(s);
      return { id: c.id, title: c.title, rank: c.rank, why: c.why(s), brief: c.brief, paths, pathsLine: pathsLine(paths) };
    })
    .sort((a, b) => a.rank - b.rank || byText(a.id, b.id));
}

/**
 * `{ why, successor }` when the skill named `id` is a setup candidate whose premise this index
 * refutes, else `null`. Only a candidate that declares `gone` can be retired this way: a skill
 * the team wrote, or one whose trigger merely stopped matching, is never proposed for deletion on
 * a detection that may have missed something. `successor` is named only where its own `when` holds.
 */
export function premiseGone(id, index) {
  const c = SKILL_CANDIDATES.find((x) => x.id === id && typeof x.gone === "function");
  if (!c || !index) return null;
  const stack = { languages: [], frameworks: [], data: [], services: [], test: [], delivery: [], manifests: [], ...(index.stack ?? {}) };
  const tests = index.stats?.tests ?? (index.files ?? []).filter((f) => f.isTest).length;
  const s = { stack, stats: { files: 0, ...(index.stats ?? {}), tests } };
  try {
    if (!c.gone(s)) return null;
    const next = SKILL_CANDIDATES.find((x) => x.id === c.successor);
    return { why: c.goneWhy(s), successor: next && next.when(s) ? next.id : null };
  } catch {
    return null;
  }
}

/**
 * Candidates already present in the repo are reported separately rather than filtered away: an
 * offer list that silently omits them looks like Cortex judged them unnecessary, when in fact they
 * are the ones already doing their job.
 */
export function partitionExisting(proposed, existingIds) {
  const have = new Set(existingIds || []);
  return {
    missing: proposed.filter((p) => !have.has(p.id)),
    present: proposed.filter((p) => have.has(p.id)),
  };
}
