export function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// The vault navigator's note id (#745): slugify() with a trailing `.md` dropped, except that every
// character from U+0080 up is kept as it is and only ASCII is lowercased. `първа.md` is `първа`,
// not the empty id that dropped the note from the map. Kept apart from slugify() on purpose:
// slugify() names files, team directories and tags, and the purge in cortex-scan-projects.sh has to
// find the files it named before. For an ASCII name the two agree. Reference copy for note_id() in
// tools/_cortex-lib.sh and the browser-side slug() in tools/cortex.sh; mcp/test/slug-parity.test.js
// pins all three.
export function noteId(s) {
  return String(s)
    .replace(/[A-Z]+/g, (c) => c.toLowerCase())
    .replace(/\.md$/, "")
    .replace(/[^a-z0-9\u0080-\uffff]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
