// Lexical recall over a vault. This module owns SCORING — which note answers a query, and why.
// It deliberately owns no filesystem access: walking the tree and applying `.cortexignore` is the
// Vault's job (docs/adr/0007). Before that split, recall seeded its own recursive walk from the
// root and joined onto a local `dir`, which bypassed the path guard without ever writing
// `join(root, …)` — the kind of hole a syntactic check cannot see.

import { slugify } from "./slug.js";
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

export function recall(root, { query, project, limit = 8 }) {
  const vault = openVault(root);
  const terms = tokenize(query);
  const hits = [];
  for (const rel of vault.list("", { ext: ".md" })) {
    if (!matchesProject(rel, project)) continue;
    let text;
    try { text = vault.read(rel).normalize("NFC"); } catch { continue; }
    const lower = fold(text);
    let score = 0;
    for (const t of terms) {
      let idx = 0;
      while ((idx = lower.indexOf(t, idx)) !== -1) { score++; idx += t.length; }
    }
    if (score === 0) continue;
    // snippet around first matching term
    const first = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
    const start = Math.max(0, first - 60);
    // A cut through a surrogate pair leaves half a character at that end.
    const snippet = text.slice(start, start + 200).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").replace(/\s+/g, " ").trim();
    hits.push({ rel, score, snippet, mtime: vault.mtimeMs(rel) });
  }
  hits.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
  // Callers get absolute paths, as they always have. `list` is root-relative because that is the
  // safe internal currency; the conversion back is explicit and happens exactly here.
  return hits.slice(0, limit).map(({ rel, score, snippet }) => ({ path: vault.abs(rel), score, snippet }));
}
