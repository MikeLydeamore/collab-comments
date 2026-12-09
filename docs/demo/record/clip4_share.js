// Clip 4: Share for Review as a web page, a reviewer's feedback in the browser,
// and importing that feedback back into VS Code. Recorded as three segments
// (VS Code, browser, VS Code) that record.sh joins end to end.
const fs = require('fs');
const path = require('path');
const { launchCode, sleep, Driver, Recorder, chromium, WS, W, H } = require('./lib');
const { pageTextBox } = require('./preview_setup');

const webview = page => page.frameLocator('iframe.webview').frameLocator('iframe#active-frame');

(async () => {
  fs.mkdirSync(path.join(WS, 'reviews'), { recursive: true });
  const { app, page } = await launchCode('clip4');
  await page.keyboard.press('Meta+P'); await sleep(500);
  await page.keyboard.type('report.qmd'); await sleep(700); await page.keyboard.press('Enter'); await sleep(1500);
  await page.locator('.activitybar [aria-label*="Collab Comments"]').first().click(); await sleep(1500);
  await require('./sash')(page, 390);
  await page.locator('.pane-header', { hasText: 'Review Comments' }).click(); await sleep(800);
  await page.mouse.click(900, 760); await sleep(300);
  await page.keyboard.press('Meta+Home'); await sleep(300);
  await page.mouse.move(900, 500); await page.mouse.wheel(0, 260); await sleep(800);

  // ---- 1. Share a web review copy from VS Code ----
  const d = new Driver(page); await d.init();
  await d.place(820, 520);
  const recA = new Recorder(page, 'clip4_share'); await recA.start();
  await sleep(900);
  await d.caption('Share for Review makes a copy for people without VS Code');
  await sleep(1800);
  await page.keyboard.press('Meta+Shift+P'); await sleep(600);
  await d.type('Share for Review', 45); await sleep(800);
  await page.keyboard.press('Enter'); await sleep(1200);
  await d.caption('Send it as a Word document or as a single web page');
  await sleep(1600);
  await page.keyboard.press('ArrowDown'); await sleep(700);
  await page.keyboard.press('Enter');
  const toast = page.locator('.notification-toast', { hasText: /Saved report-review-.*\.html/ });
  await toast.waitFor({ state: 'visible', timeout: 120000 });
  const saved = (await toast.innerText()).match(/report-review-[\w-]+\.html/)[0];
  await d.caption('One self-contained HTML file, ready to email', 3000);
  await recA.stop();

  // ---- 2. A reviewer comments and suggests edits in their browser ----
  const browser = await chromium.launch({ headless: false, args: [`--window-size=${W},${H + 90}`] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, acceptDownloads: true });
  const bpage = await ctx.newPage();
  bpage.on('dialog', dialog => { console.log('DIALOG', dialog.message()); dialog.dismiss(); });
  await bpage.goto('file://' + path.join(WS, saved));
  await sleep(2000);
  const b = new Driver(bpage); await b.init();
  await b.place(700, 420);
  const recB = new Recorder(bpage, 'clip4_browser'); await recB.start();
  await sleep(900);

  await b.caption('Reviewers open it in any browser and select text to give feedback');
  let t = await pageTextBox(bpage, 'second week of July');
  await b.drag(t.x1, t.y1, t.x2, t.y2, 800);
  await sleep(300);
  await b.clickLoc(bpage.locator('.collab-comments-selection-tools button', { hasText: 'Suggest a change' }), { after: 600 });
  await b.type('Jordan Lee', 50);
  await sleep(200);
  await bpage.keyboard.press('Tab'); await sleep(200);
  await bpage.keyboard.press('Meta+A'); await sleep(200);
  await b.type('first week of July', 50); await sleep(200);
  await bpage.keyboard.press('Tab');
  await b.type('The latest model run moves the peak a week earlier.', 30);
  await sleep(500);
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal button', { hasText: /^Suggest$/ }), { after: 1600 });

  await b.caption('Comments and replies work the same way');
  t = await pageTextBox(bpage, 'modelled separately for each age group');
  await b.drag(t.x1, t.y1, t.x2, t.y2, 800);
  await sleep(300);
  await b.clickLoc(bpage.locator('.collab-comments-selection-tools button', { hasText: /^Comment$/ }), { after: 600 });
  await b.type('Which age groups? A small table would help.', 30);
  await sleep(400);
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal button', { hasText: /^Comment$/ }), { after: 1400 });

  const priya = bpage.locator('.collab-comments-card', { hasText: 'overdispersion' });
  await b.clickLoc(priya.locator('button', { hasText: /^Reply$/ }), { after: 600 });
  await b.type('Seconded. The dispersion estimate belongs in the Methods.', 30);
  await sleep(400);
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal button', { hasText: /^Reply$/ }), { after: 1600 });

  await b.caption('Feedback stays in their browser until they download it for you');
  const [download] = await Promise.all([
    bpage.waitForEvent('download'),
    b.clickLoc(bpage.locator('#collab-comments-feedback-bar button', { hasText: 'Download my feedback' }), { after: 1800 }),
  ]);
  const feedbackFile = path.join(WS, 'reviews', download.suggestedFilename());
  await download.saveAs(feedbackFile);
  await b.caption('');
  await sleep(600);
  await recB.stop();
  await browser.close();

  // ---- 3. Import the feedback file back into VS Code ----
  await page.bringToFront();
  await d.place(820, 520);
  const recC = new Recorder(page, 'clip4_import'); await recC.start();
  await sleep(700);
  await d.caption('Back in VS Code, import the feedback file');
  await sleep(1400);
  await page.keyboard.press('Meta+Shift+P'); await sleep(600);
  await d.type('Import Feedback from Web Copy', 40); await sleep(700);
  await page.keyboard.press('Enter'); await sleep(1500);
  await d.type('reviews/', 60); await sleep(900);
  await d.type(path.basename(feedbackFile), 30); await sleep(700);
  await d.caption('Pick what to keep. The QMD source is not touched');
  await page.keyboard.press('Enter'); await sleep(2800);
  await page.keyboard.press('Enter'); await sleep(1200);
  await d.clickLoc(page.locator('.monaco-dialog-box .monaco-button', { hasText: /^Import$/ }), { after: 1800 });
  await d.caption('Their comments, replies and suggested edits arrive as threads');
  await page.mouse.move(450, 700); await page.mouse.wheel(0, -2000); await sleep(2400);
  const suggestion = webview(page).locator('.collab-comments-card', { hasText: 'Suggested edit' });
  await d.scrollTo(suggestion);
  await d.hoverLoc(suggestion.locator('.collab-comments-suggestion-label'), { ms: 700 });
  await sleep(1600);
  await d.caption('Apply a suggestion to make the edit');
  await d.clickLoc(suggestion.locator('button', { hasText: /^Apply$/ }), { after: 2800 });
  await d.caption('');
  await sleep(1000);
  await recC.stop();
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
