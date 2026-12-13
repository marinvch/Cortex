// The vault navigator must fit any window from 320 to 1920 CSS pixels — which is also what browser
// zoom produces: a 1874px window at 125% is a 1499px page, at 150% a 1249px one. At such a width the
// owner saw the legend's counts and the theme button cut off at the right edge.
//
// CI has no browser (ADR 0004: no dependency, and a headless browser is one), so this holds the CSS
// rules the fit depends on. The geometry itself is checked by tools/test/navigator-fit.playwright.js,
// run by hand in a headless browser at 1920, 1874, 1499, 1366, 1280, 1249, 1180, 1024, 900, 720, 600, 390 and 320,
// with normal and enlarged text; it asserts no horizontal scroll and nothing past the right edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tools", "cortex.sh"), "utf8");
const rule = (sel) => {
  const i = SRC.indexOf("\n" + sel + "{");
  assert.ok(i >= 0, `${sel} rule is found`);
  return SRC.slice(i + sel.length + 2, SRC.indexOf("}", i));
};

test("the header wraps instead of pushing the search and theme button off the edge", () => {
  assert.match(rule("#top"), /flex-wrap:wrap/);
  assert.match(rule("#tabs"), /flex-wrap:wrap/);
  assert.match(rule("#theme"), /flex:0 0 auto/, "the theme button never shrinks or is squeezed out");
  assert.match(rule("#q"), /flex:0 1 \d+px/, "the search box gives way first");
});

test("every map column can shrink to nothing before it overflows the window", () => {
  const cols = rule("#v-map.on").match(/grid-template-columns:([^;]+)/)[1];
  const tracks = cols.match(/minmax\([^()]*(?:\([^()]*\))?[^()]*\)/g) || [];
  assert.equal(tracks.length, 3, "three tracks");
  for (const t of tracks) assert.match(t, /^minmax\(0,/, `${t} has a zero minimum`);
  assert.match(rule(".col"), /min-width:0/, "a column's content cannot force it wider than its track");
});

test("legend rows and timeline tags wrap their text and keep the count in view", () => {
  assert.match(rule(".lg .nm"), /min-width:0/);
  assert.match(rule(".lg .ct"), /flex:0 0 auto/);
  assert.match(rule(".tl .tag"), /overflow-wrap:anywhere/);
});

test("the three columns stack below 1180px", () => {
  const i = SRC.indexOf("@media (max-width:1180px){");
  assert.ok(i >= 0, "the breakpoint is there");
  assert.match(SRC.slice(i, i + 200), /#v-map\.on\{display:block/);
});
