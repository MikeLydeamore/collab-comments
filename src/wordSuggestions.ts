import { createHash, randomUUID } from 'crypto';
import { CommentData, CommentStore } from './model';
import { mapRenderedSelection } from './quartoMapping';
import {
  collectBlockInlines,
  containsTrackedChange,
  flattenTrackedInlines,
  inlineToText,
  isCommentMarkerSpan,
  isRecord,
  MAX_WORD_SELECTION_LENGTH,
  normaliseAuthor,
  TrackedInline,
  WORD_CONTEXT_LENGTH,
  wordTimestamp
} from './wordComments';

export const MAX_WORD_SUGGESTIONS = 500;

/**
 * A reviewer's tracked edit, widened to whole words: Pandoc moves whitespace at
 * the edges of a revision outside it, so the untracked word on each side is
 * included and whitespace runs are collapsed. Both texts therefore start and
 * end with the same words, e.g. "a big dog" → "a small dog".
 */
export interface WordSuggestion {
  authors: string[];
  timestamp: string;
  timestampReliable: boolean;
  previousText: string;
  newText: string;
  contextBefore: string;
  contextAfter: string;
}

export interface WordSuggestionExtraction {
  suggestions: WordSuggestion[];
  skipped: Array<{ reason: string; text?: string }>;
}

export type SuggestionCandidate =
  | { kind: 'new'; suggestion: WordSuggestion; comment: CommentData }
  | { kind: 'unchanged'; suggestion: WordSuggestion; existingId: string }
  | { kind: 'skipped'; suggestion?: WordSuggestion; reason: string; text?: string };

/** Collapses whitespace runs (including line breaks) to single spaces. */
export function canonicalSuggestionText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

interface Piece {
  pre: string;
  post: string;
  kind: 'tracked' | 'space' | 'word' | 'marker';
  change?: TrackedInline['change'];
  unreadable?: boolean;
}

function pieceFor(item: TrackedInline): Piece {
  if (isCommentMarkerSpan(item.inline)) {
    return { pre: '', post: '', kind: 'marker' };
  }
  const text = inlineToText(item.inline);
  if (item.change) {
    const value = text ?? '';
    return item.change.kind === 'deletion'
      ? { pre: value, post: '', kind: 'tracked', change: item.change, unreadable: text === undefined }
      : { pre: '', post: value, kind: 'tracked', change: item.change, unreadable: text === undefined };
  }
  const value = text ?? '';
  return { pre: value, post: value, kind: value !== '' && value.trim() === '' ? 'space' : 'word', unreadable: text === undefined };
}

function blockSuggestions(
  inlines: unknown[],
  fallback: string,
  result: WordSuggestionExtraction
): void {
  const flattened = flattenTrackedInlines(inlines);
  if (!flattened) {
    result.skipped.push({ reason: 'tracked changes are nested too deeply' });
    return;
  }
  const pieces = flattened.map(pieceFor);
  for (const item of flattened) {
    if (!item.change && !isCommentMarkerSpan(item.inline) && containsTrackedChange(item.inline) === 'found') {
      result.skipped.push({ reason: 'edit is inside formatted text or another inline element',
        text: inlineToText(item.inline)?.slice(0, 120) });
    }
  }
  const preOffsets: number[] = [];
  let blockText = '';
  for (const piece of pieces) {
    preOffsets.push(blockText.length);
    blockText += piece.pre;
  }
  preOffsets.push(blockText.length);

  for (let index = 0; index < pieces.length;) {
    if (pieces[index].kind !== 'tracked') {
      index++;
      continue;
    }
    // Extend over further revisions separated only by whitespace or markers.
    let last = index;
    for (let next = index + 1; next < pieces.length; next++) {
      const kind = pieces[next].kind;
      if (kind === 'tracked') {
        last = next;
      } else if (kind === 'word') {
        break;
      }
    }
    // Widen to the untracked word on each side.
    let first = index;
    for (let previous = index - 1; previous >= 0; previous--) {
      if (pieces[previous].kind === 'word') {
        first = previous;
        break;
      }
    }
    let end = last;
    for (let next = last + 1; next < pieces.length; next++) {
      if (pieces[next].kind === 'word') {
        end = next;
        break;
      }
    }
    const region = pieces.slice(first, end + 1);
    const tracked = region.filter(piece => piece.kind === 'tracked');
    const previousText = canonicalSuggestionText(region.map(piece => piece.pre).join(''));
    const newText = canonicalSuggestionText(region.map(piece => piece.post).join(''));
    const preview = (newText || previousText).slice(0, 120);
    index = last + 1;
    if (region.some(piece => piece.unreadable)) {
      result.skipped.push({ reason: 'edit touches content that cannot be read as text', text: preview });
      continue;
    }
    if (pieces[first].kind !== 'word' && pieces[end].kind !== 'word') {
      // No unchanged word on either side: a whole paragraph was added or removed.
      result.skipped.push({ reason: 'edit adds or removes a whole paragraph', text: preview });
      continue;
    }
    if (previousText === newText) {
      result.skipped.push({ reason: 'edit changes only whitespace or formatting', text: preview });
      continue;
    }
    if (!previousText || previousText.length > MAX_WORD_SELECTION_LENGTH || newText.length > MAX_WORD_SELECTION_LENGTH) {
      result.skipped.push({ reason: 'edit is empty or too long', text: preview });
      continue;
    }
    const authors = [...new Set(tracked.map(piece => normaliseAuthor(piece.change?.attrs.get('author'))))];
    const dates = tracked
      .map(piece => wordTimestamp(piece.change?.attrs.get('date'), fallback))
      .filter(date => date.reliable)
      .map(date => date.timestamp)
      .sort();
    const start = preOffsets[first];
    const stop = preOffsets[end + 1];
    result.suggestions.push({
      authors,
      timestamp: dates[0] ?? fallback,
      timestampReliable: dates.length > 0,
      previousText,
      newText,
      contextBefore: blockText.slice(Math.max(0, start - WORD_CONTEXT_LENGTH), start),
      contextAfter: blockText.slice(stop, stop + WORD_CONTEXT_LENGTH)
    });
  }
}

