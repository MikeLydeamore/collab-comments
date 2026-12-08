import { CommentData } from './model';

export type ApplyDecision =
  | { ok: true; newText: string }
  | { ok: false; reason: string };

/** Collapses whitespace runs, as suggestion texts are stored. */
function canonical(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Decides whether a suggestion thread can be applied to the text currently
 * under its anchor. Imported suggestions store whitespace-collapsed text (what
 * the reviewer saw), so line breaks and repeated spaces in the source are
 * allowed to differ; every other character must match exactly.
 */
export function decideApplySuggestion(comment: CommentData, anchoredText: string): ApplyDecision {
  const suggestion = comment.suggestion;
  if (!suggestion) {
    return { ok: false, reason: 'This thread is not a suggested edit.' };
  }
  if (comment.resolved) {
    return { ok: false, reason: 'This suggestion is resolved. Reopen it to apply it.' };
  }
  if (canonical(anchoredText) !== canonical(suggestion.previousText)) {
    return {
      ok: false,
      reason: `The text has changed since this was suggested. Expected “${suggestion.previousText}” `
        + `but found “${anchoredText.length > 120 ? `${anchoredText.slice(0, 120)}…` : anchoredText}”.`
    };
  }
  return { ok: true, newText: suggestion.newText };
}
