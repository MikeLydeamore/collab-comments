// Shared helpers for recording Collab Comments demos with Playwright.
const path = require('path');
const fs = require('fs');
const { _electron, chromium } = require('./playwright');
const { WORK, REPO, WS } = require('./paths');
const ROOT = WORK;
const W = 1280, H = 800;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('VSCODE_') || k.startsWith('ELECTRON_')) delete env[k];
  return env;
}

async function launchCode(name, extraSettings = {}, size = {}) {
  const w = size.w || W, h = size.h || H;
  const profile = path.join(ROOT, 'profiles', name);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(path.join(profile, 'data', 'User'), { recursive: true });
  const extDir = path.join(profile, 'ext', 'michaellydeamore.collab-comments-1.1.0');
  fs.mkdirSync(extDir, { recursive: true });
  for (const f of ['package.json', 'dist', 'media', 'icon.png', 'README.md', 'LICENSE']) fs.cpSync(path.join(REPO, f), path.join(extDir, f), { recursive: true });
  const settings = {
    'commentTracker.defaultAuthor': 'Alex Chen',
    'files.simpleDialog.enable': true,
    'window.dialogStyle': 'custom',
    'window.titleBarStyle': 'custom',
    'window.commandCenter': false,
    'workbench.startupEditor': 'none',
    'workbench.colorTheme': 'Default Light Modern',
    'workbench.tips.enabled': false,
    'workbench.layoutControl.enabled': false,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.welcomePage.walkthroughs.openOnInstall': false,
    'chat.disableAIFeatures': true,
    'chat.commandCenter.enabled': false,
    'security.workspace.trust.enabled': false,
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'extensions.autoCheckUpdates': false,
    'extensions.ignoreRecommendations': true,
    'editor.minimap.enabled': false,
    'editor.fontSize': 14,
    'editor.lineHeight': 22,
    'editor.wordWrap': 'on',
    'editor.stickyScroll.enabled': false,
    'editor.renderLineHighlight': 'none',
    'editor.hover.enabled': false,
    'editor.lightbulb.enabled': 'off',
    'editor.guides.indentation': false,
    'breadcrumbs.enabled': false,
    'git.enabled': false,
    'scm.diffDecorations': 'none',
    'workbench.editor.enablePreview': false,
    'workbench.statusBar.visible': true,
    'files.autoSave': 'off',
    'window.restoreWindows': 'none',
    'window.menuStyle': 'custom',
    'editor.renderWhitespace': 'none',
    'files.associations': { '*.qmd': 'markdown' },
    'markdown.validate.enabled': false,
    'editor.occurrencesHighlight': 'off',
    'editor.selectionHighlight': false,
    ...extraSettings,
  };
  fs.writeFileSync(path.join(profile, 'data', 'User', 'settings.json'), JSON.stringify(settings, null, 2));
  const app = await _electron.launch({
    executablePath: '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
    args: [
      WS,
      `--user-data-dir=${path.join(profile, 'data')}`,
      `--extensions-dir=${path.join(profile, 'ext')}`,
      '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
      '--disable-telemetry', '--new-window', '--disable-updates',
    ],
    env: cleanEnv(),
    timeout: 60000,
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(w, h);
    win.center();
  }, [w, h]);
  await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
  await sleep(2500);
  return { app, page };
}

// ---------- Fake cursor, captions, and smooth mouse movement ----------
const CURSOR_JS = () => {
  if (document.getElementById('demo-cursor')) return;
  const ns = 'http://www.w3.org/2000/svg';
  const wrap = document.createElement('div');
  wrap.id = 'demo-cursor';
  Object.assign(wrap.style, { position: 'fixed', left: '-50px', top: '-50px', width: '24px', height: '24px', zIndex: 2147483647, pointerEvents: 'none', transition: 'transform 120ms' });
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '24'); svg.setAttribute('height', '24'); svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M3 2 L3 19 L7.5 14.8 L10.4 21.2 L13.2 20 L10.4 13.8 L16.5 13.8 Z');
  p.setAttribute('fill', '#111'); p.setAttribute('stroke', '#fff'); p.setAttribute('stroke-width', '1.4'); p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p); wrap.appendChild(svg);
  const ring = document.createElement('div');
  ring.id = 'demo-ring';
  Object.assign(ring.style, { position: 'fixed', width: '34px', height: '34px', marginLeft: '-17px', marginTop: '-17px', borderRadius: '50%', background: 'rgba(0,120,212,.35)', zIndex: 2147483646, pointerEvents: 'none', opacity: '0', transform: 'scale(.3)', transition: 'opacity 350ms, transform 350ms' });
  document.body.appendChild(ring);
  document.body.appendChild(wrap);
  const cap = document.createElement('div');
  cap.id = 'demo-caption';
  Object.assign(cap.style, { position: 'fixed', left: '50%', bottom: '44px', transform: 'translateX(-50%)', background: 'rgba(20,24,31,.88)', color: '#fff', font: '600 17px -apple-system, BlinkMacSystemFont, sans-serif', padding: '10px 18px', borderRadius: '10px', zIndex: 2147483645, pointerEvents: 'none', opacity: '0', transition: 'opacity 300ms', boxShadow: '0 6px 24px rgba(0,0,0,.25)', whiteSpace: 'nowrap' });
  document.body.appendChild(cap);
};

