// Open a rendered HTML file in headless Chromium and print which comment
// cards the collab-comments script placed beside the text and which it listed
// as not shown. Exit code 3 means Playwright is not installed.
const { execSync } = require('child_process');
const path = require('path');
const { pathToFileURL } = require('url');

let playwright;
try {
  playwright = require('playwright');
} catch {
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    playwright = require(path.join(root, 'playwright'));
  } catch {
    process.exit(3);
  }
}

(async () => {
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(pathToFileURL(path.resolve(process.argv[2])).href);
    await page.waitForSelector('#collab-comments-tray', { state: 'attached' });
    const result = await page.evaluate(() => {
      const ids = selector => [...document.querySelectorAll(selector)].map(card => card.dataset.commentId);
      const list = document.querySelector('.collab-comments-unplaced-list');
      return {
        placed: ids('#collab-comments-tray > div > .collab-comments-card'),
        unplaced: ids('.collab-comments-unplaced-list .collab-comments-card'),
        unplacedHeading: list?.querySelector('h3')?.textContent ?? null,
        note: document.getElementById('collab-comments-note')?.textContent ?? null
      };
    });
    console.log(JSON.stringify({ ...result, errors }));
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
