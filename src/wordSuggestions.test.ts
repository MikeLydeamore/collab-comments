import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { CommentStore, parseCommentStore } from './model';
import { extractWordSuggestions, prepareWordSuggestions } from './wordSuggestions';

function fixture(name: string): unknown {
  // Pandoc JSON for the matching DOCX in tests/fixtures, read with
  // --track-changes=all as the Word import does.
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', name), 'utf8'));
}

const SOURCE = [
  'Some very plain words.',
  '',
  'Here and text.',
  '',
  'A big dog barked.',
  '',
  'The end',
  '',
  'The colour red.',
  '',
  'One two four.',
  '',
  'Text **bold words** end.',
  ''
].join('\n');

test('extracts tracked edits as whole-word replacements', () => {
  const extracted = extractWordSuggestions(fixture('word-suggestions.json'), '2026-03-01T00:00:00.000Z');
  assert.deepEqual(extracted.suggestions.map(item => [item.previousText, item.newText]), [
    ['Some very plain', 'Some plain'],
    ['and text.', 'and extra text.'],
    ['A big dog', 'A small dog'],
    ['end', 'end is added.'],
    ['colour', 'color'],
    ['One two four.', 'One three four.'],
    ['bold words end.', 'bold end.']
  ]);
  const twoReviewers = extracted.suggestions[5];
  assert.deepEqual(twoReviewers.authors, ['Ann', 'Bob']);
  assert.equal(twoReviewers.timestamp, '2026-02-01T00:00:00.000Z');
  assert.equal(extracted.suggestions[2].contextAfter, ' barked.');
  assert.deepEqual(extracted.skipped.map(item => item.reason), ['edit adds or removes a whole paragraph']);
});

test('maps suggestions to the QMD and rejects formatted or unfindable text', () => {
  const extracted = extractWordSuggestions(fixture('word-suggestions.json'), '2026-03-01T00:00:00.000Z');
  const candidates = prepareWordSuggestions(extracted, SOURCE, 'document.qmd', { comments: [] });
  const fresh = candidates.flatMap(candidate => candidate.kind === 'new' ? [candidate.comment] : []);
  assert.deepEqual(fresh.map(comment => comment.selectedText), [
    'Some very plain', 'and text.', 'A big dog', 'end', 'colour', 'One two four.'
  ]);
  const replacement = fresh[2];
  assert.deepEqual(replacement.suggestion, { previousText: 'A big dog', newText: 'A small dog' });
  assert.deepEqual(replacement.range, { start: { line: 4, character: 0 }, end: { line: 4, character: 9 } });
  assert.equal(replacement.author, 'Rev');
  assert.equal(replacement.text, 'Suggested change: “A big dog” → “A small dog”');
  const skipped = candidates.filter(candidate => candidate.kind === 'skipped');
  assert.equal(skipped.length, 2);
  assert.equal(skipped[0].kind === 'skipped' && skipped[0].reason, 'edit adds or removes a whole paragraph');
  // The edit to bold text is never applied over the ** markup.
  assert.equal(skipped[1].suggestion?.previousText, 'bold words end.');
});

test('skips suggestions whose text is repeated in the QMD', () => {
  const extracted = extractWordSuggestions(fixture('word-suggestions.json'), '2026-03-01T00:00:00.000Z');
  const candidates = prepareWordSuggestions(extracted, `${SOURCE}\nA big dog barked.\n`, 'document.qmd', { comments: [] });
  const bigDog = candidates.find(candidate => candidate.suggestion?.previousText === 'A big dog');
  assert.equal(bigDog?.kind, 'skipped');
});

test('importing the same suggestions twice does not duplicate them', () => {
  const extracted = extractWordSuggestions(fixture('word-suggestions.json'), '2026-03-01T00:00:00.000Z');
  const first = prepareWordSuggestions(extracted, SOURCE, 'document.qmd', { comments: [] });
  const store: CommentStore = {
    comments: first.flatMap(candidate => candidate.kind === 'new' ? [candidate.comment] : [])
  };
  // The stored form must survive a save and reload.
  const reloaded = parseCommentStore(JSON.stringify(store));
  const second = prepareWordSuggestions(extracted, SOURCE, 'document.qmd', reloaded);
  assert.equal(second.filter(candidate => candidate.kind === 'new').length, 0);
  assert.equal(second.filter(candidate => candidate.kind === 'unchanged').length, 6);
});

test('rejects malformed stored suggestions and keeps legacy comments loading', () => {
  const base = {
    id: 'a', author: 'A', timestamp: '2026-01-01T00:00:00Z', text: 't', filePath: 'f.qmd',
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }
  };
  assert.equal(parseCommentStore(JSON.stringify({ comments: [base] })).comments[0].suggestion, undefined);
  assert.throws(() => parseCommentStore(JSON.stringify({ comments: [{ ...base, suggestion: { previousText: 1 } }] })));
  const extra = parseCommentStore(JSON.stringify({ comments: [{ ...base,
    suggestion: { previousText: 'a', newText: 'b', other: '<script>' } }] }));
  assert.deepEqual(extra.comments[0].suggestion, { previousText: 'a', newText: 'b' });
});

test('skips a suggestion whose QMD text differs from what Word showed', () => {
  const extracted = extractWordSuggestions(fixture('word-suggestions.json'), '2026-03-01T00:00:00.000Z');
  // The anchor spans the backticks, so replacing it would drop them.
  const source = SOURCE.replace('A big dog barked.', 'A `big` dog barked.');
  const candidates = prepareWordSuggestions(extracted, source, 'document.qmd', { comments: [] });
  const bigDog = candidates.find(candidate => candidate.suggestion?.previousText === 'A big dog');
  assert.equal(bigDog?.kind, 'skipped');
  assert.match(bigDog?.kind === 'skipped' ? bigDog.reason : '', /Markdown formatting/);
});
