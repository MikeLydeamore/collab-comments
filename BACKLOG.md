# Backlog

Planned work on Collab Comments, written so each item can be picked up on its own.
Items are grouped by theme and roughly ordered by priority within each group. When
an item is done, delete it (the commit history records what changed).

Most reviewers are expected to use Word, so the Word round trip is the main
sharing path; the HTML copy is secondary.

## HTML comment UI

These come from a review of `_extensions/collab-comments/collab-comments.js` and
`collab-comments.css`. They were checked by rendering an exported review copy of
`demo-long.qmd` (with `toc: true`, `export: true`, `reviewing: true` and a few
comments) and using it in Chrome. Items marked *from the code* were not seen in
the browser: they need the live preview bridge, which wasn't running.

### Make `collab-comments.js` readable before changing it

Nearly all of the script sits on a few very long lines. `render()` alone is a
single line of about 3,000 characters. That makes every item below hard to
review. Split it into named functions, one statement per line, with no change in
behaviour. `npm run test:quarto` (including the Playwright checks in
`browser-check.js` and `feedback-check.js`) must pass unchanged. Do this as its
own commit, before any of the fixes below.

### The comment panel collapses Quarto's table of contents

With the filter on, a page with `toc: true` shows only a collapsed "Table of
contents" toggle above an empty column. Rendering the same page without the
filter shows the full table of contents. The tray is an `<aside>` added to
`<body>`, and Quarto likely treats it as margin content and hides the sidebar
table of contents to make room. Find out what triggers it (start with the element
type and where the tray is placed), then keep the table of contents visible.
Either move the comments out of its way or give the page a layout where both fit.

### Comment cards cover the text at mid-size widths

The tray is `position: absolute; right: 1rem; width: min(21rem, 30vw)`, placed
without regard to the text column. In a 1000px-wide window the cards cover the
last ~50px of every line beside them. Below 900px a media query moves the tray
under the document, so the problem is between about 900px and 1200px. Place the
tray from the text column's right edge, or reserve room for it. Check at 900,
1000, 1200 and 1440px.

### The feedback bar covers comment cards

In reviewer mode, the fixed "Your feedback … / Download my feedback" bar at the
bottom right sits on top of the cards in that corner, including a reviewer's own
newly added card and its Delete button. Move it out of the tray's column, or
leave space for it at the bottom of the tray.

### The new-comment dialog hides the text being commented on

The modal dialog darkens the page and doesn't repeat the selection, so a
reviewer writing a comment or suggestion can't see what they selected. Quote the
selected text (shortened if long) at the top of the dialog. A suggestion already
pre-fills the replacement box, so this matters most for comments and replies.

### Typed text is lost when the panel re-renders in live preview (*from the code*)

`render()` empties and rebuilds the whole tray. It runs on every window `resize`
and whenever the 2-second state poll returns a change. In live preview the reply
box is an `<input>` inside each card, so a half-typed reply disappears when
either happens. Keep in-progress input across renders: update cards in place, or
save and restore the input's value and focus. Also debounce the resize handler.
Reviewer mode is not affected because its dialogs live outside the tray.

### Add comments the same way in live preview and reviewer mode (*from the code*)

In live preview the only way to add a comment is to select text and right-click,
which replaces the browser's own menu with a one-item "Add comment" menu.
Reviewer mode shows a small toolbar under the selection instead, which is easier
to find. Use the selection toolbar in live preview too. While there, replace the
`window.alert` and `window.confirm` calls in live mode with in-page messages and
dialogs like the reviewer ones.

### Link comments and their text in both directions, including by keyboard (*from the code*)

Clicking highlighted text scrolls to and flashes its card, but clicking a card
does nothing to the text. Clicking a card should scroll its text into view and
briefly emphasise it. The highlights are CSS Custom Highlight ranges, not
elements, so keyboard users can't reach a comment from its text at all. Make
cards focusable, and give keyboard users some way to move between comments
(for example, next and previous buttons).

### Let reviewers edit their own feedback (*from the code*)

A reviewer's own comments, suggestions and replies can only be deleted. Add an
Edit action that reopens the same dialog filled in, and keeps the item's id and
selection.
