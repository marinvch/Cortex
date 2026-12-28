import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { briefCandidates, commitsIn } from "./layers.mjs";
import { scan } from "../../core/scrub.js";
import { MAX_TEXT_BYTES, scannedForSecrets, textSource } from "./repo-text.mjs";
import { buildCoverage, testStem } from "./coverage.mjs";
import { blindLanguages, unfollowedLine } from "./imports.mjs";
import { inTestPath, isTestData, unknownTypes, unknownTypesLine } from "./langs.mjs";
import { findOrphans } from "./orphans.mjs";
import { ENRICHED_REL } from "./enrich.mjs";
import { contextLayer } from "./next.mjs";
import { claudeSetupFindings } from "./claude-setup.mjs";
import { leavesNotLoaded, leavesNote, promptAuditNote } from "./instructions.mjs";
import { rulePath } from "./area-rules.mjs";
import { glanceLine, graphReport } from "./graph-report.mjs";
import { byText } from "./order.mjs";
import { TIERS_AT, readTiers } from "./risk-tiers.mjs";
import { unreadCount, unreadLines } from "./walk.mjs";

// Findings are PROPOSALS. Nothing here edits a repository — this module returns data and the
// caller writes exactly one report file. The skill that finds things and the skill that changes
// things are deliberately different skills, so "the user decides" is structural rather than a
// promise the model has to keep.

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

// The actions a finding is allowed to propose. Deliberately closed: an offer names a ritual Cortex
// already ships, so the wizard can walk the ranked report and ask about each in turn. A finding
// Cortex cannot act on carries no offer and is reported as context — inventing one to fill the
// column would ask a question the index never earned.
const ACTIONS = new Set(["scaffold", "brief", "enrich", "bundle", "triage-secrets", "memory"]);

// Below this, enrichment is a token bill for a summary of code a person could just read. Stated as
// a named constant because it is a judgement call, not a fact — the number is meant to be argued
// with rather than discovered in a conditional.
const ENRICH_WORTH_IT = 50;

function offer(action, targets = []) {
  if (!ACTIONS.has(action)) throw new Error(`unknown offer action: ${action}`);
  return { action, targets };
}

function finding(severity, kind, title, detail, evidence = [], proposes = null) {
  return { severity, kind, title, detail, evidence, offer: proposes };
}

/** What this finding proposes, or null when it proposes nothing. */
export function offerOf(f) {
  return f.offer ?? null;
}

/**
 * The ranked worklist the install wizard walks: one entry per action, most severe first.
 *
 * Collapsing is the point. A repo with thirty findings must not become a thirty-question
 * interview — five areas that each want a brief are one decision naming five candidates. An entry
 * inherits the severity of its highest-ranked member, so merging can never bury a critical finding
 * behind a low one, and carries the titles that produced it so the wizard can say why it is asking.
 */
export function offers(findings) {
  const byAction = new Map();
  for (const f of findings) {
    const o = offerOf(f);
    if (!o) continue;
    if (!byAction.has(o.action)) {
      byAction.set(o.action, { action: o.action, severity: f.severity, targets: [], findings: [] });
    }
    const entry = byAction.get(o.action);
    if (SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[entry.severity]) entry.severity = f.severity;
    for (const t of o.targets) if (!entry.targets.includes(t)) entry.targets.push(t);
    entry.findings.push(f.title);
  }
  return [...byAction.values()].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || byText(a.action, b.action),
  );
}

/**
 * The bare module name a test file is testing, e.g. `mcp/test/paths.test.js` → `paths`.
 * Tests routinely live in a sibling directory rather than beside the code, so matching on the
 * containing directory reports false positives on the ordinary src/ + test/ layout.
 */
export { testStem };

/**
 * codeCoverage(index, text) → { coverage, testable, untested }
 *
 * The one answer to "which production code has no test found", read by this report AND by the
 * viewer. Each used to loop over the files with its own copy of the predicate, and on a real repo
 * the two surfaces printed "11 modules appear untested" beside "10 of 36 code files" tested: the 11
 * was the subset in directories dense enough to list, the 26 was everything, and neither surface
 * said which it was. The predicate lives here once; the grouping below is a view of it.
 *
 * `testable` is non-test `code` files outside a fixture directory — the denominator every coverage
 * figure divides by.
 */
