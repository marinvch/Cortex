// navigator-draw.mjs — run a generated cortex.html's own script against a stub DOM and canvas, and
// print what its first frame stroked. Not a test file: cortex-navigator-data.test.sh calls it.
//
// `node:vm` and a hand-written stub, as index/test/browser.mjs does for Cortex View, because ADR 0004
// rules out a dependency and a headless browser is one. It cannot see layout; it sees the draw calls:
// which lines were stroked, how faint, and with what dash, for each Implicit-links state.
//
//   node tools/test/navigator-draw.mjs <cortex.html>
//   → JSON: { imp, draw, strokes: { off, quiet, all }, fill, cloud, nodeLabels, labelRule, lanes, lanesHidingArchive }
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
const el = (id) => {
  const e = { style: {}, dataset: {}, children: [], textContent: "", disabled: false, hidden: false, _h: "", on: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
    appendChild(c) { this.children.push(c); return c; }, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }, querySelector: () => null, querySelectorAll: () => [], remove() {}, focus() {},
    setPointerCapture() {}, getContext: () => ctx,
    // The canvas is 1000×700; the caption over it a 500×60 box at its top left.
    getBoundingClientRect: () => (id === "cap" ? { width: 500, height: 60, left: 0, top: 0, right: 500, bottom: 60 }
      : { width: 1000, height: 700, left: 0, top: 0, right: 1000, bottom: 700 }) };
  Object.defineProperty(e, "innerHTML", { get() { return this._h; }, set(v) { this._h = v; this.children = []; } });
  return e;
};
const els = new Map();
const document = {
  documentElement: el(), hidden: false, activeElement: null,
  getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); },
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
NAV.opt.imp = "quiet"; NAV.refilter();
const L = NAV.labels();
out.fill = NAV.fill(); out.cloud = NAV.cloud(); out.lanes = NAV.lanes();
out.nodeLabels = L.filter((r) => r.kind === "node").length;
out.overlaps = 0; for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const a = L[i], b = L[j];
  if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.overlaps++; }
out.labelRule = [5, 20, 30, 40, 60, 400].map((p) => NAV.labelCount(p));
NAV.opt.arch = true; NAV.refilter(); out.lanesHidingArchive = NAV.lanes(); NAV.opt.arch = false; NAV.refilter();
// A tap on a note, through the canvas's own pointer handlers, at the point NAV.point reports.
const tapId = process.argv[3];
if (tapId && NAV.point(tapId)) {
  const cv = document.getElementById("cv"), [x, y] = NAV.point(tapId);
  const ev = (type) => ({ type, clientX: x, clientY: y, pointerId: 1, pointerType: "touch", preventDefault() {} });
  strokes = [];
  for (const f of cv.on.pointerdown || []) f(ev("pointerdown"));
  for (const f of cv.on.pointerup || []) f(ev("pointerup"));
  const lab = NAV.labels().find((r) => r.kind === "node" && r.id === tapId);
  out.tap = { hot: strokes.filter((st) => st.style.startsWith("rgba(255,232,196,")).length,
    ringDrawn: strokes.some((st) => st.style === TOKENS["--ink"] && st.width === 2), turning: NAV.turning(),
    label: lab ? [lab.y, lab.y + lab.h] : null, ring: [y - NAV.ring(tapId), y + NAV.ring(tapId)] };
}
process.stdout.write(JSON.stringify(out));
