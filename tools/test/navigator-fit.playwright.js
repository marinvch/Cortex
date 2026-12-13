// navigator-fit.playwright.js — the vault navigator's geometry check, run by hand in a real browser.
//
// CI has no browser (ADR 0004), so index/test/navigator-fit.test.mjs holds the CSS this depends on and
// this script checks the result. It is the body of a Playwright `async (page) => {...}` function:
// paste it into the Playwright MCP tool `browser_run_code`, or wrap it in a Playwright script of your
// own. Serve a generated cortex.html over http first (Playwright refuses file:// in the MCP tool) and
// set URL below. It injects the extra tab-bar link the Raspberry Pi adds ("Машина"), and runs every
// width twice: as rendered, and with all text forced to at least 18px — what a browser's minimum font
// size setting does for a reader who needs it.
//
// Pass: every row prints sw<=cw and nbad 0. A failing row names the elements that cross the edge.
async (page) => {
  const URL = 'http://127.0.0.1:8765/cortex.html';
  const widths = [1920, 1874, 1499, 1366, 1280, 1249, 1180, 1024, 900, 720, 600, 390, 320];
  const out = [];
  for (const big of [false, true]) for (const w of widths) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto(URL);
    await page.evaluate((big) => {
      const a = document.createElement('a'); a.className = 'tab'; a.href = '#'; a.textContent = 'Машина';
      document.getElementById('tabs').appendChild(a);
      if (big) { const s = document.createElement('style'); s.textContent = '*{font-size:max(1em,18px)!important}'; document.head.appendChild(s); }
      dispatchEvent(new Event('resize'));
    }, big);
    await page.waitForTimeout(300);
    out.push({ w, big, ...(await page.evaluate(() => {
      const de = document.documentElement, iw = innerWidth, bad = [];
      for (const sc of ['#top', '#hud', '#ovl', '#ovr']) {
        const root = document.querySelector(sc), rb = root.getBoundingClientRect();
        for (const el of [root, ...root.querySelectorAll('*')]) {
          const b = el.getBoundingClientRect(); if (!b.width || !b.height) continue;
          const lim = sc === '#top' ? iw : Math.min(iw, rb.right);
          if (b.right > lim + 0.5) bad.push(`${sc} ${el.tagName}.${el.className} "${(el.textContent || '').trim().slice(0, 18)}" ${Math.round(b.right)}>${Math.round(lim)}`);
        }
      }
      return { sw: de.scrollWidth, cw: de.clientWidth, nbad: bad.length, bad: bad.slice(0, 3) };
    })) });
  }
  return out;
}
