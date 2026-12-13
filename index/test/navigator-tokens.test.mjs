// The vault navigator (tools/cortex.sh) and Cortex View (index/lib/view-html.mjs) are meant to read
// as one product. The navigator is bash and must run where Node is not installed, so it cannot
// import THEMES — it carries a copy of the palette and the font stacks. This holds the copy equal:
// "just soften one grey" in either file fails here, and the 7:1 contrast that view.test.mjs proves
// for THEMES then holds for the navigator too. See the table of deliberate copies in tools/AGENTS.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { THEMES, FONTS } from "../lib/view-html.mjs";

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tools", "cortex.sh"), "utf8");
const tokens = (t) => Object.entries(t).map(([k, v]) => `--${k}:${v};`).join("");

test("the navigator's light palette is Cortex View's, token for token", () => {
  assert.ok(SRC.includes(`:root{color-scheme:light;${tokens(THEMES.light)}}`), "light :root block differs from THEMES.light");
});

test("the navigator's dark palette is Cortex View's, under the OS preference and under the button", () => {
  assert.ok(SRC.includes(`@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;${tokens(THEMES.dark)}}}`),
    "the prefers-color-scheme block differs from THEMES.dark");
  assert.ok(SRC.includes(`:root[data-theme=dark]{color-scheme:dark;${tokens(THEMES.dark)}}`), "the data-theme=dark block differs from THEMES.dark");
});

test("the navigator uses Cortex View's three font stacks", () => {
  for (const [name, stack] of Object.entries(FONTS)) assert.ok(SRC.includes(`--f-${name}:${stack}`), `--f-${name} differs from FONTS.${name}`);
});

test("the navigator sets nothing under 13px, the canvas included", () => {
  const sizes = [
    ...[...SRC.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => [m[0], +m[1]]),
    ...[...SRC.matchAll(/(?:font:\s*|['"])(?:\d{3}\s+)?([\d.]+)px[\s/]/g)].map((m) => [m[0], +m[1]]),
  ];
  assert.ok(sizes.length > 30, "the sizes were found, or this proves nothing");
  assert.deepEqual(sizes.filter(([, px]) => px < 13).map(([s]) => s), [], "no size under 13px");
  // <small>, <sub> and <sup> shrink by default (font-size: smaller), so a rule styling one without
  // its own size slips under the floor while declaring nothing a size check can see: the legend's
  // "click to hide" rendered at 10.8px that way.
  const CSS = [...SRC.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
  assert.ok(CSS.length > 1000, "the stylesheet was found, or this proves nothing");
  const shrinking = [...CSS.matchAll(/([^{}]*\b(?:small|sub|sup)\b[^{}]*)\{([^}]*)\}/g)]
    .filter(([, sel]) => !/^\s*@/.test(sel))
    .filter(([, , body]) => !/font-size\s*:|font\s*:[^;]*\d+(?:\.\d+)?px/.test(body))
    .map(([, sel]) => sel.trim());
  assert.deepEqual(shrinking, [], "every rule for small, sub or sup sets its own font-size");
});
