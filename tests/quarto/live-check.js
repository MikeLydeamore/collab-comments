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

const replyInput = (page, id) => page.locator(`[data-comment-id="${id}"] .collab-comments-reply-row input`);

const checks = {
  // A half-typed reply survives the tray being rebuilt by a state poll and by
  // a resize, keeping focus and caret; sending clears it, a refusal keeps it.
  async replyDrafts(browser, comments) {
    const { page, bridge, errors } = await open(browser, comments);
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
