// next.mjs — where a repo is in the Cortex sequence, and what to run next.
//
// The problem this solves is not technical. Every Cortex CLI and skill knows its own job; none of
// them knew the ORDER, so a user who ran /setup-repo got a table of eleven commands and no
// answer to "which one now". A table is a menu. This is a position.
//
// Every `done` here is a filesystem fact, never an inference. A step whose completion cannot be
// checked is reported `optional` and stays visible — claiming a step is finished when nothing on
// disk says so is worse than admitting the sequence cannot tell.

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { byText } from "./order.mjs";
import { defaultIndexPath } from "./format.mjs";
import { ENRICHED_REL } from "./enrich.mjs";
import { AGENT_DOC_NAMES, POINTER_BYTES, SHIMMED_DOC_NAMES, pointsAtRootBrief } from "./context-docs.mjs";
import { LOOP_STAMPS, filesIn, has, loopPlan, memoryFiles } from "./loop.mjs";
import { list as listMemory } from "../../core/memory.js";
import { adrLocation } from "./adr.mjs";
import { listRepoSkills, skillDrift } from "./skill-drift.mjs";
import { STAMPS_REL, stampReport } from "./stamps.mjs";
import { sectionReport } from "./sections.mjs";
import { leavesNotLoaded, leavesNote } from "./instructions.mjs";
import { readJson, readTextFile } from "../../core/read-text.js";
import { staleLine, staleReport } from "./plans.mjs";

// The templates this Cortex ships — what a stamped file is compared against. Next to this file in a
// clone and in an installed plugin alike.

// Facts about the artifact chain, borrowed rather than recomputed. `loop.mjs` owns which artifacts
// a repo is missing and why; this file owns the order of the sequence. Two modules each keeping
// their own list is how the same run prints two answers, so the sequence asks.
//
// `loopServed: null` is a third state and not a zero: it means the plan could not be read at all,
// which the row renders as a description of the step rather than as a score of 0. A repo told it
// has 0 of 0 loop artifacts has been given a number that looks like a measurement.
function loopFacts(root, index) {
  try {
    const plan = loopPlan(root, index);
    return {
      loopServed: plan.served,
      loopTotal: plan.total,
      loopComplete: plan.complete,
      loopMissing: plan.missing.map((m) => m.id),
    };
  } catch {
    return { loopServed: null, loopTotal: null, loopComplete: false, loopMissing: null };
  }
}

// The two loop rows one pass of `/setup-repo` cannot close, because each waits on something only time
// produces. Both are blocked until that pass writes their prerequisite (CLAUDE.md, REVIEW.md), so
// they surface as missing only AFTER it — and the loop row used to answer that with "Next → /setup-repo"
// again, forever, on a repo whose owner had rightly deferred bands for want of a metric. Each gets
// its own row naming its own command, and says what it is waiting for.
//
// evals is not optional: a suite gating the agent's own configuration is worth having as soon as one
// real task exists. bands is: a library with no production metric may never have one, and a
// sequence that stays open until it does trains the reader to ignore it.
const SECOND_ROUND = {
  evals: {
    title: "Seed the agent evals from real past tasks",
    cmd: "/setup-repo evals",
    optional: false,
    why: "evals/ has no cases yet — each is a real task the team already did, so this waits for task history; invented cases prove nothing",
  },
  bands: {
    title: "Put a control band on one production metric",
    cmd: "/setup-repo bands",
    optional: true,
    why: "needs one metric with a stable history to band — a repo with no production metric has nothing to put here, and that is a finished state",
  },
};

// The list moved to context-docs.mjs. This file knew six names and findings.mjs knew two, and both
// answers reached one user from one command — `cortex-findings` prints `nextLine()` as its footer.
const AGENT_DOCS = AGENT_DOC_NAMES;

// `/migrate-legacy-engine` step 1 reads `state.legacyEngine` and names these directories as everything the
// field looks for. Add one here and that step is wrong until it names it too; next.test.mjs holds it.
export const LEGACY_ENGINES = [".ai-os", ".github/ai-os"];

