#!/usr/bin/env bash
set -euo pipefail

node --test tests/quarto/anchor.test.js

check_root=$(mktemp -d "${TMPDIR:-/tmp}/collab-comments-quarto.XXXXXX")
trap 'rm -rf "$check_root"' EXIT

# `! cmd` never trips errexit, so negative checks go through these helpers.
# rg exits 1 for "no match"; any other non-zero status is a broken check
# (for example a missing file) and must not pass as "absent".
refute() {
  local status=0
  "$@" || status=$?
  if [ "$status" -eq 0 ]; then
    echo "verify.sh:${BASH_LINENO[${#BASH_LINENO[@]}-2]}: unexpected match: $*" >&2
    exit 1
  elif [ "$status" -ne 1 ]; then
    echo "verify.sh:${BASH_LINENO[${#BASH_LINENO[@]}-2]}: check could not run (exit $status): $*" >&2
    exit 1
  fi
}

# Pandoc always writes a word/comments.xml part, empty when there are no
# comments, so "no Word comments" means no <w:comment> element in it.
# Capture first so a missing or unreadable archive fails instead of passing.
refute_docx_comments() {
  local listing comments=''
  listing=$(unzip -l "$1")
  if rg -q 'word/comments\.xml' <<<"$listing"; then
    comments=$(unzip -p "$1" word/comments.xml)
  fi
  refute rg -q '<w:comment[[:space:]>]' <<<"$comments"
}

refute_zip_member_text() {
  local content
  content=$(unzip -p "$1" "$2")
  refute rg -Fq "$3" <<<"$content"
}

assert_docx_marker_counts() {
  local marker_id="$1"
  local marker
  for marker in 'w:commentRangeStart' 'w:commentRangeEnd' 'w:commentReference'; do
    test "$(rg -oF "$marker w:id=\"$marker_id\"" "$check_root/word-document.xml" | wc -l | tr -d ' ')" -eq 1
  done
}

assert_roundtrip_pairs() {
  node - "$check_root/word-roundtrip.json" "$@" <<'NODE'
const fs = require('fs');
const [file, ...expected] = process.argv.slice(2);
const document = JSON.parse(fs.readFileSync(file, 'utf8'));
const starts = new Map(expected.map(id => [id, 0]));
const ends = new Map(expected.map(id => [id, 0]));
const stack = [document];
while (stack.length) {
  const value = stack.pop();
  if (Array.isArray(value)) {
    stack.push(...value);
    continue;
  }
  if (!value || typeof value !== 'object') continue;
  if (value.t === 'Span' && Array.isArray(value.c) && Array.isArray(value.c[0])) {
    const [, classes, values] = value.c[0];
    const id = Array.isArray(values) ? values.find(item => Array.isArray(item) && item[0] === 'id')?.[1] : undefined;
    if (typeof id === 'string' && Array.isArray(classes)) {
      if (classes.includes('comment-start') && starts.has(id)) starts.set(id, starts.get(id) + 1);
      if (classes.includes('comment-end') && ends.has(id)) ends.set(id, ends.get(id) + 1);
    }
  }
  stack.push(...Object.values(value));
}
for (const id of expected) {
  if (starts.get(id) !== 1 || ends.get(id) !== 1) {
    throw new Error(`expected exactly one comment-start/end pair for ${id}; got ${starts.get(id)}/${ends.get(id)}`);
  }
}
NODE
}

# Check where the page script put each comment card. Needs Playwright; the
# check is skipped (with a message) when it is not installed.
assert_browser_placement() {
  local status=0
  node tests/quarto/browser-check.js "$1" > "$check_root/browser-result.json" || status=$?
  if [ "$status" -eq 3 ]; then
    echo 'Skipping browser placement check: Playwright is not installed.'
    return 0
  fi
  test "$status" -eq 0
  node - "$check_root/browser-result.json" "$2" "$3" "${4:-}" <<'NODE'
const assert = require('node:assert/strict');
const fs = require('fs');
const [file, placed, unplaced] = process.argv.slice(2);
const result = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.deepEqual(result.errors, []);
assert.deepEqual(result.placed, JSON.parse(placed));
assert.deepEqual(result.unplaced, JSON.parse(unplaced));
if (result.unplaced.length) assert.equal(result.unplacedHeading, 'Comments not shown in the text');
// An optional fourth argument is a substring the reviewer note must contain;
// without it, there must be no note.
const note = process.argv[5];
if (note) assert.ok(result.note?.includes(note), `reviewer note ${JSON.stringify(result.note)} lacks ${note}`);
else assert.equal(result.note, null);
NODE
}

