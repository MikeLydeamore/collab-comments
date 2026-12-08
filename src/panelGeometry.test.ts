import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ASSUMED_WRAP_WIDTH,
  buildRowOffsets,
  characterOfRow,
  editorLineHeight,
  inferWrapWidth,
  MAX_WRAP_OBSERVATIONS,
  observeWrap,
  resolveWrapWidth,
  rowOfCharacter,
  wrapRowStarts
} from './panelGeometry.js';

const prose = 'Here, we describe the Victorian hospital transfer network as a first step towards '
  + 'understanding how multi-hospital outbreak response should vary with pathogen infectious '
  + 'period. We do not explicitly simulate pathogens with different infectious periods in this analysis.';

test('editorLineHeight follows VS Code defaults, multipliers and pixel values', () => {
  assert.equal(editorLineHeight(12, 0, true), 18);
  assert.equal(editorLineHeight(14, 0, false), 19);
  assert.equal(editorLineHeight(14, 1.5, false), 21);
  assert.equal(editorLineHeight(14, 22, true), 22);
  assert.equal(editorLineHeight(0, 0, true), 18);
});

test('resolveWrapWidth maps each word wrap mode, preferring a learned viewport width', () => {
  assert.equal(resolveWrapWidth('off', 80, 120), null);
  assert.equal(resolveWrapWidth('wordWrapColumn', 72, 120), 72);
  assert.equal(resolveWrapWidth('wordWrapColumn', 0, null), 80);
  assert.equal(resolveWrapWidth('bounded', 72, 120), 72);
  assert.equal(resolveWrapWidth('bounded', 200, 120), 120);
  assert.equal(resolveWrapWidth('on', 80, null), ASSUMED_WRAP_WIDTH);
  assert.equal(resolveWrapWidth('on', 80, 88), 88);
});

test('wrapRowStarts breaks after spaces and lets a trailing space overhang', () => {
  assert.deepEqual(wrapRowStarts('aaa bbb ccc', 7, 4), [0, 8]);
  assert.deepEqual(wrapRowStarts('aaa bbb ccc', 6, 4), [0, 4, 8]);
  assert.deepEqual(wrapRowStarts('aaa bbb ccc', null, 4), [0]);
  assert.deepEqual(wrapRowStarts('', 10, 4), [0]);
});

test('wrapRowStarts splits a word longer than the row', () => {
  assert.deepEqual(wrapRowStarts('abcdefghij', 4, 4), [0, 4, 8]);
});

test('wrapRowStarts breaks before an opening bracket and after punctuation', () => {
  assert.deepEqual(wrapRowStarts('see[@ref] x', 5, 4), [0, 3, 8]);
  assert.deepEqual(wrapRowStarts('a,b,c,d', 4, 4), [0, 4]);
});

test('wrapRowStarts indents continuation rows like the line', () => {
  assert.deepEqual(wrapRowStarts('  aa bb cc dd', 6, 4), [0, 5, 8, 11]);
  assert.deepEqual(wrapRowStarts('aa bb cc dd', 6, 4), [0, 6]);
});

test('rowOfCharacter and characterOfRow agree on wrapped rows', () => {
  const starts = wrapRowStarts(prose, 60, 4);
  assert.ok(starts.length > 3);
  assert.equal(rowOfCharacter(prose, 0, 60, 4), 0);
  assert.equal(rowOfCharacter(prose, starts[2], 60, 4), 2);
  assert.equal(rowOfCharacter(prose, starts[2] - 1, 60, 4), 1);
  assert.equal(characterOfRow(prose, 2, 60, 4), starts[2]);
  assert.equal(characterOfRow(prose, 99, 60, 4), starts[starts.length - 1]);
  assert.equal(rowOfCharacter(prose, 40, null, 4), 0);
});

test('buildRowOffsets accumulates wrapped rows, empty lines taking one row', () => {
  assert.deepEqual(buildRowOffsets(['', 'aaa bbb ccc', 'x'], 6, 4), [0, 1, 4, 5]);
  assert.deepEqual(buildRowOffsets(['', 'aaa bbb ccc'], null, 4), [0, 1, 2]);
  assert.deepEqual(buildRowOffsets([], 6, 4), [0]);
});

test('inferWrapWidth recovers the width that produced observed row starts', () => {
  const lines = [prose, prose.slice(17), prose.slice(40)];
  for (const width of [61, 88, 123]) {
    const observations = lines.flatMap(text =>
      wrapRowStarts(text, width, 4).slice(1).map(character => ({ text, character })));
    const inferred = inferWrapWidth(observations, 4);
    assert.ok(inferred !== null);
    for (const text of lines) {
      assert.deepEqual(wrapRowStarts(text, inferred, 4), wrapRowStarts(text, width, 4));
    }
  }
});

test('inferWrapWidth returns null when nothing can be explained', () => {
  assert.equal(inferWrapWidth([], 4), null);
  assert.equal(inferWrapWidth([{ text: 'short', character: 3000 }], 4), null);
});

test('observeWrap learns a width, ignores repeats and line starts, and caps its memory', () => {
  const empty = { observations: [], width: null };
  assert.equal(observeWrap(empty, { text: prose, character: 0 }, 4), empty);

  const starts = wrapRowStarts(prose, 88, 4);
  const learned = observeWrap(empty, { text: prose, character: starts[1] }, 4);
  assert.ok(learned.width !== null);
  assert.equal(learned.observations.length, 1);
  assert.equal(observeWrap(learned, { text: prose, character: starts[1] }, 4), learned);

  let many = learned;
  for (let index = 0; index < 20; index++) {
    const text = `${'word '.repeat(index + 30)}`;
    many = observeWrap(many, { text, character: wrapRowStarts(text, 88, 4)[1] }, 4);
  }
  assert.equal(many.observations.length, MAX_WRAP_OBSERVATIONS);
  assert.deepEqual(wrapRowStarts(prose, many.width, 4), starts);
});
