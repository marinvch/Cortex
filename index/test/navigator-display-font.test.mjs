// #743. Both pages set headings, labels and figures in the display font, often in spaced capitals.
// With a page in Bulgarian (lang="bg"), a display font that carries Bulgarian `locl` forms
// (Bahnschrift, first in the stack on Windows) draws Cyrillic lowercase in its alternate shapes:
// т as m, и as u, п as n, д as g, so "заети" reads "3aemu". Spaced capitals make Cyrillic harder to
// read again. So the display font is kept for figures and fixed Latin chrome, and any element that
// can hold user text (a note title, a folder or area name, a badge, a reader heading, a commit
// subject, a file name) is set in the UI font, in normal case and spacing.
//
// This holds that at the CSS level, in the vault navigator (tools/cortex.sh) and in Cortex View
// (index/lib/view-html.mjs): no rule that applies the display font, text-transform:uppercase or wide
// letter-spacing may target a user-content selector, @media blocks included, and every rule that
// still uses the display or the mono font turns `locl` off after its font shorthand. A selector test
// cannot see inheritance or canvas text; the Playwright pass recorded in the PR for #743 checked the
// computed style of every Cyrillic text node on a lang="bg" fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { buildView } from "../lib/view.mjs";
import { renderHtml, FONTS } from "../lib/view-html.mjs";

const NAV_SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tools", "cortex.sh"), "utf8");

// The selectors that can hold text from the user's notes, repo or history. Listed, so a new rule
// that styles one of them is checked, and so a rename here fails the "every one exists" test below.
const NAV_USER = [
  "#reader h1.nt", ".md", ".md h1", ".md h2", ".md h3", ".md h4", ".md h5", ".md h6",
  ".list .sect", ".badge", ".row .nm", ".lg .nm", ".tl .tt", ".tl .tag", "#tip .t", "#tip .m",
  ".chip", ".card h3", ".card .s", ".card .p", "#reader .path", ".hint",
];
const VIEW_USER = [
  "#reader h1", ".list .sect", ".badge", ".row .nm", ".tl .tt", ".tl .tag", "#tip .t", "#tip .m",
  ".chip", ".card h3", ".card .p", ".sb .nm", ".here .t", ".here .w", ".st", "#legend .lg .nm",
  ".hint", ".step .ti", ".step .wy", "td",
];

/** Every style rule in a stylesheet, with the at-rules it sits in. A brace-depth walk, not a regex:
 *  `[^{}]*\{[^}]*\}` reads `@media (...){ .a{...}` as one rule and loses `.a`. */
export function rules(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [], stack = [];
  let i = 0, start = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === "{") {
      const head = css.slice(start, i).trim();
      if (head.startsWith("@")) { stack.push(head); start = i + 1; i++; continue; }
      const end = css.indexOf("}", i);
      out.push({ sel: head, body: css.slice(i + 1, end), at: [...stack] });
      i = end + 1; start = i; continue;
    }
    if (c === "}") { stack.pop(); start = i + 1; }
    i++;
  }
  return out;
}

const styles = (html) => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");

/** A font or font-family declaration naming the display stack; the custom property defining it is not one. */
const usesDisplay = (body) => body.split(";").some((d) => /^\s*font(-family)?\s*:/.test(d)
  && (d.includes("var(--f-display)") || d.includes(FONTS.display) || d.includes("Bahnschrift")));

// The mono stack has the same trap: Cascadia Mono, first on Windows, ships Bulgarian forms too, so a
// file path such as бележки/първа.md drew в as B and к as k. Paths stay monospace, with locl off.
const usesMono = (body) => body.split(";").some((d) => /^\s*font(-family)?\s*:/.test(d)
  && (d.includes("var(--f-mono)") || d.includes(FONTS.mono)));

/** What makes a rule display-styled: the display font, capitals, or letter-spacing over 0.02em. */
function shouts(body) {
  const why = [];
  if (usesDisplay(body)) why.push("display font");
  if (/text-transform\s*:\s*uppercase/.test(body)) why.push("uppercase");
  for (const m of body.matchAll(/letter-spacing\s*:\s*(-?[\d.]+)(em|px)/g)) {
    if ((m[2] === "em" && +m[1] > 0.02) || (m[2] === "px" && +m[1] > 0.3)) why.push("letter-spacing " + m[1] + m[2]);
  }
  return why;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const subject = (sel) => sel.replace(/\s*([>+~])\s*/g, " ").trim().split(/\s+/).pop().replace(/::?[\w-]+(\([^)]*\))?/g, "");