# Drive live preview mode against a fake bridge (see live-check.js).
assert_live_preview() {
  local status=0
  node tests/quarto/live-check.js "$1" || status=$?
  if [ "$status" -eq 3 ]; then
    echo 'Skipping live preview browser check: Playwright is not installed.'
    return 0
  fi
  test "$status" -eq 0
}

assert_feedback_flow() {
  local status=0
  node tests/quarto/feedback-check.js "$1" "$2" "$3" "$check_root/feedback.json" > "$check_root/feedback-result.json" || status=$?
  if [ "$status" -eq 3 ]; then
    echo 'Skipping reviewer-mode browser check: Playwright is not installed.'
    return 0
  fi
  test "$status" -eq 0
  node - "$check_root/feedback-result.json" "$2" "$3" <<'NODE'
const assert = require('node:assert/strict');
const fs = require('fs');
const [file, commentText, suggestionText] = process.argv.slice(2);
const result = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.deepEqual(result.errors, []);
assert.equal(result.mine, 3, 'comment, suggestion and reply survive a reload');
assert.equal(result.feedback.format, 'collab-comments-feedback');
assert.equal(result.feedback.reviewer, 'Robin Reviewer');
assert.deepEqual(result.feedback.items.map(item => item.type), ['comment', 'suggestion', 'reply']);
const [comment, suggestion, reply] = result.feedback.items;
assert.equal(comment.selection.text, commentText);
assert.equal(comment.text, 'Please cite a source <b>here</b>.');
// The comment and the reply were edited: same item, new text.
assert.deepEqual(result.editDialog, { title: 'Edit comment', text: 'First draft of a comment.' });
assert.equal(comment.id, result.commentId);
assert.equal(reply.text, 'Agreed.');
assert.equal(suggestion.selection.text, suggestionText);
// Context is document text only, never the embedded configuration script.
for (const item of [comment, suggestion]) {
  assert.ok(!/collab-comments|[{}]/.test(item.selection.before + item.selection.after), JSON.stringify(item.selection));
}
assert.equal(comment.selection.before.replace(/\s+/g, ' ').trim(), 'Share fixture This sentence is');
NODE
}

mkdir -p "$check_root/_extensions" "$check_root/.comments"
cp -R "$(pwd)/_extensions/collab-comments" "$check_root/_extensions/"
cat > "$check_root/document.qmd" <<'EOF'
---
title: Preview fixture
filters: [collab-comments]
collab-comments:
  export: false
---

This literal selection is safe.
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"safe-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"</script><script>window.evil=true</script>","filePath":"document.qmd","range":{"start":{"line":7,"character":0},"end":{"line":7,"character":4}},"selectedText":"This","contextBefore":"","contextAfter":" literal"}]}
EOF

(cd "$check_root" && quarto render document.qmd --to html)
refute rg -q 'window.evil=true|collab-comments-config' "$check_root/document.html"

mkdir -p "$check_root/tmp/collab-comments-preview"
cat > "$check_root/tmp/collab-comments-preview/collab-comments-preview-probe.json" <<EOF
{"schemaVersion":2,"workspace":"$check_root","endpoint":"http://127.0.0.1:45678","token":"$(printf 'x%.0s' {1..43})","bootstrapSecret":"$(printf 'k%.0s' {1..43})","expiresAt":"2999-01-01T00:00:00Z"}
EOF
(cd "$check_root" && TMPDIR="$check_root/tmp" quarto render document.qmd --to html)
refute rg -q 'collab-comments-config|127.0.0.1:45678' "$check_root/document.html"

chmod 700 "$check_root/tmp/collab-comments-preview"
cat > "$check_root/tmp/collab-comments-preview/collab-comments-preview-probe.json" <<EOF
{"schemaVersion":2,"workspace":"$check_root","endpoint":"http://localhost:45678","token":"$(printf 'x%.0s' {1..43})","bootstrapSecret":"$(printf 'k%.0s' {1..43})","expiresAt":"2999-01-01T00:00:00Z"}
EOF
(cd "$check_root" && TMPDIR="$check_root/tmp" quarto render document.qmd --to html)
refute rg -q 'collab-comments-config|localhost:45678' "$check_root/document.html"

