// delivery.js — does a repo hold what Cortex delivered, and take it out again (#717).
//
// A pilot asks two things of an install: does what landed match what the release should produce, and
// can it be taken out leaving the repository as it was. Both read the same two records, so both live
// here and `cortex check` / `cortex remove` (`mcp/cortex.js`) only parse flags and print:
//
//   `.cortex/stamps.json`   whole files Cortex wrote (`core/stamp-record.js`, written by index/lib/stamps.mjs)
//   `.cortex/edits.json`    what Cortex changed inside a file the team also writes (`core/edit-record.js`)
//
// **Check** (`checkDelivery`) reads only. A stamped file matches when it is `current`: exactly what
// Cortex wrote, from a template this release still ships unchanged. A file in a shared file matches
// when it is exactly what Cortex's last write left. Anything else is a difference, named with its
// state. When a newer Cortex wrote the record, this release's templates are the older ones and cannot
// speak for that delivery, so the check does not claim a match; nor does it with a stamp record and no
// edit record, since lines merged before the edit record existed were never recorded.
//
// **Removal** (`planRemoval`, then `applyRemoval`) is planned in full before anything is written, and
// the CLI prints the plan unless `--write` is given (ADR 0009: print before acting). Its rules:
//
//   - a stamped file is deleted only when its hash is the one recorded: untouched since Cortex wrote
//     it. One the team edited, or one adopted from before the record (no hash known), is kept and
//     reported — never deleted;
//   - a shared file is reverted only when it is exactly what Cortex last left, step by step back to
//     the recorded hash (`undoEdits`); one Cortex created is deleted under the same condition. One
//     changed since is kept, and the report names the lines Cortex added so a person can take them out;
//   - a stamped file that a file staying after removal still names is kept: a settings entry the
//     record does not hold (a block merged by hand), a settings file kept whole, or a kept agent whose
//     frontmatter runs a hook script would otherwise fail on every call;
//   - a file stamped with `--force` over one Cortex did not write (a `stamp-replaced` mark in the
//     edit record) is kept, since deleting it would leave nothing where that file was, until the
//     earlier file is back;
//   - a `.gitignore` whose revert would drop the line ignoring something that stays (a team-brain
//     clone, the refusal log, a link where a generated directory was) is kept whole;
//   - every recorded path goes through `resolveInRoot` and must be a regular file — the records are
//     committed, so anyone can edit them; a generated directory must be a real directory, checked
//     while planning, and the records are deleted last so a failed step leaves them for the next run;
//   - `.cortex/` goes last: the generated directories and Cortex's own records are deleted, and
//     `.cortex/memory/` (the team's), the connector and anything else are kept and reported. While
//     anything is kept, the two records are rewritten to hold just what was kept, so a later run can
//     finish the job once the team has decided;
//   - a directory a deletion leaves empty is removed, up to the repo root.
//
// What no record holds is not Cortex's to remove: files a ritual's model wrote (the context docs, the
// skills `/suggest-skills` writes) and blocks merged into `settings.json` by hand. The plan says so in
// one sentence rather than guessing at them.

import { lstatSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EDITS_REL, REPLACED_BY, addedText, editHash, editStatus, mergedEntries, readEdits, undoEdits, writeEdits } from "./edit-record.js";
import { GENERATED_DIRS } from "./gitignore.js";
import { resolveInRoot } from "./paths.js";
import { STAMPS_REL, TEMPLATES_DIR, canonical, hashText, newer, readStamps, runningCortex, stampStatus } from "./stamp-record.js";

/** Cortex's own records under `.cortex/`, besides the two this file reads. */
const OTHER_RECORDS = [".cortex/sections.json", ".cortex/agents.json"];

/** A stamped file something can run. A document that merely names another (CLAUDE.md naming REVIEW.md) runs nothing. */
const SCRIPT = /\.(sh|bash|ps1|py|mjs|cjs|js)$/;

/** The settings files a stamped hook script may be run from. */
const SETTINGS_FILES = [".claude/settings.json", ".claude/settings.local.json"];

export const NOT_RECORDED =
  "Files a ritual's model wrote — the context docs, the skills /suggest-skills writes — and blocks merged into " +
  ".claude/settings.json by hand, the hook blocks /setup-repo has its model merge included, are in no record, so " +
  "removal does not touch them. A settings file holding such a block is kept whole, with the scripts it runs.";

