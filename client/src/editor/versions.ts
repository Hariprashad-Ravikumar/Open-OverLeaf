import type { HistoryEntry } from '../api';
import { FROM_FOLDER } from '../../../shared/foldersync';
import { wordDiff, type Piece } from '../../../shared/textdiff';

// ---------------------------------------------------------------- the list of versions
export function dayLabel(ms: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(ms) === day(now)) return 'Today';
  if (day(ms) === day(now - 86_400_000)) return 'Yesterday';
  const year = new Date(ms).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric';
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year });
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export const moment = (e: HistoryEntry) => `${dayLabel(e.time)}, ${clock(e.time)}`;
/** What to call a version in a sentence or a list. */
export const nameOf = (e: HistoryEntry) => e.name ?? moment(e);

export function byDay(entries: HistoryEntry[], now = Date.now()): [string, HistoryEntry[]][] {
  const days: [string, HistoryEntry[]][] = [];
  for (const e of entries) {
    const label = dayLabel(e.time, now);
    if (days.at(-1)?.[0] !== label) days.push([label, []]);
    days.at(-1)![1].push(e);
  }
  return days;
}

/** Who made a version, and what is in it: its message when a person wrote one, or else its files. `says` has both in one sentence. */
export function about(e: HistoryEntry): { who: string; what: string; says: string } {
  const edits = /^Edits(?: in Open-OverLeaf)?(?: by (.+))?$/.exec(e.message);
  const names = (edits?.[1] ?? e.author).split(', ');
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  if (!edits && e.message) return { who, what: e.message, says: `${who}: ${e.message}` };
  const [first, second] = e.files.map((f) => f.path.split('/').pop()!);
  const more = e.files.length - 1;
  const what = !first ? 'no files' : !more ? first : more === 1 ? `${first} and ${second}` : `${first} and ${more} more files`;
  return { who, what, says: `${who} changed ${what}` };
}

export function chosen(entries: HistoryEntry[], named: boolean, query: string): HistoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (named && !e.name) return false;
    if (!words.length) return true;
    const { who, what } = about(e);
    const hay = [e.name, who, e.author, what, ...e.files.map((f) => f.path)].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const A_WHILE = 10 * 60_000;
/**
 * An editor that saves by itself in a synced folder can leave a version every few seconds. In a long run of those only the
 * first and the last one show, and `more` are the ones between them, unless `keep` names one of these.
 */
export function gathered(entries: HistoryEntry[], keep: (e: HistoryEntry) => boolean): { entry: HistoryEntry; more: HistoryEntry[] }[] {
  const plain = (e: HistoryEntry) => e.message === FROM_FOLDER && !e.name;
  const rows: { entry: HistoryEntry; more: HistoryEntry[] }[] = [];
  for (let i = 0; i < entries.length;) {
    let end = i + 1;
    while (plain(entries[i]) && end < entries.length && plain(entries[end]) && entries[end - 1].time - entries[end].time < A_WHILE) end++;
    const run = entries.slice(i, end);
    if (run.length > 4 && !run.slice(1, -1).some(keep)) rows.push({ entry: run[0], more: run.slice(1, -1) }, { entry: run.at(-1)!, more: [] });
    else rows.push(...run.map((entry) => ({ entry, more: [] })));
    i = end;
  }
  return rows;
}

/** The two versions to compare, the older one first. `other` is "before", "now" or the id of a version. */
export function pairOf(sel: HistoryEntry, other: string, entries: HistoryEntry[]): { from: string | null; to: string } {
  if (other === 'now') return { from: sel.sha, to: 'WORKTREE' };
  const o = other === 'before' || other === sel.sha ? undefined : entries.find((e) => e.sha === other);
  if (!o) return { from: sel.parent, to: sel.sha };
  return o.time <= sel.time ? { from: o.sha, to: sel.sha } : { from: sel.sha, to: o.sha };
}

// ---------------------------------------------------------------- the text with its changes
export interface Row {
  kind: 'same' | 'changed';
  /** Where the line is in the newer text. Null for what is no longer in it. */
  line: number | null;
  pieces: Piece[];
}
export interface Fold {
  /** Null for rows that show from the start. */
  fold: 'same' | 'changed' | null;
  rows: Row[];
  /** The section that the rows after a fold are in. */
  section: string | null;
}

const NEAR = 3;
const LONG = 300;
/** Beyond this a comparison word by word takes too long, and says little. */
const MOST = 40_000;

const size = (s: string) => s.replace(/\s+/g, '').length;
const marked = (pieces: Piece[]) => pieces.reduce((n, [op, t]) => n + (op ? size(t) : 0), 0);
/** Whether two texts have enough in common to be read as one with changes in it. */
const alike = (pieces: Piece[]) => {
  const kept = pieces.reduce((n, [op, t]) => n + (op ? 0 : size(t)), 0);
  return kept * 2 >= marked(pieces);
};

