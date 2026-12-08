// Drive reviewer mode in a rendered review copy with headless Chromium: add a
// comment, a suggested edit, and a reply, edit the comment and the reply,
// reload to check they were kept, then download the feedback file and print
// it. Usage:
//   node feedback-check.js <copy.html> <comment selection> <suggestion selection> <output.json>
// Exit code 3 means Playwright is not installed.
const { execSync } = require('child_process');
const fs = require('fs');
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

const [file, commentText, suggestionText, output] = process.argv.slice(2);

// Select the first occurrence of `needle` in the document's text and release
// the mouse, as a reader would.
async function select(page, needle) {
  const found = await page.evaluate(value => {
    const root = document.querySelector('main, article, #quarto-document-content') || document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement.closest('script, style')) continue;
      const index = node.nodeValue.indexOf(value);
      if (index >= 0) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + value.length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return true;
      }
    }
    return null;
  }, needle);
  if (!found) throw new Error(`text not found: ${needle}`);
}

(async () => {
  const browser = await playwright.chromium.launch();
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('dialog', dialog => dialog.accept());
    await page.goto(pathToFileURL(path.resolve(file)).href);
    await page.waitForSelector('#collab-comments-feedback-bar');

    await select(page, commentText);
    await page.click('.collab-comments-selection-tools button:text-is("Comment")');
    await page.fill('dialog input', 'Robin Reviewer');
    await page.fill('dialog textarea >> nth=0', 'First draft of a comment.');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Comment")');

    // Editing reopens the dialog filled in and keeps the item's id.
    const mineCard = page.locator('.collab-comments-card.collab-comments-mine');
    const commentId = await mineCard.getAttribute('data-comment-id');
    await mineCard.locator('.collab-comments-actions button:text-is("Edit")').click();
    const editDialog = { title: await page.textContent('dialog h3'), text: await page.inputValue('dialog textarea >> nth=0') };
    await page.fill('dialog textarea >> nth=0', 'Please cite a source <b>here</b>.');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Save")');

    await select(page, suggestionText);
    await page.click('.collab-comments-selection-tools button:text-is("Suggest a change")');
    await page.fill('dialog textarea >> nth=0', 'This statement is shared');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Suggest")');

    await page.click('.collab-comments-card:not(.collab-comments-mine) .collab-comments-actions button:text-is("Reply")');
    await page.fill('dialog textarea', 'Agree');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Reply")');
    await page.click('.collab-comments-reply.collab-comments-mine button:text-is("Edit")');
    await page.fill('dialog textarea', 'Agreed.');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Save")');

    // Feedback survives a reload (it is kept in this browser's storage).
    await page.reload();
    await page.waitForSelector('#collab-comments-feedback-bar');
    const mine = await page.locator('.collab-comments-mine').count();
    const bar = await page.textContent('#collab-comments-feedback-bar');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#collab-comments-feedback-bar button:text-is("Download my feedback")')
    ]);
    await download.saveAs(output);
    const downloadedName = download.suggestedFilename();
    console.log(JSON.stringify({ errors, mine, bar, downloadedName, commentId, editDialog, feedback: JSON.parse(fs.readFileSync(output, 'utf8')) }));
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
