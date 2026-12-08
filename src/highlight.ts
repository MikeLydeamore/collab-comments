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
 * Line geometry the Discussion panel uses to lay cards out beside their text
 * like Word's comment margin: rowOffsets[line] is the number of visual rows
 * above that line (one extra entry holds the document total).
 */
export interface PanelGeometry {
  key: string;
  lineHeight: number;
  rowOffsets: number[];
}

/**
 * Characters per visual row assumed when the editor wraps at the viewport
 * width, which the extension API does not expose.
 */
export const ASSUMED_WRAP_WIDTH = 100;

/** Mirrors how VS Code derives the editor line height in pixels. */
export function editorLineHeight(fontSize: number, lineHeight: number, isMac: boolean): number {
  const size = fontSize > 0 ? fontSize : (isMac ? 12 : 14);
  if (!(lineHeight > 0)) {
    return Math.round(size * (isMac ? 1.5 : 1.35));
  }
  if (lineHeight < 8) {
    return Math.round(size * lineHeight);
  }
  return Math.round(lineHeight);
}

/** The wrap width in characters for an `editor.wordWrap` mode, or null when lines never wrap. */
export function wrapWidth(wordWrap: string | undefined, wordWrapColumn: number | undefined): number | null {
  const column = wordWrapColumn !== undefined && wordWrapColumn > 0 ? wordWrapColumn : 80;
  switch (wordWrap) {
    case 'off':
      return null;
    case 'wordWrapColumn':
      return column;
    case 'bounded':
      return Math.min(column, ASSUMED_WRAP_WIDTH);
    default:
      return ASSUMED_WRAP_WIDTH;
  }
}

/** The display width of a line, with tabs expanded to the next tab stop. */
export function displayWidth(text: string, tabSize: number): number {
  const size = tabSize > 0 ? tabSize : 4;
  let width = 0;
  for (const char of text) {
    width = char === '\t' ? width + size - (width % size) : width + 1;
  }
  return width;
}

/** Cumulative visual rows per line, estimating how many rows each wrapped line takes. */
export function visualRowOffsets(lineWidths: number[], wrap: number | null): number[] {
  const offsets = [0];
  let total = 0;
  for (const width of lineWidths) {
    total += wrap ? Math.max(1, Math.ceil(width / wrap)) : 1;
    offsets.push(total);
  }
  return offsets;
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
