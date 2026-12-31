import type { OutlineEntry } from './outline.js';

/** The numbers that are printed on the pages. After a title page, or a foreword with roman numbers, they are not those of the sheets. */

const ROMAN: [string, number][] = [
  ['m', 1000],
  ['cm', 900],
  ['d', 500],
  ['cd', 400],
  ['c', 100],
  ['xc', 90],
  ['l', 50],
  ['xl', 40],
  ['x', 10],
  ['ix', 9],
  ['v', 5],
  ['iv', 4],
  ['i', 1],
];
function toRoman(n: number): string {
  let out = '';
  for (const [s, v] of ROMAN) while (n >= v) [out, n] = [out + s, n - v];
  return out;
}
function fromRoman(s: string): number {
  let [n, i] = [0, 0];
  for (const [r, v] of ROMAN) while (s.startsWith(r, i)) [n, i] = [n + v, i + r.length];
  return i === s.length && toRoman(n) === s ? n : 0;
}

interface Folio {
  /** What it takes to tell two ways of counting apart: "roman", "ROMAN", or what stands before the digits. */
  style: string;
  n: number;
}
function folioOf(s: string): Folio | null {
  const digits = /^(\D{0,8}?)(\d{1,6})$/.exec(s);
  if (digits) return { style: `${digits[1]}1`, n: Number(digits[2]) };
  const n = /^[ivxlcdm]{1,15}$/i.test(s) ? fromRoman(s.toLowerCase()) : 0;
  return n && (s === s.toLowerCase() || s === s.toUpperCase()) ? { style: s === s.toLowerCase() ? 'i' : 'I', n } : null;
}
const say = ({ style, n }: Folio) => (style === 'i' ? toRoman(n) : style === 'I' ? toRoman(n).toUpperCase() : `${style.slice(0, -1)}${n}`);

/** The printed number of every sheet, from those that the headings and figures are known to stand on. Null where nothing tells. */
export function foliosOf(outline: { page: number | null; folio?: string | null }[], count: number): (string | null)[] {
  const known = new Map<number, Folio>();
  for (const { page, folio } of outline) {
    const f = page && folio ? folioOf(folio) : null;
    if (f && !known.has(page!)) known.set(page!, f);
  }
  const marks = [...known].sort((a, b) => a[0] - b[0]);
  return Array.from({ length: count }, (_, i) => {
    const at = i + 1;
    const last = marks.findLast(([p]) => p <= at);
    const next = marks.find(([p]) => p >= at);
    const down = next && next[1].n - (next[0] - at) >= 1 ? { ...next[1], n: next[1].n - (next[0] - at) } : null;
    const up = last ? { ...last[1], n: last[1].n + at - last[0] } : null;
    // The arabic numbers begin before the first heading that has one, and the roman ones end there.
    const f = up && down && up.style !== down.style ? down : (up ?? down);
    return f && say(f);
  });
}

/** "Page 4", or "Page 4, sheet 5 of 9" where the two differ. */
export function pageName(folios: (string | null)[], page: number): string {
  const [folio, count] = [folios[page - 1], folios.length];
  if (folio === String(page) || !count) return `Page ${page}`;
  return folio ? `Page ${folio}, sheet ${page} of ${count}` : `Sheet ${page} of ${count}`;
}
/** Whether the sheets have other numbers than those printed on them. */
export const differ = (folios: (string | null)[]) => folios.some((f, i) => f !== null && f !== String(i + 1));

/** The sheet that someone means who types a number: the page that says so, or else the sheet itself. */
export function sheetOf(folios: (string | null)[], typed: string): number | null {
  const s = typed.trim();
  const at = folios.findIndex((f) => f !== null && f.toLowerCase() === s.toLowerCase());
  if (at >= 0) return at + 1;
  const n = Number(s);
  return s && Number.isInteger(n) && n >= 1 && n <= folios.length ? n : null;
}

/** The sheets of the chapter that a page is in, or of its section where a paper has no chapters. Null when it has no headings. */
export function chapterAt(
  outline: Pick<OutlineEntry, 'kind' | 'level' | 'page' | 'title'>[],
  page: number,
  count: number,
): { from: number; to: number; level: number } | null {
  const heads = outline.filter((o) => o.kind === 'section' && o.page !== null && o.level >= 1);
  const level = Math.min(...heads.map((o) => o.level));
  const tops = heads.filter((o) => o.level === level);
  if (tops.length < 2) return null;
  const at = tops.findLastIndex((o) => o.page! <= page);
  const from = at < 0 ? 1 : tops[at].page!;
  const next = tops.find((o, i) => i > at && o.page! > from);
  // A section can end on the page where the next one begins, and a chapter begins on a new one.
  const to = next ? Math.max(from, next.page! - (level === 1 || at < 0 ? 1 : 0)) : count;
  return { from, to: Math.min(to, count), level };
}