export function codeCoverage(index, text) {
  // Three signals, because each alone misreports. Naming catches `paths.js` ← `paths.test.js` even
  // when they sit in different directories; imports catch a module exercised by a test named after
  // something else, which is how most integration tests are organised; mentions catch a CLI run as
  // a subprocess, which neither of the others can see. index/lib/coverage.mjs owns the heuristic,
  // because impact.mjs needs the same answer and a second copy would drift.
  const coverage = buildCoverage(index, text);
  const testable = [];
  const untested = [];
  for (const f of index.files) {
    if (!needsTest(f)) continue;
    testable.push(f.path);
    if (!coverage.isCovered(f.path)) untested.push(f.path);
  }
  return { coverage, testable, untested };
}

/** Code a test should cover. A fixture is what a test reads, so it never needs a test of its own. */
function needsTest(f) {
  return f.category === "code" && !f.isTest && !isTestData(f.path);
}

/** Production modules that no test covers: the total, and the directories dense enough to list. */
function untestedAreas(index, { untested }) {
  const missing = new Set(untested);

  const byDir = new Map();
  for (const f of index.files) {
    if (!needsTest(f)) continue;
    const covered = !missing.has(f.path);
    const dir = f.path.includes("/") ? f.path.split("/").slice(0, -1).join("/") : ".";
    if (!byDir.has(dir)) byDir.set(dir, { dir, code: 0, untested: 0, commits: 0, examples: [], missing: [] });
    const d = byDir.get(dir);
    d.code++;
    if (!covered) {
      d.untested++;
      d.missing.push(f);
      if (d.examples.length < 4) d.examples.push(f.path);
    }
  }

  for (const d of byDir.values()) d.commits = commitsIn(index.stats, d.dir, d.missing);

  return {
    total: untested.length,
    dirs: [...byDir.values()]
      .filter((d) => d.untested >= 3)
      .sort((a, b) => b.commits - a.commits || b.untested - a.untested),
  };
}

/**
 * A repo the indexer found no source files in — the greenfield install flow, not a broken repo. One
 * whose files are there and could not be read is not empty, and says so instead (`stats.unread`).
 */
export function isGreenfield(index) {
  return index.stats.files === 0 && unreadCount(index) === 0;
}

/**
 * analyse(index, root, { text }) → the ranked findings.
 *
 * `root` answers filesystem STATE — does `CONTEXT.md` exist, what is under `.cortex/` — which is
 * `readState`'s question and stays a real path. Every read of the repo's TEXT goes through `text`,
 * one injected source (`lib/repo-text.mjs`) shared by the secret scan, the orphan mention scan and
 * the coverage mention scan. Those three each carried their own cap and their own silent skip;
 * sharing one source is also what lets this function report, in one place, what the cap cost.
 */