const STAMP_WHY = {
  current: "is what this release delivers",
  update: "is as Cortex wrote it, but this release ships a newer template (cortex-stamps.mjs update brings it)",
  review: "is as Cortex wrote it, but this release ships a newer template and the file's values do not reproduce it",
  conflict: "was edited after Cortex wrote it, and this release's template differs too",
  edited: "was edited after Cortex wrote it",
  missing: "is gone",
  retired: "comes from a template this release no longer ships",
};

const MERGED_WHY = {
  intact: "holds what Cortex merged into it, as Cortex left it",
  changed: "changed after Cortex last wrote to it",
  missing: "is gone",
  unreadable: "is not a regular file inside the repo, so it is not read",
};

// --- check -------------------------------------------------------------------------------------------

/**
 * `{ recorded, cortex, running, behind, editsMissing, files, merged, matches }`. `files` is one row per stamped file
 * (`{ path, template, state, matches, why }`), `merged` one per shared file (`{ path, by, state,
 * matches, why }`). `recorded` is false when the repo holds neither record, and then nothing matches —
 * "Cortex recorded nothing here" is never "everything is as delivered". A damaged record throws.
 */
export function checkDelivery(root, { templatesDir = TEMPLATES_DIR, running = runningCortex() } = {}) {
  const stamps = readStamps(root);
  const edits = readEdits(root);
  if (!stamps && !edits) return { recorded: false, cortex: null, running, behind: null, editsMissing: false, files: [], merged: [], matches: false };
  const files = (stamps ? stampStatus({ repoRoot: root, record: stamps, templatesDir }) : []).map((f) => ({
    path: f.path, template: f.template, state: f.state, matches: f.state === "current", why: STAMP_WHY[f.state],
  }));
  const merged = (editStatus(root, edits) ?? []).map((m) => ({ ...m, matches: m.state === "intact", why: MERGED_WHY[m.state] }));
  const stamped = stamps?.cortex ?? null;
  const behind = stamped && running && newer(stamped, running) ? { stamped, running } : null;
  // Stamps and no edit record is what an install from before the edit record looks like: the lines it
  // merged into .gitignore, settings.json and CLAUDE.md were never recorded, so they cannot be compared.
  // An install whose shared files needed nothing looks the same; nothing on disk tells the two apart
  // without guessing, so neither is called a match.
  const editsMissing = !!stamps && !edits;
  const matches = !behind && !editsMissing && [...files, ...merged].every((x) => x.matches);
  return { recorded: true, cortex: stamped, running, behind, editsMissing, files, merged, matches };
}

// --- removal -----------------------------------------------------------------------------------------

/** The text of a recorded path, `null` when absent, or `{ problem }` when it is not a regular file inside the repo. */
function readRecorded(root, path) {
  let abs;
  try {
    abs = resolveInRoot(root, path);
  } catch (e) {
    if (e?.code === "outside_root") return { problem: "it is outside the repo" };
    throw e;
  }
  let st;
  try {
    st = lstatSync(abs);
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return { abs, text: null };
    throw e;
  }
  if (!st.isFile()) return { problem: st.isSymbolicLink() ? "it is a link, not the file Cortex wrote" : "it is not a file" };
  return { abs, text: readFileSync(abs, "utf8") };
}

const hasFiles = (abs) => {
  let st;
  try { st = lstatSync(abs); } catch { return false; }
  if (!st.isDirectory()) return true;
  return readdirSync(abs).some((n) => hasFiles(join(abs, n)));
};

/** The literal paths a `.gitignore` ignores in `current` and no longer in `reverted`, slashes trimmed. */
function ignoreLinesLost(current, reverted) {
  const paths = (t) => new Set(String(t ?? "").split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!") && !/[*?[\]]/.test(l))
    .map((l) => l.replace(/^\/+/, "").replace(/\/+$/, "")));
  const before = paths(reverted);
  return [...paths(current)].filter((p) => p && !before.has(p));
}

/**
 * How a person finishes a shared file removal kept. Nothing can tell their hand-cleaned file from one
 * still holding Cortex's lines without guessing, so the record entry is theirs to clear, and the
 * sentence says exactly which.
 */
const clearHow = (path) =>
  `Once they are out, delete ${JSON.stringify(path)} from "files" in ${EDITS_REL}, then run removal again: the file is left as you made it.`;

