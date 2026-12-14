import { CommentData } from './model';
import { suggestionSummary } from './wordSuggestions';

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

export type NewSuggestionDecision =
  | { ok: true; previousText: string; newText: string; text: string }
  | { ok: false; reason: string };

/**
 * Decides whether a suggested edit made on rendered text (in the live preview)
 * can become a suggestion thread on the QMD text it maps to. It is refused
 * when the source differs from what the reader saw, other than in spacing
 * (Markdown formatting, citations, code), since Apply would otherwise replace
 * text the reader never saw; and when it changes nothing. An empty newText
 * suggests deleting the text. The thread's text is the change summary, then
 * the reason, if one was given.
 */
export function prepareNewSuggestion(
  renderedText: string,
  sourceText: string,
  newText: string,
  reason: string
): NewSuggestionDecision {
  const previousText = canonical(renderedText);
  if (!previousText) {
    return { ok: false, reason: 'Select the text to change.' };
  }
  if (canonical(sourceText) !== previousText) {
    return {
      ok: false,
      reason: 'The selected text has Markdown formatting, citations or code in the QMD. Comment on it instead.'
    };
  }
  const replacement = canonical(newText);
  if (replacement === previousText) {
    return { ok: false, reason: 'The suggested text is the same as the selected text.' };
  }
  const summary = suggestionSummary(previousText, replacement);
  const note = reason.trim();
  return { ok: true, previousText, newText: replacement, text: note ? `${summary}\n\n${note}` : summary };
}