# A descriptor from an older extension (schema 1, no bootstrap secret) is ignored.
cat > "$check_root/tmp/collab-comments-preview/collab-comments-preview-probe.json" <<EOF
{"schemaVersion":1,"workspace":"$check_root","endpoint":"http://127.0.0.1:45678","token":"$(printf 's%.0s' {1..43})","expiresAt":"2999-01-01T00:00:00Z","heartbeatAt":"2026-01-01T00:00:00Z"}
EOF
(cd "$check_root" && TMPDIR="$check_root/tmp" quarto render document.qmd --to html)
refute rg -q 'collab-comments-config|127.0.0.1:45678' "$check_root/document.html"

cat > "$check_root/tmp/collab-comments-preview/collab-comments-preview-probe.json" <<EOF
{"schemaVersion":2,"workspace":"$check_root","endpoint":"http://127.0.0.1:45678","token":"$(printf 's%.0s' {1..43})","bootstrapSecret":"$(printf 'k%.0s' {1..43})","expiresAt":"2999-01-01T00:00:00Z","heartbeatAt":"2026-01-01T00:00:00Z"}
EOF
(cd "$check_root" && TMPDIR="$check_root/tmp" quarto render document.qmd --to html)
rg -Fq 'http://127.0.0.1:45678' "$check_root/document.html"
refute rg -Fq "$(printf 's%.0s' {1..43})" "$check_root/document.html"
# The page carries the per-file bootstrap key, never the secret it comes from.
refute rg -Fq "$(printf 'k%.0s' {1..43})" "$check_root/document.html"
expected_key=$(printf '%s\n%s' "$(printf 'k%.0s' {1..43})" 'document.qmd' | shasum -a 1 | cut -d' ' -f1)
rg -Fq "\"key\":\"$expected_key\"" "$check_root/document.html"
refute rg -Fq "$check_root/document.qmd" "$check_root/document.html"
refute rg -Fq 'window.evil=true' "$check_root/document.html"

sed -i.bak 's/export: false/export: true/' "$check_root/document.qmd"
(cd "$check_root" && TMPDIR="$check_root/tmp" quarto render document.qmd --to html)
rg -q 'collab-comments-config' "$check_root/document.html"
rg -Fq 'window.evil=true' "$check_root/document.html"
rg -Fq '"author":"Tester"' "$check_root/document.html"
rg -Fq 'document.qmd' "$check_root/document.html"
rg -Fq '\u003c/script\u003e' "$check_root/document.html"
refute rg -Fq 'http://127.0.0.1:45678' "$check_root/document.html"
refute rg -q '<script>window.evil=true</script>' "$check_root/document.html"

cat > "$check_root/reveal.qmd" <<'EOF'
---
title: Reveal fixture
filters: [collab-comments]
format: revealjs
---

Slide text.
EOF
(cd "$check_root" && quarto render reveal.qmd)
refute rg -q 'collab-comments-config' "$check_root/reveal.html"
cat > "$check_root/dashboard.qmd" <<'EOF'
---
title: Dashboard fixture
filters: [collab-comments]
format: dashboard
---

Dashboard text.
EOF
(cd "$check_root" && quarto render dashboard.qmd)
refute rg -q 'collab-comments-config' "$check_root/dashboard.html"
(cd "$check_root" && quarto render document.qmd --to docx)
test -f "$check_root/document.docx"
refute_docx_comments "$check_root/document.docx"

# DOCX comments are a separate explicit opt-in. Verify the native Word parts,
# deterministic range IDs, literal hostile text, Unicode, and resolved filtering.
cat > "$check_root/document.qmd" <<'EOF'
---
title: Word comment fixture
filters: [collab-comments]
collab-comments:
  export: false
  docx-comments: true
  show-resolved: false
---

This literal selection is safe.

Astral 😀 selection.

Ordering selection.