class Driver {
  constructor(page) { this.page = page; this.x = W / 2; this.y = H / 2; }
  async init() { await this.page.evaluate(CURSOR_JS); await this.place(this.x, this.y); }
  async place(x, y) {
    this.x = x; this.y = y;
    await this.page.evaluate(([x, y]) => { const c = document.getElementById('demo-cursor'); if (c) { c.style.left = (x - 3) + 'px'; c.style.top = (y - 2) + 'px'; } }, [x, y]);
  }
  async hide() { await this.place(-100, -100); }
  async move(x, y, ms = 600) {
    const steps = Math.max(8, Math.round(ms / 16));
    const sx = this.x, sy = this.y;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, e = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const nx = sx + (x - sx) * e, ny = sy + (y - sy) * e;
      await this.page.mouse.move(nx, ny);
      await this.place(nx, ny);
      await sleep(ms / steps);
    }
  }
  async pulse() {
    await this.page.evaluate(([x, y]) => { const r = document.getElementById('demo-ring'); if (!r) return; r.style.transition = 'none'; r.style.left = x + 'px'; r.style.top = y + 'px'; r.style.opacity = '1'; r.style.transform = 'scale(.3)'; r.offsetWidth; r.style.transition = 'opacity 450ms, transform 450ms'; r.style.opacity = '0'; r.style.transform = 'scale(1.4)'; }, [this.x, this.y]);
  }
  async click(x, y, opts = {}) {
    if (x !== undefined) await this.move(x, y, opts.ms ?? 650);
    await sleep(120);
    await this.pulse();
    await this.page.mouse.click(this.x, this.y, { button: opts.button ?? 'left', clickCount: opts.clickCount ?? 1 });
    await sleep(opts.after ?? 450);
  }
  async clickBox(box, opts = {}) { return this.click(box.x + box.width * (opts.fx ?? .5), box.y + box.height * (opts.fy ?? .5), opts); }
  async clickLoc(loc, opts = {}) {
    await loc.waitFor({ state: 'visible', timeout: 15000 });
    const box = await loc.boundingBox();
    const view = this.page.viewportSize() || await this.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    if (box.y < 0 || box.y + box.height > view.height || box.x < 0 || box.x + box.width > view.width) {
      throw new Error(`clickLoc target is off-screen: ${JSON.stringify(box)}`);
    }
    return this.clickBox(box, opts);
  }
  async scrollTo(loc, ms = 900) {
    await loc.evaluate(el => el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    await sleep(ms);
  }
  async hoverLoc(loc, opts = {}) { await loc.waitFor({ state: 'visible', timeout: 15000 }); const b = await loc.boundingBox(); await this.move(b.x + b.width * (opts.fx ?? .5), b.y + b.height * (opts.fy ?? .5), opts.ms ?? 650); }
  async drag(x1, y1, x2, y2, ms = 900) {
    await this.move(x1, y1, 600);
    await this.page.mouse.down();
    await this.move(x2, y2, ms);
    await this.page.mouse.up();
    await sleep(300);
  }
  async type(text, delay = 45) { await this.page.keyboard.type(text, { delay }); }
  async caption(text, hold) {
    await this.page.evaluate(t => { const c = document.getElementById('demo-caption'); if (!c) return; if (t) { c.textContent = t; c.style.opacity = '1'; } else c.style.opacity = '0'; }, text);
    if (hold) await sleep(hold);
  }
}

// ---------- Frame capture via CDP screencast -> PNG sequence -> ffmpeg ----------
class Recorder {
  constructor(page, name) { this.page = page; this.name = name; this.frames = []; }
  async start() {
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.t0 = Date.now();
    this.cdp.on('Page.screencastFrame', async f => {
      this.frames.push({ t: Date.now() - this.t0, data: f.data });
      try { await this.cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch { }
    });
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 4000, maxHeight: 4000, everyNthFrame: 1 });
  }
  async stop() {
    await sleep(400);
    await this.cdp.send('Page.stopScreencast');
    const end = Date.now() - this.t0;
    const dir = path.join(ROOT, 'frames', this.name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    // Resample to constant 25 fps by holding the latest frame.
    const fps = 25; let j = 0, n = 0;
    for (let t = 0; t <= end; t += 1000 / fps) {
      while (j + 1 < this.frames.length && this.frames[j + 1].t <= t) j++;
      if (!this.frames.length) break;
      fs.writeFileSync(path.join(dir, `f${String(n++).padStart(5, '0')}.jpg`), Buffer.from(this.frames[j].data, 'base64'));
    }
    console.log(`${this.name}: ${this.frames.length} raw frames, ${n} output frames, ${(end / 1000).toFixed(1)}s`);
    return dir;
  }
}

// Locate rendered text in the Monaco editor; returns viewport coords of start/end.
async function editorTextBox(page, target) {
  return page.evaluate(t => {
    const norm = s => s.replace(/ /g, ' ');
    for (const line of document.querySelectorAll('.monaco-editor .view-lines .view-line')) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      const nodes = []; let acc = '';
      while (walker.nextNode()) { nodes.push([walker.currentNode, acc.length]); acc += norm(walker.currentNode.data); }
      const i = acc.indexOf(t); if (i < 0) continue;
      const at = off => { for (let k = nodes.length - 1; k >= 0; k--) if (nodes[k][1] <= off) return [nodes[k][0], off - nodes[k][1]]; };
      const r = document.createRange(); const [sn, so] = at(i); const [en, eo] = at(i + t.length);
      r.setStart(sn, so); r.setEnd(en, eo);
      const rects = [...r.getClientRects()]; const a = rects[0], b = rects[rects.length - 1];
      return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
    }
    return null;
  }, target);
}

module.exports = { editorTextBox, launchCode, Driver, Recorder, sleep, chromium, ROOT, WORK, REPO, WS, W, H };
