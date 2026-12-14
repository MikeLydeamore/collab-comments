import assert from 'node:assert/strict';
import test from 'node:test';
import { CommentData } from './model';
import { decideApplySuggestion, prepareNewSuggestion } from './suggestions';

function suggestionThread(overrides: Partial<CommentData> = {}): CommentData {
  return {
    id: 's', author: 'Rev', timestamp: '2026-02-01T00:00:00.000Z', text: 'Suggested change', filePath: 'a.qmd',
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } },
    replies: [], trackedChanges: [], resolved: false,
    suggestion: { previousText: 'A big dog', newText: 'A small dog' },
    ...overrides
  };
}

test('applies a suggestion when the anchored text still matches', () => {
  assert.deepEqual(decideApplySuggestion(suggestionThread(), 'A big dog'), { ok: true, newText: 'A small dog' });
});

test('allows source line breaks and spacing where the suggestion has single spaces', () => {
  assert.equal(decideApplySuggestion(suggestionThread(), 'A big\n  dog').ok, true);
});

test('refuses when the anchored text changed', () => {
  const decision = decideApplySuggestion(suggestionThread(), 'A large dog');
  assert.equal(decision.ok, false);
  assert.match(decision.ok ? '' : decision.reason, /has changed/);
  assert.equal(decideApplySuggestion(suggestionThread(), 'A big dogs').ok, false);
  assert.equal(decideApplySuggestion(suggestionThread(), 'a big dog').ok, false);
});

test('refuses resolved threads and threads without a suggestion', () => {
  assert.equal(decideApplySuggestion(suggestionThread({ resolved: true }), 'A big dog').ok, false);
  assert.equal(decideApplySuggestion(suggestionThread({ suggestion: undefined }), 'A big dog').ok, false);
});

test('prepares a preview suggestion with its summary and reason', () => {
  assert.deepEqual(prepareNewSuggestion('A big dog', 'A big\ndog', 'A  small dog ', ' Too big. '), {
    ok: true, previousText: 'A big dog', newText: 'A small dog',
    text: 'Suggested change: “A big dog” → “A small dog”\n\nToo big.'
  });
  const deletion = prepareNewSuggestion('A big dog', 'A big dog', '  ', '');
  assert.deepEqual(deletion, { ok: true, previousText: 'A big dog', newText: '', text: 'Suggested change: “A big dog” → “”' });
});

test('refuses preview suggestions that change nothing or hide source markup', () => {
  assert.match(String(Object(prepareNewSuggestion('A big dog', 'A big dog', 'A big\n dog', '')).reason), /same as/);
  assert.match(String(Object(prepareNewSuggestion('A big dog', 'A **big** dog', 'A small dog', '')).reason), /Markdown formatting/);
  assert.equal(prepareNewSuggestion('  ', '  ', 'x', '').ok, false);
});
