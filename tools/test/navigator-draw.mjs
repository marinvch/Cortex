// navigator-draw.mjs — run a generated cortex.html's own script against a stub DOM and canvas, and
// print what its first frame stroked. Not a test file: cortex-navigator-data.test.sh calls it.
//
// `node:vm` and a hand-written stub, as index/test/browser.mjs does for Cortex View, because ADR 0004
// rules out a dependency and a headless browser is one. It cannot see layout; it sees the draw calls:
// which lines were stroked, how faint, and with what dash, for each Implicit-links state.
//
//   node tools/test/navigator-draw.mjs <cortex.html>   → JSON: { imp, strokes: { off, quiet, all } }
import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync(process.argv[2], "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const app = scripts.find((s) => s.includes("const DATA="));

const TOKENS = { "--glow": "255,150,50", "--glow-hot": "255,232,196", "--link": "rgba(255,160,80,.085)", "--blend": "lighter",
  "--bad": "#ffaba1", "--ink": "#fbf3e8", "--bg": "#17110b", "--band": "rgba(255,196,130,.05)", "--f-ui": "system-ui" };
let strokes = [];
const ctx = new Proxy({ _dash: [] }, {
  get(t, k) {
    if (k === "setLineDash") return (d) => { t._dash = d.slice(); };
    if (k === "stroke") return () => { strokes.push({ style: String(t.strokeStyle), width: t.lineWidth, dash: t._dash.join(",") }); };
    if (k === "measureText") return (s) => ({ width: String(s).length * 7 });
    if (k === "createRadialGradient") return () => ({ addColorStop() {} });
    if (k in t) return t[k];
    return () => {};
  },
  set(t, k, v) { t[k] = v; return true; },
});
const el = () => {
  const e = { style: {}, dataset: {}, children: [], textContent: "", disabled: false, hidden: false, _h: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
    appendChild(c) { this.children.push(c); return c; }, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], remove() {}, focus() {},
    setPointerCapture() {}, getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 1000, height: 700, left: 0, top: 0, right: 1000, bottom: 700 }) };
  Object.defineProperty(e, "innerHTML", { get() { return this._h; }, set(v) { this._h = v; this.children = []; } });
  return e;
};
const els = new Map();
const document = {
  documentElement: el(), hidden: false, activeElement: null,
  getElementById: (id) => { if (!els.has(id)) els.set(id, el()); return els.get(id); },
  querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {},
};
const sandbox = {
  document, window: {}, navigator: {}, localStorage: { getItem: () => null, setItem() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), getComputedStyle: () => ({ getPropertyValue: (v) => TOKENS[v] || "#000000" }),
  requestAnimationFrame: () => 0, addEventListener() {}, setTimeout: () => 0, clearTimeout() {},
  innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1, console,
};
sandbox.window = sandbox;
vm.runInNewContext(app, sandbox);

const NAV = sandbox.NAV;
const mentionStrokes = () => strokes.filter((s) => s.dash === "1,4");
const out = { imp: NAV.opt.imp, draw: NAV.DRAW, strokes: {} };
for (const state of ["quiet", "off", "all"]) {
  NAV.opt.imp = state; strokes = []; NAV.refilter();
  out.strokes[state] = mentionStrokes();
}
process.stdout.write(JSON.stringify(out));