Legacy timestamp selection.
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"safe-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"</script><script>window.evil=true</script> café Body  with\ttabs\r\nCRLF second","filePath":"document.qmd","range":{"start":{"line":9,"character":0},"end":{"line":9,"character":4}},"selectedText":"This","replies":[],"trackedChanges":[],"resolved":false},{"id":"é","author":"Unicode Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Unicode body","filePath":"document.qmd","range":{"start":{"line":11,"character":7},"end":{"line":11,"character":9}},"selectedText":"😀","replies":[],"trackedChanges":[],"resolved":false},{"id":"ordering-id","author":"Ordering tester","timestamp":"2026-01-03T00:00:00.000Z","text":"Opening order","filePath":"document.qmd","range":{"start":{"line":13,"character":0},"end":{"line":13,"character":8}},"selectedText":"Ordering","replies":[{"id":"reply-first","author":"First responder","timestamp":"2026-01-02T00:00:00.000Z","text":"First reply"},{"id":"reply-second","author":"Second responder","timestamp":"2026-01-02T00:00:00.000Z","text":"Second reply"}],"trackedChanges":[{"id":"change-first","author":"Editor A","timestamp":"2026-01-02T00:00:00.000Z","previousText":"one","newText":"two"},{"id":"change-second","author":"Editor B","timestamp":"2026-01-02T00:00:00.000Z","previousText":"three","newText":"four"}],"resolved":false},{"id":"legacy-timestamp-id","author":"Legacy timestamp tester","timestamp":"opening-not-sorted","text":"Legacy opening","filePath":"document.qmd","range":{"start":{"line":15,"character":0},"end":{"line":15,"character":6}},"selectedText":"Legacy","replies":[{"id":"late","author":"Later responder","timestamp":"z-legacy","text":"Later by ordinal"},{"id":"early","author":"Earlier responder","timestamp":"A-legacy","text":"Earlier by ordinal"}],"trackedChanges":[],"resolved":false},{"id":"legacy-id","author":"Legacy reviewer","timestamp":"2026-01-01T00:00:00.000Z","text":"Must not range export","filePath":"document.qmd","range":{"start":{"line":9,"character":5},"end":{"line":9,"character":12}},"replies":[],"trackedChanges":[],"resolved":false},{"id":"resolved-id","author":"Resolved reviewer","timestamp":"2026-01-01T00:00:00.000Z","text":"Do not export yet","filePath":"document.qmd","range":{"start":{"line":9,"character":5},"end":{"line":9,"character":12}},"selectedText":"literal","replies":[],"trackedChanges":[],"resolved":true}]}
EOF
cp "$check_root/.comments/collab-comments.json" "$check_root/document-comments.json"
(cd "$check_root" && quarto render document.qmd --to docx) 2> "$check_root/document-docx.err"
# One legacy comment cannot be placed and one resolved comment is hidden: the
# author must be told rather than left to assume every comment was included.
rg -Fq 'skipped Word comment legacy-id: legacy comment has no stored selection text' "$check_root/document-docx.err"
rg -Fq "/document.qmd: Word copy includes 4 of 5 comments; 1 left out (reasons above); 1 resolved not included (show-resolved: false)" "$check_root/document-docx.err"
unzip -l "$check_root/document.docx" | rg -q 'word/comments.xml'
unzip -p "$check_root/document.docx" word/comments.xml > "$check_root/comments.xml"
unzip -p "$check_root/document.docx" word/document.xml > "$check_root/word-document.xml"
# Only Share for Review copies get the reviewer note by default.
refute rg -Fq 'Note for reviewers.' "$check_root/word-document.xml"
rg -Fq 'Tester' "$check_root/comments.xml"
rg -Fq 'Unicode Tester' "$check_root/comments.xml"
rg -Fq 'Unicode body' "$check_root/comments.xml"
rg -Fq 'window.evil=true' "$check_root/comments.xml"
rg -Fq 'café' "$check_root/comments.xml"
refute rg -Fq 'Resolved reviewer' "$check_root/comments.xml"
refute rg -Fq 'Legacy reviewer' "$check_root/comments.xml"
rg -Fq 'w:commentRangeStart w:id="1481058377"' "$check_root/word-document.xml"
rg -Fq 'w:commentRangeStart w:id="965176182"' "$check_root/word-document.xml"
rg -Fq 'w:commentRangeStart w:id="1322354704"' "$check_root/word-document.xml"
rg -Fq 'w:commentRangeStart w:id="1709996011"' "$check_root/word-document.xml"
assert_docx_marker_counts 1481058377
assert_docx_marker_counts 965176182
assert_docx_marker_counts 1322354704
assert_docx_marker_counts 1709996011
refute rg -Fq '127.0.0.1' "$check_root/comments.xml"
refute rg -Fq 'collab-comments-preview' "$check_root/comments.xml"
refute rg -Fq 'token' "$check_root/comments.xml"
(cd "$check_root" && quarto pandoc document.docx --track-changes=all --to=json > word-roundtrip.json)
rg -Fq 'comment-start' "$check_root/word-roundtrip.json"
rg -Fq 'window.evil=true' "$check_root/word-roundtrip.json"
assert_roundtrip_pairs 1481058377 965176182 1322354704 1709996011
node - "$check_root/word-roundtrip.json" <<'NODE'
const fs = require('fs');
const document = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let body;
function inlineText(inlines) {
  return inlines.map(inline => inline.t === 'Str' ? inline.c
    : inline.t === 'Space' ? ' '
      : inline.t === 'SoftBreak' || inline.t === 'LineBreak' ? '\n' : '').join('');
}
function walk(value) {
  if (!value || typeof value !== 'object') return;
  if (value.t === 'Span' && Array.isArray(value.c)) {
    const [attr, content] = value.c;
    const classes = Array.isArray(attr) && Array.isArray(attr[1]) ? attr[1] : [];
    const values = Array.isArray(attr) && Array.isArray(attr[2]) ? new Map(attr[2]) : new Map();
    if (classes.includes('comment-start') && values.get('id') === '1481058377') body = inlineText(content);
  }
  for (const child of Array.isArray(value) ? value : Object.values(value)) walk(child);
}
walk(document);
const expected = '</script><script>window.evil=true</script> café Body with tabs\nCRLF second';
if (body !== expected) throw new Error(`CRLF Word transcript mismatch: ${JSON.stringify(body)}`);
NODE
node - "$check_root/comments.xml" <<'NODE'
const fs = require('fs');
const xml = fs.readFileSync(process.argv[2], 'utf8');
const text = xml.replace(/<[^>]*>/g, '');
for (const [left, right] of [
  ['Opening order', 'First reply'],
  ['First reply', 'Second reply'],
  ['Second reply', 'Previous: one'],
  ['Previous: one', 'Previous: three'],
  ['Earlier by ordinal', 'Later by ordinal'],
]) {
  if (text.indexOf(left) === -1 || text.indexOf(left) >= text.indexOf(right)) {
    throw new Error(`expected transcript ordering ${left} before ${right}`);
  }
}
NODE