/** Why a generated directory under `.cortex/` will not be deleted, or null: it must be a real directory inside the repo. */
function dirProblem(root, rel) {
  let st;
  try { st = lstatSync(join(root, ...rel.split("/"))); } catch { return "it could not be read"; }
  if (st.isSymbolicLink()) return "it is a link, not the directory Cortex generated";
  if (!st.isDirectory()) return "it is not a directory";
  try {
    resolveInRoot(root, rel);
  } catch (e) {
    if (e?.code === "outside_root") return "it leads outside the repo";
    throw e;
  }
  return null;
}

/** Every file under `.claude/` but `.claude/worktrees/`, repo-relative, without following a link. Bounded: it is config, not code. */
function claudeFiles(root) {
  const out = [];
  const walk = (rel, depth) => {
    if (depth > 6 || out.length > 2000) return;
    let names = [];
    try { names = readdirSync(join(root, ...rel.split("/"))).sort(); } catch { return; }
    for (const n of names) {
      const p = `${rel}/${n}`;
      let st;
      try { st = lstatSync(join(root, ...p.split("/"))); } catch { continue; }
      // A worktree is a whole other checkout: its files run its own copy of a script, not this one.
      if (st.isDirectory()) { if (p !== ".claude/worktrees") walk(p, depth + 1); }
      else if (st.isFile()) out.push(p);
    }
  };
  walk(".claude", 0);
  return out;
}

/**
 * Turn each planned deletion of a stamped script into a keep when a file that stays after removal still
 * names its path. What stays: every recorded file not deleted (its reverted text for a revert), the
 * settings files, and every other file under `.claude/`, which no record holds — an agent a model
 * wrote can run a stamped script as well as a stamped agent can.
 */
function keepWhatStaysRuns(root, actions) {
  const byPath = new Map(actions.map((a) => [a.path, a]));
  const staying = [];
  for (const path of new Set([...SETTINGS_FILES, ...claudeFiles(root), ...actions.map((a) => a.path)])) {
    const a = byPath.get(path);
    if (a && (a.action === "delete" || a.action === "gone")) continue;
    let text;
    if (a?.action === "revert") text = a.text;
    else {
      const r = readRecorded(root, path);
      if (r.problem || r.text === null) continue;
      text = r.text;
    }
    staying.push({ path, text, a });
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const a of actions) {
      if (a.kind !== "stamped" || a.action !== "delete" || !SCRIPT.test(a.path)) continue;
      const runner = staying.find((s) => s.path !== a.path && s.text.includes(a.path));
      if (!runner) continue;
      a.action = "keep";
      a.why = `${runner.path} still runs it, and ${runner.path} stays: ${stayReason(runner.a, runner.path)}. Deleting it would make that ` +
        `call fail. Take the line that names it out of ${runner.path}, then run removal again`;
      staying.push({ path: a.path, text: readRecorded(root, a.path).text, a });
      changed = true;
    }
  }
}

/** Why a file that names a stamped script is still there after removal, in words. */
function stayReason(a, path) {
  if (!a && SETTINGS_FILES.includes(path)) {
    return "Cortex recorded no write to it, so the entry is one merged by hand — a hook block /setup-repo's model merges, or one a person added";
  }
  if (!a) return "no record holds it, so removal does not touch it";
  if (a.action === "revert") return "its text from before Cortex names it";
  if (a.kind === "merged") return "it changed after Cortex's last recorded write, so it is kept whole (a hook block merged by hand is such a change)";
  return `it is kept, because ${a.why}`;
}

/**
 * Everything removal would do, decided before anything is written: `{ recorded, actions, records,
 * cortexDirs, keptCortex, notRecorded }`.
 *
 *   actions     `{ path, kind: "stamped"|"merged", action: "delete"|"revert"|"keep"|"gone", why, added?, clear? }`,
 *               with `text` on a revert — the file as it was before Cortex — and on a kept shared file
 *               `clear`, the sentence saying how to finish once Cortex's lines are out
 *   records     what happens to `.cortex/stamps.json` and `.cortex/edits.json`: deleted, or rewritten
 *               holding only the entries that were kept
 *   cortexDirs  the generated directories under `.cortex/` to delete, and an empty `.cortex/memory/`
 *   keptCortex  what under `.cortex/` is not Cortex's record and stays, as repo-relative paths
 *   keptCortexWhy  for a generated directory kept because it is not one (a link, a file), the reason
 *
 * A damaged record throws, as the readers do: removal never acts on a record it cannot read.
 */
