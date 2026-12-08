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




### Let reviewers edit their own feedback (*from the code*)

A reviewer's own comments, suggestions and replies can only be deleted. Add an
Edit action that reopens the same dialog filled in, and keeps the item's id and
selection.
