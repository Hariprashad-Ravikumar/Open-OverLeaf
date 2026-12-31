import type { CompileResult, LogEntry } from '../api';

export interface Problems {
  errors: LogEntry[];
  warnings: LogEntry[];
}

/** What TeX complained about. Lines that are a little too full are left to the log. */
export const problemsOf = (entries: LogEntry[] = []): Problems => ({
  errors: entries.filter((e) => e.severity === 'error'),
  warnings: entries.filter((e) => e.severity === 'warning'),
});

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
export const sayProblems = ({ errors, warnings }: Problems) =>
  [errors.length && n(errors.length, 'error'), warnings.length && n(warnings.length, 'warning')].filter(Boolean).join(', ') || 'No problems';

/**
 * The next problem that has a place, from where the cursor is. Errors come first, and warnings when there are none.
 * `marks` are what the checks found in the open file while someone typed, and always count.
 */
export function nextProblem<M extends LogEntry>(
  { errors, warnings }: Problems,
  file: string | null,
  line: number,
  by: 1 | -1 = 1,
  marks: M[] = [],
): LogEntry | M | null {
  const placed = (list: LogEntry[]) => list.filter((e) => e.file && e.line);
  // On the same line the mark comes first, because it knows the place and often the fix.
  const list = [...marks, ...(placed(errors).length ? placed(errors) : placed(warnings))];
  if (!list.length) return null;
  // The open file first, then the others in the order TeX met them.
  const files = [...new Set(list.map((e) => e.file!))];
  const order = [...list].sort((a, b) => files.indexOf(a.file!) - files.indexOf(b.file!) || a.line! - b.line!);
  const here = files.indexOf(file ?? '');
  const after = (e: LogEntry) => {
    const f = files.indexOf(e.file!);
    return f === here ? e.line! - line : here < 0 ? 1 : f - here;
  };
  if (by > 0) return order.find((e) => after(e) > 0) ?? order[0];
  return order.findLast((e) => after(e) < 0) ?? order[order.length - 1];
}

/** The compile in a few words, for the bar over the pages. */
export function compileSays(
  c: { running: boolean; result: CompileResult | null; auto: boolean; stale: boolean },
  seconds: number,
): { text: string; kind: 'running' | 'error' | 'success' | 'due' | '' } {
  if (c.running) return { kind: 'running', text: seconds > 1 ? `Compiling, ${seconds} s` : 'Compiling' };
  const { result: r } = c;
  if (!r) return { kind: '', text: 'Not compiled yet' };
  const errors = r.entries.filter((e) => e.severity === 'error').length;
  if (r.status === 'timeout') return { kind: 'error', text: 'Timed out' };
  if (errors) return { kind: 'error', text: n(errors, 'error') };
  if (r.status !== 'success') return { kind: 'error', text: 'Failed' };
  if (!c.auto && c.stale) return { kind: 'due', text: 'Out of date' };
  return { kind: 'success', text: r.part ? 'This chapter only' : r.draft ? 'Without pictures' : 'Up to date' };
}