export function analyse(index, root, { text = textSource(root, { index }) } = {}) {
  const out = [];
  const has = (p) => existsSync(join(root, p));

  // A greenfield repo has nothing to analyse, and ranking absent documentation as a defect is
  // nonsense there: "no AGENTS.md" is only high-leverage when there is code to explain, and
  // "domain terms drift" needs a domain. The design specifies two install flows; this is the
  // other one. Say what it is and stop — scaffolding is the whole job.
  if (isGreenfield(index)) {
    out.push(
      finding(
        "low",
        "greenfield",
        "Greenfield repo — nothing to index yet",
        "The indexer found no source files, so there is nothing to analyse and no findings to rank. " +
          "This is the greenfield install flow: scaffold the context layer now and it grows with the " +
          "code, rather than being reverse-engineered from it later. Re-run the index once there is " +
          "code and this report becomes useful.",
      ),
    );
    return out;
  }

  // Areas that would take a scoped brief and do not have one. Computed once, up here, because two
  // findings need the same answer: the one below asks whether a large root has anywhere to be cut
  // into, and the scoped-brief proposal further down names the candidates. A directory that already
  // has a brief is done, not a candidate — re-proposing finished work is how a report teaches
  // people to stop reading it.
  //
  // Coverage too is computed once and read twice — by the untested-modules finding and by the
  // brief ranking — so "no tests in this area" can never contradict the report's own coverage.
  // It did: tests counted by directory left every Maven/Gradle `src/main` untested, since its
  // tests live in `src/test` (#460).
  const covered = codeCoverage(index, text);
  const missing = new Set(covered.untested);
  const tested = new Set(covered.testable.filter((p) => !missing.has(p)));
  const briefs = briefCandidates(index.files, { tested, stats: index.stats }).filter((b) => !has(join(b.dir, "AGENTS.md")));

  // --- Context layer: the thing Cortex exists to manage -------------------------------------
  //
  // One reader. `readState` already answers this for `cortex-next`, from the filesystem for root
  // documents and from the index for scoped briefs, and it knew six agent-doc names while this
  // function knew two. Both answers reached the user from ONE command, because cortex-findings
  // prints `nextLine()` as its footer — so a repo whose only agent doc was `.cursorrules` was told
  // "No agent context file" and, four lines later, "Reconcile the agent docs that were already
  // here". The claim was not merely narrow, it was false: an agent does load that file.
  const layer = contextLayer(root);

  if (!layer.rootBrief && !has("CLAUDE.md")) {
    // A repo carrying another tool's brief is not starting from zero, and the offer is not the same
    // one. Scaffolding over the top of a hand-written `.cursorrules` is how a target ends up with
    // two files to merge by hand — which is exactly what next.mjs's `reconcile` step exists to
    // prevent, and it can only prevent it if this finding stops contradicting it.
    const prior = layer.priorDocs.filter((d) => d !== "AGENTS.md" && d !== "CLAUDE.md");
    out.push(
      finding(
        "high",
        "context",
        prior.length ? "No AGENTS.md — this repo's agent context is in another tool's file" : "No agent context file",
        prior.length
          ? `Cortex routes \`AGENTS.md\`, and this repo does not have one. It is not starting from zero — the file${prior.length === 1 ? "" : "s"} below already carr${prior.length === 1 ? "ies" : "y"} context for another tool — so the job is to reconcile that into an \`AGENTS.md\` rather than to write a second brief beside it. Read it first; scaffolding over the top leaves two files to merge by hand.`
          : "This repo has no AGENTS.md, so every agent starts from zero and re-derives the same conclusions each session. This is the single highest-leverage file Cortex can add.",
        prior,
        offer("scaffold"),
      ),
    );
  } else if (layer.rootBrief) {
    // A brief too large to read is the strongest possible evidence for the finding below, so it
    // must not become a skipped read that quietly drops it. `text.read` returns null over the cap;
    // the reason tells this branch which of the two answers it is holding.
    const brief = text.read("AGENTS.md");
    const lines = brief === null ? Infinity : brief.split("\n").length;
    if (lines > 250) {
      const size = brief === null ? "over the readable size limit" : `${lines} lines`;
      // The measurement is right either way; the REMEDY depends on whether there is anywhere left
      // to cut. This offered `brief` unconditionally, so on a repo whose areas all already have
      // leaves it emitted `{"action":"brief","targets":[]}` — the detector saying in its own output
      // that its proposed remedy has no candidate. offers() is the wizard's script (ADR 0006), so
      // that walks the interview into a step asking the user to choose among nothing.
      //
      // `briefs` is the same list the scoped-brief proposal below names, so the two producers of a
      // `brief` offer can only ever collapse onto real targets.
      const canCut = briefs.length > 0;
      out.push(
        finding(
          "medium",
          "context",
          `AGENTS.md is ${size}`,
          canCut
            ? "A single large context file is loaded in full on every turn, whether or not it is relevant. Splitting the area-specific parts into scoped leaves with a routing table keeps the root small and loads detail only where work happens."
            : "A single large context file is loaded in full on every turn, whether or not it is relevant. This root already routes to a leaf for every area that wants one, so there is nothing left to split out — what has grown is the root's own prose. That is a reading job rather than a structural one: run `/trim-agent-docs` on this file. Cortex does not offer to do it here, because measuring the size of a document is not the same as knowing which of its sentences is redundant.",
          [],
          // Split into leaves — never re-scaffold. The root file here is curated, and the
          // never-clobber rule is the whole reason it survives a second install.
          //
          // No offer in the other branch, deliberately. A finding Cortex cannot act on is reported
          // as context; inventing an action to fill the column asks a question the index never
          // earned, and every action in ACTIONS names something the wizard has a row for.
          canCut ? offer("brief", briefs.map((b) => b.dir)) : null,
        ),
      );
    }
  }
  // A risk row nothing can use lowers the tier of what it names, without a word (#732). No offer: only
  // the team knows which tier it meant.
  const badTiers = layer.rootBrief ? readTiers(text.read(TIERS_AT)).malformed : [];
  if (badTiers.length) {
    out.push(
      finding(
        "medium",
        "context",
        `${badTiers.length} risk tier row${badTiers.length === 1 ? "" : "s"} in ${TIERS_AT} cannot be used`,
        "The table says how risky a change to a path is. A row that does not read is left out, so a change it names is shown a lower tier than the team set. Each row needs a glob, a tier of 1, 2 or 3, and a reason.",
        badTiers.map((m) => `${TIERS_AT}:${m.line} — ${m.why}: ${m.text}`),
      ),
    );
  }
  if (!layer.glossary) {
    out.push(
      finding(
        "medium",
        "context",
        "No CONTEXT.md glossary",
        "Domain terms are undefined, so agents and new developers guess at what words mean and drift apart. A short glossary of the terms this repo uses — with the ones to avoid — costs little and stops a recurring class of confusion.",
        [],
        offer("scaffold"),
      ),
    );
  }
  // `adrs` is the list of .md files, not the directory: an empty docs/adr/ is not a record of
  // anything, and has("docs/adr") called it done. readState already made that distinction.
  if (!layer.adrs.length) {
    out.push(
      finding(
        "low",
        "context",
        "No architecture decision records",
        "Decisions that were hard to reach are not written down, so they get re-litigated. ADRs are created lazily — only when a decision is hard to reverse, surprising without context, or a real trade-off.",
        [],
        offer("scaffold"),
      ),
    );
  }

  // --- Secrets: the one thing that blocks committed memory ------------------------------------
  //
  // A file may opt out with a `cortex:allow-secrets` comment. Security test corpora and
  // documentation of credential formats legitimately contain secret-shaped strings, and a scanner
  // that cries wolf on its own fixtures teaches people to ignore every other finding. Exemptions
  // are counted in the report, never silent.
  //
  // Two rules make that counting mean something, and they were hiding each other.
  //
  // **A claim is positional; a mention is not.** The marker is a statement about the file that
  // carries it, so it counts only in the header. A bare `includes` reads any occurrence as a claim,
  // which exempts every file that merely *discusses* the mechanism — on this repo, `findings.mjs`
  // itself and its own test. Same distinction `citationDrift` draws, and the same trap the
  // `disable-model-invocation` grep fell into (unanchored 8, frontmatter-anchored 6).
  //
  // **A marker is checked before the scan result, not after.** The old order bailed on an empty
  // scan first, so a file whose fixtures stopped matching kept a blanket opt-out that could never
  // appear in any report — and it was the empty-scan bail that kept the over-matching above
  // invisible. Fixing either alone makes the report worse: the ordering alone surfaces every
  // discussion file as an exemption, and the narrowing alone leaves dormant markers unlistable.
  const MARKER = "cortex:allow-secrets";
  const MARKER_HEADER_LINES = 10;
  // Kept in step with tools/test/dormant-exemptions.test.sh, which enforces the same rule on this
  // repo. Two different answers to "is this file exempt" is the drift /review-change exists to find.
  const markerLine = (text) => {
    const head = text.split("\n", MARKER_HEADER_LINES);
    const i = head.findIndex((l) => l.includes(MARKER));
    return i === -1 ? null : i + 1;
  };

  const leaky = [];
  const exempt = [];
  const dormant = [];
  for (const f of index.files) {
    // What is worth scanning for a credential, and what may be read at all, are two questions.
    // The first is `scannedForSecrets` — prose about a key is not a key. The second belongs to
    // the text source, which owns the one cap and records what it could not deliver, so a file
    // this scan never opened can no longer reach the report as a clean one.
    if (!scannedForSecrets(f)) continue;
    const body = text.read(f.path);
    if (body === null) continue;
    const marker = markerLine(body);
    const hits = scan(body);
    if (marker !== null) {
      // An exemption with hits is doing a job; one without is a standing opt-out over nothing.
      // They are different facts with different actions, so they are never merged into one list.
      if (hits.length) exempt.push({ path: f.path, hits: hits.length });
      else dormant.push({ path: f.path, line: marker });
      continue;
    }
    if (!hits.length) continue;
    leaky.push({ path: f.path, hits });
  }
  if (exempt.length) {
    out.push(
      finding(
        "low",
        "security",
        `${exempt.length} file${exempt.length === 1 ? "" : "s"} exempted from the secret scan`,
        "These carry a `cortex:allow-secrets` marker in their header, so their secret-shaped strings are treated as fixtures. Worth re-reading occasionally: the marker is a claim by whoever added it, not a guarantee — and a file that later gains a real credential keeps the exemption it was granted for a fixture.",
        // Named, not merely counted. "Worth re-reading" is not an instruction anyone can act on
        // against a number, and the entire reason an exemption is surfaced instead of applied
        // silently is so a human can go and check it.
        exempt.map((e) => `${e.path} — ${e.hits} secret-shaped ${e.hits === 1 ? "string" : "strings"}`),
      ),
    );
  }
  if (dormant.length) {
    // Its own finding, not a row in the list above. Rendering it there would read
    // "path — 0 secret-shaped strings", which looks like a bug in the report rather than a fact
    // about the repo — and the action is the opposite one. An active exemption is re-read; a
    // dormant one is deleted. A finding's detail is a single recommended action, so two actions
    // are two findings.
    out.push(
      finding(
        "low",
        "security",
        `${dormant.length} secrets exemption${dormant.length === 1 ? "" : "s"} no longer exempt${dormant.length === 1 ? "s" : ""} anything`,
        "These carry a `cortex:allow-secrets` marker in their header, and the scanner now finds nothing in them to exempt — the fixture was deleted, moved, or stopped matching. The marker is dormant in what it hides, not in what it covers: it opts the whole file out of the secret scan, so a real credential added here later would never be reported, and nothing would say so. An exemption with nothing to exempt is deleted rather than kept for a rainy day; re-adding one costs a line.",
        // The line number, because the action is to go and delete that line.
        dormant.map((e) => `${e.path}:${e.line} — marker present, scan is clean`),
      ),
    );
  }
  if (leaky.length) {
    // A test certificate is a real private key and belongs in the report. It is not a leaked
    // production credential, and ranking it `critical` makes it the FIRST thing the wizard asks
    // about — severity is control flow here (ADR 0006).
    //
    // Run against six well-maintained open-source repositories, four came back critical and every
    // single match was a test fixture, a placeholder or a comment. A tool that cries wolf on four
    // of six respected repos teaches people to skip the section, and then it fails on the one that
    // matters. So: critical only when something outside a test path matched.
    const production = leaky.filter((l) => !inTestPath(l.path));
    const fixtures = leaky.filter((l) => inTestPath(l.path));
    const allFixtures = production.length === 0;
    const files = (n, what = "file") => `${n} ${what}${n === 1 ? "" : "s"}`;
    // The title counts what the list shows, production first. It once counted production alone
    // over a list of every match, so the critical heading said 4 above 11 rows.
    out.push(
      finding(
        allFixtures ? "medium" : "critical",
        "security",
        allFixtures
          ? `Secret-shaped strings in ${files(leaky.length, "test file")}`
          : `Possible secrets in ${files(production.length)}` +
              (fixtures.length ? `, and ${files(fixtures.length, "test file")}` : ""),
        allFixtures
          ? "Every match sits under a test or fixture path, so this is very likely intentional — test certificates and dummy credentials are normal. Reported rather than hidden because Cortex cannot tell a fixture from a real key that was filed in the wrong place. Add a `cortex:allow-secrets` marker in the file's first 10 lines to settle it — a marker further down is read as prose about the mechanism, not as a claim about the file."
          : "Cortex refuses to write memory containing these patterns, and they should not be in the repo either. Verify each one — some will be test fixtures or examples, which is exactly why this is reported rather than acted on." +
              (fixtures.length ? " The files outside a test path are listed first; the test files after them are very likely fixtures." : ""),
        [...production, ...fixtures].slice(0, 20).map((l) => `${l.path}: ${l.hits.map((h) => h.kind).join(", ")}`),
        // Show and stop. There is deliberately no action here that edits a file: some hits are
        // fixtures, and one false positive acted on destroys trust in every other finding.
        offer(
          "triage-secrets",
          leaky.map((l) => l.path),
        ),
      ),
    );
  }

  // --- Tests ---------------------------------------------------------------------------------
  if (index.stats.tests === 0 && index.stats.categories.code > 0) {
    out.push(
      finding(
        "high",
        "tests",
        "No test files found",
        "Nothing in this repo matches a test convention Cortex recognises. If tests do exist somewhere unusual, tell Cortex where — otherwise every change here is unverified.",
      ),
    );
  } else {
    const { total, dirs: untested } = untestedAreas(index, covered);
    if (untested.length) {
      // The title counts EVERY untested module, not only those in the directories listed below. It
      // used to sum the listed directories, so on a real repo it said 11 while the viewer, reading
      // the same coverage, said 26 — and a number in a title reads as the total.
      out.push(
        finding(
          untested[0].commits > 5 ? "high" : "medium",
          "tests",
          `${total} module${total === 1 ? "" : "s"} appear untested`,
          "No test file is named after these, and no test imports them — directly, or through a barrel that re-exports them. Listed below are the directories holding three or more, ranked by recent commit activity — the top entries change often and are unverified, which is where regressions come from. A module exercised only indirectly, through a helper a test imports, will show up here.",
          untested
            .slice(0, 8)
            .map(
              (d) =>
                `${d.dir} — ${d.untested}/${d.code} untested, ${d.commits} ${
                  index.stats?.churnWindow === "all history" ? "commits ever" : "recent commits"
                }: ${d.examples.join(", ")}`,
            ),
        ),
      );
    }
  }

  // --- Structure -----------------------------------------------------------------------------
  const blind = blindLanguages(index);
  if (blind.length) {
    out.push(
      finding(
        "low",
        "structure",
        `Import graph does not cover ${blind.join(", ")}`,
        "Cortex reads imports by convention rather than with a compiler, and it could not resolve one in-repo import of this language here: either it has no resolver for it, or the repo declares no mapping it can read (no go.mod, no PSR-4 prefix), or every path is computed. Files in it are left out of the unreferenced list, and `/change-impact` will report no dependents for them — that is Cortex being blind, not the files being unused. Treat any structural claim about them as absent rather than negative.",
        [],
      ),
    );
  }

  const unknown = unknownTypes(index.files);
  if (unknown) {
    out.push(
      finding(
        "low",
        "structure",
        unknownTypesLine(index),
        "They are in the index, counted, and scanned for credentials. Nothing else here was judged for them: Cortex read no imports in them, does not know which are tests, never lists them as untested or unreferenced, and leaves them out of the areas that may deserve a brief. If they are source, treat the sections on structure and tests as being about the rest of the repo.",
        unknown.types.slice(0, 15).map((t) => `${t.ext} — ${t.files} file${t.files === 1 ? "" : "s"}`),
      ),
    );
  }

  const orph = findOrphans(index, text);
  if (orph.length) {
    out.push(
      finding(
        "low",
        "structure",
        `${orph.length} file${orph.length === 1 ? " appears" : "s appear"} unreferenced`,
        "No resolvable import points at these, they import nothing themselves, and no other file in the repo names their path — so a script invoked from CI, a shell test or a doc is not listed here. What remains can still be a false positive: Cortex resolves imports by convention, so a dynamically loaded or framework-discovered file has no visible pointer. Treat this as a list to check, not to delete.",
        orph.slice(0, 15).map((f) => f.path),
      ),
    );
  }

  const big = index.files.filter((f) => f.category === "code" && f.lines > 600).sort((a, b) => b.lines - a.lines);
  if (big.length) {
    out.push(
      finding(
        "medium",
        "structure",
        `${big.length} file${big.length === 1 ? "" : "s"} over 600 lines`,
        "Large files are hard for a human to hold and expensive for an agent to load. These are candidates for splitting — but only where the split produces a real seam, not just smaller files.",
        big.slice(0, 10).map((f) => `${f.path} — ${f.lines} lines`),
      ),
    );
  }

  const hot = index.files
    .filter((f) => f.commits > 0 && !f.isTest && f.category === "code")
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 10);
  if (hot.length) {
    out.push(
      finding(
        "low",
        "structure",
        "Hot spots",
        `The files changing most often ${index.stats?.churnWindow === "all history" ? "in this repo's whole history — its history is shorter than the usual three-month window" : "in the last three months"}. Effort spent on context, tests or refactoring pays off here first — this is where YAGNI applies to improvement work.`,
        hot.map((f) => `${f.path} — ${f.commits} commits`),
      ),
    );
  }

  // --- Repo-scale offers ----------------------------------------------------------------------
  //
  // These three are not defects, so they are all low. Enrichment is optional and costs tokens,
  // memory is a choice about sharing, and a plugin tier is a convenience — ranking any of them as
  // a problem would spend the report's calibration on things that are working as intended.

  // Enrichment pays on a repo too large to hold in one head. On a small one it is a token bill for
  // a summary of code you could just read, so the threshold is stated rather than implied.
  if (index.stats.files >= ENRICH_WORTH_IT && !has(ENRICHED_REL)) {
    out.push(
      finding(
        "low",
        "enrichment",
        `${index.stats.files} files — enrichment would make recall describe what code means`,
        "The index knows how this repo is wired; enrichment adds what each file is for, so recall answers in meaning rather than structure. It costs tokens — one LLM pass over every file, in batches — and it is additive: the index stays the source of truth and a stale enrichment degrades Cortex to deterministic behaviour rather than breaking it.",
        [],
        offer("enrich"),
      ),
    );
  }

  if (!has(".cortex/memory")) {
    out.push(
      finding(
        "low",
        "memory",
        "No committed memory store",
        "`.cortex/memory/` is the one part of `.cortex/` that is committed, and that asymmetry is the point: it is how several developers and their agents share one context instead of each re-deriving it. Nothing personal or secret may go in it — Cortex refuses writes carrying credentials rather than sanitising them silently.",
        [],
        offer("memory"),
      ),
    );
  }

  // Offer a tier only where the index gives a reason for it. Reciting the whole list is how a
  // wizard turns into a catalogue, and a tier nobody has a use for is a question that costs
  // attention and returns nothing.
  //
  // Whether a tier is already installed is not asked here, and must not be: that is a fact about
  // the machine, and the same tree has to give the same findings on every machine. The ritual asks
  // `cortex setup-plugins --status` before it puts the row to the user (#548).
  const tiers = [];
  const ext = (p) => p.slice(p.lastIndexOf("."));
  if (index.files.some((f) => [".tsx", ".jsx", ".vue", ".svelte"].includes(ext(f.path)) || ["css", "scss", "html", "vue", "svelte"].includes(f.lang))) {
    tiers.push("browser-qa");
  }
  if (index.files.some((f) => /^(openapi|swagger)\.(ya?ml|json)$|\.postman_collection\.json$/.test(f.path.split("/").pop()))) {
    tiers.push("api");
  }
  if (tiers.length) {
    out.push(
      finding(
        "low",
        "tooling",
        `Plugin tier${tiers.length === 1 ? "" : "s"} worth offering: ${tiers.join(", ")}`,
        "The index shows what this repo is, so these tiers have a use here. Core installs regardless; these are the opt-in ones the repo itself argues for.",
        tiers,
        offer("bundle", tiers),
      ),
    );
  }

  // --- Scoped-brief proposals ----------------------------------------------------------------
  // `briefs` is computed at the top of this function, because the root-size finding needs the same
  // answer to know whether cutting a leaf is even available as a remedy.
  if (briefs.length) {
    out.push(
      finding(
        "medium",
        "context",
        `${briefs.length} area${briefs.length === 1 ? "" : "s"} may deserve their own AGENTS.md`,
        "Ranked by size, churn and absence of tests. Each of these would get a scoped brief plus a line in the root routing table, so an agent working there loads narrow context instead of everything.",
        briefs.slice(0, 8).map((b) => `${b.dir} — ${b.reasons.join("; ")}`),
        offer(
          "brief",
          briefs.map((b) => b.dir),
        ),
      ),
    );
  }

  // Last, because it reports on the three scans above and can only be counted once they have run.
  //
  // --- The repo's Claude setup, against Anthropic's own docs --------------------------------
  //
  // Its own module because it is a table of rules that grows by rows (lib/claude-setup.mjs). It
  // reads through the same text source, so a file it could not open lands in the cap note below.
  out.push(...claudeSetupFindings(index, root, { read: (p) => text.read(p) }));

  // A file the scanners never opened reaches every one of them as "no match found" — no secret, no
  // mention, no coverage — which is indistinguishable from a clean file. The cap is this tool's own
  // choice (`lib/repo-text.mjs`), so the tool has to say when it bound the answer it just gave.
  // Carries no offer: there is nothing Cortex can do about it, and inventing one would put a
  // question with no action behind it into the install interview (ADR 0006).
  const unread = unreadCount(index);
  if (unread) {
    out.push(
      finding(
        "low",
        "scan",
        `${unread} file${unread === 1 ? " was" : "s were"} not read, so nothing here describes ${unread === 1 ? "it" : "them"}`,
        "They are not in the index: not scanned for credentials, not in the import graph, not counted as code or as tests. A source file that looks binary is usually UTF-16 saved without its byte-order mark; saved as UTF-8, or with the mark, it is read. A file over the size limit is usually generated or data.",
        unreadLines(index),
      ),
    );
  }

  const oversized = text.oversized;
  if (oversized.length) {
    out.push(
      finding(
        "low",
        "scan",
        `${oversized.length} file${oversized.length === 1 ? " was" : "s were"} too large to read`,
        `Above ${MAX_TEXT_BYTES.toLocaleString("en-US")} bytes Cortex does not read a file back, so these were not scanned for credentials, not searched for the paths they might name, and — if any is a test — not credited with covering anything. Nothing above is a statement about them. They are usually generated: a bundled client, a data dump, a compiled schema. Marking them \`linguist-generated\` in \`.gitattributes\` says so where Cortex and GitHub both read it.`,
        oversized.map((u) => u.path),
      ),
    );
  }

  return out.sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || byText(a.kind, b.kind),
  );
}

