// Usage: node seed.js [base|none]
// Recreates the demo workspace from report.qmd and seeds a comment store.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { REPO, WS } = require('./paths');
fs.rmSync(WS, { recursive: true, force: true });
fs.mkdirSync(WS, { recursive: true });
fs.copyFileSync(path.join(__dirname, 'report.qmd'), path.join(WS, 'report.qmd'));
fs.cpSync(path.join(REPO, '_extensions'), path.join(WS, '_extensions'), { recursive: true });
const src = fs.readFileSync(path.join(WS, 'report.qmd'), 'utf8');
const pos = off => { const pre = src.slice(0, off).split('\n'); return { line: pre.length - 1, character: pre[pre.length - 1].length }; };
const mk = (sel, author, ts, text, extra = {}) => {
  const s = src.indexOf(sel); if (s < 0 || src.indexOf(sel, s + 1) >= 0) throw new Error('bad anchor ' + sel);
  const e = s + sel.length;
  return { id: crypto.randomUUID(), author, timestamp: ts, text, filePath: 'report.qmd',
    range: { start: pos(s), end: pos(e) }, selectedText: sel,
    contextBefore: src.slice(Math.max(0, s - 80), s), contextAfter: src.slice(e, e + 80),
    documentHash: crypto.createHash('sha256').update(src).digest('hex'),
    replies: [], trackedChanges: [], resolved: false, ...extra };
};
const variant = process.argv[2] || 'base';
const dir = path.join(WS, '.comments');
fs.rmSync(dir, { recursive: true, force: true });
if (variant === 'none') process.exit(0);
const comments = [
  mk('negative binomial regression', 'Priya Natarajan', '2026-12-07T23:12:00.000Z',
     'Did we check for overdispersion before settling on this? Worth a sentence.'),
  mk('Elective surgery schedules should be reviewed before the end of June.', 'Sam Okafor', '2026-12-08T01:40:00.000Z',
     'Can we name which health services this applies to?', {
       replies: [{ id: crypto.randomUUID(), author: 'Priya Natarajan', timestamp: '2026-12-08T02:05:00.000Z', text: 'Agree — the metro sites at least.' }] }),
];
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'collab-comments.json'), JSON.stringify({ comments }, null, 2));
console.log('seeded', comments.length);