/** Extracts reviewers' tracked insertions and deletions as replacement suggestions. */
export function extractWordSuggestions(document: unknown, importTime = new Date().toISOString()): WordSuggestionExtraction {
  if (!isRecord(document) || document['pandoc-api-version'] === undefined || !Array.isArray(document.blocks)) {
    return { suggestions: [], skipped: [{ reason: 'invalid Pandoc JSON document' }] };
  }
  const blocks = collectBlockInlines(document.blocks);
  if (!blocks) {
    return { suggestions: [], skipped: [{ reason: 'invalid Pandoc block structure' }] };
  }
  const result: WordSuggestionExtraction = {
    suggestions: [],
    skipped: blocks.trackedInUnsupported.map(type => ({ reason: `edit is inside an unsupported ${type} block` }))
  };
  for (const inlines of blocks.inlines) {
    blockSuggestions(inlines, importTime, result);
    if (result.suggestions.length > MAX_WORD_SUGGESTIONS) {
      return { suggestions: [], skipped: [{ reason: `more than ${MAX_WORD_SUGGESTIONS} Word tracked changes` }] };
    }
  }
  return result;
}

/** The thread text shown for a suggestion. */
export function suggestionSummary(previousText: string, newText: string): string {
  return `Suggested change: “${previousText}” → “${newText}”`;
}

export function prepareWordSuggestions(
  extracted: WordSuggestionExtraction,
  source: string,
  filePath: string,
  store: CommentStore
): SuggestionCandidate[] {
  const result: SuggestionCandidate[] = extracted.skipped.map(item => ({ kind: 'skipped', ...item }));
  const relevant = store.comments.filter(comment => comment.filePath === filePath && comment.suggestion);
  const documentHash = createHash('sha256').update(source).digest('hex');
  for (const suggestion of extracted.suggestions) {
    const text = suggestion.previousText.slice(0, 120);
    const mapped = mapRenderedSelection(source, {
      text: suggestion.previousText,
      before: suggestion.contextBefore,
      after: suggestion.contextAfter
    });
    if (!mapped) {
      result.push({ kind: 'skipped', suggestion, text,
        reason: 'the edited text cannot be matched uniquely to the saved QMD (repeated, formatted, generated, or already changed)' });
      continue;
    }
    // Applying replaces source text, so it must be the very text that was
    // edited, not Markdown that renders to it.
    if (canonicalSuggestionText(mapped.selectedText) !== suggestion.previousText) {
      result.push({ kind: 'skipped', suggestion, text,
        reason: 'the edited text has Markdown formatting, citations, or code in the QMD' });
      continue;
    }
    const author = suggestion.authors.join(', ');
    const existing = relevant.find(comment => comment.suggestion?.previousText === suggestion.previousText
      && comment.suggestion.newText === suggestion.newText
      && comment.author === author
      && comment.range.start.line === mapped.range.start.line
      && comment.range.start.character === mapped.range.start.character
      && comment.range.end.line === mapped.range.end.line
      && comment.range.end.character === mapped.range.end.character);
    if (existing) {
      result.push({ kind: 'unchanged', suggestion, existingId: existing.id });
      continue;
    }
    result.push({
      kind: 'new',
      suggestion,
      comment: {
        id: randomUUID(), author, timestamp: suggestion.timestamp,
        text: suggestionSummary(suggestion.previousText, suggestion.newText),
        filePath, range: mapped.range, selectedText: mapped.selectedText, contextBefore: mapped.contextBefore,
        contextAfter: mapped.contextAfter, documentHash, replies: [], trackedChanges: [], resolved: false,
        suggestion: { previousText: suggestion.previousText, newText: suggestion.newText }
      }
    });
  }
  return result;
}