export function planRemoval(root) {
  const stamps = readStamps(root);
  const edits = readEdits(root);
  const actions = [];

  const cortexDirs = [];
  const keptCortex = [];
  const cortexAbs = join(root, ".cortex");
  let names = [];
  try { names = readdirSync(cortexAbs).sort(); } catch { names = []; }
  const generated = new Set(GENERATED_DIRS.map((d) => d.replace(/\/$/, "")));
  const ownFiles = new Set([STAMPS_REL, EDITS_REL, ...OTHER_RECORDS]);
  const keptCortexWhy = {};
  for (const name of names) {
    const rel = `.cortex/${name}`;
    if (generated.has(rel) || (rel === ".cortex/memory" && !hasFiles(join(cortexAbs, name)))) {
      // Checked now, not when deleting: a link here could point anywhere, and a step that fails
      // half-way through applying leaves a removal nobody planned.
      const problem = dirProblem(root, rel);
      if (problem) { keptCortex.push(rel); keptCortexWhy[rel] = problem; } else cortexDirs.push(rel);
    } else if (ownFiles.has(rel)) continue;
    else if (!name.endsWith(".tmp") && !name.endsWith(".cortex-tmp")) keptCortex.push(rel);
  }

  // A path stamped with --force over a file Cortex did not write: the hash of what was there.
  const replaced = new Map();
  for (const [path, entries] of Object.entries(edits?.files ?? {})) {
    const marks = entries.filter((e) => e.by === REPLACED_BY);
    if (marks.length) replaced.set(path, marks[0].before);
  }

  for (const [path, e] of Object.entries(stamps?.files ?? {})) {
    const r = readRecorded(root, path);
    if (r.problem) { actions.push({ path, kind: "stamped", action: "keep", why: r.problem }); continue; }
    if (r.text === null) { actions.push({ path, kind: "stamped", action: "gone", why: "it is already gone" }); continue; }
    if (replaced.has(path) && editHash(r.text) === replaced.get(path)) {
      actions.push({ path, kind: "stamped", action: "gone", why: "it is the file that was there before Cortex stamped over it, so it is yours" });
    } else if (replaced.has(path) && hashText(r.text) === e.fileSha256) {
      actions.push({
        path, kind: "stamped", action: "keep",
        why: "Cortex stamped it with --force over a file it did not write, so deleting it would leave nothing where that file " +
          "was. Put the earlier file back (from git), or delete this one yourself, then run removal again",
      });
    } else if (e.fileSha256 === null) {
      actions.push({ path, kind: "stamped", action: "keep", why: "it was adopted from before the record, so what Cortex wrote there was never known" });
    } else if (hashText(r.text) !== e.fileSha256) {
      actions.push({ path, kind: "stamped", action: "keep", why: "it was edited after Cortex stamped it" });
    } else {
      actions.push({ path, kind: "stamped", action: "delete", why: "Cortex stamped it, and it is untouched since" });
    }
  }

  for (const [path, all] of Object.entries(edits?.files ?? {})) {
    const entries = mergedEntries(all);
    if (!entries.length) continue; // only a --force marker: the stamped row above decides that path
    const r = readRecorded(root, path);
    if (r.problem) { actions.push({ path, kind: "merged", action: "keep", why: r.problem, added: addedText(entries), clear: clearHow(path) }); continue; }
    const u = undoEdits(entries, r.text);
    const row = { path, kind: "merged", action: u.action, why: u.why };
    if (u.action === "revert") row.text = u.text;
    if (u.action === "keep") { row.added = addedText(entries); row.clear = clearHow(path); }
    actions.push(row);
  }

  // A stamped file still named by a file that stays stays too: deleting a hook script that a kept
  // settings file or a kept agent's frontmatter still runs would make that hook fail on every call.
  // Keeping one can make it the runner of another, so this runs until nothing more is kept.
  keepWhatStaysRuns(root, actions);

  // A .gitignore line Cortex added stays while what it ignores stays: reverting the file would put a
  // team-brain clone or a refusal log in front of git. The file is kept whole, never patched. A
  // .gitignore Cortex created would be deleted rather than reverted, which loses every line at once.
  const ignore = actions.find((a) => a.path === ".gitignore" && a.kind === "merged" && (a.action === "revert" || a.action === "delete"));
  if (ignore) {
    const staying = [...keptCortex, ...actions.filter((a) => a.kind === "stamped" && a.action === "keep").map((a) => a.path)];
    const lost = ignoreLinesLost(readRecorded(root, ".gitignore").text, ignore.action === "revert" ? ignore.text : "");
    const covered = staying.filter((p) => lost.some((n) => p === n || p.startsWith(`${n}/`)));
    if (covered.length) {
      const undo = ignore.action === "revert" ? "reverting" : "deleting";
      ignore.action = "keep";
      delete ignore.text;
      ignore.why = `it holds the line Cortex added to ignore ${covered.join(", ")}, which stays; ${undo} it would put that in front of git. ` +
        "Once it is gone, run removal again";
    }
  }

  const keptStamped = actions.filter((a) => a.kind === "stamped" && a.action === "keep").map((a) => a.path);
  // An edit-record entry stays while its path is kept: a kept shared file, or a kept --force stamp.
  const keptMerged = actions.filter((a) => a.action === "keep" && edits?.files?.[a.path]).map((a) => a.path);
  const anyKept = keptStamped.length + keptMerged.length > 0;
  const records = {
    [STAMPS_REL]: !stamps ? "absent" : keptStamped.length ? "rewrite" : "delete",
    [EDITS_REL]: !edits ? "absent" : keptMerged.length ? "rewrite" : "delete",
  };
  for (const rel of OTHER_RECORDS) {
    const r = readRecorded(root, rel);
    records[rel] = r.problem || r.text === null ? "absent" : anyKept ? "keep" : "delete";
  }

  return {
    recorded: !!(stamps || edits),
    actions: actions.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    records,
    cortexDirs,
    keptCortex,
    keptCortexWhy,
    notRecorded: NOT_RECORDED,
    complete: !anyKept && !keptCortex.length,
  };
}