// The newest day in .cortex/memory/ that holds a digest, or null for a memory nobody has started.
// The date is in the path — `<date>.md`, or `<date>/<author>.md` — so reading it costs no clock.
//
// core/memory.js owns those two layouts and returns its rows newest day first, so this asks it and
// takes the first. It matched `<date>.md` against the directory listing itself, which answered
// "never started" for a repo whose every digest sits in a day directory. A stray README.md is not a
// row, so it can neither be the newest digest nor be counted as one.
//
// It does NOT return an age. A duration needs `now`, and this module is deterministic by the same
// rule as the index: same tree, same answer, tomorrow included. The sequence states the date and
// the reader supplies today — the division `readEnrichment` already draws, where the reader owns
// the fact and the caller owns the policy.
function latestDigest(root) {
  return listMemory(join(root, ".cortex"))[0]?.day ?? null;
}

// Scoped briefs are <dir>/AGENTS.md anywhere but the root. Prefer the index over the filesystem so
// a brief under an ignored directory is not counted as coverage that agents will never load.
function scopedBriefs(root, index) {
  const fromIndex = (index?.files ?? [])
    .map((f) => f.path)
    .filter((p) => p.endsWith("/AGENTS.md"));
  if (fromIndex.length) return fromIndex.sort();
  const out = [];
  const walk = (rel, depth) => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(join(root, rel || "."), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const child = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(child, depth + 1);
      else if (e.name === "AGENTS.md" && rel) out.push(child);
    }
  };
  walk("", 0);
  return out.sort();
}

// skill-drift.mjs lists them too, and one listing keeps "which skills exist" and "which of them
// drifted" from disagreeing about a directory that holds no SKILL.md.
function repoSkills(root) {
  return listRepoSkills(root).map((s) => s.name);
}

// The skills whose text the repo on disk now contradicts — a path gone, "no tests" beside a test
// suite, a script nobody declares (#462). Only with an index: without one nothing is provable, and
// `null` keeps "not checked" apart from "checked, clean". A failure here must never cost the rest of
// the sequence, so it degrades to not checked.
function driftedSkills(root, index) {
  if (!index) return null;
  try {
    return skillDrift(root, index)?.drifted ?? null;
  } catch {
    return null;
  }
}

// The stamp record, from the one report `cortex-stamps.mjs . --json` prints (`stampReport`, spec S4). `stamps` is the
// per-file status, or null with no record; `stampsAdopt` is what an older /setup-repo left and nothing
// recorded; `stampsIgnored` is the rule that keeps the record out of git; `stampsOlderPlugin` is set
// when the record was written by a newer Cortex than this one (spec S5). Only asked when there is
// something to ask about, so a repo with neither a record nor a loop file pays one stat per location
// and reads exactly as it did before the record existed. A damaged record is carried as an error,
// never degraded to "no record": that would offer adoption over a record the team still has.
function stampFacts(root) {
  const none = { stamps: null, stampsAdopt: [], stampsIgnored: null, stampsOlderPlugin: null, stampsError: null };
  try {
    const r = stampReport(root, { sites: LOOP_STAMPS });
    return { stamps: r.files, stampsAdopt: r.adopt, stampsIgnored: r.ignored, stampsOlderPlugin: r.olderPlugin, stampsError: null };
  } catch (e) {
    return { ...none, stampsError: e.message };
  }
}

// The sections Cortex wrote into a shared file (#505): the team playbook in CLAUDE.md. Only the ones
// a pass has something to say about — outdated, edited, duplicated — so a repo without one, or with
// a current one, reads exactly as before. A failure here costs this row only, never the sequence.
function sectionFacts(root) {
  try {
    return sectionReport(root).filter((s) => ["outdated", "edited", "duplicate"].includes(s.state));
  } catch {
    return [];
  }
}

// An agent doc that predates Cortex needs reconciling BEFORE scaffold rather than after — otherwise
// the target ends up with a curated file plus an AGENTS.generated.md to merge by hand.
//
// "Predates" is decided by CONTEXT.md at the call site, NOT by comparing mtimes against the index.
// The mtime version passed on Windows and failed on Linux: both files land in the same millisecond
// there, so `mtime < indexedAt` was false and a hand-written CLAUDE.md read as Cortex's own. A
// filesystem clock is the wrong witness for "who wrote this" — the scaffold writes CONTEXT.md, so
// its absence is the durable fact, and it cannot be raced.
function priorAgentDocs(root) {
  return AGENT_DOCS.filter((d) => has(root, d));
}

