import { createHash, randomUUID } from 'crypto';
import { CommentData, CommentReplyData, CommentStore } from './model';
import { mapRenderedSelection } from './quartoMapping';
import { appendSafeThreadTimestamp } from './wordComments';
import { canonicalSuggestionText, suggestionSummary } from './wordSuggestions';

/**
 * Limits for a reviewer's feedback file. It comes from outside the workspace
 * (an email attachment, typically) and is untrusted.
 */
export const MAX_FEEDBACK_BYTES = 5 * 1024 * 1024;
export const MAX_FEEDBACK_ITEMS = 1000;
export const MAX_FEEDBACK_TEXT_LENGTH = 32_000;
const MAX_NAME_LENGTH = 256;
const MAX_CONTEXT_LENGTH = 1_000;

export interface FeedbackSelection {
  text: string;
  before: string;
  after: string;
}

export type FeedbackItem =
  | { type: 'comment'; selection: FeedbackSelection; text: string; timestamp: string }
  | { type: 'suggestion'; selection: FeedbackSelection; newText: string; text: string; timestamp: string }
  | { type: 'reply'; threadId: string; text: string; timestamp: string };

export interface FeedbackFile {
  reviewId: string;
  title: string;
  reviewer: string;
  items: FeedbackItem[];
}

export interface ParsedFeedback {
  file?: FeedbackFile;
  error?: string;
  /** Items that were left out, with the reason. */
  invalid: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown, maxLength: number): string | undefined {
  return typeof value === 'string' && value.length <= maxLength && !value.includes('\0')
    ? value.replace(/\r\n?/g, '\n')
    : undefined;
}

function timestamp(value: unknown, fallback: string): string {
  const source = cleanString(value, 128);
  const time = source ? Date.parse(source) : Number.NaN;
  return Number.isNaN(time) ? fallback : new Date(time).toISOString();
}

function selection(value: unknown): FeedbackSelection | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const text = cleanString(value.text, MAX_FEEDBACK_TEXT_LENGTH);
  const before = cleanString(value.before, MAX_CONTEXT_LENGTH);
  const after = cleanString(value.after, MAX_CONTEXT_LENGTH);
  return text?.trim() && before !== undefined && after !== undefined ? { text, before, after } : undefined;
}

function item(value: unknown, fallback: string): FeedbackItem | string {
  if (!isRecord(value)) {
    return 'item is not an object';
  }
  const text = cleanString(value.text, MAX_FEEDBACK_TEXT_LENGTH)?.trim();
  const when = timestamp(value.timestamp, fallback);
  if (value.type === 'comment') {
    const selected = selection(value.selection);
    if (!selected) {return 'comment has no valid selection';}
    if (!text) {return 'comment has no text';}
    return { type: 'comment', selection: selected, text, timestamp: when };
  }
  if (value.type === 'suggestion') {
    const selected = selection(value.selection);
    const newText = cleanString(value.newText, MAX_FEEDBACK_TEXT_LENGTH);
    if (!selected) {return 'suggested edit has no valid selection';}
    if (newText === undefined || text === undefined) {return 'suggested edit has no valid replacement text';}
    return { type: 'suggestion', selection: selected, newText: canonicalSuggestionText(newText), text, timestamp: when };
  }
  if (value.type === 'reply') {
    const threadId = cleanString(value.threadId, MAX_NAME_LENGTH);
    if (!threadId?.trim()) {return 'reply has no thread';}
    if (!text) {return 'reply has no text';}
    return { type: 'reply', threadId, text, timestamp: when };
  }
  return 'unknown feedback type';
}

/** Validates a feedback file downloaded from a review copy's reviewer mode. */
export function parseFeedbackFile(raw: string, importTime = new Date().toISOString()): ParsedFeedback {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { error: 'The file is not valid JSON.', invalid: [] };
  }
  if (!isRecord(value) || value.format !== 'collab-comments-feedback' || value.version !== 1
    || !isRecord(value.review) || !Array.isArray(value.items)) {
    return { error: 'The file is not a Collab Comments feedback file.', invalid: [] };
  }
  const reviewId = cleanString(value.review.id, 64);
  if (!reviewId || !/^[a-f0-9]{40}$/.test(reviewId)) {
    return { error: 'The feedback file has no valid review copy ID.', invalid: [] };
  }
  if (value.items.length > MAX_FEEDBACK_ITEMS) {
    return { error: `The feedback file has more than ${MAX_FEEDBACK_ITEMS} items.`, invalid: [] };
  }
  const reviewer = cleanString(value.reviewer, MAX_NAME_LENGTH)?.trim() || 'Web reviewer';
  const invalid: string[] = [];
  const items: FeedbackItem[] = [];
  value.items.forEach((entry, index) => {
    const parsed = item(entry, importTime);
    if (typeof parsed === 'string') {
      invalid.push(`item ${index + 1}: ${parsed}`);
    } else {
      items.push(parsed);
    }
  });
  return {
    file: { reviewId, title: cleanString(value.review.title, MAX_NAME_LENGTH) ?? '', reviewer, items },
    invalid
  };
}