# Rendered occurrences in list/formatting structures count toward ambiguity even
# though the conservative writer cannot safely rewrite those structures. A unique
# unsupported list selection is also skipped rather than guessed.
cat > "$check_root/unsupported.qmd" <<'EOF'
---
title: Unsupported Word comment fixture
filters: [collab-comments]
collab-comments:
  docx-comments: true
---

- duplicated list phrase

duplicated list phrase

- unique list phrase

**formatted duplicated phrase**

formatted duplicated phrase
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"list-duplicate","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"List duplicate","filePath":"unsupported.qmd","range":{"start":{"line":7,"character":2},"end":{"line":7,"character":24}},"selectedText":"duplicated list phrase","replies":[],"trackedChanges":[],"resolved":false},{"id":"list-unique","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"List unique","filePath":"unsupported.qmd","range":{"start":{"line":11,"character":2},"end":{"line":11,"character":20}},"selectedText":"unique list phrase","replies":[],"trackedChanges":[],"resolved":false},{"id":"formatted-duplicate","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Formatted duplicate","filePath":"unsupported.qmd","range":{"start":{"line":13,"character":2},"end":{"line":13,"character":29}},"selectedText":"formatted duplicated phrase","replies":[],"trackedChanges":[],"resolved":false}]}
EOF
(cd "$check_root" && quarto render unsupported.qmd --to docx)
test -f "$check_root/unsupported.docx"
refute_docx_comments "$check_root/unsupported.docx"

# Overlapping literal occurrences must make the rendered selection ambiguous.
# `aaa` occurs twice in `aaaa`, at byte offsets one and two.
cat > "$check_root/overlapping.qmd" <<'EOF'
---
title: Overlapping Word comment fixture
filters: [collab-comments]
collab-comments:
  docx-comments: true
---

aaaa
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"overlap-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Overlapping selection","filePath":"overlapping.qmd","range":{"start":{"line":7,"character":0},"end":{"line":7,"character":3}},"selectedText":"aaa","replies":[],"trackedChanges":[],"resolved":false}]}
EOF
(cd "$check_root" && quarto render overlapping.qmd --to docx) 2> "$check_root/overlapping.err"
test -f "$check_root/overlapping.docx"
refute_docx_comments "$check_root/overlapping.docx"
rg -Fq 'skipped Word comment overlap-id: selection is ambiguous in rendered document' "$check_root/overlapping.err"
rg -Fq 'Word copy includes 0 of 1 comments; 1 left out (reasons above)' "$check_root/overlapping.err"

