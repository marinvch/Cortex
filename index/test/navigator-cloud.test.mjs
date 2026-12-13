// The vault navigator's graph is drawn the way Cortex View draws its import graph — the Overview's
// cloud in index/lib/view-html.mjs. tools/cortex.sh cannot import that code (it is bash and runs
// without Node), so it carries a copy, and this holds the copied lines equal: point sizing, the
// depth-faded alpha, the glow sprite's gradient, the ambient glow, additive blending, the line width
// and colour, the projection, the zoom steps, drag-to-turn, the seeded placement and the hover ring.
// Change one of them in Cortex View and this fails until the navigator follows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const VIEW = readFileSync(join(here, "..", "lib", "view-html.mjs"), "utf8");
const NAV = readFileSync(join(here, "..", "..", "tools", "cortex.sh"), "utf8");

// Each is a line of Cortex View's renderer, as written there (backticks in the template are escaped
// as \` in view-html.mjs; none of these contain one).
const PINNED = [
  ["point size", "const sizeOf=i=>(3+12*HS[i])*PS[i]*(R/240)*Math.sqrt(zoom);"],
  ["weight curve", "HS[i]=Math.sqrt(IND[i]/maxI);"],
  ["depth alpha", "let a=.4+.6*(1-(PZ[i]+1)/2);"],
  ["glow core", "gr.addColorStop(0,'rgba('+T.hot+',1)');gr.addColorStop(.12,'rgba('+T.hot+',.9)');gr.addColorStop(.3,'rgba('+T.glow+',.5)');"],
  ["glow falloff", "gr.addColorStop(.62,'rgba('+T.glow+',.1)');gr.addColorStop(1,'rgba('+T.glow+',0)');"],
  ["glow radius", "const gr=g.createRadialGradient(32,32,0,32,32,32);"],
  ["ambient radius", "ambient=ctx.createRadialGradient(cx,cy,0,cx,cy,R*1.5);"],
  ["ambient alpha", "ambient.addColorStop(0,'rgba('+T.glow+','+(add?.16:.07)+')');ambient.addColorStop(1,'rgba('+T.glow+',0)');"],
  ["additive blend", "ctx.globalCompositeOperation=add?'lighter':'source-over';"],
  ["line weight", "ctx.lineWidth=1;ctx.strokeStyle=T.link;ctx.beginPath();"],
  ["palette", "glow:css('--glow'),hot:css('--glow-hot'),link:css('--link'),blend:css('--blend')"],
  ["projection", "const x=X[i]*cy_-Z[i]*sy,z1=X[i]*sy+Z[i]*cy_,y=Y[i]*cp-z1*sp,z=Y[i]*sp+z1*cp,f=2.6/(2.6+z);"],
  ["zoom steps", "const ZOOMS=[1,1.5,2,3,4,5];"],
  ["drag to turn", "yaw=drag.yaw+dx*.006;pitch=Math.max(-1.2,Math.min(1.2,drag.pitch+dy*.006));"],
  ["auto-turn speed", "yaw+=.0016;"],
  ["lobes", "AREAS.forEach((a,i)=>{const y=1-2*(i+.5)/AREAS.length,r=Math.sqrt(1-y*y),t=i*2.399963;AD.set(a,[Math.cos(t)*r,y,Math.sin(t)*r]);});"],
  ["hubs sink", "const rad=(.24+.76*Math.pow(rnd(),.55))*(1-.62*HS[i]);X[i]=dx/m*rad;Y[i]=dy/m*rad;Z[i]=dz/m*rad;}"],
  ["neighbour pull", "X[i]+=(ax[i]-X[i])*.22;Y[i]+=(ay[i]-Y[i])*.22;Z[i]+=(az[i]-Z[i])*.22;"],
  ["pick radius", "r=Math.max(9,sizeOf(i)*.6);"],
  ["hover ring", "*.5+7,0,6.2832);ctx.stroke();"],
];

for (const [name, line] of PINNED) {
  test(`the navigator's cloud keeps Cortex View's ${name}`, () => {
    assert.ok(VIEW.includes(line), `Cortex View no longer has this line — update PINNED and the navigator together:\n${line}`);
    assert.ok(NAV.includes(line), `tools/cortex.sh drifted from Cortex View:\n${line}`);
  });
}

test("the navigator's folder colours are one warm family, not grey or cool", () => {
  const m = NAV.match(/color_of\(\)\{ case "\$1" in ([^\n]+)/);
  assert.ok(m, "color_of is found");
  for (const [, hex] of m[1].matchAll(/'#([0-9a-f]{6})'/g)) {
    const [r, g, b] = [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));
    assert.ok(r >= g && g >= b && r - b >= 60, `#${hex} is warm (red ≥ green ≥ blue, and not grey)`);
  }
});