// Another tool's doc that holds text of its own where Cortex would have written a one-line shim.
// It is the half `priorDocs` cannot say: that list is every agent doc on disk, the shim included,
// so once CONTEXT.md existed a hand-written `.github/copilot-instructions.md` was listed and
// nothing was ever offered about it (#548). A second copy of the rules is read by that tool and
// kept true by nobody.
//
// A file fact, like every other field: the bytes on disk are a pointer or they are not
// (`pointsAtRootBrief`). It does not say the text is stale, and it never will. That takes reading
// both files, which is `/trim-agent-docs`'s job. A file that cannot be read is left out: nothing is
// claimed about what was not seen.
function standaloneAgentDocs(root) {
  return SHIMMED_DOC_NAMES.filter((d) => {
    try {
      const abs = join(root, d);
      const stat = statSync(abs);
      if (!stat.isFile()) return false;
      return stat.size > POINTER_BYTES || !pointsAtRootBrief(readTextFile(abs));
    } catch {
      return false;
    }
  });
}

/**
 * Read a target repo's Cortex state off disk.
 * Pure observation — it opens nothing it does not need and writes nothing at all.
 *
 * `overrides` is for a caller that is mid-write and knows a fact the filesystem does not have yet —
 * `cortex-view` rendering the sequence into the very page it is about to save. That is still a
 * fact, not a guess, and it is the only kind of override allowed here: never use it to assume a
 * step someone else is supposed to run.
 */
export function readState(root, index = null, overrides = {}) {
  const indexPath = defaultIndexPath(root);
  const indexed = existsSync(indexPath);
  const memory = memoryFiles(root);
  const briefs = scopedBriefs(root, index);
  // `priorDocs` keeps its place further down: the state is printed as JSON, and key order is output.
  const { priorDocs, ...layer } = contextLayer(root);
  return {
    root,
    legacyEngine: LEGACY_ENGINES.filter((d) => has(root, d)),
    indexed,
    findings: filesIn(root, ".cortex/findings"),
    view: has(root, ".cortex/view/repo.html"),
    enriched: has(root, ENRICHED_REL),
    ...layer,
    briefs,
    leaves: leavesNotLoaded({ briefs, exists: (p) => has(root, p) }),
    skills: repoSkills(root),
    skillDrift: driftedSkills(root, index),
    memory,
    memoryLatest: latestDigest(root),
    priorDocs,
    standaloneDocs: standaloneAgentDocs(root),
    ...stampFacts(root),
    sections: sectionFacts(root),
    ...loopFacts(root, index),
    ...overrides,
  };
}

function stampsStep(s, plural) {
  const base = { id: "stamps", cmd: "/setup-repo", done: false };
  const ignored = s.stampsIgnored
    ? `; ${STAMPS_REL} is ignored by ${s.stampsIgnored.source}:${s.stampsIgnored.line}, so the team does not share it`
    : "";
  if (s.stampsError) {
    return { ...base, title: "Repair the stamp record", why: `${s.stampsError} — nothing Cortex stamped can be checked or updated until it reads` };
  }
  // Before any count: an older plugin compares the files against its own older templates, so "N to
  // update" would be its misreading, and acting on it would put those older templates back. Blocking,
  // because the fix is outside the repo and every stamp answer here waits on it.
  if (s.stampsOlderPlugin) {
    return {
      ...base,
      cmd: s.stampsOlderPlugin.commands.join(" && "),
      blocking: true,
      title: "Update the Cortex plugin — a newer one stamped this repo",
      why: s.stampsOlderPlugin.advice + (ignored ? ` Also, ${ignored.slice(2)}.` : ""),
    };
  }
  if (s.stampsAdopt.length) {
    const list = s.stampsAdopt.map((a) => a.path);
    return {
      ...base,
      title: "Adopt the loop files an earlier Cortex stamped",
      optional: true,
      why:
        `${plural(list.length, "loop file")} where /setup-repo writes them and no ${STAMPS_REL} ` +
        `(${list.slice(0, 4).join(", ")}${list.length > 4 ? ", …" : ""}) — adopting records each as a conflict, ` +
        `compared with this release's template before anything changes${ignored}`,
    };
  }
  const count = (states) => (s.stamps ?? []).filter((f) => states.includes(f.state)).length;
  const parts = [
    [count(["update"]), "to update"],
    [count(["review", "conflict"]), "to decide file by file"],
    [count(["missing"]), "missing"],
    [count(["retired"]), "retired"],
  ].filter(([n]) => n > 0);
  if (!parts.length && !ignored) return null;
  return {
    ...base,
    title: "Bring the files Cortex stamped up to date",
    optional: count(["update", "review", "conflict"]) === 0,
    why:
      (parts.length ? parts.map(([n, what]) => `${n} ${what}`).join(", ") : "every stamped file is current") +
      ` — \`cortex-stamps.mjs .\` lists each${ignored}`,
  };
}

