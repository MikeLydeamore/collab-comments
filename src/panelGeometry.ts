/**
 * Pure helpers that estimate where each line and comment sits in the editor so
 * the Discussion panel can lay cards out beside their text like Word's comment
 * margin. The extension API reports visible lines but not pixel positions or
 * where wrapped lines break, so wrapping is simulated here.
 */

/**
 * rowOffsets[line] is the number of visual rows above that line (one extra
 * entry holds the document total); anchors maps a comment id to the visual row
 * its range starts on.
 */
export interface PanelGeometry {
  key: string;
  lineHeight: number;
  rowOffsets: number[];
  anchors: Record<string, number>;
}

/** A wrapped row start the editor reported as the top of its viewport. */
export interface WrapObservation {
  text: string;
  character: number;
}

export interface WrapLearning {
  observations: WrapObservation[];
  width: number | null;
}

/** Characters per row assumed for viewport-width wrapping until one is learned. */
export const ASSUMED_WRAP_WIDTH = 100;
export const MAX_WRAP_OBSERVATIONS = 8;
const MIN_WRAP_WIDTH = 20;
const MAX_WRAP_WIDTH = 400;

// The ASCII part of VS Code's default editor.wordWrapBreak{After,Before}Characters.
const BREAK_AFTER = new Set([...' \t})]?|/&.,;”']);
const BREAK_BEFORE = new Set([...'([{‘“+']);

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

/**
 * The wrap width in characters for an `editor.wordWrap` mode, or null when
 * lines never wrap. `learned` is the viewport width inferred from scrolling.
 */
export function resolveWrapWidth(
  wordWrap: string | undefined,
  wordWrapColumn: number | undefined,
  learned: number | null
): number | null {
  const column = wordWrapColumn !== undefined && wordWrapColumn > 0 ? wordWrapColumn : 80;
  const viewport = learned ?? ASSUMED_WRAP_WIDTH;
  switch (wordWrap) {
    case 'off':
      return null;
    case 'wordWrapColumn':
      return column;
    case 'bounded':
      return Math.min(column, viewport);
    default:
      return viewport;
  }
}

const isSpace = (char: string) => char === ' ' || char === '\t';

/**
 * The character offsets where each visual row of a line starts, following
 * VS Code's monospace wrapping: break after spaces and punctuation or before
 * opening brackets, let trailing spaces overhang, and indent continuation rows
 * like the line itself. Stops once a row starts past `stopAfter`.
 */
export function wrapRowStarts(
  text: string,
  width: number | null,
  tabSize: number,
  stopAfter = Number.POSITIVE_INFINITY
): number[] {
  const starts = [0];
  if (!width || width < 1) {
    return starts;
  }
  const tab = tabSize > 0 ? tabSize : 4;
  let indent = 0;
  for (const char of text) {
    if (!isSpace(char)) {
      break;
    }
    indent += char === '\t' ? tab - (indent % tab) : 1;
  }
  if (indent >= width / 2) {
    indent = 0;
  }

  let column = 0;
  let breakOffset = 0;
  let breakColumn = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const rowStart = starts[starts.length - 1];
    if (index > rowStart && !isSpace(char)
      && (BREAK_AFTER.has(text[index - 1]) || BREAK_BEFORE.has(char))) {
      breakOffset = index;
      breakColumn = column;
    }
    const advance = char === '\t' ? tab - (column % tab) : 1;
    column += advance;
    if (column <= width || isSpace(char)) {
      continue;
    }
    if (breakOffset > rowStart && indent + column - breakColumn <= width) {
      starts.push(breakOffset);
      column = indent + column - breakColumn;
    } else {
      starts.push(index);
      column = indent + advance;
    }
    breakOffset = starts[starts.length - 1];
    if (starts[starts.length - 1] > stopAfter) {
      break;
    }
  }
  return starts;
}

/** Which visual row of a line a character falls on. */
export function rowOfCharacter(text: string, character: number, width: number | null, tabSize: number): number {
  const starts = wrapRowStarts(text, width, tabSize, character);
  let row = 0;
  while (row + 1 < starts.length && starts[row + 1] <= character) {
    row++;
  }
  return row;
}

/** The first character of a visual row of a line, clamped to its last row. */
export function characterOfRow(text: string, row: number, width: number | null, tabSize: number): number {
  const starts = wrapRowStarts(text, width, tabSize);
  return starts[Math.min(Math.max(0, row), starts.length - 1)];
}

/** Cumulative visual rows per line. */
export function buildRowOffsets(lines: string[], width: number | null, tabSize: number): number[] {
  const offsets = [0];
  let total = 0;
  for (const text of lines) {
    total += wrapRowStarts(text, width, tabSize).length;
    offsets.push(total);
  }
  return offsets;
}

const isRowStart = (observation: WrapObservation, width: number, tabSize: number) =>
  wrapRowStarts(observation.text, width, tabSize, observation.character).includes(observation.character);

/**
 * Infers the wrap width that explains the most observed row starts, taking
 * the middle of the widest such run of widths; null when none fits.
 */
export function inferWrapWidth(observations: WrapObservation[], tabSize: number): number | null {
  let bestScore = 0;
  let bestStart = 0;
  let bestLength = 0;
  let runStart = 0;
  let runLength = 0;
  let previousScore = -1;
  for (let width = MIN_WRAP_WIDTH; width <= MAX_WRAP_WIDTH; width++) {
    const score = observations.filter(observation => isRowStart(observation, width, tabSize)).length;
    if (score === previousScore) {
      runLength++;
    } else {
      runStart = width;
      runLength = 1;
    }
    previousScore = score;
    // Narrow widths make nearly every word a row start and so explain
    // observations by chance: among equally good widths prefer the widest.
    if (score > 0 && score >= bestScore) {
      bestScore = score;
      bestStart = runStart;
      bestLength = runLength;
    }
  }
  return bestScore > 0 ? bestStart + Math.floor((bestLength - 1) / 2) : null;
}

/**
 * Records the editor's top row start (a non-zero character on a wrapped line)
 * and re-infers the viewport wrap width when the current one cannot explain it.
 */
export function observeWrap(
  learning: WrapLearning,
  observation: WrapObservation,
  tabSize: number
): WrapLearning {
  if (observation.character <= 0 || learning.observations.some(item =>
    item.character === observation.character && item.text === observation.text)) {
    return learning;
  }
  const observations = [...learning.observations, observation].slice(-MAX_WRAP_OBSERVATIONS);
  const width = learning.width !== null && isRowStart(observation, learning.width, tabSize)
    ? learning.width
    : inferWrapWidth(observations, tabSize) ?? learning.width;
  return { observations, width };
}
