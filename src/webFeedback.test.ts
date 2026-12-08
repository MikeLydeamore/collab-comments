import assert from 'node:assert/strict';
import test from 'node:test';
import { CommentData, CommentStore, parseCommentStore } from './model';
import { FeedbackFile, MAX_FEEDBACK_ITEMS, parseFeedbackFile, prepareFeedbackImport, reviewCopyId } from './webFeedback';

const SOURCE = '---\ntitle: Share fixture\n---\n\nThis sentence is shared for review.\n\nA second paragraph needs a `source`.\n';

function existingThread(): CommentData {
  return {
    id: 'share-id', author: 'Tester', timestamp: '2026-01-01T00:00:00.000Z', text: 'Shared comment body',
    filePath: 'share.qmd', range: { start: { line: 4, character: 0 }, end: { line: 4, character: 13 } },
    selectedText: 'This sentence', replies: [], trackedChanges: [], resolved: false
  };
}

// The shape reviewer mode downloads (see tests/quarto/feedback-check.js).
function feedbackFile(items: unknown[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: 'collab-comments-feedback', version: 1,
    review: { id: reviewCopyId(SOURCE), title: 'Share fixture' },
    reviewer: 'Robin Reviewer', exportedAt: '2026-03-01T00:00:00.000Z', items, ...overrides
  });
}

const COMMENT = {
  id: 'a', type: 'comment', timestamp: '2026-03-01T00:00:01.000Z',
  selection: { text: 'shared for review', before: 'This sentence is ', after: '.\nA second' },
  text: 'Please cite a source <b>here</b>.'
};
const SUGGESTION = {
  id: 'b', type: 'suggestion', timestamp: '2026-03-01T00:00:02.000Z',
  selection: { text: 'This sentence is', before: '', after: ' shared for review.' },
  newText: 'This  statement\nis', text: ''
};
const REPLY = { id: 'c', type: 'reply', timestamp: '2026-03-01T00:00:03.000Z', threadId: 'share-id', text: 'Agreed.' };

function parsed(items: unknown[]): FeedbackFile {
  const result = parseFeedbackFile(feedbackFile(items));
  assert.ok(result.file, result.error);
  return result.file;
}

test('rejects files that are not reviewer feedback', () => {
  assert.match(parseFeedbackFile('not json').error ?? '', /not valid JSON/);
  assert.match(parseFeedbackFile('{"format":"other","version":1,"review":{},"items":[]}').error ?? '', /not a Collab Comments/);
  assert.match(parseFeedbackFile(feedbackFile([], { review: { id: '../../etc' } })).error ?? '', /review copy ID/);
  const many = Array.from({ length: MAX_FEEDBACK_ITEMS + 1 }, () => COMMENT);
  assert.match(parseFeedbackFile(feedbackFile(many)).error ?? '', /more than/);
});

test('validates each item and reports the ones left out', () => {
  const result = parseFeedbackFile(feedbackFile([
    COMMENT,
    { ...COMMENT, text: '   ' },
    { ...COMMENT, selection: { text: 'x' } },
    { ...COMMENT, text: 'bad\0byte' },
    { ...REPLY, threadId: 42 },
    { type: 'delete-everything' },
    'string'
  ]));
  assert.equal(result.file?.items.length, 1);
  assert.equal(result.invalid.length, 6);
  assert.match(result.invalid[0], /^item 2: comment has no text/);
});

test('defaults a missing reviewer name and bad timestamps', () => {
  const result = parseFeedbackFile(feedbackFile([{ ...COMMENT, timestamp: 'yesterday' }], { reviewer: '' }), '2026-04-01T00:00:00.000Z');
  assert.equal(result.file?.reviewer, 'Web reviewer');
  assert.equal(result.file?.items[0].timestamp, '2026-04-01T00:00:00.000Z');
});

test('maps comments, suggestions and replies to the saved QMD', () => {
  const store: CommentStore = { comments: [existingThread()] };
  const candidates = prepareFeedbackImport(parsed([COMMENT, SUGGESTION, REPLY]), SOURCE, 'share.qmd', store);
  assert.deepEqual(candidates.map(candidate => candidate.kind), ['new', 'new', 'reply']);
  const [comment, suggestion, reply] = candidates;
  assert.ok(comment.kind === 'new' && suggestion.kind === 'new' && reply.kind === 'reply');
  assert.equal(comment.comment.author, 'Robin Reviewer');
  // Untrusted text is stored literally; every renderer shows it as text.
  assert.equal(comment.comment.text, 'Please cite a source <b>here</b>.');
  assert.deepEqual(comment.comment.range, { start: { line: 4, character: 17 }, end: { line: 4, character: 34 } });
  assert.deepEqual(suggestion.comment.suggestion, { previousText: 'This sentence is', newText: 'This statement is' });
  assert.equal(suggestion.comment.text, 'Suggested change: “This sentence is” → “This statement is”');
  assert.equal(reply.existingId, 'share-id');
  assert.equal(reply.reply.author, 'Web review: Robin Reviewer');
  assert.equal(reply.reply.text, 'Agreed.');
});

test('skips what cannot be mapped safely', () => {
  const store: CommentStore = { comments: [] };
  const candidates = prepareFeedbackImport(parsed([
    REPLY,
    { ...COMMENT, selection: { text: 'nowhere', before: '', after: '' } },
    { ...SUGGESTION, selection: { text: 'needs a source', before: 'A second paragraph ', after: '.' }, newText: 'cites a source' },
    { ...SUGGESTION, newText: 'This sentence is' }
  ]), SOURCE, 'share.qmd', store);
  assert.deepEqual(candidates.map(candidate => candidate.kind === 'skipped' && candidate.reason), [
    'reply to a comment that is not in this file',
    'the selected text cannot be matched uniquely to the saved QMD (repeated, generated, or changed)',
    'the selected text has Markdown formatting, citations, or code in the QMD',
    'the suggested text is the same as the original'
  ]);
  const repeated = `${SOURCE}\nThis sentence is shared for review.\n`;
  const ambiguous = prepareFeedbackImport(parsed([{ ...COMMENT, selection: { text: 'shared for review', before: '', after: '' } }]),
    repeated, 'share.qmd', store);
  assert.equal(ambiguous[0].kind, 'skipped');
});

test('importing the same feedback twice adds nothing', () => {
  const file = parsed([COMMENT, SUGGESTION, REPLY]);
  const store: CommentStore = { comments: [existingThread()] };
  for (const candidate of prepareFeedbackImport(file, SOURCE, 'share.qmd', store)) {
    if (candidate.kind === 'new') {store.comments.push(candidate.comment);}
    if (candidate.kind === 'reply') {store.comments[0].replies.push(candidate.reply);}
  }
  const reloaded = parseCommentStore(JSON.stringify(store));
  const again = prepareFeedbackImport(file, SOURCE, 'share.qmd', reloaded);
  assert.deepEqual(again.map(candidate => candidate.kind), ['unchanged', 'unchanged', 'unchanged']);
});

test('the review copy ID matches the Lua filter (SHA-1 of the source)', () => {
  assert.equal(reviewCopyId('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
});