// A section Cortex appended to a shared file, against this release (#505). Required only when one is
// an earlier release's text, untouched — a decision /setup-repo can make, inside its one confirmation. An
// edited or duplicated section is listed and optional: it is the team's, never overwritten, and a
// required row over the team's own text would never clear.
function sectionsStep(s) {
  const list = s.sections ?? [];
  if (!list.length) return null;
  return {
    id: "sections",
    title: "Bring the sections Cortex wrote into CLAUDE.md up to date",
    cmd: "/setup-repo",
    done: false,
    optional: !list.some((x) => x.state === "outdated"),
    why: list.map((x) => x.why).join("; ") + " — `cortex-section.mjs .` shows the diff",
  };
}

// One row per step. `done` is a fact; `blocking` jumps the queue; `optional` steps never become
// `next` and never hold the sequence up.
function steps(s) {
  const rows = [];
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

  if (s.legacyEngine.length) {
    rows.push({
      id: "migrate",
      title: "Move off the retired engine",
      cmd: "/migrate-legacy-engine",
      done: false,
      blocking: true,
      why: "found " + s.legacyEngine.join(", ") + " — harvest its memory into AGENTS.md before anything else writes there",
    });
  }

  // Both name `/setup-repo`, not a sub-step. The sequence below is what a user gets when they
  // walk it a command at a time, and the whole point of the front door is that they do not have
  // to: one run of `/setup-repo` satisfies index, findings, scaffold, brief and skills in one pass.
  // Naming the sub-step here would send a user who asked "what now" back to the menu this file
  // exists to replace.
  rows.push({
    id: "index",
    title: "Index the codebase",
    cmd: "/setup-repo",
    done: s.indexed,
    why: s.indexed
      ? ".cortex/index/index.json is present"
      : "nothing knows what is in this repo yet — this is the entry point",
  });

  rows.push({
    id: "findings",
    title: "Read the ranked findings report",
    cmd: "/setup-repo",
    done: s.findings.length > 0,
    why: s.findings.length
      ? ".cortex/findings/" + s.findings[s.findings.length - 1]
      : "the report is the script for every step below it",
  });

  rows.push({
    id: "view",
    title: "See the repo as a graph",
    // The slash command, not the node line. `${CLAUDE_PLUGIN_ROOT}` is set inside a skill and
    // nowhere else, so a plugin user who types the raw command in their own terminal gets nothing —
    // and the path into the plugin cache is version-pinned, so it breaks on the next update.
    cmd: "/repo-map",
    done: s.view,
    optional: true,
    why: s.view
      ? ".cortex/view/repo.html — open it in a browser"
      : "an Obsidian-style map of the index: files, imports, layers, gaps",
  });

  // Only while the context layer is still unwritten. CONTEXT.md is the witness: the scaffold writes
  // it, so once it exists an AGENTS.md here is Cortex's own and not a doc to reconcile.
  const layerWritten = s.rootBrief && s.glossary;
  if (s.priorDocs.length && !layerWritten) {
    rows.push({
      id: "reconcile",
      title: "Reconcile the agent docs that were already here",
      cmd: "/trim-agent-docs",
      done: false,
      why: s.priorDocs.join(", ") + " was not written by Cortex — slim it BEFORE scaffold, or you get two files to merge by hand",
    });
  } else if (layerWritten && s.standaloneDocs?.length) {
    // The same row, for what is left once the layer is written: another tool's doc that is still a
    // brief of its own. The id stays `reconcile` because `/setup-repo` already reads that step as "ask
    // about `/trim-agent-docs` first", so the offer reaches the user with no ritual changed.
    //
    // Optional, unlike the row above. A team may keep rules for one tool on purpose, and nothing on
    // disk records that they decided to. A required step over a choice never clears. And it names
    // `/trim-agent-docs`, which repoints a doc only when the brief already holds every line and
    // otherwise quotes the difference and waits. Nothing here writes: the row is the offer, and
    // running that ritual is the person's yes.
    rows.push({
      id: "reconcile",
      title: "Point another tool's agent doc at AGENTS.md",
      cmd: "/trim-agent-docs",
      done: false,
      optional: true,
      why:
        s.standaloneDocs.join(", ") +
        " holds rules of its own beside AGENTS.md, so that tool reads a second copy nobody keeps true — " +
        "/trim-agent-docs compares the two and points it at AGENTS.md only where AGENTS.md already says every line; what differs it quotes, and waits for a yes",
      docs: s.standaloneDocs,
    });
  }

  rows.push({
    id: "scaffold",
    title: "Write the context layer",
    cmd: "/write-context-docs",
    done: s.rootBrief && s.glossary,
    why:
      s.rootBrief && s.glossary
        ? "AGENTS.md + CONTEXT.md are in place"
        : `root AGENTS.md, the shims, CONTEXT.md, ${s.adrDir ?? "docs/adr"}/`,
  });

  rows.push({
    id: "brief",
    title: "Give critical areas their own scoped brief",
    cmd: "/write-area-brief <dir>",
    done: s.briefs.length > 0,
    // The note is a fact about how they load, not a step: nothing in the repo changes it.
    why: s.briefs.length
      ? plural(s.briefs.length, "scoped brief") + ": " + s.briefs.join(", ") + (s.leaves ? ". " + leavesNote(s.leaves) : "")
      : "one leaf per area that earns one — never a blanket pass",
  });

  rows.push({
    id: "skills",
    title: "Add skills that fit this stack",
    cmd: "/suggest-skills",
    done: s.skills.length > 0,
    why: s.skills.length
      ? plural(s.skills.length, "skill") + " in .claude/skills/: " + s.skills.join(", ")
      : "proposed from what the index actually detected, not from a template",
  });

  // Only when a skill provably contradicts the repo. `done` on the skills row above stays a file fact
  // — the skill exists — and this row asks the second question, the one a re-run of /setup-repo used to
  // skip: is what it says still true. Required, because a skill is read as an instruction every time
  // it fires. It clears the moment the lines are fixed, by /suggest-skills or by hand.
  if (s.skillDrift?.length) {
    const lines = s.skillDrift.reduce((n, d) => n + d.findings.length, 0);
    rows.push({
      id: "skill-drift",
      title: "Refresh the skills the repo has moved away from",
      cmd: "/suggest-skills",
      done: false,
      why:
        s.skillDrift.map((d) => `${d.skill} (${d.findings.length}${d.editedNote ? `; ${d.editedNote}` : ""})`).join(", ") +
        ` — ${plural(lines, "line")} the repo on disk contradicts; \`cortex-skills.mjs .\` lists each`,
      drift: s.skillDrift,
    });
  }

  // The files /setup-repo stamped, against this release's templates (spec S4). The row exists only while
  // something needs attention, so a repo with no record and no loop file reads exactly as before.
  // Required only where a /setup-repo pass has a decision to make — an update to apply, a file to compare
  // (`review`, `conflict`), or a record it cannot read. A file someone deleted, a retired template
  // and an ignored record are listed but optional: each can be a deliberate choice, and a step that
  // stays open over a choice trains the reader to ignore the sequence. Adoption is optional for the
  // same reason — declining it leaves no trace, so a required row would never clear. `edited` is
  // silent: the team changed it and the template did not, so it is theirs.
  const stampsRow = stampsStep(s, plural);
  if (stampsRow) rows.push(stampsRow);
  const sectionsRow = sectionsStep(s);
  if (sectionsRow) rows.push(sectionsRow);

  // The loop, as one row rather than eight. `loop.mjs` owns which artifacts a repo is missing and
  // why; duplicating those rows here would give the user two lists that disagree the first time one
  // of them changed. This row says only whether the chain is closed, and hands off for the detail.
  //
  // The first pass is what one `/setup-repo` run can close. The rows in SECOND_ROUND are carved out of it
  // and follow as rows of their own, so "Next → /setup-repo" is never the answer to a gap that another
  // `/setup-repo` run cannot close.
  const missing = s.loopMissing ?? null;
  const firstPass = missing ? missing.filter((id) => !SECOND_ROUND[id]) : null;
  const firstPassDone = s.loopComplete || (firstPass !== null && firstPass.length === 0);
  rows.push({
    id: "loop",
    title: "Close the artifact chain — intent → spec → plan → diff → PR → breach",
    cmd: "/setup-repo",
    done: firstPassDone,
    why:
      s.loopServed === null
        ? "the SDLC loop artifacts: REVIEW.md, the verification block, the verifier, the agent team, intent/, hooks"
        : s.loopComplete
          ? `all ${s.loopTotal} loop artifacts that apply here are in place`
          : firstPassDone
            ? `${s.loopServed} of ${s.loopTotal} in place — the rest wait on history, below`
            : `${s.loopServed} of ${s.loopTotal} in place — run \`cortex-loop.mjs .\` for which and why`,
  });
  // Only once the first pass is done: before that, `/setup-repo` above is the honest next command and
  // will reach these itself.
  if (firstPassDone && missing) {
    for (const id of missing.filter((m) => SECOND_ROUND[m])) {
      rows.push({ id, ...SECOND_ROUND[id], done: false });
    }
  }

  rows.push({
    id: "enrich",
    title: "Add semantic summaries on top of the index",
    cmd: "/summarize-files",
    done: s.enriched,
    optional: true,
    why: s.enriched
      ? ENRICHED_REL + " is present"
      : "costs tokens; worth it on a large unfamiliar repo",
  });

  rows.push({
    id: "memory",
    title: "Start the shared memory",
    cmd: "/end-of-day-summary",
    done: s.memory.length > 0,
    optional: true,
    // `done` stays a file fact — "was this ever started" is settled by a file existing, which is
    // this module's rule. Currency is the other question and it belongs in the evidence: a memory
    // last written weeks ago and one written this morning printed the same sentence, so the one
    // number a reader needed was the one number missing.
    why: s.memory.length
      ? plural(s.memory.length, "digest") + " in .cortex/memory/ (committed), newest " + s.memoryLatest
      : "end-of-day digest the whole team reads tomorrow",
  });

  return rows;
}

