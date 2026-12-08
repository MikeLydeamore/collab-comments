(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CollabCommentsAnchors = api;
  }
})(typeof globalThis === 'undefined' ? this : globalThis, () => {
  'use strict';

  const CONTEXT_LENGTH = 120;
  const MIN_CONTEXT_LENGTH = 20;
  const MAX_CONTEXT_GAP = 10_000;

  const normalize = (value, ignored = new Set()) => {
    let text = '';
    const starts = [];
    const ends = [];
    for (let index = 0; index < value.length;) {
      if (ignored.has(index)) {
        index++;
        continue;
      }
      if (/\s/.test(value[index])) {
        const start = index;
        while (index < value.length && /\s/.test(value[index])) index++;
        text += ' ';
        starts.push(start);
        ends.push(index);
      } else {
        text += value[index];
        starts.push(index);
        ends.push(index + 1);
        index++;
      }
    }
    return { text, starts, ends, rawLength: value.length };
  };

  const inlineCodeDelimiters = value => {
    const ignored = new Set();
    for (const match of value.matchAll(/(`+)([^`\n]+)\1/g)) {
      const start = match.index;
      const length = match[1].length;
      const end = start + match[0].length - length;
      for (let offset = 0; offset < length; offset++) {
        ignored.add(start + offset);
        ignored.add(end + offset);
      }
    }
    return ignored;
  };

  const sourceMap = value => normalize(value, inlineCodeDelimiters(value));

  const normalizeSource = value => normalize(
    value.replace(/(`+)([^`\n]+)\1/g, '$2')
  ).text;

  const occurrences = (text, needle) => {
    const result = [];
    for (let from = 0; from <= text.length - needle.length;) {
      const start = text.indexOf(needle, from);
      if (start < 0) break;
      result.push(start);
      from = start + 1;
    }
    return result;
  };

  const score = (left, right, suffix) => {
    const limit = Math.min(left.length, right.length, CONTEXT_LENGTH);
    let count = 0;
    while (count < limit
      && (suffix ? left[left.length - count - 1] === right[right.length - count - 1]
        : left[count] === right[count])) count++;
    return count;
  };

  const rawStart = (mapped, offset) => offset < mapped.starts.length
    ? mapped.starts[offset]
    : mapped.rawLength;

  const exactRange = (mapped, selected) => {
    const needle = normalizeSource(selected.text);
    if (!needle.trim()) return undefined;
    const before = normalizeSource(selected.before || '');
    const after = normalizeSource(selected.after || '');
    const candidates = occurrences(mapped.text, needle).map(start => ({
      start,
      score: score(mapped.text.slice(0, start), before, true) * 4
        + score(mapped.text.slice(start + needle.length), after, false) * 4
    })).sort((left, right) => right.score - left.score);
    if (!candidates.length
      || (candidates.length > 1 && candidates[0].score === candidates[1].score)) return undefined;
    const start = candidates[0].start;
    return {
      start: rawStart(mapped, start),
      end: mapped.ends[start + needle.length - 1]
    };
  };

  const longestContext = (content, context, suffix) => {
    const limit = Math.min(CONTEXT_LENGTH, context.length);
    for (let length = limit; length >= MIN_CONTEXT_LENGTH; length--) {
      const needle = suffix ? context.slice(-length) : context.slice(0, length);
      const matches = occurrences(content, needle);
      if (matches.length) return { needle, matches };
    }
    return undefined;
  };

  const contextualRange = (mapped, selected) => {
    const beforeText = normalizeSource(selected.before || '');
    const afterText = normalizeSource(selected.after || '');
    const before = longestContext(mapped.text, beforeText, true);
    const after = longestContext(mapped.text, afterText, false);
    if (!before || !after) return undefined;
    const expectedLength = normalizeSource(selected.text).length;
    const candidates = [];
    for (const beforeStart of before.matches) {
      const start = beforeStart + before.needle.length;
      for (const end of after.matches) {
        if (end < start || end - start > MAX_CONTEXT_GAP) continue;
        candidates.push({ start, end, score: Math.abs(end - start - expectedLength) });
      }
    }
    candidates.sort((left, right) => left.score - right.score);
    if (!candidates.length
      || (candidates.length > 1 && candidates[0].score === candidates[1].score)) return undefined;
    return {
      start: rawStart(mapped, candidates[0].start),
      end: rawStart(mapped, candidates[0].end)
    };
  };

  const locateRenderedRange = (content, selected) => {
    if (!selected?.text) return undefined;
    const mapped = normalize(content);
    return exactRange(mapped, selected) || contextualRange(mapped, selected);
  };

  const locateSourceRange = (content, selected) => {
    if (!selected?.text) return undefined;
    const mapped = sourceMap(content);
    return exactRange(mapped, selected) || contextualRange(mapped, selected);
  };

  return { locateRenderedRange, locateSourceRange };
});
