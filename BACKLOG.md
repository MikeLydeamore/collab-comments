# Backlog

Planned work on Collab Comments, written so each item can be picked up on its own.
Items are grouped by theme and roughly ordered by priority within each group. When
an item is done, delete it (the commit history records what changed).

Most reviewers are expected to use Word, so the Word round trip is the main
sharing path; the HTML copy is secondary.

## Documentation

### Fix the stale Usage section in the README

**Problem.** The "Usage" section of `README.md` describes an older interface built
on VS Code's native comment threads: a `+` icon in the gutter, `Ctrl+Enter` to
post, and resolved threads renamed "RESOLVED - name". The extension no longer uses
native comment threads (there is no `createCommentController`); comments are added
from the editor context menu and discussed in the **Discussion** webview panel.
Anyone following the README gets lost at the first step.

**Approach.** Rewrite Usage (adding, replying, resolving, deleting, viewing) against
the current UI: the context-menu command, the Discussion panel in
`media/review.js`, and the Review Comments tree in `src/extension.ts`. Check that
the Features list and Commands table match `package.json` too (for example, "Review
Panel: Use VS Code's native Comments panel" is also out of date).

**Verify.** Follow the rewritten steps in the Extension Development Host.

## Sharing with Word reviewers

### Check whether reviewers' tracked changes break comment import

**Problem.** The Word import runs `quarto pandoc --track-changes=all`, which wraps
reviewers' insertions and deletions in their own markup (expected to be Pandoc
spans with `insertion`/`deletion` classes and author/date attributes; confirm
this). `src/wordComments.ts` does not recognise that markup, and it rejects comment
markers nested in containers it does not support. If a reviewer edits text that
carries a comment, that comment may currently be skipped on import. If confirmed,
this is a bug and should be fixed before the tracked-changes import below.

**Approach.** Build a real DOCX fixture: export a document with
`docx-comments: true`, open it in Word, turn on Track Changes, and edit text inside
and around commented passages. Run the import and check the result. If comments are
lost, teach the extractor to read through insertion/deletion spans (deciding which
text counts as the selection: the pre-edit text, which matches the QMD source,
is the likely answer).

**Verify.** Add the fixture's Pandoc JSON as a regression test in
`src/wordComments.test.ts`.

### Import Word tracked changes as suggestions

**Problem.** Non-expert reviewers change wording in Word with Track Changes rather
than writing comments. Those edits are currently ignored, so the author never sees
them.

**Approach.**
- Extract each insertion/deletion (author, date, old text, new text) from the
  Pandoc AST, next to the comment extraction in `src/wordComments.ts`.
- Map the old text to the QMD source with the same conservative matching used for
  comments; reject ambiguous or unmappable edits (generated output, citations,
  repeated text) rather than guessing.
- Create one thread per suggestion, e.g. "Suggested by Alex: 'old' → 'new'", and
  store the old and new text in structured form (a compatible, optional schema
  addition in `src/model.ts`) so the next item can apply it.
- Group adjacent insertion+deletion pairs into one replacement suggestion.
- Show suggestions in the existing import preview, and list skipped edits with a
  reason in the Word Import output channel.
- Keep the import additive and idempotent: importing the same DOCX twice must not
  duplicate suggestions (reuse the stable-ID approach used for comments).

**Depends on.** The tracked-changes check above.

**Verify.** Unit tests for extraction, mapping, grouping and deduplication; a
manual round trip with a real DOCX.

### Add an "Apply suggestion" action

**Problem.** Without it, the author has to retype every accepted suggestion by
hand.

**Approach.** Add an Apply button to suggestion threads in the Discussion panel
(new message type validated in `src/panelProtocol.ts`). Applying makes the change
through a `WorkspaceEdit` in the open editor, so it can be undone. Only apply when
the text at the anchor still exactly matches the suggestion's old text; otherwise
refuse with a clear message. After applying, resolve the thread. This keeps the rule
that importing never edits source files on its own: every change to the source is an
explicit action by the author.

**Depends on.** Importing tracked changes as suggestions.

**Verify.** Test the pure apply/refuse decision; try apply, refuse and undo in the
Extension Development Host.

### Surface Word replies that are not imported

**Problem.** Clicking **Reply** on a comment is the natural thing to do in Word, but
the README says Word-native replies are "flattened/ignored". Reviewers' replies may
silently disappear.

