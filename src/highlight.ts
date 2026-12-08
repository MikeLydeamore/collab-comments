export interface HighlightCandidate {
  id: string;
  startLine: number;
  endLine: number;
}

/**
 * Picks the comment whose range best matches a cursor line: containing
 * ranges win, otherwise the closest start line (earlier ranges win ties).
 */
export function nearestCommentAtLine<T extends HighlightCandidate>(
  comments: T[],
  line: number
): string | null {
  let best: T | undefined;
  let bestDistance = Number.MAX_SAFE_INTEGER;
  for (const comment of comments) {
    const distance = line < comment.startLine
      ? comment.startLine - line
      : line > comment.endLine
        ? line - comment.endLine
        : 0;
    if (distance < bestDistance
      || (distance === bestDistance && best && comment.startLine < best.startLine)) {
      best = comment;
      bestDistance = distance;
    }
  }
  return best?.id ?? null;
}

/**
 * Picks the topmost-nearest comment visible in a line span (with a small
 * margin), or null when nothing is near — the panel then shows no highlight.
 */
export function commentInViewport<T extends HighlightCandidate>(
  comments: T[],
  topLine: number,
  bottomLine: number,
  marginLines = 2
): string | null {
  const from = topLine - marginLines;
  const to = bottomLine + marginLines;
  let best: T | undefined;
  for (const comment of comments) {
    if (comment.endLine < from || comment.startLine > to) {
      continue;
    }
    if (!best || comment.startLine < best.startLine) {
      best = comment;
    }
  }
  return best?.id ?? null;
}
