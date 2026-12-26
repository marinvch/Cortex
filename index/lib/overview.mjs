// overview.mjs — the facts the Overview tab shows that the index itself does not carry.
//
// The index is a picture of the tree. The Overview also answers "what state is this repo in": is the
// index current, which profile is this install serving, what did the team last write down, how busy
// has the code been. Those live in git, in `.cortex/memory/` and in the environment, so they are
// read here — once, at render time — and handed to the page as plain data.
//
// Determinism still holds, with one boundary drawn on purpose. Nothing here reads the clock: every
// window is anchored to the INDEXED COMMIT's own date, never to "now", so the same commit renders the
// same churn and the same timeline on any machine on any day. What does change the page is the repo's
// state — a new memory entry, a stale index — which is the thing the page is there to report.
//
// Every field that cannot be read says why, instead of rendering a zero. "0 commits in 30 days" and
// "not a git repository" are different answers, and a dashboard that draws the first when it means
// the second is the kind of confident wrong number this package exists to avoid.

import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { list as listMemory, recent as recentMemory } from "../../core/memory.js";
import { resolveProfile } from "../../core/profile.js";
import { gitReader } from "./changed.mjs";
import { analyse } from "./findings.mjs";
import { byText } from "./order.mjs";

const DAY = 86_400;
export const CHURN_DAYS = 30;
const TIMELINE_MAX = 10;
// Days, not files: a day with five authors is five files and still one day of the timeline.
const MEMORY_DAYS = 3;
const SEVERITIES = ["critical", "high", "medium", "low"];