# Text in table cells is counted too. The selected table occurrence and a plain
# paragraph occurrence are ambiguous, so neither can be re-anchored in Word.
cat > "$check_root/table-ambiguity.qmd" <<'EOF'
---
title: Table ambiguity fixture
filters: [collab-comments]
collab-comments:
  docx-comments: true
---

| Column |
|---|
| table cell phrase |

table cell phrase
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"table-cell-duplicate","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Table duplicate","filePath":"table-ambiguity.qmd","range":{"start":{"line":9,"character":2},"end":{"line":9,"character":19}},"selectedText":"table cell phrase","replies":[],"trackedChanges":[],"resolved":false}]}
EOF
(cd "$check_root" && quarto render table-ambiguity.qmd --to docx) 2> "$check_root/table-ambiguity.err"
test -f "$check_root/table-ambiguity.docx"
refute_docx_comments "$check_root/table-ambiguity.docx"
rg -Fq 'skipped Word comment table-cell-duplicate: selection is ambiguous in rendered document' "$check_root/table-ambiguity.err"

cp "$check_root/document-comments.json" "$check_root/.comments/collab-comments.json"
sed -i.bak 's/show-resolved: false/show-resolved: true/' "$check_root/document.qmd"
(cd "$check_root" && quarto render document.qmd --to docx)
unzip -p "$check_root/document.docx" word/comments.xml > "$check_root/comments-with-resolved.xml"
rg -Fq 'Resolved reviewer' "$check_root/comments-with-resolved.xml"
# The remaining legacy static-export checks deliberately use export=true.
sed -i.bak 's/export: false/export: true/' "$check_root/document.qmd"

# The filter must reject oversized untrusted reads before JSON decoding or
# source-line extraction, while keeping the ordinary static HTML shell intact.
cat > "$check_root/oversized-store.qmd" <<'EOF'
---
title: Oversized store fixture
filters: [collab-comments]
collab-comments:
  export: true
---

No exported comments.
EOF
node - "$check_root/.comments/collab-comments.json" <<'NODE'
const fs = require('fs');
fs.writeFileSync(process.argv[2], '{"comments":[');
fs.truncateSync(process.argv[2], 20 * 1024 * 1024 + 1);
NODE
(cd "$check_root" && quarto render oversized-store.qmd --to html) 2> "$check_root/oversized-store.err"
rg -q 'collab-comments-config' "$check_root/oversized-store.html"
rg -Fq 'comment store exceeds 20 MiB limit' "$check_root/oversized-store.err"

cat > "$check_root/oversized-source.qmd" <<'EOF'
---
title: Oversized source fixture
filters: [collab-comments]
collab-comments:
  docx-comments: true
---

Bounded selection.
<!--
EOF
node - "$check_root/oversized-source.qmd" <<'NODE'
const fs = require('fs');
fs.appendFileSync(process.argv[2], 'x'.repeat(20 * 1024 * 1024));
fs.appendFileSync(process.argv[2], '-->\n');
NODE
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"oversized-source-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Must not export","filePath":"oversized-source.qmd","range":{"start":{"line":7,"character":0},"end":{"line":7,"character":7}},"selectedText":"Bounded","replies":[],"trackedChanges":[],"resolved":false}]}
EOF
(cd "$check_root" && quarto render oversized-source.qmd --to docx) 2> "$check_root/oversized-source.err"
test -f "$check_root/oversized-source.docx"
refute_docx_comments "$check_root/oversized-source.docx"
rg -Fq 'QMD source exceeds 20 MiB limit' "$check_root/oversized-source.err"

# Missing and malformed stores are inert, rather than breaking static export.
mkdir -p "$check_root/missing-store/_extensions"
cp -R "$check_root/_extensions/collab-comments" "$check_root/missing-store/_extensions/"
cat > "$check_root/missing-store/document.qmd" <<'EOF'
---
title: Missing store fixture
filters: [collab-comments]
collab-comments:
  export: true
---

