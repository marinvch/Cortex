// Lexical recall over a vault. This module owns SCORING — which note answers a query, and why.
// It deliberately owns no filesystem access: walking the tree and applying `.cortexignore` is the
// Vault's job (docs/adr/0007). Before that split, recall seeded its own recursive walk from the
// root and joined onto a local `dir`, which bypassed the path guard without ever writing
// `join(root, …)` — the kind of hole a syntactic check cannot see.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoTop } from "./gitsync.js";
import { slugify } from "./slug.js";
import { byText } from "./text.js";
import { openVault } from "./vault.js";

/** Absolute paths to every markdown file the vault considers knowledge. */
export function listMarkdown(root) {
  const vault = openVault(root);
  return vault.list("", { ext: ".md" }).map((rel) => vault.abs(rel));
}

// Text as it is compared: one normal form (macOS writes decomposed names, a keyboard composed ones),
// lower case, and a final sigma as a sigma. Every step keeps the length of the NFC text, so an index
// into the folded text is an index into the text: `İ` is the one letter whose lower case is longer.
function fold(s) {
  return String(s).normalize("NFC").replaceAll("\u0130", "i").toLowerCase().replaceAll("\u03c2", "\u03c3");
}

// Scripts written without spaces between words. A run of one is a phrase, so it is searched as the
// overlapping pieces it is made of: two characters where a character is near a word, three where it is
// a letter.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30fc]+|[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;
const IDEOGRAPHIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30fc]/u;

function pieces(run) {
  const chars = [...run];
  const n = IDEOGRAPHIC.test(run) ? 2 : 3;
  if (chars.length <= n) return [run];
  return chars.slice(0, chars.length - n + 1).map((_, i) => chars.slice(i, i + n).join(""));
}

/** The terms of a query: words in any script, and the pieces of a run that has no spaces in it. */
function tokenize(s) {
  const terms = [];
  for (const word of fold(s).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    let end = 0;
    for (const m of word.matchAll(UNSPACED)) {
      if (m.index > end) terms.push(word.slice(end, m.index));
      terms.push(...pieces(m[0]));
      end = m.index + m[0].length;
    }
    if (end < word.length) terms.push(word.slice(end));
  }
  return terms;
}

// `rel` is a root-relative POSIX path, so it splits on "/" regardless of host. Splitting on the
// platform separator here was a real bug class: on Windows a path built from POSIX segments has no
// backslashes to split on, so every project filter silently matched nothing. Same reasoning as
// mode.js — a separator is a fact about the string, not about the machine.
function matchesProject(rel, project) {
  if (!project) return true;
  // The name as given, or the file `capture` made from it.
  const names = new Set([fold(project), fold(slugify(project))].filter(Boolean));
  return fold(rel).split("/").some((seg) => names.has(seg.replace(/\.md$/, "")));
}

// --- scoring -------------------------------------------------------------------------------------
//
// BM25: a word counts by how rare it is among the notes searched, by how often the note says it with a
// falling return, and against the note's length. A raw count, the rule before it, gave "what is the
// payment retry policy" to the longest note with the most "is" and "the". Added to it: the title and
// the path are short and say what a note is about, so a word there outweighs a mention in the text, and
// a note whose name answers is found though its text never repeats it.
//
// A match is still a run of letters anywhere, so nothing the old rule found is lost, but it is worth
// what it is: the word, the start of a longer one (`cookie` in `cookies`), or letters inside one
// (`car` in `carpet`'s middle). The question's own ending is let go too (`плащането` finds `плащане`,
// `payments` finds `payment`), for less. That is a prefix and not a stemmer: no word list, any language.
//
// A filler word is known by how much of the text it is, since a small vault has too few notes for "how
// many of them say it" to tell. A word that is one in twenty of all words counts a sixth of a rare one.
// No stop-word list, so it holds for every language.
// The weights are held by the questions in mcp/test/recall-queries.js.
const K1 = 1.2;
const B = 0.75;
const WHOLE = 1;
const STARTS = 0.6;
const ENDING = 0.35;
const INSIDE = 0.15;
const IN_TITLE = 3;
const IN_NAME = 2.5;
const IN_FOLDER = 0.5;
const FILLER = 0.01; // the share of all words at which a word's weight is halved
const WORD_CHARS = 6; // characters a word takes, near enough to turn a length into a count
const HEAD = 2000; // characters a title is looked for in

const WORDY = /[\p{L}\p{M}\p{N}]/u;
const UNSPACED_CHAR = new RegExp(UNSPACED.source, "u");

const isLetter = (ch) => WORDY.test(ch) && !UNSPACED_CHAR.test(ch);
// The answer per code unit, asked of the regular expressions once: this runs at every match in a vault.
const LETTER = new Uint8Array(0x10000); // 0 not asked yet, 1 yes, 2 no

/** Is there a letter of a spaced script at `i`? */
function letterAt(s, i) {
  if (i < 0 || i >= s.length) return false;
  const c = s.charCodeAt(i);
  // Half of a pair is judged by the whole character.
  if (c >= 0xd800 && c <= 0xdfff) return isLetter(String.fromCodePoint(s.codePointAt(c >= 0xdc00 && i > 0 ? i - 1 : i)));
  return (LETTER[c] ||= isLetter(String.fromCharCode(c)) ? 1 : 2) === 1;
}

/** A term, and what is searched for: itself, or it without the ending a longer word may carry. */
function toTerm(t) {
  const phrase = UNSPACED_CHAR.test(t);
  const loose = !phrase && t.length >= 6 && /^[\p{L}\p{M}]+$/u.test(t);
  return { t, phrase, probe: loose ? t.slice(0, Math.max(4, t.length - 2)) : t };
}