const classes = (compound) => [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
/** Does a rule's selector reach a user-content selector? When the user selector's subject carries a
 *  class, any selector whose subject has that class counts, whatever the ancestors are written as:
 *  `.sect`, `#nlist .sect` and `.list .sect.on` all style a section name. A bare tag subject (`.md h1`,
 *  `td`) is matched with its ancestors, or every h2 in the page would count as a markdown heading. */
function targets(sel, user) {
  const s = subject(sel), u = subject(user), uc = classes(u);
  if (uc.length) {
    const tag = (u.match(/^[a-z][\w-]*/i) || [])[0];
    return uc.every((c) => classes(s).includes(c)) && (!tag || s.startsWith(tag));
  }
  return new RegExp("(^|[\\s>+~])" + esc(user) + "([.:#\\[][^\\s>+~]*)?$").test(sel.replace(/\s+/g, " ").trim());
}

function violations(css, users) {
  const bad = [];
  for (const r of rules(css)) {
    const why = shouts(r.body);
    if (!why.length) continue;
    for (const sel of r.sel.split(",")) for (const u of users) {
      if (targets(sel, u)) bad.push(`${r.at.length ? r.at.join(" ") + " " : ""}${sel.trim()} (${u}): ${why.join(", ")}`);
    }
  }
  return bad;
}

function lockless(css) {
  return rules(css).filter((r) => usesDisplay(r.body) || usesMono(r.body)).filter((r) => {
    const f = Math.max(r.body.search(/(^|;)\s*font\s*:/), r.body.search(/font-family\s*:/));
    const l = r.body.search(/font-feature-settings\s*:\s*"locl"\s*0/);
    return l < 0 || l < f;
  }).map((r) => r.sel);
}

function viewHtml() {
  const idx = {
    version: "1", root: "/tmp/x", commit: "abc",
    stats: { files: 2, lines: 50, edges: 1, tests: 0, languages: { javascript: 2 }, skipped: [] },
    files: [
      { path: "src/a.js", lang: "javascript", category: "code", lines: 40, commits: 9, isTest: false, isEntry: true, imports: ["src/b.js"], inbound: 0 },
      { path: "src/b.js", lang: "javascript", category: "code", lines: 10, commits: 3, isTest: false, isEntry: false, imports: [], inbound: 1 },
    ],
    edges: [{ from: "src/a.js", to: "src/b.js", type: "imports" }],
    areas: [{ id: "area:src", name: "src", description: "Files under src/", paths: ["src/a.js", "src/b.js"] }],
    layers: [{ depth: 0, paths: ["src/b.js"] }, { depth: 1, paths: ["src/a.js"] }],
    cycles: [], stack: {},
  };
  return renderHtml(buildView(idx, "/tmp/x"));
}

for (const [name, html, users] of [["the navigator", NAV_SRC, NAV_USER], ["Cortex View", viewHtml(), VIEW_USER]]) {
  const css = styles(html);

  test(`${name}: the CSS walk sees the stylesheet, its @media blocks and its display rules`, () => {
    const all = rules(css);
    assert.ok(all.length > 80, `found ${all.length} rules`);
    assert.ok(all.some((r) => r.at.some((a) => a.startsWith("@media (max-width"))), "rules inside @media are walked");
    // The detector must fire on the chrome it is meant to allow, or a pass proves nothing.
    assert.ok(violations(css, [".sh"]).length > 0, "the section label .sh is display-styled, and the check sees it");
  });

  test(`${name}: every listed user-content selector is in the page`, () => {
    for (const u of users) {
      const last = u.split(" ").pop();
      const cls = (last.match(/\.([\w-]+)$/) || [])[1];
      assert.ok(cls ? new RegExp(`class=["'][^"']*\\b${esc(cls)}\\b|className=['"]${esc(cls)}\\b|\\.${esc(cls)}\\b`).test(html) : html.includes(`<${last}`) || css.includes(u),
        `${u} is not in ${name}; update the list`);
    }
  });

  test(`${name}: no display font, capitals or wide spacing on text that can hold user content`, () => {
    assert.deepEqual(violations(css, users), []);
  });

  test(`${name}: where the display or mono font is used, locl is turned off after the font shorthand`, () => {
    assert.deepEqual(lockless(css), [], "every display- or mono-font rule sets font-feature-settings:\"locl\" 0 after its font");
  });
}