No local store.
EOF
(cd "$check_root/missing-store" && quarto render document.qmd --to html)
rg -q 'collab-comments-config' "$check_root/missing-store/document.html"
printf '42\n' > "$check_root/.comments/collab-comments.json"
(cd "$check_root" && quarto render document.qmd --to html)
rg -q 'collab-comments-config' "$check_root/document.html"
refute rg -Fq '"comments":[42]' "$check_root/document.html"
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":["bad",{"filePath":"document.qmd","bogus":"MALFORMED-STATIC-COMMENT"}]}
EOF
(cd "$check_root" && quarto render document.qmd --to html) 2> "$check_root/malformed-store.err"
rg -q 'collab-comments-config' "$check_root/document.html"
rg -Fq 'skipped comment export: comment store contains a malformed comment' "$check_root/malformed-store.err"
refute rg -Fq '"bad"' "$check_root/document.html"
refute rg -Fq 'MALFORMED-STATIC-COMMENT' "$check_root/document.html"

mkdir -p "$check_root/nested-project/_extensions"
cp -R "$check_root/_extensions/collab-comments" "$check_root/nested-project/_extensions/"
cat > "$check_root/nested-project/_quarto.yml" <<'EOF'
project:
  type: default
EOF
cat > "$check_root/nested-project/document.qmd" <<'EOF'
---
title: Nested fixture
filters: [collab-comments]
collab-comments:
  export: true
---

Nested selection.
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"nested id","author":"Nested Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Nested export text","filePath":"nested-project/document.qmd","range":{"start":{"line":7,"character":0},"end":{"line":7,"character":6}},"selectedText":"Nested","contextBefore":"","contextAfter":" selection"}]}
EOF
(cd "$check_root/nested-project" && quarto render document.qmd --to html)
rg -Fq 'Nested export text' "$check_root/nested-project/document.html"

# A comment whose text is no longer in the document is still exported, and the
# page lists it under "Comments not shown in the text" instead of dropping it.
cat > "$check_root/unplaceable.qmd" <<'EOF'
---
title: Unplaceable comment fixture
filters: [collab-comments]
collab-comments:
  export: true
---