/** `YYYY-MM-DD` of a unix timestamp, in UTC so a machine's timezone cannot move a commit a day. */
function isoDay(ts) {
  const d = new Date(ts * 1000);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b`, both `YYYY-MM-DD`. */
function daysBetween(a, b) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}

/**
 * The entries in one memory file: `## HH:MM · kind` headings, each with the first line of its body.
 * A digest is often long; the timeline needs the sentence that says what it is about, not all of it.
 */
export function memoryEntries(day, text, author = null) {
  const out = [];
  const lines = String(text).replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^##\s+(\d{2}:\d{2})\s*·\s*(.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    let body = "";
    for (let j = i + 1; j < lines.length && !lines[j].startsWith("## "); j++) {
      const t = lines[j].trim();
      if (t) { body = t; break; }
    }
    // Markdown emphasis reads as noise in a one-line list; the words stay, the asterisks go.
    body = body.replace(/\*\*|__|`/g, "");
    out.push({ date: day, time: m[1], kind: "memory", tag: m[2], author, title: body.length > 140 ? body.slice(0, 139) + "…" : body });
  }
  return out;
}

// The order of memory entries within a day of the timeline: newest minute first. At one minute,
// entries with no author (an old day file) come before those with one, authors go by slug, and
// within one file the later entry comes first, because a file is written oldest first. Every key is
// read off the files, so the order is the same on every machine. `HH:MM` is each writer's own clock
// with no time zone: this is a stable order for display, not a claim about who wrote first.
//
// It does not compare dates. `buildOverview` sorts the whole timeline by day, and that sort is
// stable, so the order given here survives inside each day.
function byTimeThenAuthor(a, b) {
  const [x, y] = [a.e, b.e];
  if (x.time !== y.time) return x.time < y.time ? 1 : -1;
  if (x.author !== y.author) {
    if (x.author === null) return -1;
    if (y.author === null) return 1;
    return x.author < y.author ? -1 : 1;
  }
  return b.at - a.at;
}

// core/memory.js owns the store's layout — a day file, or one file per author in a day directory —
// so this asks it for rows and never lists the directory itself. The author is the one on the row,
// which core takes from the path; the heading inside the file is not read for it.
function readMemory(root) {
  const cortex = join(root, ".cortex");
  const files = listMemory(cortex);
  if (!files.length) return { newest: null, days: 0, entries: [] };
  const found = [];
  for (const f of recentMemory(cortex, { days: MEMORY_DAYS })) {
    memoryEntries(f.day, f.content, f.author).forEach((e, at) => found.push({ e, at }));
  }
  return {
    newest: files[0].day,
    days: new Set(files.map((f) => f.day)).size,
    entries: found.sort(byTimeThenAuthor).map((t) => t.e),
  };
}

// A shallow clone — `git clone --depth 1`, the natural way to try Cortex on somebody else's repo —
// holds one commit, so every file has been "changed once" and every window holds one commit. Drawn
// as churn, that is a confident wrong picture: hot spots that are the first ten files alphabetically,
// and "1 commit in 30 days" for a project that ships weekly. It is named instead.
export const SHALLOW_NOTE =
  "this is a shallow clone, so git holds too little history to measure churn — `git fetch --unshallow` fetches the rest";

function readChurn(git, commit, shallow) {
  if (!commit) return { unavailable: "the index records no commit" };
  if (shallow) return { unavailable: SHALLOW_NOTE };
  const head = git(["show", "-s", "--format=%ct", commit]);
  if (head.error) return { unavailable: "the indexed commit is not readable from git" };
  const end = Number(head.out.trim());
  const start = end - CHURN_DAYS * DAY;
  // `--since=@<epoch>` is an absolute instant, so the window is the 30 days that ended at the indexed
  // commit — never the 30 days before whenever someone happened to open the page.
  const log = git(["log", commit, `--since=@${start}`, "--format=%ct"]);
  if (log.error) return { unavailable: "git log failed: " + log.error };
  const days = new Array(CHURN_DAYS).fill(0);
  let commits = 0;
  for (const line of log.out.split("\n")) {
    const ts = Number(line.trim());
    if (!ts || ts < start || ts > end) continue;
    const slot = Math.min(CHURN_DAYS - 1, Math.floor((ts - start) / DAY));
    days[slot] += 1;
    commits += 1;
  }
  return { commits, days, from: isoDay(start), to: isoDay(end) };
}

// Dated in UTC, like `commitDate` and the churn window. This read `%cs` — the committer's own local
// date — so a commit made at 01:00 in +09:00 sat a day later in the timeline than in the status bar
// above it, on the same page. One convention, and the page says which one.
//
// No author is asked for (#741). The timeline draws a commit as its short id and subject and never
// named who made it, yet `%an` rode along into the data the page inlines — and the page is published
// and passed around, so every author's name shipped with it; a site sync had to blank them by hand.
// Authors are personal data (stories.mjs says the same): what the page does not show, it does not
// carry. A view that needs them later gets an explicit, off-by-default flag, not this field back.
function readCommits(git, commit) {
  if (!commit) return [];
  const log = git(["log", "-n", "8", commit, "--format=%ct%x1f%h%x1f%s"]);
  if (log.error) return [];
  return log.out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ts, sha, subject = ""] = line.split("\x1f");
      const date = Number(ts) ? isoDay(Number(ts)) : "";
      return { date, time: "", kind: "commit", tag: sha, title: subject.length > 140 ? subject.slice(0, 139) + "…" : subject };
    });
}

function readFindings(index, root) {
  try {
    const all = analyse(index, root);
    const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
    for (const f of all) if (f.severity in counts) counts[f.severity] += 1;
    const rank = (f) => SEVERITIES.indexOf(f.severity);
    const top = [...all]
      .sort((a, b) => rank(a) - rank(b) || byText(String(a.kind), String(b.kind)))
      .slice(0, 3)
      .map((f) => ({ severity: f.severity, kind: f.kind, title: f.title }));
    return { counts, total: all.length, top };
  } catch (e) {
    return { unavailable: "the findings pass failed: " + String(e?.message ?? e).split("\n")[0] };
  }
}

function readProfile(env) {
  try {
    const p = resolveProfile({ env });
    return { name: p.profile, source: p.source };
  } catch (e) {
    return { name: "unknown", source: "invalid CORTEX_PROFILE", unavailable: String(e?.message ?? e) };
  }
}

/**
 * The version of the Cortex that drew the page, from the one file every release stamps. It belongs
 * to the tool, not to the repo — the same install renders the same number on every repo it reads.
 */
function readCortexVersion() {
  try {
    const v = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();
    return /^\d+\.\d+\.\d+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Which of Cortex's own generated outputs exist — the "output" column of the Structure tab. */
function readGenerated(root) {
  const at = (rel) => existsSync(join(root, rel));
  return [
    { path: ".cortex/index/", what: "the index", present: at(".cortex/index/index.json") },
    { path: ".cortex/findings/", what: "findings reports", present: at(".cortex/findings") },
    { path: ".cortex/view/", what: "this page", present: true },
    { path: ".cortex/memory/", what: "team memory — committed", present: at(".cortex/memory") },
  ];
}

/**
 * Build the Overview's facts. `stale` is the caller's freshness answer (`true` / `false` / `null`
 * for "cannot tell"); `git` is injectable so the no-git state is testable without deleting `.git`.
 */
export function buildOverview(index, root, { stale = null, env = {}, git = gitReader(root) } = {}) {
  const commit = index.commit || "";
  const probe = git(["rev-parse", "--is-inside-work-tree"]);
  const hasGit = !probe.error && probe.out.trim() === "true";
  let shallow = false;
  if (hasGit) {
    const s = git(["rev-parse", "--is-shallow-repository"]);
    shallow = !s.error && s.out.trim() === "true";
  }

  // The date of the indexed commit, in UTC. NOT when the index was built — the index carries no
  // clock (determinism), so the page must not call this "indexed"; it said so, and showed a date a
  // month older than the run that produced it.
  let commitDate = null;
  if (hasGit && commit) {
    const d = git(["show", "-s", "--format=%ct", commit]);
    if (!d.error && d.out.trim()) commitDate = isoDay(Number(d.out.trim()));
  }

  const memory = readMemory(root);
  const churn = hasGit ? readChurn(git, commit, shallow) : { unavailable: "not a git repository" };
  const commits = hasGit ? readCommits(git, commit) : [];

  // Newest day first. Within a day, memory before commits (it says why; the commits say what), and
  // each source keeps its own order — git's is already newest first, and memory was sorted above.
  // Ties are broken by that position, never by comparing two empty times, which is not an order.
  const tagged = [...memory.entries, ...commits].map((e, i) => ({ e, i }));
  const timeline = tagged
    .sort((a, b) =>
      (a.e.date < b.e.date ? 1 : a.e.date > b.e.date ? -1 : 0) ||
      (a.e.kind === b.e.kind ? 0 : a.e.kind === "memory" ? -1 : 1) ||
      a.i - b.i)
    .map((t) => t.e)
    .slice(0, TIMELINE_MAX);

  return {
    cortex: readCortexVersion(),
    commit: commit ? commit.slice(0, 7) : null,
    commitDate,
    shallow,
    index: stale === null ? "unknown" : stale ? "stale" : "fresh",
    profile: readProfile(env),
    memory: {
      newest: memory.newest,
      days: memory.days,
      // How far the team's written memory trails the code it describes — anchored to the indexed
      // commit, not to today, so the number is the same on every machine.
      lagDays: memory.newest && commitDate ? Math.max(0, daysBetween(memory.newest, commitDate)) : null,
    },
    churn,
    findings: readFindings(index, root),
    timeline,
    timelineNote: hasGit ? null : "not a git repository — only memory entries can be listed",
    generated: readGenerated(root),
  };
}
