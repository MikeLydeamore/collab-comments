import { createHash } from 'crypto';
import { offsetToPosition } from './anchors';
import { StoredRange } from './model';

export interface RenderedSelection {
  text: string;
  before: string;
  after: string;
}

export interface MappedSelection {
  range: StoredRange;
  selectedText: string;
  contextBefore: string;
  contextAfter: string;
}

const CONTEXT = 120;
const MIN_CONTEXT = 20;
const MAX_CONTEXT_GAP = 10_000;

interface ProjectedText {
  text: string;
  starts: number[];
  ends: number[];
  rawLength: number;
}

type ProjectionKind = 'plain' | 'qmd' | 'rendered';

export function sourceHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function occurrences(text: string, needle: string): number[] {
  const result: number[] = [];
  for (let from = 0; from <= text.length - needle.length;) {
    const index = text.indexOf(needle, from);
    if (index < 0) {
      break;
    }
    result.push(index);
    // Advance by one UTF-16 code unit so overlapping literal occurrences are
    // scored too. Selection offsets also use UTF-16 code units, and `needle` is
    // known non-empty by the caller, so this always makes progress.
    from = index + 1;
  }
  return result;
}

function suffixScore(source: string, context: string): number {
  const limit = Math.min(source.length, context.length, CONTEXT);
  let score = 0;
  while (score < limit && source[source.length - score - 1] === context[context.length - score - 1]) {
    score++;
  }
  return score;
}

function prefixScore(source: string, context: string): number {
  const limit = Math.min(source.length, context.length, CONTEXT);
  let score = 0;
  while (score < limit && source[score] === context[score]) {
    score++;
  }
  return score;
}

function inlineCodeDelimiters(source: string): Set<number> {
  const ignored = new Set<number>();
  for (const match of source.matchAll(/(`+)([^`\n]+)\1/g)) {
    const start = match.index;
    const delimiterLength = match[1].length;
    const end = start + match[0].length - delimiterLength;
    for (let offset = 0; offset < delimiterLength; offset++) {
      ignored.add(start + offset);
      ignored.add(end + offset);
    }
  }
  return ignored;
}

function citationReplacements(value: string, kind: ProjectionKind): Map<number, number> {
  const replacements = new Map<number, number>();
  const pattern = kind === 'qmd'
    ? /\\?\s*\[@[^\]\n]+\]/g
    : kind === 'rendered'
      ? /[\s\u00a0]*\([^()\n]*(?:19|20)\d{2}[a-z]?[^()\n]*\)/g
      : undefined;
  if (!pattern) {
    return replacements;
  }
  for (const match of value.matchAll(pattern)) {
    replacements.set(match.index, match.index + match[0].length);
  }
  return replacements;
}

function projectText(value: string, kind: ProjectionKind = 'plain'): ProjectedText {
  const ignored = kind === 'qmd' ? inlineCodeDelimiters(value) : new Set<number>();
  const replacements = citationReplacements(value, kind);
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let index = 0; index < value.length;) {
    const replacementEnd = replacements.get(index);
    if (replacementEnd !== undefined) {
      text += '\ufff0';
      starts.push(index);
      ends.push(replacementEnd);
      index = replacementEnd;
      continue;
    }
    if (ignored.has(index)) {
      index++;
      continue;
    }
    if (/\s/.test(value[index])) {
      const start = index;
      while (index < value.length && /\s/.test(value[index])) {
        index++;
      }
      text += ' ';
      starts.push(start);
      ends.push(index);
      continue;
    }
    text += value[index];
    starts.push(index);
    ends.push(index + 1);
    index++;
  }
  return { text, starts, ends, rawLength: value.length };
}

function longestContext(content: string, context: string, suffix: boolean): {
  needle: string;
  matches: number[];
} | undefined {
  const limit = Math.min(CONTEXT, context.length);
  for (let length = limit; length >= MIN_CONTEXT; length--) {
    const needle = suffix ? context.slice(-length) : context.slice(0, length);
    const matches = occurrences(content, needle);
    if (matches.length > 0) {
      return { needle, matches };
    }
  }
  return undefined;
}

function rawStart(projected: ProjectedText, offset: number): number {
  return offset < projected.starts.length ? projected.starts[offset] : projected.rawLength;
}

function normalizedOffsets(
  source: string,
  selection: RenderedSelection
): { start: number; end: number } | undefined {
  const projected = projectText(source, 'qmd');
  const selected = projectText(selection.text, 'rendered').text;
  const beforeText = projectText(selection.before, 'rendered').text;
  const afterText = projectText(selection.after, 'rendered').text;
  if (!selected.trim()) {
    return undefined;
  }

  const scored = occurrences(projected.text, selected).map(start => ({
    start,
    score: suffixScore(projected.text.slice(0, start), beforeText) * 4
      + prefixScore(projected.text.slice(start + selected.length), afterText) * 4
  })).sort((left, right) => right.score - left.score);
  if (scored.length > 0
    && (scored.length === 1 || scored[0].score !== scored[1].score)) {
    const start = scored[0].start;
    return {
      start: rawStart(projected, start),
      end: projected.ends[start + selected.length - 1]
    };
  }

  const before = longestContext(projected.text, beforeText, true);
  const after = longestContext(projected.text, afterText, false);
  if (!before || !after) {
    return undefined;
  }
  const contextual: Array<{ start: number; end: number; score: number }> = [];
  for (const beforeStart of before.matches) {
    const start = beforeStart + before.needle.length;
    for (const end of after.matches) {
      if (end >= start && end - start <= MAX_CONTEXT_GAP) {
        contextual.push({ start, end, score: Math.abs(end - start - selected.length) });
      }
    }
  }
  contextual.sort((left, right) => left.score - right.score);
  if (contextual.length === 0
    || (contextual.length > 1 && contextual[0].score === contextual[1].score)) {
    return undefined;
  }
  return {
    start: rawStart(projected, contextual[0].start),
    end: rawStart(projected, contextual[0].end)
  };
}

/**
 * Maps a browser selection back to literal QMD text. A score tie is deliberately
 * rejected: rendered HTML can contain generated/repeated text and guessing would
 * attach a discussion to the wrong source passage.
 */
export function mapRenderedSelection(source: string, selection: RenderedSelection): MappedSelection | undefined {
  const selectedText = selection.text;
  if (!selectedText || selectedText.length > 32_000 || /\0/.test(selectedText)) {
    return undefined;
  }
  const candidates = occurrences(source, selectedText);
  const scored = candidates.map(start => {
    const before = source.slice(Math.max(0, start - CONTEXT), start);
    const after = source.slice(start + selectedText.length, start + selectedText.length + CONTEXT);
    return { start, score: suffixScore(before, selection.before) * 4 + prefixScore(after, selection.after) * 4 };
  }).sort((left, right) => right.score - left.score);
  const literal = scored.length > 0
    && (scored.length === 1 || scored[0].score !== scored[1].score)
    ? { start: scored[0].start, end: scored[0].start + selectedText.length }
    : undefined;
  const offsets = literal ?? normalizedOffsets(source, selection);
  if (!offsets) {
    return undefined;
  }
  const { start, end } = offsets;
  return {
    range: { start: offsetToPosition(source, start), end: offsetToPosition(source, end) },
    selectedText: source.slice(start, end),
    contextBefore: source.slice(Math.max(0, start - CONTEXT), start),
    contextAfter: source.slice(end, end + CONTEXT)
  };
}
