import { createHash } from "node:crypto";

// What a person's name for something becomes as a file name, a team directory or a tag.
//
// An ASCII name keeps the rule every existing vault was written with: lower case, each run of anything
// else is one `-`. That rule kept [a-z0-9] alone, so a name in another script came out empty and every
// such project shared `projects/.md`. A name with a non-ASCII character in it keeps its letters, marks
// and digits, whatever the script, so `Лични финанси` is `лични-финанси`.
//
// Three properties, held by mcp/test/slug.test.js:
//   - Case, the separator and the Unicode normal form are spelling. Two names that differ in anything
//     else (outside ASCII, where the old rule stands) get two slugs: when a symbol had to be dropped,
//     `Проект 🚀`, the slug ends in a hash of the name.
//   - A slug is its own slug, because callers pass back what a listing returned.
//   - Empty means there was no name: only spaces, dots, dashes, slashes. A caller refuses it.
const SEPARATOR = /[\p{Z}\p{Pd}\s._/\\]/gu;
const MAX_BYTES = 120; // a file name holds 255, and a Cyrillic letter is two

export function slugify(s) {
  const name = String(s).toWellFormed().normalize("NFC");
  const lower = name.toLowerCase().normalize("NFC");
  const hash = () => createHash("sha256").update(lower).digest("hex").slice(0, 8);
  const dropped = /[^\p{L}\p{M}\p{N}]/u.test(lower.replace(SEPARATOR, ""));
  if (/^[\x00-\x7f]*$/.test(name)) {
    const ascii = lower.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return ascii || (dropped ? `x-${hash()}` : "");
  }
  const kept = lower.replace(/(?:[^\p{L}\p{M}\p{N}]\p{M}*)+/gu, "-").replace(/^-|-$/g, "");
  // A mark goes with the symbol it sat on: an emoji's variation selector alone is an invisible name.
  if (!kept) return dropped ? `x-${hash()}` : "";
  if (Buffer.byteLength(kept) <= MAX_BYTES) return dropped ? `${kept}-${hash()}` : kept;
  let short = "";
  for (const ch of kept) {
    if (Buffer.byteLength(short + ch) > MAX_BYTES - 9) break;
    short += ch;
  }
  return `${short.replace(/-$/, "")}-${hash()}`;
}

/** The file every project whose name had no ASCII letter or digit was once written to. Read, never written. */
export const UNNAMED_PROJECT = "projects/.md";

/** Would an older Cortex have given this name the empty slug? */
export const wasUnnamed = (s) => !/[a-z0-9]/i.test(String(s));

export const UNNAMED_NOTICE =
  `${UNNAMED_PROJECT} holds notes an older Cortex captured under every project whose name had no a-z or 0-9, mixed together. ` +
  "It was left as it is; sort its lines into the projects they belong to by hand.";

// The vault navigator's note id (#745): slugify() with a trailing `.md` dropped, except that every
// character from U+0080 up is kept as it is and only ASCII is lowercased. `първа.md` is `първа`,
// not the empty id that dropped the note from the map. Kept apart from slugify() on purpose:
// this one is bytewise so a shell and a browser can hold the same rule, and it neither folds the case
// of another script nor drops a symbol. For an ASCII name the two agree. Reference copy for note_id() in
// tools/_cortex-lib.sh and the browser-side slug() in tools/cortex.sh; mcp/test/slug-parity.test.js
// pins all three.
export function noteId(s) {
  return String(s)
    .replace(/[A-Z]+/g, (c) => c.toLowerCase())
    .replace(/\.md$/, "")
    .replace(/[^a-z0-9\u0080-\uffff]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