/** Remove the directories a deletion left empty, from `rel`'s parent up to (not including) the root. */
function sweepUp(root, rel) {
  let dir = dirname(rel);
  while (dir && dir !== "." && dir !== "/") {
    const abs = join(root, ...dir.split("/"));
    try {
      if (readdirSync(abs).length) return;
      rmdirSync(abs);
    } catch {
      return;
    }
    dir = dirname(dir);
  }
}

/**
 * Do what `planRemoval` decided. Reverts first (each through a temp file renamed into place), then the
 * deletions, then the generated directories, then Cortex's records, then the directories left empty. Returns `{ done, kept }`, repo-relative.
 */
export function applyRemoval(root, plan) {
  const done = [];
  for (const a of plan.actions) {
    if (a.action !== "revert") continue;
    const abs = resolveInRoot(root, a.path);
    const tmp = `${abs}.cortex-tmp`;
    try {
      writeFileSync(tmp, a.text);
      renameSync(tmp, abs);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    done.push(a.path);
  }
  const deleted = [];
  for (const a of plan.actions) {
    if (a.action !== "delete") continue;
    rmSync(resolveInRoot(root, a.path), { force: true });
    deleted.push(a.path);
    done.push(a.path);
  }

  for (const rel of plan.cortexDirs) {
    rmSync(resolveInRoot(root, rel), { recursive: true, force: true });
    done.push(`${rel}/`);
    deleted.push(rel);
  }
  // The records go last: a step above that fails leaves them, so the next run can finish the job.
  const stamps = readStamps(root);
  const edits = readEdits(root);
  for (const [rel, what] of Object.entries(plan.records)) {
    if (what === "delete") { rmSync(resolveInRoot(root, rel), { force: true }); deleted.push(rel); done.push(rel); }
  }
  if (plan.records[STAMPS_REL] === "rewrite" && stamps) {
    const keep = new Set(plan.actions.filter((a) => a.kind === "stamped" && a.action === "keep").map((a) => a.path));
    const doc = canonical(stamps);
    const files = Object.fromEntries(Object.entries(doc.files).filter(([p]) => keep.has(p)));
    const file = resolveInRoot(root, STAMPS_REL);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...doc, files }, null, 2) + "\n");
    renameSync(tmp, file);
  }
  if (plan.records[EDITS_REL] === "rewrite" && edits) {
    const keep = new Set(plan.actions.filter((a) => a.action === "keep").map((a) => a.path));
    writeEdits(root, { format: edits.format, files: Object.fromEntries(Object.entries(edits.files).filter(([p]) => keep.has(p))) });
  }

  for (const rel of deleted) sweepUp(root, rel);
  return { done, kept: plan.actions.filter((a) => a.action === "keep").map((a) => a.path) };
}
