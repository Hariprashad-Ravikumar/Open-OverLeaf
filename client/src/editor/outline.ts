import { parseOutline } from './latex';

/** One line of the contents. The server makes these for the whole paper: GET /outline. */
export interface OutlineEntry {
  kind: 'section' | 'figure' | 'table' | 'todo';
  /** 0 part, 1 chapter, 2 section and so on. */
  level: number;
  number: string | null;
  title: string;
  file: string;
  line: number;
  /** The sheet of the PDF, counted from 1, and the number that is printed on it. */
  page: number | null;
  folio?: string | null;
}

/** The headings of one file, numbered the way the class would, for when the whole paper isn't known. */
export function outlineOf(text: string, file: string): OutlineEntry[] {
  const lines = text.split('\n');
  const items = parseOutline(text);
  const top = items.some((o) => o.level === 1) ? 1 : 2;
  const counts = [0, 0, 0, 0, 0, 0];
  let letters = false;
  let line = 0;
  return items.map((o) => {
    for (; line < o.line; line++)
      if (/^\s*\\(appendix\b|begin\{appendices\})/.test(lines[line])) {
        letters = true;
        counts.fill(0);
      }
    let number: string | null = null;
    // Parts count by themselves, and classes give no number below the subsubsection.
    if (o.level >= top && o.level <= top + 2 && !/\\(chapter|(sub)*section)\*|\\begin\{frame\}/.test(lines[o.line - 1])) {
      counts[o.level]++;
      counts.fill(0, o.level + 1);
      number = counts
        .slice(top, o.level + 1)
        .map((n, i) => (letters && i === 0 ? String.fromCharCode(64 + n) : n))
        .join('.');
    }
    return { kind: 'section', level: o.level, number, title: o.title, file, line: o.line, page: null };
  });
}

/** Which heading a place in the source is under. Minus one before the first. */
export function headingAt(outline: OutlineEntry[], file: string | null, line: number): number {
  let at = -1;
  let before = -1;
  let met = false;
  outline.forEach((o, i) => {
    if (o.kind !== 'section') return;
    if (o.file === file) {
      met = true;
      if (o.line <= line) at = i;
    } else if (!met) before = i;
  });
  // A file that starts with text belongs to the heading that stands before its first one.
  return at >= 0 ? at : met ? before : -1;
}

/** The heading that a page of the PDF starts under, or the first one on it. */
export function headingOnPage(outline: OutlineEntry[], page: number): number {
  let at = -1;
  for (let i = 0; i < outline.length; i++) {
    const o = outline[i];
    if (o.kind !== 'section' || o.page === null) continue;
    if (o.page > page) break;
    if (o.page === page && at >= 0 && outline[at].page === page) break;
    at = i;
  }
  return at;
}

/** The headings above a heading, the outermost first, and the heading itself. */
export function trailTo(outline: OutlineEntry[], at: number): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let level = Infinity;
  for (let i = at; i >= 0; i--) {
    const o = outline[i];
    if (o.kind !== 'section' || o.level >= level) continue;
    out.unshift(o);
    level = o.level;
  }
  return out;
}

/** A title in pieces: text, and formulas between dollar signs. */
export const titleParts = (title: string): { text: string; math: boolean }[] =>
  title
    .split(/(\$(?:\\.|[^$\\])+\$)/)
    .filter(Boolean)
    .map((s) => (s.length > 2 && s.startsWith('$') && s.endsWith('$') ? { text: s.slice(1, -1), math: true } : { text: s, math: false }));
