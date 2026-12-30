import type { LogEntry } from '../api';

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

/** The next problem that has a place, from where the cursor is. Errors come first, and warnings when there are none. */
export function nextProblem({ errors, warnings }: Problems, file: string | null, line: number, by: 1 | -1 = 1): LogEntry | null {
  const placed = (list: LogEntry[]) => list.filter((e) => e.file && e.line);
  const list = placed(errors).length ? placed(errors) : placed(warnings);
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
