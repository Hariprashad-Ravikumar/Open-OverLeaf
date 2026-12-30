import type { DeskPaper } from '../../../shared/desk.js';

export type Filter = 'all' | 'mine' | 'shared' | 'archived' | 'trash';
export type Sort = 'edited' | 'opened' | 'name' | 'created' | 'words';

const n = (count: number, one: string) => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`;

// ---------------------------------------------------------------- what the page says about a paper
/** Words, with the goal if there is one, and pages. */
export function length(p: DeskPaper): string {
  const goal = p.wordGoal;
  const of = (words: number) => words.toLocaleString('en-US');
  const words =
    p.words === null
      ? ''
      : !goal
        ? n(p.words, 'word')
        : goal.kind === 'goal'
          ? `${of(p.words)} of ${of(goal.words)} words`
          : p.words > goal.words
            ? `${n(p.words, 'word')}, ${of(p.words - goal.words)} over the limit of ${of(goal.words)}`
            : `${n(p.words, 'word')}, the limit is ${of(goal.words)}`;
  return [words, p.pages ? n(p.pages, 'page') : ''].filter(Boolean).join(', ');
}

export function compileSays(p: DeskPaper): { text: string; bad: boolean } {
  const c = p.compile;
  if (!c) return { text: 'Not compiled yet', bad: false };
  if (c.state === 'success') return { text: 'Compiles without errors', bad: false };
  if (c.state === 'timeout') return { text: 'The last compile took too long and was stopped', bad: true };
  return { text: c.errors ? `The last compile had ${n(c.errors, 'error')}` : 'The last compile made no PDF', bad: true };
}

/** Suggestions without a decision, and comments nobody has marked as done. */
export function waits({ suggestions: s, remarks: r }: Pick<DeskPaper, 'suggestions' | 'remarks'>): string {
  if (s && r) return `${n(s, 'suggestion')} and ${n(r, 'comment')} wait`;
  if (s) return `${n(s, 'suggestion')} ${s === 1 ? 'waits' : 'wait'}`;
  return r ? `${n(r, 'comment')} ${r === 1 ? 'is' : 'are'} open` : '';
}

/** Some names of a list of `all` people. */
export function nameList(names: string[], all: number): string {
  if (all > 3) return `${names.slice(0, 2).join(', ')} and ${all - 2} others`;
  return names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export const withWhom = (p: DeskPaper) =>
  p.others
    ? `With ${nameList(
        p.people.map((x) => x.name),
        p.others,
      )}`
    : '';

// ---------------------------------------------------------------- the list
export const inFilter = (p: DeskPaper, f: Filter): boolean =>
  f === 'trash' || p.trashed
    ? f === 'trash' && p.trashed
    : f === 'archived' || p.archived
      ? f === 'archived' && p.archived
      : f === 'all' || (f === 'mine') === (p.role === 'owner');

/** Tags of the papers in the main list, with how many have each. */
export function tagsOf(papers: DeskPaper[]): [string, number][] {
  const count = new Map<string, number>();
  for (const p of papers) if (inFilter(p, 'all')) for (const t of p.tags) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count].sort((a, b) => a[0].localeCompare(b[0]));
}

const bare = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export function search(papers: DeskPaper[], query: string): DeskPaper[] {
  const words = bare(query).split(/\s+/).filter(Boolean);
  if (!words.length) return papers;
  return papers.filter((p) => {
    const text = bare([p.name, p.owner, ...p.tags, ...p.people.map((x) => x.name)].join('\n'));
    return words.every((w) => text.includes(w));
  });
}

export function sortPapers(list: DeskPaper[], by: Sort): DeskPaper[] {
  const newest = (a: DeskPaper, b: DeskPaper) => b.updatedAt - a.updatedAt;
  const order: Record<Sort, (a: DeskPaper, b: DeskPaper) => number> = {
    edited: newest,
    opened: (a, b) => (b.visitedAt ?? 0) - (a.visitedAt ?? 0) || newest(a, b),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
    created: (a, b) => b.createdAt - a.createdAt,
    words: (a, b) => (b.words ?? -1) - (a.words ?? -1) || newest(a, b),
  };
  return [...list].sort(order[by] ?? newest);
}

/** The paper this person was last in, or the newest one. */
export function lastOpen(papers: DeskPaper[]): DeskPaper | null {
  return (
    sortPapers(
      papers.filter((p) => inFilter(p, 'all')),
      'opened',
    )[0] ?? null
  );
}

// ---------------------------------------------------------------- selecting
export interface Selection {
  ids: Set<string>;
  /** Where a range starts. */
  last: string | null;
}

/** Puts one paper in or takes it out. With `range` everything from the last one touched goes the same way as that one did. */
export function pick(s: Selection, shown: string[], id: string, range: boolean): Selection {
  const ids = new Set(s.ids);
  const from = s.last === null ? -1 : shown.indexOf(s.last);
  const to = shown.indexOf(id);
  if (range && from >= 0 && to >= 0) {
    const put = ids.has(s.last!);
    for (const x of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) put ? ids.add(x) : ids.delete(x);
  } else if (!ids.delete(id)) ids.add(id);
  return { ids, last: id };
}

/** How many of these belong to someone else. Those can be left, and never go to the trash. */
export const leaves = (papers: DeskPaper[]) => papers.filter((p) => p.role !== 'owner').length;