interface Line {
  pieces: Piece[];
  /** Whether a line of the newer text starts here. */
  fresh: boolean;
}
const whole = (op: -1 | 1, lines: string[]): Line[] => lines.map((l) => ({ pieces: l ? [[op, l]] : [], fresh: op > 0 }));

/** Finds for each old line the new line it became. Lines without a partner stay whole. */
function lineByLine(out: string[], come: string[]): Line[] {
  const pairs = out.map((a) => come.map((b) => wordDiff(a, b)));
  const worth = pairs.map((l) => l.map((p) => (alike(p) ? p.reduce((n, [op, t]) => n + (op ? 0 : size(t)), 1) : 0)));
  const best = Array.from({ length: out.length + 1 }, () => new Array<number>(come.length + 1).fill(0));
  for (let i = out.length - 1; i >= 0; i--)
    for (let j = come.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], worth[i][j] ? worth[i][j] + best[i + 1][j + 1] : 0);
  const lines: Line[] = [];
  let [i, j] = [0, 0];
  while (i < out.length || j < come.length) {
    const both = i < out.length && j < come.length;
    if (both && worth[i][j] && best[i][j] === worth[i][j] + best[i + 1][j + 1]) lines.push({ pieces: pairs[i++][j++], fresh: true });
    else if (i < out.length && (!both || best[i][j] === best[i + 1][j])) lines.push(...whole(-1, [out[i++]]));
    else lines.push(...whole(1, [come[j++]]));
  }
  return lines;
}

/** Cuts marked text into its lines. */
function cut(pieces: Piece[]): Line[] {
  const lines: Line[] = [];
  let line: Piece[] = [];
  let fresh = true;
  for (const [op, text] of pieces)
    text.split('\n').forEach((part, i) => {
      if (i) {
        // A line that went out as a whole leaves the number to the one after it.
        const inNew = op >= 0 || line.some((p) => p[0] >= 0);
        lines.push({ pieces: line, fresh: fresh && inNew });
        fresh = op >= 0 || (fresh && !inNew);
        line = [];
      }
      if (part) line.push([op, part]);
    });
  return [...lines, { pieces: line, fresh }];
}

/** One changed place: the lines that were there and the lines that are there now. */
function place(out: string[], come: string[]): Line[] {
  const apart = [...whole(-1, out), ...whole(1, come)];
  const [a, b] = [out.join('\n'), come.join('\n')];
  if (!out.length || !come.length || a.length + b.length > MOST) return apart;
  const one = wordDiff(a, b);
  const paired = out.length * come.length > 2500 ? apart : lineByLine(out, come);
  const cost = paired.reduce((n, l) => n + marked(l.pieces), 0);
  // A paragraph with new line breaks is compared as a whole, and a list line by line.
  return alike(one) && marked(one) <= cost * 0.6 ? cut(one) : paired;
}

/** Reads what `git diff` prints about one file. Null when the file is not text. */
export function changeRows(text: string): Row[] | null {
  if (/^Binary files/m.test(text)) return null;
  const rows: Row[] = [];
  let next = 0;
  let started = false;
  let [out, come]: string[][] = [[], []];
  const flush = () => {
    if (out.length || come.length) for (const l of place(out, come)) rows.push({ kind: 'changed', line: l.fresh ? next++ : null, pieces: l.pieces });
    [out, come] = [[], []];
  };
  for (const l of text.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (hunk) {
      flush();
      started = true;
      next = Number(hunk[1]);
    } else if (!started) continue;
    else if (l[0] === '-') out.push(l.slice(1));
    else if (l[0] === '+') come.push(l.slice(1));
    else if (l[0] === ' ') {
      flush();
      rows.push({ kind: 'same', line: next++, pieces: l.length > 1 ? [[0, l.slice(1)]] : [] });
    }
  }
  flush();
  return rows;
}

const HEADING = /\\(?:part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\s*\{(.+)\}/;

/** Folds away what stayed the same, except a few lines around each change, and the rest of a very long change. */
export function folded(rows: Row[]): Fold[] {
  const out: Fold[] = [];
  let section: string | null = null;
  const add = (fold: Fold['fold'], list: Row[]) => {
    if (!list.length) return;
    for (const r of list) {
      const text = r.pieces.map(([op, t]) => (op < 0 ? '' : t)).join('');
      section = HEADING.exec(text)?.[1] ?? section;
    }
    const last = out.at(-1);
    if (last && last.fold === null && fold === null) last.rows.push(...list);
    else out.push({ fold, rows: list, section });
  };
  for (let i = 0; i < rows.length;) {
    let end = i;
    while (end < rows.length && rows[end].kind === rows[i].kind) end++;
    const run = rows.slice(i, end);
    const [head, tail] = rows[i].kind === 'same' ? [i ? NEAR : 0, end < rows.length ? NEAR : 0] : [LONG, 0];
    // A button for two or three lines would take more room than the lines.
    if (run.length - head - tail > NEAR) {
      add(null, run.slice(0, head));
      add(rows[i].kind, run.slice(head, run.length - tail));
      add(null, run.slice(run.length - tail));
    } else add(null, run);
    i = end;
  }
  return out;
}