**Approach.** First test with a real DOCX what Pandoc exposes for a reply. At
minimum: count replies that cannot be imported and say so in the import summary.
Add a short note to the Word copy telling reviewers to add a new comment instead of
replying (see "Add a note for reviewers" below).

**Verify.** Manual round trip with a DOCX containing replies.

## Making shared copies trustworthy

### Report comments left out of a shared copy

**Problem.** When the DOCX copy is built, comments that cannot be matched to the
rendered text are skipped (`add_docx_comments` in
`_extensions/collab-comments/collab-comments.lua`). The only signal is a warning on
Quarto's stderr, so an author can send a document believing it contains every
comment. How the HTML export handles comments it cannot place has not been checked.

**Approach.** Report a visible summary such as "12 of 14 comments included", with
the reasons for each omission. For HTML, list comments that cannot be placed in a
"Comments not shown in the text" section instead of dropping them. Check
`collab-comments.js` for the current behaviour first.

**Verify.** Extend `tests/quarto/verify.sh` with a document containing an
unplaceable comment; run `npm run test:quarto`.

### Add a one-step "Share for review" command

**Problem.** Producing a review copy means editing YAML options (`export`,
`docx-comments`, `show-resolved`) and rendering by hand.

**Approach.** A VS Code command that renders the current QMD to DOCX (or HTML) with
comments enabled, without changing the source file (for example, by passing a
temporary metadata file to `quarto render`), into a clearly named output such as
`report-review-2026-12-08.docx`. It should show the omission summary from the item
above. For HTML, produce a single self-contained file (`embed-resources: true`) that
can be emailed; nothing currently tests that the comment scripts still work when
embedded, so add that check.

**Verify.** `npm run test:quarto` with an embedded-resources case; manual run of the
command.

### Add a note for reviewers inside the shared copy

**Problem.** Reviewers receive a document with no explanation of how to take part.

**Approach.** HTML: a short banner, e.g. "This copy has 8 comments. Click
highlighted text to read them." DOCX: a short first-page note explaining how to
comment, that Track Changes edits are welcome, and that they should add a new
comment rather than replying. Make it optional, on by default for review copies.

## HTML reviewing (later, optional)

### Let reviewers comment and suggest edits in the HTML copy

**Problem.** The HTML copy is read-only, so reviewers without Word cannot respond.

**Approach.** A reviewer mode for exported HTML: reviewers add comments, replies,
and "suggest a change" edits on a selected passage (free editing of the rendered
page cannot be mapped back to source reliably). Feedback is kept in the browser
and saved with a **Download my feedback** button. The author imports that file with
a command that works like the Word import: additive only, untrusted input
validated at the boundary, ambiguous selections rejected. Suggested edits reuse
the suggestion threads and Apply action from the Word work.

**Depends on.** The suggestion threads and Apply action above.

## Open bugs from the code review

### Preview bridge fails for workspaces opened through a symlink

`resolveFile` in `src/quartoBridge.ts` returns the real path, but `bridgeSource` in
`src/extension.ts` compares it with the workspace folder's path, which is not
resolved. If the workspace was opened through a symlink (an iCloud or Dropbox
alias, or `/tmp` on macOS), every bridge request would be rejected with "Only QMD
files in the current workspace…". Not yet confirmed in a running VS Code; confirm
first, then compare real paths on both sides.

### Any page served on localhost can obtain a bridge token

`bootstrap` in `src/quartoBridge.ts` checks only that the request's Origin is a
localhost address. Any page served on any localhost port can obtain a short-lived
token for a QMD file if it knows the file's absolute path and the bridge's port.
Expired tokens are also never removed from the `capabilities` map. Tightening this
is a design decision (for example, binding bootstrap to the Quarto preview's
port), so decide on the approach first.

### Minor

- `deleteComment` and `deleteAllComments` in `src/extension.ts` report "No
  tracked file is currently open" or "There are no comments to delete" when the
  real problem is that the comments store is dirty or invalid.
- Word import cancels with "store changed during review" if a commented file is
  edited while the import's selection list is open, because the edit updates
  stored ranges and fails the `JSON.stringify` comparison.
- `src/webviewSurface.ts` builds the webview's security nonce with `Math.random`;
  use `crypto.randomBytes`.
- Errors thrown while refreshing the bridge's connection file (the `setInterval` in
  `QuartoPreviewBridge.start`) are neither caught nor reported.
