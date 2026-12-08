# Backlog

Planned work on Collab Comments, written so each item can be picked up on its own.
Items are grouped by theme and roughly ordered by priority within each group. When
an item is done, delete it (the commit history records what changed).

Most reviewers are expected to use Word, so the Word round trip is the main
sharing path; the HTML copy is secondary.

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
