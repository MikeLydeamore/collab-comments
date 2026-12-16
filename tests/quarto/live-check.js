// Drive the page script's live preview mode in headless Chromium against a
// fake preview bridge, and assert how the comment tray behaves. Usage:
//   node live-check.js <rendered.html>
// The page must have been rendered with the filter (an export without
// reviewer mode is enough): the check points its configuration at a fake
// bridge endpoint that Playwright answers. Exit code 3 means Playwright is not
// installed; any failed assertion exits non-zero.
const assert = require('node:assert/strict');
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

const ENDPOINT = 'http://127.0.0.1:47999';
const file = process.argv[2];

// A minimal stand-in for src/quartoBridge.ts.
function fakeBridge(comments) {
  let version = 1;
  const bridge = {
    state: { sourceText: '', sourceHash: 'a'.repeat(64), author: 'Dana Dev', comments, etag: '"1"' },
    actions: [],
    reject: false,
    // A change made in VS Code: the next state poll returns new state.
    bump() {
      version++;
      bridge.state.etag = `"${version}"`;
    },
    apply(action) {
      const thread = bridge.state.comments.find(comment => comment.id === action.threadId);
      const now = new Date().toISOString();
      if (action.type === 'reply') {
        thread.replies = [...(thread.replies || []), { id: `reply-${version}`, author: action.author, timestamp: now, text: action.text }];
      } else if (action.type === 'add') {
        bridge.state.comments.push({
          id: `added-${version}`, author: action.author, timestamp: now, text: action.text,
          selectedText: action.selection.text, contextBefore: action.selection.before, contextAfter: action.selection.after,
          replies: [], trackedChanges: [], resolved: false,
        });
      } else if (action.type === 'suggest') {
        const previousText = action.selection.text.replace(/\s+/g, ' ').trim();
        const newText = action.newText.replace(/\s+/g, ' ').trim();
        const summary = `Suggested change: “${previousText}” → “${newText}”`;
        bridge.state.comments.push({
          id: `added-${version}`, author: action.author, timestamp: now, text: action.text ? `${summary}\n\n${action.text}` : summary,
          selectedText: action.selection.text, contextBefore: action.selection.before, contextAfter: action.selection.after,
          replies: [], trackedChanges: [], resolved: false, suggestion: { previousText, newText },
        });
      } else if (action.type === 'delete-thread') {
        bridge.state.comments = bridge.state.comments.filter(comment => comment.id !== action.threadId);
      }
      bridge.bump();
    },
  };
  return bridge;
}

async function route(page, bridge) {
  await page.route(`${ENDPOINT}/**`, async request => {
    const url = new URL(request.request().url());
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Content-Type': 'application/json',
    };
    const reply = (status, body) => request.fulfill({ status, headers, body: body === undefined ? '' : JSON.stringify(body) });
    if (request.request().method() === 'OPTIONS') return reply(204);
    if (url.pathname === '/v1/bootstrap') return reply(200, { token: 'test-token' });
    if (url.pathname === '/v1/state') {
      if (request.request().headers()['if-none-match'] === bridge.state.etag) return reply(304);
      return reply(200, bridge.state);
    }
    if (url.pathname === '/v1/actions') {
      const action = JSON.parse(request.request().postData());
      bridge.actions.push(action);
      if (bridge.reject) return reply(409, { error: 'The QMD changed.' });
      bridge.apply(action);
      return reply(200, bridge.state);
    }
    return reply(404, {});
  });
}

async function open(browser, comments) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const bridge = fakeBridge(comments);
  const errors = [];
  const dialogs = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('dialog', dialog => {
    dialogs.push(dialog.message());
    dialog.accept();
  });
  await route(page, bridge);
  // Point the page at the fake bridge before the script reads its
  // configuration, and say which file the preview is of.
  await page.addInitScript(endpoint => {
    window.QuartoPreview = { getOptions: () => ({ inputFile: '/workspace/live.qmd' }) };
    document.addEventListener('DOMContentLoaded', () => {
      const config = document.getElementById('collab-comments-config');
      const value = JSON.parse(config.textContent);
      value.bridge = { endpoint, key: 'test-key' };
      config.textContent = JSON.stringify(value);
    }, { capture: true, once: true });
  }, ENDPOINT);
  await page.goto(pathToFileURL(path.resolve(file)).href);
  await page.waitForSelector('#collab-comments-tray .collab-comments-reply-row');
  return { page, bridge, errors, dialogs };
}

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

