const { strict: assert } = require('node:assert');
const { test } = require('node:test');
const {
  locateRenderedRange,
  locateSourceRange
} = require('../../_extensions/collab-comments/collab-comments-anchor');

test('places a source selection after Quarto collapses line wrapping', () => {
  const content = 'Before first line with igraph second line after.';
  const range = locateRenderedRange(content, {
    text: 'first line with `igraph`\nsecond line',
    before: 'Before ',
    after: ' after.'
  });
  assert.ok(range);
  assert.equal(content.slice(range.start, range.end), 'first line with igraph second line');

  const source = 'Before first line with `igraph`\nsecond line after.';
  const sourceRange = locateSourceRange(source, {
    text: 'first line with igraph second line',
    before: 'Before ',
    after: ' after.'
  });
  assert.ok(sourceRange);
  assert.equal(source.slice(sourceRange.start, sourceRange.end), 'first line with `igraph`\nsecond line');
});

test('uses unique surrounding prose when Quarto renders citation markup', () => {
  const content = 'Whether the relationship runs in one direction\u00a0(Kolaczyk and Csárdi 2014), and both nodes carry attributes.';
  const range = locateRenderedRange(content, {
    text: '\\ [@kolaczyk2014statistical],',
    before: 'Whether the relationship runs in one\ndirection',
    after: ' and both nodes carry attributes.'
  });
  assert.ok(range);
  assert.equal(content.slice(range.start, range.end), '\u00a0(Kolaczyk and Csárdi 2014),');
});

test('rejects equally plausible context-only placements', () => {
  const phrase = 'The same preceding context rendered value and the same following context.';
  const content = `${phrase} ${phrase}`;
  assert.equal(locateRenderedRange(content, {
    text: '[@rendered]',
    before: 'The same preceding context ',
    after: ' and the same following context.'
  }), undefined);
});