/** The review copy ID the Lua filter writes: SHA-1 of the QMD source bytes. */
export function reviewCopyId(source: string): string {
  return createHash('sha1').update(source, 'utf8').digest('hex');
}

export type FeedbackCandidate =
  | { kind: 'new'; item: FeedbackItem; comment: CommentData }
  | { kind: 'reply'; item: FeedbackItem; existingId: string; reply: CommentReplyData }
  | { kind: 'unchanged'; item: FeedbackItem; existingId: string }
  | { kind: 'skipped'; item?: FeedbackItem; reason: string };

function sameRange(left: CommentData['range'], right: CommentData['range']): boolean {
  return left.start.line === right.start.line && left.start.character === right.start.character
    && left.end.line === right.end.line && left.end.character === right.end.character;
}

/**
 * Turns feedback into additive store changes, mapping selections to the saved
 * QMD as conservatively as the Word import: ambiguous or unmappable
 * selections are skipped, never guessed.
 */
export function prepareFeedbackImport(
  parsed: FeedbackFile,
  source: string,
  filePath: string,
  store: CommentStore,
  importTime = new Date().toISOString()
): FeedbackCandidate[] {
  const result: FeedbackCandidate[] = [];
  const relevant = store.comments.filter(comment => comment.filePath === filePath);
  const documentHash = createHash('sha256').update(source).digest('hex');
  const replyAuthor = `Web review: ${parsed.reviewer}`;
  for (const item of parsed.items) {
    if (item.type === 'reply') {
      const thread = relevant.find(comment => comment.id === item.threadId);
      if (!thread) {
        result.push({ kind: 'skipped', item, reason: 'reply to a comment that is not in this file' });
        continue;
      }
      if (thread.replies.some(reply => reply.author === replyAuthor && reply.text === item.text)) {
        result.push({ kind: 'unchanged', item, existingId: thread.id });
        continue;
      }
      const when = appendSafeThreadTimestamp(thread, item.timestamp) ?? appendSafeThreadTimestamp(thread, importTime);
      if (!when) {
        result.push({ kind: 'skipped', item, reason: 'no safe timestamp is available after existing thread activity' });
        continue;
      }
      result.push({ kind: 'reply', item, existingId: thread.id,
        reply: { id: randomUUID(), author: replyAuthor, timestamp: when, text: item.text } });
      continue;
    }
    const mapped = mapRenderedSelection(source, item.selection);
    if (!mapped) {
      result.push({ kind: 'skipped', item,
        reason: 'the selected text cannot be matched uniquely to the saved QMD (repeated, generated, or changed)' });
      continue;
    }
    if (item.type === 'suggestion') {
      const previousText = canonicalSuggestionText(item.selection.text);
      if (canonicalSuggestionText(mapped.selectedText) !== previousText) {
        result.push({ kind: 'skipped', item, reason: 'the selected text has Markdown formatting, citations, or code in the QMD' });
        continue;
      }
      if (previousText === item.newText) {
        result.push({ kind: 'skipped', item, reason: 'the suggested text is the same as the original' });
        continue;
      }
      const existing = relevant.find(comment => comment.suggestion?.previousText === previousText
        && comment.suggestion.newText === item.newText && comment.author === parsed.reviewer
        && sameRange(comment.range, mapped.range));
      if (existing) {
        result.push({ kind: 'unchanged', item, existingId: existing.id });
        continue;
      }
      const summary = suggestionSummary(previousText, item.newText);
      result.push({ kind: 'new', item, comment: {
        id: randomUUID(), author: parsed.reviewer, timestamp: item.timestamp,
        text: item.text ? `${summary}\n\n${item.text}` : summary,
        filePath, range: mapped.range, selectedText: mapped.selectedText, contextBefore: mapped.contextBefore,
        contextAfter: mapped.contextAfter, documentHash, replies: [], trackedChanges: [], resolved: false,
        suggestion: { previousText, newText: item.newText }
      } });
      continue;
    }
    const existing = relevant.find(comment => !comment.suggestion && comment.author === parsed.reviewer
      && comment.text === item.text && sameRange(comment.range, mapped.range));
    if (existing) {
      result.push({ kind: 'unchanged', item, existingId: existing.id });
      continue;
    }
    result.push({ kind: 'new', item, comment: {
      id: randomUUID(), author: parsed.reviewer, timestamp: item.timestamp, text: item.text,
      filePath, range: mapped.range, selectedText: mapped.selectedText, contextBefore: mapped.contextBefore,
      contextAfter: mapped.contextAfter, documentHash, replies: [], trackedChanges: [], resolved: false
    } });
  }
  return result;
}
