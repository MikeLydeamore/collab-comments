// Clip 3: importing reviewer comments from a Word document.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { launchCode, sleep, Driver, Recorder, WS, WORK } = require('./lib');
const PROBE = process.argv.includes('--probe');

const webview = page => page.frameLocator('iframe.webview').frameLocator('iframe#active-frame');

(async () => {
  // Fresh export + simulated Word review, matched to the current store's IDs.
  execFileSync('quarto', ['render', 'report.qmd', '--to', 'docx'], { cwd: WS, stdio: 'ignore' });
  fs.mkdirSync(path.join(WS, 'reviews'), { recursive: true });
  execFileSync('python3', ['-I', path.join(__dirname, 'review_docx.py'), path.join(WS, 'report.docx'), path.join(WS, 'reviews', 'report - JL review.docx')]);
  fs.rmSync(path.join(WS, 'report.docx'));

  const { app, page } = await launchCode('clip3');
  await page.keyboard.press('Meta+P'); await sleep(500);
  await page.keyboard.type('report.qmd'); await sleep(700); await page.keyboard.press('Enter'); await sleep(1500);
  await page.locator('.activitybar [aria-label*="Collab Comments"]').first().click(); await sleep(1500);
  await require('./sash')(page, 390);
  await page.locator('.pane-header', { hasText: 'Review Comments' }).click(); await sleep(800);
  await page.mouse.click(900, 760); await sleep(300);
  await page.keyboard.press('Meta+Home'); await sleep(300);
  // Scroll the editor so the body text is in view.
  await page.mouse.move(900, 500); await page.mouse.wheel(0, 260); await sleep(800);

  const d = new Driver(page); await d.init();
  await d.place(820, 520);
  const rec = new Recorder(page, 'clip3'); await rec.start();
  const shot = async n => { if (PROBE) await page.screenshot({ path: path.join(WORK, `c3_${n}.png`) }); };
  await sleep(900);

  await d.caption('A reviewer commented in Word. Bring their comments back into VS Code');
  await sleep(2200);
  await page.keyboard.press('Meta+Shift+P'); await sleep(600);
  await d.type('Import Comments from Word', 45); await sleep(800);
  await shot(1);
  await page.keyboard.press('Enter'); await sleep(1500);
  await shot(2);
  await d.caption('Pick the reviewed .docx');
  await d.type('reviews/', 60); await sleep(1000);
  await shot(3);
  await d.type('report - JL review.docx', 45); await sleep(800);
  await shot(4);
  await d.caption('Choose exactly which comments and edits to import');
  await page.keyboard.press('Enter'); await sleep(2500);
  await shot(5);
  await sleep(2800);
  await page.keyboard.press('Enter'); await sleep(1200);
  await shot(6);
  await d.caption('Confirm. The QMD source is never edited');
  await d.clickLoc(page.locator('.monaco-dialog-box .monaco-button', { hasText: /^Import$/ }), { after: 1800 });
  await shot(7);
  await d.caption('Reviewer comments arrive as threads, anchored to the QMD source');
  await sleep(1200);
  await page.mouse.move(450, 700); await page.mouse.wheel(0, -2000); await sleep(1200);
  await d.clickLoc(webview(page).locator('.collab-comments-card', { hasText: 'semi-annual' }).locator('.collab-comments-body'), { after: 2200 });
  await d.clickLoc(webview(page).locator('.collab-comments-card', { hasText: 'population growth' }).locator('.collab-comments-body'), { after: 2400 });
  await shot(8);
  await d.caption('Tracked changes come back as suggested edits. Apply one to edit the source');
  const suggestion = webview(page).locator('.collab-comments-card', { hasText: 'Suggested edit' });
  await d.scrollTo(suggestion);
  await d.hoverLoc(suggestion.locator('.collab-comments-suggestion-label'), { ms: 700 });
  await sleep(2200);
  await d.clickLoc(suggestion.locator('button', { hasText: /^Apply$/ }), { after: 2800 });
  await shot(9);
  await d.caption('');
  await sleep(1000);
  await rec.stop();
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