/** Render the findings as the single markdown artifact this pass is allowed to produce. */
export function render(index, findings, { day }) {
  const s = index.stats;
  const langs = Object.entries(s.languages)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `${k} ${v}`)
    .join(" · ");
  const paths = new Set((index.files ?? []).map((f) => f.path));
  const leaves = leavesNotLoaded({
    briefs: [...paths].filter((p) => p.endsWith("/AGENTS.md")),
    exists: (p) => paths.has(p),
    // The index holds paths and not text, so only a rule at Cortex's own path is seen here.
    ruled: new Set([...paths].filter((p) => p.endsWith("/AGENTS.md") && paths.has(rulePath(posix.dirname(p))))),
  });
  // Information, never a finding: it carries no offer and moves nothing in the ranking (ADR 0006).
  const graph = glanceLine(graphReport(index));
  // Information too: Claude Code's own audit of the instruction files, when there are any (#733).
  const audit = promptAuditNote(paths);

  const lines = [
    `# Cortex findings — ${day}`,
    "",
    "Every item below is a **proposal**. Nothing in this repository has been changed.",
    "Pick what you want acted on; Cortex will not act on its own.",
    "",
    "## The repo at a glance",
    "",
    `- **${s.files}** files, **${s.lines.toLocaleString("en-US")}** lines, **${s.edges}** resolved imports`,
    `- **${s.tests}** test files`,
    // An empty language map rendered as a bare "- " bullet.
    ...(langs ? [`- ${langs}`] : []),
    // What the import count leaves out. Information: no offer, and it ranks nothing (ADR 0006).
    ...(unfollowedLine(index) ? [`- ${unfollowedLine(index)}`] : []),
    `- ${index.areas.length} structural areas`,
    ...(graph ? [graph] : []),
    index.commit ? `- indexed at \`${index.commit.slice(0, 7)}\`` : "- not a git repository",
    // A fact, not a finding: the offer is /setup-repo's area-rules row. See instructions.mjs.
    ...(leaves ? [`- ${leavesNote(leaves)}`] : []),
    ...(audit ? [`- ${audit}`] : []),
    "",
  ];

  if (!findings.length) {
    lines.push("## Findings", "", "Nothing to report — no gaps matched.", "");
    return lines.join("\n");
  }

  const bySeverity = { critical: [], high: [], medium: [], low: [] };
  for (const f of findings) bySeverity[f.severity].push(f);

  lines.push("## Findings", "");
  for (const sev of ["critical", "high", "medium", "low"]) {
    const group = bySeverity[sev];
    if (!group.length) continue;
    lines.push(`### ${sev[0].toUpperCase()}${sev.slice(1)}`, "");
    for (const f of group) {
      lines.push(`#### ${f.title}`, "", f.detail, "");
      if (f.evidence.length) {
        lines.push("```");
        lines.push(...f.evidence);
        lines.push("```", "");
      }
    }
  }

  // The closing instruction has to match the flow the reader is actually in. Pointing a greenfield
  // repo at "the areas listed above" names areas that do not exist.
  if (isGreenfield(index)) {
    lines.push(
      "## What happens next",
      "",
      "Nothing, until you say so. This is a **greenfield** repo, so scaffolding is the whole job —",
      "run `/write-context-docs` to write the context layer (`AGENTS.md`, `CONTEXT.md`, `docs/adr/`).",
      "Scoped briefs and enrichment wait until there is code to describe.",
      "",
    );
    return lines.join("\n");
  }

  lines.push(
    "## What happens next",
    "",
    "Nothing, until you say so. Tell Cortex which findings to act on, or run `/write-context-docs`",
    "to add the context layer (`AGENTS.md`, `CONTEXT.md`, `docs/adr/`) and `/write-area-brief` to",
    "create scoped briefs for the areas listed above.",
    "",
  );
  return lines.join("\n");
}
