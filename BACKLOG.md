# Backlog

Planned work on Collab Comments, written so each item can be picked up on its own.
Items are grouped by theme and roughly ordered by priority within each group. When
an item is done, delete it (the commit history records what changed).

Most reviewers are expected to use Word, so the Word round trip is the main
sharing path; the HTML copy is secondary.

## Sharing with Word reviewers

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

**Verify.** Test the pure apply/refuse decision; try apply, refuse and undo in the
Extension Development Host.

## Making shared copies trustworthy

### Add a note for reviewers inside the shared copy

**Problem.** Reviewers receive a document with no explanation of how to take part.

**Approach.** HTML: a short banner, e.g. "This copy has 8 comments. Click
highlighted text to read them." DOCX: a short first-page note explaining how to
comment and reply, and that Track Changes edits are welcome. Make it optional, on by default for review copies.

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

### Any page served on localhost can obtain a bridge token

`bootstrap` in `src/quartoBridge.ts` checks only that the request's Origin is a
localhost address. Any page served on any localhost port can obtain a short-lived
token for a QMD file if it knows the file's absolute path and the bridge's port.
Tightening this
is a design decision, so decide on the approach first. Options considered:

- **Render-time secret.** The descriptor carries a separate bootstrap secret; when
  rendering a preview (never an export), the Lua filter embeds a per-file key
  derived from it (for example `pandoc.utils.sha1(secret .. path)`), and bootstrap
  requires it. The browser's same-origin policy stops other localhost pages from
  reading the preview HTML. Cost: the key is written into rendered preview HTML on
  disk and stays valid until VS Code restarts.
- **Ask in VS Code.** The first bootstrap from each origin and file shows a prompt,
  remembered for the session. No render changes, but the user must click again
  whenever the preview restarts on a new port.