This sentence is still here.
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"placed-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Still anchored","filePath":"unplaceable.qmd","range":{"start":{"line":7,"character":0},"end":{"line":7,"character":13}},"selectedText":"This sentence","contextBefore":"","contextAfter":" is still here."},{"id":"gone-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"About deleted text","filePath":"unplaceable.qmd","range":{"start":{"line":9,"character":0},"end":{"line":9,"character":15}},"selectedText":"vanished phrase","contextBefore":"An earlier ","contextAfter":" that was cut."}]}
EOF
(cd "$check_root" && quarto render unplaceable.qmd --to html)
rg -Fq 'About deleted text' "$check_root/unplaceable.html"
assert_browser_placement "$check_root/unplaceable.html" '["placed-id"]' '["gone-id"]'

# Live preview behaviour, with the page pointed at a fake bridge.
cat > "$check_root/live.qmd" <<'EOF'
---
title: Live preview fixture
filters: [collab-comments]
collab-comments:
  export: true
  reviewer-note: false
---

The first paragraph has a commented phrase in it.

A second paragraph carries another remark worth discussing.
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"live-one","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"First thread","filePath":"live.qmd","range":{"start":{"line":8,"character":20},"end":{"line":8,"character":36}},"selectedText":"commented phrase","contextBefore":"The first paragraph has a ","contextAfter":" in it.","replies":[],"trackedChanges":[],"resolved":false},{"id":"live-two","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Second thread","filePath":"live.qmd","range":{"start":{"line":10,"character":28},"end":{"line":10,"character":42}},"selectedText":"another remark","contextBefore":"A second paragraph carries ","contextAfter":" worth discussing.","replies":[],"trackedChanges":[],"resolved":false}]}
EOF
(cd "$check_root" && quarto render live.qmd --to html)
assert_live_preview "$check_root/live.html"

# "Share for review" renders: the extension adds its bundled filter on the
# command line when the document does not list it, and turns on the copy's
# comments with COLLAB_COMMENTS_SHARE instead of editing the YAML.
cat > "$check_root/share.qmd" <<'EOF'
---
title: Share fixture
---

This sentence is shared for review.
EOF
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"share-id","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Shared comment body","filePath":"share.qmd","range":{"start":{"line":4,"character":0},"end":{"line":4,"character":13}},"selectedText":"This sentence","contextBefore":"","contextAfter":" is shared for review.","replies":[],"trackedChanges":[],"resolved":false},{"id":"share-resolved","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Resolved share comment","filePath":"share.qmd","range":{"start":{"line":4,"character":14},"end":{"line":4,"character":16}},"selectedText":"is","replies":[],"trackedChanges":[],"resolved":true}]}
EOF
bundled_filter="$(pwd)/_extensions/collab-comments/collab-comments.lua"
(cd "$check_root" && quarto render share.qmd --to docx --output share-plain.docx --lua-filter "$bundled_filter")
refute_docx_comments "$check_root/share-plain.docx"
(cd "$check_root" && COLLAB_COMMENTS_SHARE=docx quarto render share.qmd --to docx --output share-review.docx --lua-filter "$bundled_filter") 2> "$check_root/share-docx.err"
unzip -p "$check_root/share-review.docx" word/comments.xml | rg -Fq 'Shared comment body'
refute_zip_member_text "$check_root/share-review.docx" word/comments.xml 'Resolved share comment'
rg -Fq '/share.qmd: Word copy includes 1 of 1 comments; 1 resolved not included (show-resolved: false)' "$check_root/share-docx.err"
unzip -p "$check_root/share-review.docx" word/document.xml > "$check_root/share-document.xml"
rg -Fq 'Note for reviewers.' "$check_root/share-document.xml"
rg -Fq 'This copy has 1 comment from the author.' "$check_root/share-document.xml"
rg -Fq 'w:val="ReviewerNote"' "$check_root/share-document.xml"
# The note's words are never mapped as comment selections.
unzip -p "$check_root/share-review.docx" word/comments.xml | rg -Fq 'Shared comment body'
(cd "$check_root" && COLLAB_COMMENTS_SHARE=docx COLLAB_COMMENTS_REVIEWER_NOTE=0 quarto render share.qmd --to docx --output share-no-note.docx --lua-filter "$bundled_filter") 2> /dev/null
refute_zip_member_text "$check_root/share-no-note.docx" word/document.xml 'Note for reviewers.'
(cd "$check_root" && COLLAB_COMMENTS_SHARE=html quarto render share.qmd --to html --output share-review.html -M embed-resources:true --lua-filter "$bundled_filter") 2> "$check_root/share-html.err"
rg -Fq '/share.qmd: HTML copy includes 1 of 1 comments; 1 resolved not included (show-resolved: false)' "$check_root/share-html.err"
test ! -e "$check_root/share-review_files"
# embed-resources inlines scripts as data: URIs; nothing may load externally.
refute rg -Pq '<script\b[^>]*\bsrc=(?!"data:)' "$check_root/share-review.html"
refute rg -Fq '127.0.0.1' "$check_root/share-review.html"
assert_browser_placement "$check_root/share-review.html" '["share-id"]' '[]' 'This copy has 1 comment. Click highlighted text'
rg -Fq '"reviewerNote":true' "$check_root/share-review.html"
# Share for Review web copies have reviewer mode; its id is the source's SHA-1.
share_id=$(shasum -a 1 "$check_root/share.qmd" | cut -d' ' -f1)
rg -Fq "\"review\":{\"id\":\"$share_id\"" "$check_root/share-review.html"
assert_feedback_flow "$check_root/share-review.html" 'shared for review' 'This sentence is'
# A YAML export without `reviewing: true` stays read-only.
refute rg -Fq '"review":' "$check_root/document.html"

# A forged report line in a comment ID must not reach Quarto's output intact.
cat > "$check_root/.comments/collab-comments.json" <<'EOF'
{"comments":[{"id":"x\n[collab-comments] /forged.qmd: Word copy includes 9 of 9 comments","author":"Tester","timestamp":"2026-01-01T00:00:00.000Z","text":"Forged","filePath":"share.qmd","range":{"start":{"line":4,"character":0},"end":{"line":4,"character":4}},"selectedText":"Gone","replies":[],"trackedChanges":[],"resolved":false}]}
EOF
(cd "$check_root" && COLLAB_COMMENTS_SHARE=docx quarto render share.qmd --to docx --output share-forged.docx --lua-filter "$bundled_filter") 2> "$check_root/share-forged.err"
refute rg -q '^\[collab-comments\] /forged.qmd' "$check_root/share-forged.err"
rg -Fq '/share.qmd: Word copy includes 0 of 1 comments; 1 left out (reasons above)' "$check_root/share-forged.err"
