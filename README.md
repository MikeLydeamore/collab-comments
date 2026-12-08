# Collab Comments

A VS Code extension for collaborative commenting with author tracking, timestamps, and threaded discussions - similar to Overleaf's commenting feature.

## See it in action

**Comment, reply, track edits and resolve inside VS Code**

![Adding, replying to, editing and resolving comments in VS Code](docs/demo/01-vscode-comments.gif)

**Comment from a Quarto live preview, kept in sync with VS Code**

![Commenting in a Quarto HTML preview while VS Code updates alongside](docs/demo/02-live-preview.gif)

**Bring reviewer comments back from Word**

![Importing comments from a reviewed Word document](docs/demo/03-word-import.gif)

Higher-quality MP4 versions are in [docs/demo](docs/demo). To re-record them, run
`docs/demo/record/record.sh`.

## Features

- **Resilient Inline Comments**: Comments use selected text and surrounding context to stay attached as files change
- **Author Tracking**: Every comment records who wrote it and when
- **Threaded Replies**: Reply to comments to create discussion threads
- **Tracked Selection Changes**: Replacing commented text adds an old/new diff to its discussion thread
- **Merge Change History**: Collapse each uninterrupted edit sequence without merging across replies
- **Resolve/Unresolve**: Mark comment threads as resolved when issues are addressed
- **Delete with Confirmation**: Delete entire threads or individual replies with safety confirmations
- **Git-friendly Storage**: Comments are saved in `.comments/collab-comments.json` only while comments exist
- **External Edit Support**: Valid changes made directly to the JSON file are reloaded instead of overwritten
- **Discussion Panel**: Read and reply to a file's threads in a Word-style margin beside the editor, each card level with its text and scrolling with the document
- **Word Round-trip (beta)**: Export comments to DOCX and import reviewers' Word comments back
- **Configurable Author**: Set your default name in settings to avoid repeated prompts
- **Any File Type**: Works on any file - not just QMD or Markdown
- **Quarto Live Preview**: Add and manage QMD comments from local HTML preview margins without editing source text

## Usage

Comments live in the **Collab Comments** view in the activity bar, which has two
parts: the **Review Comments** list of every thread in the workspace, and the
**Discussion** panel showing the threads of the file you are editing. Commented
text is highlighted in the editor (resolved threads in grey when shown).

### Adding a Comment

1. Select the text you want to comment on, or just place the cursor on a line to
   comment on the whole line
2. Right-click and choose **Collab Comments: Add Comment** (also in the Command
   Palette)
3. Type your comment and press `Enter`
4. Your name is added from the `commentTracker.defaultAuthor` setting; if it is
   empty you are asked for it

### Replying to Comments

In the **Discussion** panel, type in the **Reply…** box under a thread and press
`Enter` or click **Reply**. Edits to the commented text are recorded in the thread
as old/new changes; click **Merge changes** to collapse several in a row into one.

### Resolving Comments

Click **Resolve** on a thread in the Discussion panel, or right-click it in the
Review Comments list and choose **Resolve Comment**. Resolved threads are hidden
until you tick **Show resolved** in the Discussion panel or click the eye button in
the Review Comments title bar. Click **Reopen** (or **Unresolve Comment** in the
list) to open a thread again.

### Applying Suggested Edits

