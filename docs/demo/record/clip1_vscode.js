// Clip 1: commenting inside VS Code.
const { launchCode, sleep, Driver, Recorder, editorTextBox } = require('./lib');

const webview = page => page.frameLocator('iframe.webview').frameLocator('iframe#active-frame');
const card = (page, text) => webview(page).locator('.collab-comments-card', { hasText: text });

(async () => {
  const { app, page } = await launchCode('clip1');
  await page.keyboard.press('Meta+P'); await sleep(500);
  await page.keyboard.type('report.qmd'); await sleep(700); await page.keyboard.press('Enter'); await sleep(1500);
  await page.locator('.activitybar [aria-label*="Collab Comments"]').first().click(); await sleep(1500);
  // Widen the sidebar and give the Discussion view the full height.
  await require('./sash')(page, 390);
  await page.locator('.pane-header', { hasText: 'Review Comments' }).click(); await sleep(800);
  await page.mouse.click(900, 760); await sleep(300); // focus editor
  await page.keyboard.press('Meta+Home'); await sleep(500);

  const d = new Driver(page); await d.init();
  await d.place(820, 560);
  const rec = new Recorder(page, 'clip1'); await rec.start();
  await sleep(800);

  // 1. Add a comment on a selection
  await d.caption('Select text, right-click, Add Comment');
  let b = await editorTextBox(page, '94% across metropolitan sites');
  await d.drag(b.x1, b.y1, b.x2, b.y2);
  await sleep(300);
  await d.click(undefined, undefined, { button: 'right', after: 700 });
  await d.clickLoc(page.locator('.monaco-menu .action-item', { hasText: 'Collab Comments: Add Comment' }), { after: 500 });
  await d.type('Is 94% the central estimate or the upper bound? Readers will ask.', 35);
  await sleep(400); await page.keyboard.press('Enter');
  await sleep(1800);

  // 2. Reply in a colleague's thread
  await d.caption('Reply to colleagues in the Discussion panel');
  const priya = card(page, 'overdispersion');
  await d.clickLoc(priya.locator('input[placeholder="Reply…"]'));
  await d.type('Yes, dispersion was 3.2. I will add a sentence.', 35);
  await sleep(300);
  await d.clickLoc(priya.locator('button', { hasText: /^Reply$/ }), { after: 1600 });

  // 3. Tracked changes on commented text
  await d.caption('Editing commented text records a tracked change');
  b = await editorTextBox(page, '94%');
  await d.move(b.x1 + 4, b.y1, 700);
  await d.click(undefined, undefined, { clickCount: 2, after: 300 });
  await d.type('92', 120);
  await sleep(3200);
  await page.keyboard.press('Meta+S');
  await sleep(1200);

  // 4. Resolve
  await d.caption('Resolve threads when they are done');
  await d.clickLoc(priya.locator('button', { hasText: 'Resolve' }), { after: 1400 });
  await d.clickLoc(webview(page).locator('label', { hasText: 'Show resolved' }), { after: 1600 });
  await d.clickLoc(webview(page).locator('label', { hasText: 'Show resolved' }), { after: 900 });

  // 5. Review tree navigation
  await d.caption('Jump to any comment from the Review Comments list');
  await d.clickLoc(page.locator('.pane-header', { hasText: 'Review Comments' }), { after: 1000 });
  await d.clickLoc(page.locator('.monaco-list-row', { hasText: 'Sam Okafor' }).first(), { after: 1800 });
  await d.caption('');
  await sleep(1200);

  await rec.stop();
  await app.close();
})().catch(e => { console.error(e); process.exit(1); });