// Per-change rituals — not a sequence, a lookup. They never appear as "next" because they are
// triggered by what you are doing, not by how far along the install is.
export const PER_CHANGE = [
  { when: "starting a risky feature", cmd: "/design-spec" },
  { when: "before touching files", cmd: "/change-impact <files>" },
  { when: "before committing", cmd: "/review-change" },
  { when: "chasing a bug you cannot explain", cmd: "/debug-issue" },
  { when: "back after time away", cmd: "/whats-changed" },
];

/**
 * The context layer alone: the root brief, the glossary, the ADRs and the agent docs already here.
 * `readState` holds these among everything else; `findings.mjs` needs only these, and reading the
 * whole state for them also planned the loop, read the stamp record and asked git.
 */
export function contextLayer(root) {
  // docs/adr/ unless docs/ is a published site — adr.mjs owns that answer and its evidence.
  const adr = adrLocation(root);
  return {
    rootBrief: has(root, "AGENTS.md"),
    glossary: has(root, "CONTEXT.md"),
    adrs: filesIn(root, adr.dir),
    adrDir: adr.dir,
    adrWhy: adr.why,
    priorDocs: priorAgentDocs(root),
  };
}

/**
 * The ordered runbook plus the single next command.
 * `next` is the first blocking step, else the first unfinished non-optional step, else null.
 */
