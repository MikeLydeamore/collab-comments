// Shared setup for the live-preview clip: VS Code + rendered preview + browser.
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const { launchCode, sleep, chromium, WS } = require('./lib');

const BW = 1440, VW = 820, HH = 860, PORT = 4317;

async function setupPreview() {
  const { app, page } = await launchCode('clip2', { 'editor.fontSize': 13, 'editor.lineHeight': 20 }, { w: VW, h: HH });
  await page.keyboard.press('Meta+P'); await sleep(500);
  await page.keyboard.type('report.qmd'); await sleep(700); await page.keyboard.press('Enter'); await sleep(1500);
  await page.locator('.activitybar [aria-label*="Collab Comments"]').first().click(); await sleep(1500);
  await require('./sash')(page, 330);
  await page.locator('.pane-header', { hasText: 'Review Comments' }).click(); await sleep(800);
  await sleep(1500);
  // Render while VS Code's bridge descriptor is live.
  const server = spawn('quarto', ['preview', 'report.qmd', '--to', 'html', '--no-browser', '--no-watch-inputs', '--port', String(PORT)], { cwd: WS, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  await new Promise((resolve, reject) => {
    let log = '';
    const on = d => { log += d; if (/Browse at|Watching files/.test(log)) resolve(); };
    server.stdout.on('data', on); server.stderr.on('data', on);
    setTimeout(() => reject(new Error('quarto preview timeout\n' + log)), 90000).unref();
  });
  await sleep(500);
  const browser = await chromium.launch({ headless: false, args: [`--window-size=${BW},${HH + 90}`] });
  const ctx = await browser.newContext({ viewport: { width: BW, height: HH }, deviceScaleFactor: 2 });
  const bpage = await ctx.newPage();
  bpage.on('dialog', d => { console.log('DIALOG', d.message()); d.dismiss(); });
  await bpage.goto(`http://localhost:${PORT}/`);
  await sleep(3500);
  const cleanup = async () => { await browser.close().catch(() => {}); try { process.kill(-server.pid, 'SIGTERM'); } catch { } await app.close().catch(() => {}); setTimeout(() => process.exit(0), 500); };
  return { app, page, browser, bpage, cleanup };
}

// Coordinates of text inside a normal web page.
async function pageTextBox(p, target) {
  return p.evaluate(t => {
    const walker = document.createTreeWalker(document.querySelector('main') || document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const n = walker.currentNode; const norm = n.data.replace(/\s+/g, ' ');
      const i = norm.indexOf(t); if (i < 0 || norm.length !== n.data.length) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length);
      const rects = [...r.getClientRects()]; const a = rects[0], b = rects[rects.length - 1];
      return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
    }
    return null;
  }, target);
}

module.exports = { setupPreview, pageTextBox, BW, VW, HH };
