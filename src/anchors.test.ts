import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { captureAnchor, locateAnchor, offsetToPosition, transformRange } from './anchors';

test('uses context to distinguish repeated selected text', () => {
  const original = 'first target end\nsecond target finish\n';
  const selectedStart = original.lastIndexOf('target');
  const anchor = captureAnchor(original, selectedStart, selectedStart + 'target'.length);
  const updated = `new target preface\n${original}`;

  const located = locateAnchor(updated, {
    range: {
      start: offsetToPosition(original, selectedStart),
      end: offsetToPosition(original, selectedStart + 'target'.length)
    },
    ...anchor
  });

  assert.equal(updated.slice(located.start, located.end), 'target');
  assert.equal(located.start, updated.lastIndexOf('target'));
});

test('uses surrounding context when selected text was edited', () => {
  const original = 'heading\nThe old wording belongs here.\nfooter\n';
  const start = original.indexOf('old wording');
  const anchor = captureAnchor(original, start, start + 'old wording'.length);
  const updated = original.replace('old wording', 'new and improved wording');

  const located = locateAnchor(updated, {
    range: {
      start: offsetToPosition(original, start),
      end: offsetToPosition(original, start + 'old wording'.length)
    },
    ...anchor
  });

  assert.equal(located.confidence, 'context');
  assert.equal(updated.slice(located.start, located.end), 'new and improved wording');
});

test('does not jump to another exact match when the selected text is edited', () => {
  const original = 'Leave this token alone.\nEdit this token in place.\n';
  const selectedStart = original.lastIndexOf('token');
  const selectedEnd = selectedStart + 'token'.length;
  const replacement = 'phrase';
  const anchor = captureAnchor(original, selectedStart, selectedEnd);
  const originalRange = {
    start: offsetToPosition(original, selectedStart),
    end: offsetToPosition(original, selectedEnd)
  };
  const updated = `${original.slice(0, selectedStart)}${replacement}${original.slice(selectedEnd)}`;
  const transformedRange = transformRange(originalRange, [{
    range: originalRange,
    text: replacement
  }]);

  const located = locateAnchor(updated, {
    range: transformedRange,
    ...anchor
  });

  assert.equal(located.confidence, 'context');
  assert.equal(updated.slice(located.start, located.end), replacement);
  assert.equal(located.start, selectedStart);
});

test('keeps the transformed range when an edited selection has too little context', () => {
  const original = 'token token';
  const selectedStart = original.lastIndexOf('token');
  const selectedEnd = selectedStart + 'token'.length;
  const originalRange = {
    start: offsetToPosition(original, selectedStart),
    end: offsetToPosition(original, selectedEnd)
  };
  const updated = 'token phrase';
  const transformedRange = transformRange(originalRange, [{
    range: originalRange,
    text: 'phrase'
  }]);

  const located = locateAnchor(updated, {
    range: transformedRange,
    ...captureAnchor(original, selectedStart, selectedEnd),
    preferRange: true
  });

  assert.equal(located.confidence, 'position');
  assert.equal(updated.slice(located.start, located.end), 'phrase');
});

test('transforms a range after lines are inserted before it', () => {
  const transformed = transformRange(
    {
      start: { line: 4, character: 2 },
      end: { line: 4, character: 7 }
    },
    [{
      range: {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 0 }
      },
      text: 'one\ntwo\n'
    }]
  );

  assert.deepEqual(transformed, {
    start: { line: 6, character: 2 },
    end: { line: 6, character: 7 }
  });
});

test('does not extend a range over a replacement that starts at its end', () => {
  // "foo bar" with "foo" commented; " bar" is replaced by "X".
  const transformed = transformRange(
    { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
    [{ range: { start: { line: 0, character: 3 }, end: { line: 0, character: 7 } }, text: 'X' }]
  );

  assert.deepEqual(transformed, {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 3 }
  });
});

test('still grows a range over text inserted at either edge', () => {
  const range = { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } };
  assert.deepEqual(
    transformRange(range, [{ range: { start: range.end, end: range.end }, text: 'ab' }]),
    { start: { line: 0, character: 2 }, end: { line: 0, character: 7 } }
  );
  assert.deepEqual(
    transformRange(range, [{ range: { start: range.start, end: range.start }, text: 'ab' }]),
    { start: { line: 0, character: 2 }, end: { line: 0, character: 7 } }
  );
});

test('covers a replacement of exactly the commented text', () => {
  const range = { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } };
  assert.deepEqual(
    transformRange(range, [{ range, text: 'longer' }]),
    { start: { line: 0, character: 2 }, end: { line: 0, character: 8 } }
  );
});

test('does not jump to an unrelated repeated match after an external rewrite', () => {
  const original = 'Intro line.\nWe measured the response carefully here.\nLater, the cat sat.\n';
  const start = original.indexOf('the response');
  const range = {
    start: offsetToPosition(original, start),
    end: offsetToPosition(original, start + 'the'.length)
  };
  const updated = 'Intro line.\nWe totally rewrote this sentence now.\nLater, the cat sat.\n';

  const located = locateAnchor(updated, {
    range,
    ...captureAnchor(original, start, start + 'the'.length)
  });

  assert.equal(located.confidence, 'position');
  assert.notEqual(located.start, updated.indexOf('the cat'));
});

test('follows a distinctive selection that moved with new surroundings', () => {
  const passage = 'a distinctive moved passage';
  const original = `First paragraph.\n\n${passage}\n\nLast paragraph.\n`;
  const start = original.indexOf(passage);
  const updated = `Brand new opening.\n\nLast paragraph.\n\n${passage}\n`;

  const located = locateAnchor(updated, {
    range: {
      start: offsetToPosition(original, start),
      end: offsetToPosition(original, start + passage.length)
    },
    ...captureAnchor(original, start, start + passage.length)
  });

  assert.equal(located.confidence, 'exact');
  assert.equal(located.start, updated.indexOf(passage));
});

test('keeps a trusted range that still covers its text without second-guessing it', () => {
  // The other "token" has the better context, but the transformed range is exact.
  const text = 'Edit this token in place.\nEdit this token in place.\n';
  const start = text.lastIndexOf('token');
  const located = locateAnchor(text, {
    range: {
      start: offsetToPosition(text, start),
      end: offsetToPosition(text, start + 'token'.length)
    },
    selectedText: 'token',
    contextBefore: 'Edit this ',
    contextAfter: ' in place.\nEdit',
    trustRange: true
  });

  assert.equal(located.confidence, 'exact');
  assert.equal(located.start, start);
});