Edits imported from a reviewer's Word Track Changes (see
[Word review round-trip](#word-review-round-trip-beta)) appear in the Discussion
panel as **Suggested edit** threads showing the old and new text. Click **Apply** to
make the change in the editor and resolve the thread; it is an ordinary edit, so
**Undo** reverses it (reopen the thread if you want it back). Apply refuses, and
says why, if the text has changed since the suggestion was made. Line breaks and
repeated spaces are allowed to differ, since Word shows them as single spaces.

### Deleting Comments

- **A thread:** click **Delete thread** in the Discussion panel, or run
  **Collab Comments: Delete Comment** and pick it from the list
- **A reply:** click **Delete** under the reply in the Discussion panel, or run
  **Delete Reply** and pick it from the list
- **Everything:** run **Collab Comments: Delete All Comments**

Every deletion asks for confirmation first.

### Viewing and Navigating Comments

- Click a thread in the Discussion panel or the Review Comments list to jump to
  its text in the editor (**Go to source** does the same)
- Moving the cursor into commented text highlights its thread in the Discussion
  panel and lines its card up with the text, moving neighbouring cards aside
- The Discussion panel scrolls with the editor, and scrolling the panel scrolls
  the editor (turn this off with `commentTracker.scrollSyncPanel`)
- **Collab Comments: View Comments in Current File** lists the file's threads in a
  quick pick
- **Collab Comments: Export Comments to Markdown** opens every thread, with the
  text it refers to, as a Markdown document

## Configuration

Set your default author name to avoid being prompted every time:

1. Open Settings (`Ctrl+,`)
2. Search for "Collab Comments"
3. Set "Default Author" to your name

Or edit `settings.json`:
```json
{
  "commentTracker.defaultAuthor": "Your Name",
  "commentTracker.scrollSyncPanel": true,
  "commentTracker.shareReviewerNote": true
}
```

`commentTracker.scrollSyncPanel` (on by default) scrolls the Discussion panel and
the editor together. Cards are placed level with the wrapped row their comment
starts on, using the editor's font size, line height and word wrap settings. VS Code
does not tell extensions where it wraps lines, so with `editor.wordWrap` set to `on`
the panel simulates the wrapping and learns the editor's width as you scroll through
wrapped paragraphs; until then it assumes about 100 characters per row. Proportional
fonts and folded regions are not accounted for, so cards can sit slightly off in
those cases.

`commentTracker.shareReviewerNote` (on by default) adds a short note for reviewers
to copies made with **Share for Review** (see [Sharing a review copy](#sharing-a-review-copy)).

## Commands

| Command | Description |
|---------|-------------|
| `Collab Comments: Add Comment` | Comment on the selection, or the current line (also in the editor context menu) |
| `Collab Comments: View Comments in Current File` | List the active file's comments and jump to one |
| `Collab Comments: Delete Comment` | Delete a comment thread from a list |
| `Delete Reply` | Delete an individual reply from a list |
| `Collab Comments: Delete All Comments` | Delete every comment in the workspace |
| `Collab Comments: Open Review Panel` | Show the Discussion panel |
| `Collab Comments: Export Comments to Markdown` | Open all comments as a Markdown document |
| `Collab Comments: Import Comments from Word…` | Import reviewers' comments from a DOCX (see below) |
| `Collab Comments: Import Feedback from Web Copy…` | Import a reviewer's feedback file from a web review copy (see below) |
| `Show Resolved Comments` / `Hide Resolved Comments` | Include or hide resolved threads in the Review Comments view |
| `Resolve Comment` / `Unresolve Comment` | Resolve or reopen a thread from the Review Comments view |

## Storage

Comments are stored in `.comments/collab-comments.json` at the workspace root. The
file and its directory are not created until the first comment is added, and they
are removed when the last comment is deleted. The JSON file contains:
- Comment ID, text, author, and timestamp
- File path and line range information
- Threaded replies with their own authors and timestamps
- Resolved status

**Tip:** Commit this file to version control (Git) to share comments with your team!

You may also edit the JSON directly. Save valid JSON and the extension will reload
it. While that document has unsaved changes, comment commands will not write to it.
If the JSON is invalid, the extension reports the error and leaves the file intact.

## Requirements

- VS Code 1.85.0 or higher
- Quarto 1.4 or higher for the optional live-preview filter

## Quarto live-preview comments

Install the Quarto extension once per project (or from a checked-out repository):

```bash
quarto add MikeLydeamore/collab-comments
```

Then enable it in a QMD document or project:

```yaml
filters: [collab-comments]
collab-comments:
  export: false
  show-resolved: false
```

When this VS Code extension is running in the first workspace folder, an HTML
Quarto preview in that workspace discovers a short-lived, local-only bridge. Select
rendered text in the main document and click **Comment** in the small toolbar that
appears under it (the same toolbar reviewers use in a review copy). The
preview maps the literal selection back to the saved QMD snapshot; ambiguous,
generated, stale, or unsaved selections are rejected rather than guessed. Preview
cards support replies, resolve/unresolve, deletion confirmations, tracked-change
merging, and jumping to the source. The first release never edits QMD text.

The bridge listens only on a random `127.0.0.1` port, requires a per-session bearer
token, and writes a permission-restricted descriptor in the OS temp directory. It
accepts only `.qmd` paths under the current workspace and refuses updates while the
QMD or comment-store JSON is dirty or externally conflicted. Close VS Code to remove
the descriptor immediately; otherwise it expires quickly.

A preview page gets its short-lived, per-file access by presenting a key that the
filter writes into the rendered page: a hash of a secret from the descriptor and the
QMD's workspace-relative path. Other pages served on `localhost` cannot read the
preview page, so they cannot obtain access even if they know the file's path and the
bridge's port. The key stays valid until VS Code restarts, and it is written into
any HTML rendered (not exported) while VS Code is running, so don't publish such
renders; the page never contains the secret itself or the QMD's absolute path.
Exports never contain a key. After updating the extension, re-copy
`_extensions/collab-comments` into projects that have their own copy: older filter
copies do not write the key and will not connect.

Static HTML stays comment-free by default. To deliberately publish a snapshot
(including comment text), opt in. The snapshot never connects to VS Code; with
`reviewing: true` readers can also leave feedback to download (see
[Feedback from a web copy](#feedback-from-a-web-copy)):

```yaml
collab-comments:
  export: true
  show-resolved: false
```

Set `show-resolved: true` to include resolved threads in either exported output or
the local preview. Comments whose text can no longer be found in the page are not
dropped: they are listed under **Comments not shown in the text** after the others.
In the page, comments get a column of their own at the right, and the rest of the page
(including Quarto's table of contents) is laid out beside it; when the window is too
narrow for both, the comments are listed under the document instead. Clicking
highlighted text shows its comment, and clicking a comment shows (and emphasises) its
text. Comments can also be reached with Tab: on a focused comment, Enter shows its
text, and the Up and Down arrow keys (or the comment's own arrow buttons) move to the
previous and next comment. The filter is a no-op for non-HTML formats, revealjs, and other
non-standard outputs should not use this integration.

## Sharing a review copy

To send a document out for review, open the QMD and run **Collab Comments: Share
for Review…** (also in the editor context menu for QMD files). Choose:

- **Word document (.docx)**: comments become native Word comments; bring the
  reviewers' comments and replies back with the Word import below.
- **Web page (.html)**: a single self-contained file with the comments beside
  the text, suitable for email. Reviewers without Word can comment, reply and
  suggest edits in it and send you their feedback as a file (see
  [Feedback from a web copy](#feedback-from-a-web-copy)).

The copy is saved next to the QMD as `<name>-review-<date>.docx` (or `.html`);
an existing copy is never overwritten, a `-2`, `-3`, … suffix is added instead. In
a Quarto project with an `output-dir`, Quarto puts it there. The command renders with
comments turned on for that one render: it does not change the QMD or its YAML,
and it works whether or not the document lists `filters: [collab-comments]` (if it
does not, the extension supplies its own copy of the filter). Resolved comments
follow the document's `show-resolved` setting.

Each copy starts with a short note for reviewers. In a Word copy it is a
first-page paragraph (in a `Reviewer Note` style) saying how many comments the copy
has, how to add a comment and reply, and that edits made with Track Changes on come
back as suggestions; reviewers can delete it. In a web copy it is a dismissible
banner, e.g. "This copy has 8 comments. Click highlighted text to read its comment."
Turn the note off with the `commentTracker.shareReviewerNote` setting, or per
document with `reviewer-note: false` under `collab-comments:` in the YAML (which
also turns it on, with `true`, for copies rendered with `docx-comments` or
`export`).

### Feedback from a web copy

A web review copy has a reviewer mode. A reviewer selects text and chooses
**Comment** or **Suggest a change** (which asks for the replacement text), or clicks
**Reply** on one of your comments. They can edit or delete their own feedback until
they send it. Their feedback is shown beside the text, kept in
their browser (so it survives closing the page), and never sent anywhere: when they
are done they click **Download my feedback** and send you the `.json` file. The
copy changes nothing on their side or yours.

To bring it in, open the QMD and run **Collab Comments: Import Feedback from Web
Copy…**, then pick the file. Like the Word import it is additive and previews what it
will add: comments become new threads by the reviewer, replies become
`Web review: <name>` replies, and suggested edits become suggestion threads you can
**Apply**. The file is treated as untrusted: it is validated and size-limited (5 MiB,
1,000 items, 32,000 characters per text), and selections that are repeated,
generated, or no longer in the QMD are skipped with a reason in the **Collab
Comments: Web Feedback Import** output channel. Importing the same file twice adds
nothing. If the QMD changed since the copy was made, the import says so and matches
against the current text.

Reviewer mode is on for Share for Review web copies. Turn it off per document with
`reviewing: false` under `collab-comments:`, or on with `reviewing: true` for copies
rendered with `export: true`.

When rendering finishes, a notification says how many comments the copy includes,
for example "It includes 12 of 14 comments. 2 could not be placed in the text and
were left out." **Show Details** lists each comment left out, with its line and
reason, in the **Collab Comments: Share for Review** output channel. Rendering
needs Quarto on the `PATH`, and it runs any code in the document, as
`quarto render` does.

## Word review round-trip (beta)

Native Word comments are separately opt-in for DOCX output; enabling HTML `export`
does not enable them. With Quarto/Pandoc versions that support portable comment
spans (the automated fixtures use Quarto 1.10 / Pandoc 3.10), configure:

```yaml
filters: [collab-comments]
collab-comments:
  docx-comments: true
  show-resolved: false
```

The filter writes ordinary native Word comments for conservatively mapped literal,
single-block selections. It skips stale ranges, repeated rendered text, overlapping
comments, formatted/structural selections it cannot preserve safely, and comments
outside the rendered document. Word comment text is a literal, read-only flattened
transcript of the opening comment, replies, and tracked changes; it is never parsed
as Markdown or HTML. `show-resolved: true` includes resolved threads and marks their
transcript as resolved. Each skipped comment is reported on Quarto's output with
its reason, followed by a summary such as `Word copy includes 12 of 14 comments; 2
left out (reasons above)`: check it before sending the document. DOCX output never contains the local preview endpoint,
capability token, or bridge descriptor.

To bring a reviewed document back, save and activate the target QMD in the first
workspace folder, then run **Collab Comments: Import Comments from Word…** and pick
the DOCX (it may be outside the workspace). The command reads it with `quarto pandoc
--track-changes=all --to=json`, presents only safe new and changed candidates in a
multi-select review list, then confirms before saving once. It refuses dirty QMD or
comment-store state, ambiguous literal mappings, malformed comment markers,
identity conflicts, oversized files/output, and stale source/store state.
The current defensive limits are a 50 MiB DOCX, 20 MiB Pandoc JSON response, 500
comments, and 32,000 characters each for a comment body or selected text.
QMD import sources and Quarto comment stores are each limited to 20 MiB.

Imports are strictly additive: new Word comments create unresolved local threads;
an unchanged export is skipped; a changed known exported body becomes one labelled
`Word import: <author>` reply. Repeating the same reviewed document does not add that
reply again. Each exported Word ID binds the local thread to the exact transcript
snapshot, so an older untouched export remains recognisable while deleting newer
activity from a current export is treated as a Word edit. A changed-version reply is
timestamped as a new import event after existing thread activity; a new Word thread
retains its Word timestamp. Imports never edit QMD,
overwrite text, delete/resolve local threads,
or treat Word deletions as local deletions. Comments still import when reviewers
edited the commented text with Track Changes on: the selection is matched using the
text as it was before their edits, which is what the QMD still contains. Edits reviewers make with **Track Changes** on are offered as **suggested edits**.
Each becomes a thread such as `Suggested change: “A big dog” → “A small dog”`,
attributed to the reviewer, on the text it would replace. Because Pandoc moves the
spaces at the edges of an edit outside it, each suggestion is widened to the unchanged
word on each side, and adjacent insertions and deletions become one replacement.
Importing never edits the QMD; use **Apply** on the thread to make the change (see
[Applying Suggested Edits](#applying-suggested-edits)). An
edit is skipped, with its reason in the output channel, when its text is repeated or
cannot be found in the QMD, when the QMD text has Markdown formatting, citations or
code that Word does not show, when it adds or removes a whole paragraph, or when it is
inside a table or other unsupported block. Importing the same document again does not
duplicate suggestions.

Replies made with Word's **Reply** button are imported as `Word import: <author>`
replies on their comment's thread. Pandoc does not say which comment a reply
belongs to, so the import uses where Word puts replies: a later Word comment over
exactly the same text as an earlier one is treated as a reply to it. A reply whose
parent comment is skipped is skipped too and listed in the output channel. Word's
resolved state is ignored; direct OOXML parsing is intentionally not used. Detailed safe-skip diagnostics are available in the **Collab Comments:
Word Import** output channel.

## Installation

### From Source

1. Clone this repository
2. Run `npm install`
3. Run `npm run compile`
4. Press `F5` to open a new VS Code window with the extension loaded

## Use Cases

- **Collaborative Writing**: Add feedback on drafts without modifying the original text
- **Code Review**: Leave inline comments for discussion before making changes
- **Document Annotations**: Mark sections that need work or clarification
- **Teaching/Learning**: Instructors can comment on student code or documents
- **Personal Notes**: Track your own thoughts and TODOs within any file

## Tips

- Comments re-anchor using selected text and surrounding context after edits, pulls, and rebases
- If a comment's text can't be found reliably (for example, a short phrase whose sentence was rewritten), it stays at its last known position and shows a warning icon in the Review Comments view instead of moving to another copy of the same words
- Quarto previews map new selections and preserve anchors across source line wrapping, inline code, and rendered citations
- Rapid edits to commented text are combined into a single tracked-change entry
- Threads show a merge button only when an uninterrupted interval contains multiple tracked changes
- Use resolve to close discussions without deleting the history
- The JSON file can be committed to Git for team collaboration
- Set a default author name in settings to streamline your workflow

## Contributing

Contributions are welcome! Please feel free to submit issues or pull requests.

## License

MIT