const replyInput = (page, id) => page.locator(`[data-comment-id="${id}"] .collab-comments-reply-row input`);

const checks = {
  // A half-typed reply survives the tray being rebuilt by a state poll and by
  // a resize, keeping focus and caret; sending clears it, a refusal keeps it.
  async replyDrafts(browser, comments) {
    const { page, bridge, errors, dialogs } = await open(browser, comments);
    const id = comments[0].id;
    await replyInput(page, id).click();
    await page.keyboard.type('Half-typed reply');
    await page.keyboard.press('ArrowLeft');
    bridge.bump();
    await page.waitForTimeout(2600);
    await page.setViewportSize({ width: 1250, height: 900 });
    await page.waitForTimeout(400);
    const kept = await page.evaluate(threadId => {
      const input = document.querySelector(`[data-comment-id="${threadId}"] .collab-comments-reply-row input`);
      return { value: input.value, focused: document.activeElement === input, caret: input.selectionStart };
    }, id);
    assert.deepEqual(kept, { value: 'Half-typed reply', focused: true, caret: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(await replyInput(page, id).inputValue(), '');
    assert.equal(bridge.actions.at(-1).text, 'Half-typed reply');
    bridge.reject = true;
    await replyInput(page, id).fill('Refused reply');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(await replyInput(page, id).inputValue(), 'Refused reply');
    assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
    await page.close();
  },

  // Live preview uses the same selection toolbar as reviewer mode, and talks to
  // the author in the page rather than with the browser's own dialogs.
  async selectionToolbar(browser, comments) {
    const { page, bridge, errors, dialogs } = await open(browser, comments);
    await select(page, 'second paragraph');
    const tools = page.locator('.collab-comments-selection-tools button');
    assert.deepEqual(await tools.allTextContents(), ['Comment', 'Suggest a change']);
    await tools.first().click();
    assert.equal(await page.textContent('dialog blockquote'), 'second paragraph');
    // A refused comment keeps the dialog, its text, and says why inside it.
    bridge.reject = true;
    await page.fill('dialog textarea', 'Needs a citation.');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Comment")');
    await page.waitForSelector('dialog .collab-comments-modal-error');
    assert.equal(await page.textContent('dialog .collab-comments-modal-error'), 'The QMD changed.');
    assert.equal(await page.inputValue('dialog textarea'), 'Needs a citation.');
    bridge.reject = false;
    await page.click('dialog .collab-comments-modal-footer button:text-is("Comment")');
    await page.waitForSelector('dialog', { state: 'detached' });
    const added = bridge.actions.at(-1);
    assert.equal(added.type, 'add');
    assert.equal(added.selection.text, 'second paragraph');
    assert.equal(added.text, 'Needs a citation.');
    assert.equal(added.author, 'Dana Dev');
    await page.waitForSelector(`[data-comment-id="${bridge.state.comments.at(-1).id}"]`);

    // A suggested edit starts from the selected text; an unchanged one is not sent.
    await select(page, 'second paragraph');
    await page.click('.collab-comments-selection-tools button:text-is("Suggest a change")');
    const replacement = page.locator('dialog textarea[aria-label="Replacement text"]');
    assert.equal(await replacement.inputValue(), 'second paragraph');
    const sentBefore = bridge.actions.length;
    await page.click('dialog .collab-comments-modal-footer button:text-is("Suggest")');
    await page.waitForSelector('dialog .collab-comments-modal-error');
    assert.equal(bridge.actions.length, sentBefore);
    await replacement.fill('next paragraph');
    await page.fill('dialog textarea:not([aria-label])', 'Clearer.');
    await page.click('dialog .collab-comments-modal-footer button:text-is("Suggest")');
    await page.waitForSelector('dialog', { state: 'detached' });
    const suggested = bridge.actions.at(-1);
    assert.equal(suggested.type, 'suggest');
    assert.equal(suggested.selection.text, 'second paragraph');
    assert.equal(suggested.newText, 'next paragraph');
    assert.equal(suggested.text, 'Clearer.');
    const suggestionCard = page.locator(`[data-comment-id="${bridge.state.comments.at(-1).id}"]`);
    await suggestionCard.waitFor();
    assert.equal(await suggestionCard.locator('.collab-comments-change').textContent(), '− second paragraph\n+ next paragraph');
    assert.equal(await suggestionCard.locator('.collab-comments-body').textContent(), 'Clearer.');

    // A selection that is not in the saved QMD is explained, not offered.
    bridge.state.sourceText = 'Saved text that differs from the page.';
    bridge.bump();
    await page.waitForTimeout(2600);
    await select(page, 'first paragraph');
    assert.equal(await tools.count(), 0);
    assert.match(await page.textContent('.collab-comments-selection-tools'), /cannot be matched/);

    // Deleting asks first, in the page; cancelling sends nothing.
    const before = bridge.actions.length;
    const deleteButton = page.locator(`[data-comment-id="${comments[0].id}"] button:text-is("Delete thread")`);
    await deleteButton.click();
    await page.click('dialog.collab-comments-confirm button:text-is("Cancel")');
    assert.equal(bridge.actions.length, before);
    await deleteButton.click();
    await page.click('dialog.collab-comments-confirm button:text-is("Delete")');
    await page.waitForSelector(`[data-comment-id="${comments[0].id}"]`, { state: 'detached' });
    assert.equal(bridge.actions.at(-1).type, 'delete-thread');

    // A refused action outside a dialog is reported in the page.
    bridge.reject = true;
    await page.click(`[data-comment-id="${comments[1].id}"] button:text-is("Resolve")`);
    await page.waitForSelector('#collab-comments-message');
    assert.match(await page.textContent('#collab-comments-message'), /The QMD changed\./);

    assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
    await page.close();
  },

  // Cards are reachable by keyboard and lead to their text: a focused card's
  // text is emphasised, and the arrow keys or Previous/Next move between them.
  async cardLinks(browser, comments) {
    // Served out of text order: cards must still be reached in text order.
    const { page, bridge, errors } = await open(browser, [...comments].reverse());
    const [first, second] = comments;
    const focused = () => page.evaluate(() => ({
      id: document.activeElement?.dataset?.commentId ?? null,
      emphasised: CSS.highlights.get('collab-comments-focus')?.values().next().value?.toString() ?? null,
    }));
    for (let presses = 0; presses < 40 && (await focused()).id === null; presses++) await page.keyboard.press('Tab');
    assert.deepEqual(await focused(), { id: first.id, emphasised: first.selectedText });
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await focused(), { id: second.id, emphasised: second.selectedText });
    const nav = label => page.locator(`[data-comment-id="${second.id}"] button[aria-label="${label}"]`);
    assert.equal(await nav('Next comment').isDisabled(), true);
    await nav('Previous comment').click();
    assert.equal((await focused()).id, first.id);
    await page.keyboard.press('ArrowUp');
    assert.equal((await focused()).id, first.id, 'no comment before the first');

    // Focus stays on the card when the tray is rebuilt.
    bridge.bump();
    await page.waitForTimeout(2600);
    assert.deepEqual(await focused(), { id: first.id, emphasised: first.selectedText });

    // Clicking a card's text (not its buttons) focuses it; leaving clears the emphasis.
    await page.click(`[data-comment-id="${second.id}"] .collab-comments-body`);
    assert.deepEqual(await focused(), { id: second.id, emphasised: second.selectedText });
    // Every comment's text is ringed, with a line drawn to its card; the
    // focused card's drawing is the current one.
    await page.waitForTimeout(50);
    const ink = () => page.evaluate(() => ({
      loops: document.querySelectorAll('#collab-comments-ink .collab-comments-ink-loop').length,
      lines: document.querySelectorAll('#collab-comments-ink .collab-comments-ink-line').length,
      current: document.querySelector('#collab-comments-ink .collab-comments-ink-current')?.dataset.inkFor ?? null,
    }));
    assert.deepEqual(await ink(), { loops: 2, lines: 2, current: second.id });
    await page.mouse.move(1, 1);
    await page.click('h1');
    assert.equal((await focused()).emphasised, null);
    await page.waitForTimeout(50);
    assert.deepEqual(await ink(), { loops: 2, lines: 2, current: null }, 'leaving the card keeps the drawing but none is current');
    assert.deepEqual(errors, []);
    await page.close();
  },
};

(async () => {
  const browser = await playwright.chromium.launch();
  try {
    // Comments come from the page's own embedded snapshot, served as bridge state.
    const probe = await browser.newPage();
    await probe.goto(pathToFileURL(path.resolve(file)).href);
    const comments = await probe.evaluate(() => JSON.parse(document.getElementById('collab-comments-config').textContent).comments);
    await probe.close();
    assert.ok(comments.length > 0, 'fixture has comments');
    for (const [name, check] of Object.entries(checks)) {
      await check(browser, structuredClone(comments));
      console.log(`live check passed: ${name}`);
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
