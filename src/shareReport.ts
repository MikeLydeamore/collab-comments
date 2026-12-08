/**
 * Pure helpers for the "Share for Review" command: naming the review copy,
 * deciding whether the document already runs the collab-comments filter,
 * and reading the filter's report from Quarto's output.
 *
 * The report lines are written by `_extensions/collab-comments/collab-comments.lua`
 * (`warning` and `copy_summary`); keep the patterns here in step with it.
 */

export type ShareFormat = 'docx' | 'html';

export interface SkippedComment {
  /** One-based source line, as the filter reports it. */
  line: number;
  commentId: string;
  reason: string;
}

export interface ShareReport {
  /** Undefined when the filter printed no summary (for example, an old filter). */
  summary?: {
    included: number;
    total: number;
    hiddenResolved: number;
  };
  skipped: SkippedComment[];
  /** Reasons the filter could not read the comment store at all. */
  storeProblems: string[];
  /** The path Quarto reports after "Output created:", as printed. */
  outputFile?: string;
}

const PREFIX = '[collab-comments] ';
// The reason is one of the filter's fixed strings, none of which contain a
// colon, so the last ": " separates it from a comment ID that may.
const SKIPPED = /^\[collab-comments\] .*:(\d+): skipped Word comment (.*): ([^:]+)$/;
const SUMMARY = /^\[collab-comments\] .*: (?:Word|HTML) copy includes (\d+) of (\d+) comments(?:; (\d+) left out \(reasons above\))?(?:; (\d+) resolved not included \(show-resolved: false\))?$/;
const STORE_PROBLEM = /^\[collab-comments\] skipped (?:comment|Word) export: (.+)$/;
const OUTPUT_CREATED = /^Output created: (.+)$/;
// Quarto colours some of its output when it thinks it has a terminal.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

export function parseShareReport(output: string): ShareReport {
  const report: ShareReport = { skipped: [], storeProblems: [] };
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.replace(ANSI, '').trimEnd();
    const created = OUTPUT_CREATED.exec(line);
    if (created) {
      report.outputFile = created[1].trim();
      continue;
    }
    if (!line.startsWith(PREFIX)) {
      continue;
    }
    const summary = SUMMARY.exec(line);
    if (summary) {
      report.summary = {
        included: Number(summary[1]),
        total: Number(summary[2]),
        hiddenResolved: summary[4] === undefined ? 0 : Number(summary[4])
      };
      continue;
    }
    const skipped = SKIPPED.exec(line);
    if (skipped) {
      report.skipped.push({ line: Number(skipped[1]), commentId: skipped[2], reason: skipped[3] });
      continue;
    }
    const problem = STORE_PROBLEM.exec(line);
    if (problem) {
      report.storeProblems.push(problem[1]);
    }
  }
  return report;
}

/**
 * Whether `quarto inspect` output shows the document already running the
 * collab-comments filter, in which case the command must not add it again.
 */
export function documentUsesCollabFilter(inspect: unknown): boolean {
  if (!isRecord(inspect) || !isRecord(inspect.formats)) {
    return false;
  }
  for (const format of Object.values(inspect.formats)) {
    const filters = isRecord(format) && isRecord(format.pandoc) ? format.pandoc.filters : undefined;
    if (!Array.isArray(filters)) {
      continue;
    }
    for (const filter of filters) {
      const name = typeof filter === 'string' ? filter
        : isRecord(filter) && typeof filter.path === 'string' ? filter.path : undefined;
      if (name !== undefined && /(?:^|[\\/])collab-comments(?:\.lua)?$/.test(name)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * `report-review-2026-12-08.docx`, or `report-review-2026-12-08-2.docx` and
 * so on when an earlier copy from the same day exists, so sharing never
 * overwrites a copy that may already have been sent.
 */
export function reviewCopyName(
  sourceFile: string,
  format: ShareFormat,
  date: Date,
  exists: (name: string) => boolean
): string {
  const base = sourceFile.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
  const stem = `${base}-review-${day}`;
  for (let attempt = 1; ; attempt++) {
    const name = attempt === 1 ? `${stem}.${format}` : `${stem}-${attempt}.${format}`;
    if (!exists(name)) {
      return name;
    }
  }
}

/** A one-sentence account of what the copy contains, for the notification. */
export function describeShareReport(report: ShareReport, format: ShareFormat): string {
  const { summary } = report;
  if (!summary) {
    return 'The collab-comments filter did not report which comments it included. '
      + 'The document may use an older copy of the filter: update it with '
      + '"quarto add MikeLydeamore/collab-comments".';
  }
  const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
  let text = format === 'docx'
    ? `It includes ${summary.included} of ${plural(summary.total, 'comment')}.`
    : `It includes ${plural(summary.total, 'comment')}; any whose text can't be found are listed at the end of the page.`;
  const leftOut = summary.total - summary.included;
  if (leftOut > 0) {
    text += ` ${leftOut} could not be placed in the text and ${leftOut === 1 ? 'was' : 'were'} left out.`;
  }
  if (summary.hiddenResolved > 0) {
    text += ` ${plural(summary.hiddenResolved, 'resolved comment')} ${summary.hiddenResolved === 1 ? 'is' : 'are'} not included.`;
  }
  return text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
