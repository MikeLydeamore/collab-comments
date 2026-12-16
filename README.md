# Collab Comments

Threaded review comments for VS Code, in the style of Overleaf or Word: select
text, comment on it, reply, resolve. Comments are kept out of your source files, in
a small JSON file you can commit alongside them, and they follow their text as the
file changes.

It works on any file type, and has extra support for [Quarto](https://quarto.org)
documents: comment straight from the HTML preview, send a Word or web copy out for
review, and bring the reviewers' comments and suggested edits back in.

## See it in action

**Comment, reply, track edits and resolve inside VS Code**

![Adding, replying to, editing and resolving comments in VS Code](docs/demo/01-vscode-comments.gif)

**Comment from a Quarto live preview, kept in sync with VS Code**

![Commenting on and suggesting an edit in a Quarto HTML preview while VS Code updates alongside](docs/demo/02-live-preview.gif)

**Bring reviewer comments and tracked changes back from Word**

![Importing comments and a suggested edit from a reviewed Word document](docs/demo/03-word-import.gif)

**Share a web copy for review, then import the feedback**

![Sharing a web review copy, a reviewer's feedback in the browser, and importing it into VS Code](docs/demo/04-share-for-review.gif)

Higher-quality MP4 versions are in [docs/demo](docs/demo).

## Features

- **Comments that stay put**: comments anchor to their text and its surroundings, so
  they survive edits, pulls and rebases
- **Threads with history**: replies, authors, timestamps, resolve/reopen, and a
  record of each edit made to the commented text
- **Discussion panel**: a Word-style margin beside the editor, each card level with
  its text and scrolling with the document
- **Git-friendly storage**: one JSON file, present only while comments exist
- **Quarto live preview**: add and answer comments, and suggest edits, in the
  rendered HTML preview
- **Share for review**: send a Word document or a self-contained web page, then
  import the comments, replies and suggested edits that come back

## Installation

Install **Collab Comments** from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=MichaelLydeamore.collab-comments):
search for it in the Extensions view, or run

```bash
code --install-extension MichaelLydeamore.collab-comments
```

It needs VS Code 1.85 or later.

The Quarto features also need [Quarto](https://quarto.org) 1.4 or later on your
`PATH`. To comment from a live preview, add the Quarto filter to your project:

```bash
quarto add MikeLydeamore/collab-comments
```

and enable it in the document or `_quarto.yml`:

```yaml
filters: [collab-comments]
```

After updating the VS Code extension, run `quarto add` again (or re-copy
`_extensions/collab-comments`) so the filter matches: older copies of the filter
cannot connect to the preview.

## Getting started

1. Set your name: open Settings, search for "Collab Comments" and fill in
   **Default Author** (otherwise you are asked the first time you comment)
2. Select some text, or place the cursor on a line to comment on the whole line
3. Right-click and choose **Collab Comments: Add Comment**, type your comment and
   press `Enter`

Comments live in the **Collab Comments** view in the activity bar. It has two parts:
the **Review Comments** list of every thread in the workspace, and the
**Discussion** panel with the threads of the file you are editing. Commented text is
highlighted in the editor.

## Working with comments

**Reply**: type in the **Reply…** box under a thread in the Discussion panel and
press `Enter`.

**Edits to commented text** are recorded in its thread as old → new changes. Quick
successive edits are combined into one; click **Merge changes** to collapse a run of
them.

**Resolve**: click **Resolve** on a thread, or right-click it in the Review Comments
list. Resolved threads are hidden until you tick **Show resolved** in the Discussion
panel (or click the eye button on the Review Comments list). **Reopen** brings a
thread back.

**Apply a suggested edit**: suggestions imported from a reviewer (see
[Getting feedback back](#getting-feedback-back)) appear as **Suggested edit**
threads. **Apply** makes the change in the editor and resolves the thread; **Undo**
reverses it. If the text has changed since the suggestion was made, Apply refuses
and says why.

**Delete**: use **Delete thread** or a reply's **Delete** in the Discussion panel, or
the **Delete Comment** / **Delete All Comments** commands. Every deletion asks first.

**Navigate**:

- Click a thread in either view to jump to its text in the editor
- Moving the cursor into commented text highlights its card in the Discussion panel
- The Discussion panel and the editor scroll together
- **View Comments in Current File** lists the file's threads in a quick pick
- **Export Comments to Markdown** opens every thread, with the text it refers to, as
  a Markdown document

If a comment's text can no longer be found reliably (say, a short phrase whose
sentence was rewritten), the comment stays where it was and shows a warning icon in
the Review Comments list. It is never moved to another copy of the same words.

## Commenting from a Quarto preview

With the filter enabled and VS Code open on the project, run `quarto preview` on a
QMD file. In the HTML preview, select text and click **Comment** in the small
toolbar that appears under it. The comment appears in VS Code straight away, and
threads added in VS Code appear in the preview. From the preview you can also reply,
resolve, delete, merge changes and jump to the source.

To propose new wording, select text and click **Suggest a change** instead, then
type the replacement (leave it empty to suggest deleting the text) and, if you
like, why. It becomes a **Suggested edit** thread, which you **Apply** in VS Code
as you would an imported one. A suggestion is refused if the selected text has
Markdown formatting, citations or code in the QMD, since Apply would replace text
you could not see; comment on it instead.

A few things to know:

- Only QMD files in the first workspace folder are supported
- Save the QMD first: selections in an unsaved or out-of-date document are refused
- If the selected words appear more than once in the document, or were generated
  (for example by code), the comment is refused rather than attached to a guess
- The preview never changes your QMD text

Comments get a column of their own on the right of the page; in a narrow window they
are listed under the document instead. Click highlighted text to see its comment, or
a comment to see its text. You can also Tab to a comment, press `Enter` to show its
text, and use the arrow keys to move between comments. Each comment's text is marked as if
with a highlighter pen and circled in a hand-drawn loop, with a line to its comment,
drawn more strongly while the comment is selected or under the mouse.

## Sharing a review copy

To send a QMD out for review, open it and run **Collab Comments: Share for
Review…** (also in the editor's right-click menu). Choose:

- **Word document (.docx)**: your comments become native Word comments. Reviewers
  comment, reply and edit with Track Changes as usual.
- **Web page (.html)**: a single self-contained file, suitable for email, with the
  comments beside the text. Reviewers without Word can comment, reply and suggest
  edits in their browser.

The copy is saved next to the QMD as `<name>-review-<date>.docx` (or `.html`), or in
the project's `output-dir`. Existing copies are never overwritten. The QMD and its
YAML are not changed, and the filter does not need to be enabled. Rendering runs
any code in the document, as `quarto render` does.

When it finishes, a notification says how many comments made it into the copy.
Comments that could not be placed (for example, because their text is repeated or
was removed) are left out; **Show Details** lists them with the reason.

Each copy starts with a short note telling reviewers how to comment. Turn it off
with the `commentTracker.shareReviewerNote` setting, or per document with
`reviewer-note: false`.

### What reviewers do in a web copy

A reviewer selects text and chooses **Comment** or **Suggest a change**, or clicks
**Reply** on one of your comments. They can edit or delete their own feedback until
they are done. Their feedback is kept in their browser (it survives closing the
page) and is never sent anywhere: they click **Download my feedback** and send you
the `.json` file.

## Getting feedback back

Imports only ever add: they never edit your QMD, delete or resolve your threads, or
overwrite anything. Importing the same file twice adds nothing new. Anything that
cannot be matched safely to the QMD is skipped, with the reason, in the command's
output channel.

**From a web copy**: open the QMD and run **Collab Comments: Import Feedback from
Web Copy…**, then pick the reviewer's `.json` file. You see what will be added before
anything is saved. Comments become threads by the reviewer, replies become
`Web review: <name>` replies, and suggested changes become suggested-edit threads you
can **Apply**.

**From Word**: save the QMD, make it the active editor, and run **Collab Comments:
Import Comments from Word…**, then pick the reviewed `.docx`. Choose which items to
bring in from the list. You get:

- new Word comments as new threads, attributed to the reviewer
- replies (Word's **Reply** button) as `Word import: <author>` replies
- changes to the copies of your own comments as a `Word import: <author>` reply
- edits made with Track Changes as suggested-edit threads, such as
  `Suggested change: "A big dog" → "A small dog"`

Word's resolved state is ignored. Edits are skipped when they touch Markdown
formatting, citations or code that Word does not show, add or remove whole
paragraphs, or sit inside tables. Word import is in beta.

## Quarto options

Set these under `collab-comments:` in a document's YAML or `_quarto.yml`:

```yaml
filters: [collab-comments]
collab-comments:
  show-resolved: false
```

| Option | Default | Effect |
|--------|---------|--------|
| `show-resolved` | `false` | Include resolved threads in the preview and in copies |
| `export` | `false` | Embed a read-only snapshot of the comments in rendered HTML |
| `docx-comments` | `false` | Write the comments as native Word comments in rendered DOCX |
| `reviewing` | on in Share for Review web copies | Let readers of an HTML copy leave feedback to download |
| `reviewer-note` | on in Share for Review copies | Start the copy with a note for reviewers |

Rendered output contains no comments unless you opt in with `export`,
`docx-comments` or Share for Review. An exported page is read-only: it never
connects to VS Code. Comments whose text cannot be found in the page are listed
under **Comments not shown in the text**. The filter does nothing for non-HTML
formats other than DOCX; revealjs and other non-standard HTML formats are not
supported.

## Settings

| Setting | Default | Effect |
|---------|---------|--------|
| `commentTracker.defaultAuthor` | empty | Your name on new comments; you are asked if it is empty |
| `commentTracker.scrollSyncPanel` | `true` | Scroll the Discussion panel and the editor together |
| `commentTracker.shareReviewerNote` | `true` | Add a note for reviewers to Share for Review copies |

The Discussion panel lines cards up with wrapped lines using your editor's font
and word-wrap settings. With proportional fonts or folded regions, cards can sit
slightly off.

## Commands

| Command | Description |
|---------|-------------|
| `Collab Comments: Add Comment` | Comment on the selection, or the current line (also in the editor context menu) |
| `Collab Comments: View Comments in Current File` | List the active file's comments and jump to one |
| `Collab Comments: Open Review Panel` | Show the Discussion panel |
| `Collab Comments: Share for Review…` | Render a Word or web copy of the QMD for reviewers |
| `Collab Comments: Import Comments from Word…` | Import reviewers' comments and suggested edits from a DOCX |
| `Collab Comments: Import Feedback from Web Copy…` | Import a reviewer's feedback file from a web copy |
| `Collab Comments: Export Comments to Markdown` | Open all comments as a Markdown document |
| `Collab Comments: Delete Comment` | Delete a comment thread from a list |
| `Delete Reply` | Delete an individual reply from a list |
| `Collab Comments: Delete All Comments` | Delete every comment in the workspace |
| `Show Resolved Comments` / `Hide Resolved Comments` | Include or hide resolved threads in the Review Comments view |
| `Resolve Comment` / `Unresolve Comment` | Resolve or reopen a thread from the Review Comments view |

## Where comments are stored

Comments are saved in `.comments/collab-comments.json` at the workspace root. The
file is created with the first comment and removed with the last. Commit it to share
comments with your collaborators.

You can edit the JSON by hand: save valid JSON and the extension reloads it. It
never overwrites changes made outside it; if the JSON is invalid it reports the
error and leaves the file alone.

## Security and privacy

- The live preview talks to VS Code over a local-only connection
  (`127.0.0.1`) that needs a short-lived key and accepts only QMD files inside your
  workspace. It refuses changes while the QMD or comment file has unsaved or
  conflicting edits.
- HTML you render with the filter while VS Code is running contains that key (but
  not your file paths). Don't publish those renders: render with VS Code closed,
  or publish a copy made with `export` or Share for Review, which never contain it.
- Imported Word documents and feedback files are treated as untrusted: they are
  validated, size-limited, and never change your QMD.

## Development

See [AGENTS.md](AGENTS.md) for the repository layout, build and test commands. In
short: `npm ci`, then press `F5` in VS Code to launch the extension.

## License

MIT
