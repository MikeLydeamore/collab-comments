import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeShareReport,
  documentUsesCollabFilter,
  parseShareReport,
  reviewCopyName
} from './shareReport';

test('reads skipped comments, the summary and the output file from Quarto output', () => {
  const report = parseShareReport([
    '\u001b[1mpandoc\u001b[22m',
    '  to: docx',
    '[collab-comments] /work/report.qmd:12: skipped Word comment abc: selection is ambiguous in rendered document',
    '[collab-comments] /work/report.qmd:30: skipped Word comment id: with: colons: legacy comment has no stored selection text',
    '[collab-comments] /work/report.qmd: Word copy includes 12 of 14 comments; 2 left out (reasons above); 3 resolved not included (show-resolved: false)',
    'Output created: report-review-2026-12-08.docx',
    ''
  ].join('\n'));
  assert.deepEqual(report, {
    summary: { included: 12, total: 14, hiddenResolved: 3 },
    skipped: [
      { line: 12, commentId: 'abc', reason: 'selection is ambiguous in rendered document' },
      { line: 30, commentId: 'id: with: colons', reason: 'legacy comment has no stored selection text' }
    ],
    storeProblems: [],
    outputFile: 'report-review-2026-12-08.docx'
  });
});

test('reads an HTML summary and comment store problems', () => {
  const report = parseShareReport([
    '[collab-comments] skipped comment export: comment store contains a malformed comment',
    '[collab-comments] C:\\work\\report.qmd: HTML copy includes 0 of 0 comments',
    'Output created: _site\\report-review-2026-12-08.html'
  ].join('\r\n'));
  assert.deepEqual(report.summary, { included: 0, total: 0, hiddenResolved: 0 });
  assert.deepEqual(report.storeProblems, ['comment store contains a malformed comment']);
  assert.equal(report.outputFile, '_site\\report-review-2026-12-08.html');
});

test('ignores lines that only resemble the filter report', () => {
  const report = parseShareReport([
    'Word copy includes 14 of 14 comments',
    '  [collab-comments] /work/a.qmd: Word copy includes 14 of 14 comments',
    '[collab-comments] /work/a.qmd: Word copy includes many of 14 comments',
    // The filter replaces control characters in an ID, so a forged summary
    // stays inside the skip line, which always ends with a fixed reason.
    '[collab-comments] /work/a.qmd:5: skipped Word comment x?[collab-comments] /f.qmd: Word copy includes 9 of 9 comments: stored selection is stale or not literal source text'
  ].join('\n'));
  assert.equal(report.summary, undefined);
  assert.equal(report.skipped.length, 1);
  assert.equal(report.skipped[0].reason, 'stored selection is stale or not literal source text');
});

test('finds the collab-comments filter by name or path in quarto inspect output', () => {
  const inspect = (filters: unknown[]) => ({ formats: { html: { pandoc: { filters } } } });
  assert.equal(documentUsesCollabFilter(inspect(['collab-comments'])), true);
  assert.equal(documentUsesCollabFilter(inspect([{ type: 'lua', path: '_extensions/collab-comments/collab-comments.lua' }])), true);
  assert.equal(documentUsesCollabFilter(inspect(['C:\\ext\\collab-comments.lua'])), true);
  assert.equal(documentUsesCollabFilter(inspect(['other-collab-comments', 'quarto'])), false);
  assert.equal(documentUsesCollabFilter({ formats: { html: {} } }), false);
  assert.equal(documentUsesCollabFilter(null), false);
  assert.equal(documentUsesCollabFilter({ formats: [] }), false);
});

test('names the review copy by date without overwriting an earlier copy', () => {
  const date = new Date(2026, 11, 8, 23, 30);
  assert.equal(reviewCopyName('/work/report.qmd', 'docx', date, () => false), 'report-review-2026-12-08.docx');
  const taken = new Set(['report-review-2026-12-08.html', 'report-review-2026-12-08-2.html']);
  assert.equal(reviewCopyName('C:\\work\\report.qmd', 'html', date, name => taken.has(name)), 'report-review-2026-12-08-3.html');
});

test('describes what the copy contains', () => {
  assert.equal(
    describeShareReport({ summary: { included: 12, total: 14, hiddenResolved: 1 }, skipped: [], storeProblems: [] }, 'docx'),
    'It includes 12 of 14 comments. 2 could not be placed in the text and were left out. 1 resolved comment is not included.'
  );
  assert.equal(
    describeShareReport({ summary: { included: 1, total: 1, hiddenResolved: 0 }, skipped: [], storeProblems: [] }, 'html'),
    'It includes 1 comment; any whose text can\'t be found are listed at the end of the page.'
  );
  assert.match(describeShareReport({ skipped: [], storeProblems: [] }, 'docx'), /older copy of the filter/);
});