export function nextSteps(root, index = null, overrides = {}) {
  const state = readState(root, index, overrides);
  const rows = steps(state);
  const blocking = rows.find((r) => r.blocking && !r.done);
  const next = blocking ?? rows.find((r) => !r.done && !r.optional) ?? null;
  // The count is of REQUIRED steps. Optional ones are listed with their tick but never counted, for
  // the same reason they never become next: they do not hold the sequence up, so they must not move
  // the number that says how far along it is. Counting them made two surfaces disagree about one
  // repo — the viewer ticks "see the repo as a graph" because it is that page (an override
  // `readState` allows), so it printed 6 of 9 while cortex-next, run a moment earlier, printed 5.
  const required = rows.filter((r) => !r.optional);
  return {
    root,
    state,
    steps: rows.map((r) => ({ ...r, next: r === next })),
    next,
    done: required.filter((r) => r.done).length,
    total: required.length,
    complete: !next,
    perChange: PER_CHANGE,
  };
}

export const EXCEPTIONS_REL = ".cortex/exceptions.json";

/**
 * The exceptions in `.cortex/exceptions.json` (#714) whose review date is before `today` (YYYY-MM-DD):
 * `[{ item, reason, owner, review }]`, oldest first. The `cortex` CLI owns the file and validates it, so
 * an entry with no date is its to refuse and is left out here. A file that does not parse throws.
 */
