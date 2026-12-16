// Clip 2: Quarto live preview <-> VS Code, recorded side by side.
const { Driver, Recorder, sleep } = require('./lib');
const { setupPreview, pageTextBox } = require('./preview_setup');

const webview = page => page.frameLocator('iframe.webview').frameLocator('iframe#active-frame');

(async () => {
  const s = await setupPreview();
  const { page, bpage } = s;
  const b = new Driver(bpage); await b.init();
  const v = new Driver(page); await v.init(); await v.hide();
  await b.place(560, 300);

  const rb = new Recorder(bpage, 'clip2_browser');
  const rv = new Recorder(page, 'clip2_code');
  await Promise.all([rb.start(), rv.start()]);
  await sleep(1000);

  // 1. Comment from the preview
  await b.caption('Select text in the Quarto preview and add a comment');
  const t = await pageTextBox(bpage, 'very little headroom for surge capacity');
  await b.drag(t.x1, t.y1, t.x2, t.y2, 1000);
  await sleep(300);
  await b.clickLoc(bpage.locator('.collab-comments-selection-tools button', { hasText: /^Comment$/ }), { after: 700 });
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal textarea'), { after: 200 });
  await b.type('Worth quantifying: how many beds is "very little" headroom?', 35);
  await sleep(300);
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal button', { hasText: /^Comment$/ }), { after: 300 });
  await b.caption('It lands in VS Code straight away, anchored to the QMD source', 2600);

  // 2. Reply from VS Code, appears in the preview
  await b.hide();
  await b.caption('Reply in VS Code; the preview picks it up');
  const vcard = webview(page).locator('.collab-comments-card', { hasText: 'very little' });
  await v.place(400, 700);
  await v.clickLoc(vcard.locator('input[placeholder="Reply…"]'));
  await v.type('About 120 beds across the metro sites. Adding it.', 35);
  await page.keyboard.press('Enter');
  await sleep(3200);

  // 3. Resolve from the preview, disappears in VS Code
  await v.hide();
  await b.place(900, 600);
  await b.caption('Resolve from either side');
  const sam = bpage.locator('.collab-comments-card', { hasText: 'health services' });
  const samResolve = sam.locator('button', { hasText: /^Resolve$/ });
  await b.scrollTo(samResolve);
  await b.clickLoc(samResolve, { after: 2600 });

  // 4. Go to source
  await b.caption('Jump from the preview to the source line');
  const priya = bpage.locator('.collab-comments-card', { hasText: 'overdispersion' });
  await b.scrollTo(priya);
  await b.hoverLoc(priya, { fy: 0.2 });
  await sleep(1200);
  await b.clickLoc(priya.locator('button', { hasText: 'Go to source' }), { after: 2800 });

  // 5. Suggest an edit from the preview, apply it in VS Code
  await b.caption('Suggest new wording from the preview');
  await b.scrollTo(bpage.locator('main p', { hasText: 'emergency departments' }));
  const ed = await pageTextBox(bpage, 'for emergency departments');
  await b.drag(ed.x1, ed.y1, ed.x2, ed.y2, 900);
  await sleep(300);
  await b.clickLoc(bpage.locator('.collab-comments-selection-tools button', { hasText: /^Suggest a change$/ }), { after: 700 });
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal textarea[aria-label="Replacement text"]'), { after: 200 });
  await bpage.keyboard.press('Meta+A');
  await b.type('for emergency departments and intensive care units', 35);
  await sleep(200);
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal textarea:not([aria-label])'), { after: 200 });
  await b.type('ICU beds are the tighter constraint.', 35);
  await sleep(300);
  await b.clickLoc(bpage.locator('dialog.collab-comments-modal button', { hasText: /^Suggest$/ }), { after: 2200 });
  await b.hide();
  await b.caption('Apply it in VS Code to change the QMD');
  const scard = webview(page).locator('.collab-comments-card', { hasText: 'intensive care' });
  await v.place(300, 500);
  await page.mouse.move(300, 500);
  await page.mouse.wheel(0, 240);
  await sleep(900);
  await v.clickLoc(scard.locator('button', { hasText: /^Apply$/ }), { after: 3000 });
  await b.caption('');
  await sleep(1200);

  await Promise.all([rb.stop(), rv.stop()]);
  await s.cleanup();
})().catch(async e => { console.error(e); process.exit(1); });