/** How much `s` (folded) says the term, the most any one place says it, and where that place is. */
function occurrences(s, { t, phrase, probe }) {
  let sum = 0;
  let best = 0;
  let at = -1;
  for (let i = s.indexOf(probe); i !== -1; ) {
    const full = probe === t || s.startsWith(t, i);
    const starts = phrase || !letterAt(s, i - 1);
    const w = !full ? (starts ? ENDING : 0) : phrase ? WHOLE : !starts ? INSIDE : letterAt(s, i + t.length) ? STARTS : WHOLE;
    sum += w;
    if (w > best) { best = w; at = i; }
    i = s.indexOf(probe, i + (full ? t.length : probe.length));
  }
  return { sum, best, at };
}

/** A note's title, folded: its frontmatter's `title:` and its first `# heading`. */
function titleOf(lower) {
  const head = lower.slice(0, HEAD);
  const fm = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\n---/.exec(head)?.[1] ?? "";
  return `${/^title:(.*)$/m.exec(fm)?.[1] ?? ""} ${/^#[ \t]+(.*)$/m.exec(head)?.[1] ?? ""}`;
}

function snippetAt(text, at) {
  const start = Math.max(0, at - 60);
  // A cut through a surrogate pair leaves half a character at that end.
  return text.slice(start, start + 200).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").replace(/\s+/g, " ").trim();
}

export function recall(root, { query, project, limit = 8 }) {
  const vault = openVault(root);
  const terms = [...new Set(tokenize(query))].map(toTerm);
  if (!terms.length) return [];

  // One read of every note: what each says of each term, and how many notes say it at all.
  const found = [];
  const df = terms.map(() => 0);
  const uses = terms.map(() => 0);
  let notes = 0;
  let chars = 0;
  for (const { rel, text } of vault.texts("", { ext: ".md", keep: (r) => matchesProject(r, project) })) {
    const lower = fold(text);
    notes++;
    chars += lower.length;
    const cut = rel.lastIndexOf("/") + 1;
    const folder = fold(rel.slice(0, cut));
    const name = fold(rel.slice(cut).replace(/\.md$/, ""));
    let title = null;
    let any = false;
    const said = terms.map((term, i) => {
      const body = occurrences(lower, term);
      // The title is in the text, so it is looked at only for a word the text has.
      const inTitle = body.sum ? occurrences((title ??= titleOf(lower)), term).best : 0;
      const field = IN_TITLE * inTitle + IN_NAME * occurrences(name, term).best + IN_FOLDER * occurrences(folder, term).best;
      if (!body.sum && !field) return null;
      any = true;
      df[i]++;
      uses[i] += body.sum;
      return { tf: body.sum, best: body.best, at: body.at, field };
    });
    if (any) found.push({ rel, length: lower.length, said });
  }

  const words = chars / WORD_CHARS || 1;
  const rarity = df.map((n, i) => Math.log(1 + (notes - n + 0.5) / (n + 0.5)) * (FILLER / (FILLER + uses[i] / words)));
  const average = chars / notes || 1;
  const hits = found.map(({ rel, length, said }) => {
    const norm = 1 - B + B * (length / average);
    let score = 0;
    let shown = { at: 0, worth: 0 };
    said.forEach((m, i) => {
      if (!m) return;
      const tf = m.tf / norm + m.field;
      score += rarity[i] * ((tf * (K1 + 1)) / (tf + K1));
      const worth = rarity[i] * m.best; // the snippet shows the rarest word, as whole as it is said
      if (worth > shown.worth) shown = { at: m.at, worth };
    });
    return { rel, score, at: shown.at };
  });

  const times = new Map();
  const mtime = (rel) => times.get(rel) ?? times.set(rel, vault.mtimeMs(rel)).get(rel);
  hits.sort((a, b) => b.score - a.score || mtime(b.rel) - mtime(a.rel) || byText(a.rel, b.rel));
  // Callers get absolute paths, as they always have. `list` is root-relative because that is the
  // safe internal currency; the conversion back is explicit and happens exactly here. The text is read
  // again for the few notes shown rather than held for every note that matched.
  return hits.slice(0, limit).map(({ rel, score, at }) => {
    let snippet = "";
    try { snippet = snippetAt(vault.read(rel).normalize("NFC"), at); } catch { /* gone since it was scored */ }
    return { path: vault.abs(rel), score: Number(score.toPrecision(4)), snippet };
  });
}

/** A search that cannot be made. `code` is `no_query`, `bad_limit` or `nothing_to_read`. */
export class RecallRefused extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RecallRefused";
    this.code = code;
  }
}

/**
 * `cortex recall`: the tool's search for someone without the server. `brain` is null when no root is
 * set, and then the repo's committed `.cortex/` is read, as a catch-up reads it: writes nothing, reads no
 * vault that was not named. Returns `{ root, hits }`, the hits exactly as the tool gives them.
 */
export function recallFrom(brain, { query, project, limit = 8 }, { cwd, top = repoTop }) {
  if (!tokenize(query ?? "").length) throw new RecallRefused("no_query", "recall needs at least one word to look for");
  if (!Number.isInteger(limit) || limit < 1) throw new RecallRefused("bad_limit", "--limit is a whole number from 1");
  let root = brain?.root;
  if (!root) {
    const repo = top(cwd);
    if (!repo) {
      throw new RecallRefused("nothing_to_read", "recall found nothing to search: the current directory is not inside a git repository and CORTEX_ROOT is not set. Run it from a repo with Cortex memory, or set CORTEX_ROOT to your vault.");
    }
    root = join(repo, ".cortex");
  }
  if (!existsSync(root)) throw new RecallRefused("nothing_to_read", `recall found nothing to search: there is no .cortex/ yet, looked for at ${root}.`);
  return { root, hits: recall(root, { query, project, limit }) };
}