export function expiredExceptions(root, today) {
  if (!has(root, EXCEPTIONS_REL)) return [];
  const doc = readJson(join(root, EXCEPTIONS_REL));
  const list = Array.isArray(doc) ? doc : Array.isArray(doc?.exceptions) ? doc.exceptions : [];
  const dateOf = (e) => Object.entries(e).find(([k, v]) => /^review/i.test(k) && /^\d{4}-\d{2}-\d{2}/.test(v))?.[1].slice(0, 10);
  return list
    .filter((e) => e && typeof e === "object")
    .map((e) => ({ item: e.item ?? null, reason: e.reason ?? null, owner: e.owner ?? null, review: dateOf(e) ?? null }))
    .filter((e) => e.review && e.review < today)
    .sort((a, b) => byText(a.review, b.review) || byText(String(a.item), String(b.item)));
}

/**
 * What waits on a person, beside the sequence: `{ stalePlans, impossible, exceptions, problems }`. Not
 * steps, because no setup command clears one. It asks git and is told the date, so the CLI calls it and
 * `nextSteps` does not. `impossible` is `openEntries` of `lib/impossible.mjs` (#722), handed in.
 */
export function openMatters(root, { today, openEntries = null } = {}) {
  const problems = [];
  const ask = (what, fn) => {
    try {
      return fn() ?? [];
    } catch (e) {
      problems.push(`${what} could not be read: ${e.message}`);
      return [];
    }
  };
  return {
    stalePlans: ask("the specs and plans", () => staleReport(root).filter((r) => r.state === "stale")),
    impossible: ask(".cortex/impossible/", () => openEntries?.(root)),
    exceptions: ask(EXCEPTIONS_REL, () => expiredExceptions(root, today)),
    problems,
  };
}

/** `openMatters` for a person: `[{ title, lines }]`, only the ones that hold something. */
export function openMatterLines({ stalePlans, impossible, exceptions, problems }) {
  const entry = (e) => [e.date ?? e.opened ?? e.created, e.id, e.title ?? e.task].filter(Boolean).join("  ");
  return [
    { title: "Specs and plans built on an older intent — ask before following one", lines: stalePlans.map(staleLine) },
    { title: "What an agent could not do, still open", lines: impossible.map(entry) },
    { title: "Exceptions past their review date", lines: exceptions.map((e) => `${e.review}  ${e.item} — ${e.reason} (${e.owner})`) },
    { title: "Not read", lines: problems },
  ].filter((g) => g.lines.length);
}

/**
 * One line for a CLI footer: the single thing to run now. Takes what `nextSteps` already gave, so a
 * command that printed the sequence does not read the repo a second time to print its last line.
 */
export function nextLineOf({ next }) {
  if (!next) return "Next → sequence complete. Per change: /change-impact before, /review-change before committing.";
  return "Next → " + next.cmd + "   (" + next.title.toLowerCase() + ")";
}

/** `nextLineOf` for a caller with no sequence in hand: reads the repo. */
export function nextLine(root, index = null) {
  return nextLineOf(nextSteps(root, index));
}
