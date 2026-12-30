import { closeOf, smallest, type TextChange } from '../../../shared/latex.js';

/**
 * A tabular as rows and cells, and the changes to its source that an edit in the grid needs.
 * Every function here answers with changes to the text and never with a new table, so that what
 * it doesn't understand stays as it was written.
 */
export interface Span {
  from: number;
  to: number;
}
export interface Cell extends Span {
  /** Everything between the two & around it. */
  raw: Span;
  /** What a person edits: the text inside \multicolumn and \multirow. */
  inner: Span;
  text: string;
  col: number;
  span: number;
  /** The number and the column type of a \multicolumn, and the whole command. */
  merged: { count: Span; spec: Span } | null;
}
export interface Row extends Span {
  /** Just past the \\ and its [2pt], or the end of the text when there is none. */
  end: number;
  ended: boolean;
  /** The end of a comment that follows on the same line, or the same as `end`. */
  tail: number;
  cells: Cell[];
}
export interface Rule extends Span {
  name: string;
  text: string;
}
export type Align = 'left' | 'center' | 'right';
export type Lines = 'none' | 'all' | 'booktabs' | 'custom';
export type Place = 'above' | 'below' | 'none';
export interface Table extends Span {
  env: string;
  spec: Span;
  body: Span;
  /** Null when the column list holds something this can't read. */
  columns: Column[] | null;
  /** Which edges have a vertical line: 0 is the left side of the first column. */
  bars: boolean[];
  width: number;
  rows: Row[];
  /** Rules above row i. The last entry holds the rules below the last row. */
  rules: Rule[][];
}
export interface Column {
  align: Align;
  /** A type like p{3cm} or X, whose alignment is not one letter. */
  fixed: boolean;
  text: string;
}

const RULE =
  /^\\(hline|toprule|midrule|bottomrule|cmidrule|cline|hhline|Xhline|specialrule|addlinespace|morecmidrules|noalign|firsthline|lasthline)(?![A-Za-z])/;
const ARGS: Record<string, number> = { cline: 1, hhline: 1, Xhline: 1, specialrule: 3, noalign: 1, cmidrule: 1 };
/** Commands that change how the rows are read. A table with one of these stays code. */
const STRANGE = /\\(?:cr|crcr|halign|input|include|catcode|omit|span|csvreader|DTLforeach|foreach|endhead|endfirsthead|endfoot|endlastfoot)(?![A-Za-z])/;
export const TABLES = /\\begin\s*\{(tabular\*?|tabularx)\}/;
const VERB = /^\\verb\*?([^A-Za-z\s*])[^\n]*?\1/;
const MOST_CELLS = 3000;

const space = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const lineStart = (s: string, p: number) => (p > 0 ? s.lastIndexOf('\n', p - 1) + 1 : 0);
const lineEnd = (s: string, p: number) => (s.indexOf('\n', p) < 0 ? s.length : s.indexOf('\n', p));

/** Skips the bracketed arguments after a command: any [..] and up to `n` {..}. Answers -1 when one never closes. */
function skipArgs(s: string, p: number, n: number): number {
  for (;;) {
    if (s[p] === '[' || (s[p] === '{' && n-- > 0)) {
      p = closeOf(s, p);
      if (p < 0) return -1;
    } else if (s[p] === '(') p = s.indexOf(')', p) + 1 || -1;
    else return p;
    if (p < 0) return -1;
  }
}

// ---------------------------------------------------------------- the column list
interface Item {
  kind: 'bar' | 'gap' | 'col';
  text: string;
  /** For a column: its letter and where the letter is in `text`. */
  letter: string;
  at: number;
}

/** Writes *{3}{c} out as ccc. */
function expandStars(spec: string): string {
  for (let guard = 0; guard < 20; guard++) {
    const m = /\*\s*\{\s*(\d{1,2})\s*\}\s*\{/.exec(spec);
    if (!m) return spec;
    const open = m.index + m[0].length - 1;
    const end = closeOf(spec, open);
    if (end < 0) return spec;
    spec = spec.slice(0, m.index) + spec.slice(open + 1, end - 1).repeat(Number(m[1])) + spec.slice(end);
  }
  return spec;
}

function readSpec(spec: string): Item[] | null {
  const items: Item[] = [];
  let i = 0;
  let lead = '';
  while (i < spec.length) {
    const c = spec[i];
    if (space(c)) i++;
    else if (c === '|') (items.push({ kind: 'bar', text: '|', letter: '', at: 0 }), i++);
    else if (/[@!<>]/.test(c)) {
      const open = i + 1 + (/^\s*/.exec(spec.slice(i + 1))?.[0].length ?? 0);
      const end = spec[open] === '{' ? closeOf(spec, open) : -1;
      if (end < 0) return null;
      const text = spec.slice(i, end);
      if (c === '>') lead += text;
      else if (c === '<') {
        const last = items[items.length - 1];
        if (last?.kind !== 'col') return null;
        last.text += text;
      } else items.push({ kind: 'gap', text, letter: '', at: 0 });
      i = end;
    } else if (/[A-Za-z]/.test(c)) {
      const end = /[lcrX]/.test(c) ? i + 1 : skipArgs(spec, i + 1, 9);
      if (end < 0) return null;
      items.push({ kind: 'col', text: lead + spec.slice(i, end), letter: c, at: lead.length });
      lead = '';
      i = end;
    } else return null;
  }
  return lead ? null : items;
}

const ALIGN: Record<string, Align> = { l: 'left', c: 'center', r: 'right', L: 'left', C: 'center', R: 'right', S: 'right', D: 'right' };
const LETTER: Record<Align, string> = { left: 'l', center: 'c', right: 'r' };
const alignOf = (i: Item): Align => {
  if (i.letter === 'w' || i.letter === 'W') return ALIGN[/\{\s*([lcr])/.exec(i.text)?.[1] ?? 'l'];
  if (/\\centering/.test(i.text)) return 'center';
  if (/\\raggedleft/.test(i.text)) return 'right';
  return ALIGN[i.letter] ?? 'left';
};

// ---------------------------------------------------------------- reading
function peel(s: string, from: number, to: number): Pick<Cell, 'inner' | 'merged' | 'span'> | null {
  let merged: Cell['merged'] = null;
  let span = 1;
  const trim = () => {
    while (from < to && space(s[from])) from++;
    while (to > from && space(s[to - 1]) && s[to - 2] !== '\\') to--;
  };
  const multi = /^\\multicolumn\s*\{\s*(\d+)\s*\}\s*\{/.exec(s.slice(from, Math.min(to, from + 80)));
  if (/^\\multicolumn(?![A-Za-z])/.test(s.slice(from, from + 13))) {
    if (!multi) return null;
    const specAt = from + multi[0].length;
    const specEnd = closeOf(s, specAt - 1);
    let open = specEnd;
    while (open > 0 && space(s[open])) open++;
    if (specEnd < 0 || s[open] !== '{' || closeOf(s, open) !== to) return null;
    const countAt = from + multi[0].indexOf(multi[1], 12);
    merged = { count: { from: countAt, to: countAt + multi[1].length }, spec: { from: specAt, to: specEnd - 1 } };
    span = Number(multi[1]);
    if (span < 1 || span > 200) return null;
    from = open + 1;
    to -= 1;
    trim();
  }
  if (/^\\multirow(?![A-Za-z])/.test(s.slice(from, from + 10))) {
    let p = from + 9;
    let last = -1;
    while (p > 0 && p < to && (s[p] === '[' || s[p] === '{')) {
      last = p;
      p = closeOf(s, p);
    }
    if (last > 0 && p === to && s[last] === '{') {
      from = last + 1;
      to -= 1;
      trim();
    }
  }
  return { inner: { from, to }, merged, span };
}

/** Reads the first table that begins at or after `at`. Null when it can't be read without guessing. */
export function readTable(src: string, at: number): Table | null {
  const m = TABLES.exec(src.slice(at, at + 5000));
  if (!m) return null;
  const from = at + m.index;
  const env = m[1];
  let p = from + m[0].length;
  const skip = () => {
    while (space(src[p])) p++;
  };
  skip();
  if (env !== 'tabular') {
    if (src[p] !== '{') return null;
    p = closeOf(src, p);
    if (p < 0) return null;
    skip();
  }
  if (src[p] === '[') p = closeOf(src, p);
  if (p > 0) skip();
  if (p < 0 || src[p] !== '{') return null;
  const specEnd = closeOf(src, p);
  if (specEnd < 0) return null;
  const spec = { from: p + 1, to: specEnd - 1 };

  // The body, one token at a time.
  const rows: Row[] = [];
  const rules: Rule[][] = [[]];
  let depth = 0;
  let envs = 0;
  let i = specEnd;
  let count = 0;
  let row: { from: number; cells: Cell[]; raw: number; first: number; last: number; colored: boolean } | null = null;
  const closeCell = (end: number, trim: boolean): boolean => {
    const r = row!;
    const raw = { from: r.raw, to: trim && r.last >= 0 ? r.last : end };
    const own = r.last >= 0 ? { from: r.first, to: r.last } : { from: r.raw, to: r.raw };
    const inside = peel(src, own.from, own.to);
    if (!inside) return false;
    const col = r.cells.reduce((n, c) => n + c.span, 0);
    r.cells.push({ ...own, raw, col, ...inside, text: src.slice(inside.inner.from, inside.inner.to) });
    return ++count <= MOST_CELLS;
  };
  const ink = (a: number, b: number) => {
    if (row!.first < 0) row!.first = a;
    row!.last = b;
  };
  const close = `\\end{${env}}`;
  for (;;) {
    if (i >= src.length || i - from > 300_000) return null;
    if (!row) {
      // Between two rows: space, comments and rules, until something that belongs to a cell.
      if (space(src[i])) {
        i++;
        continue;
      }
      if (src[i] === '%') {
        i = lineEnd(src, i);
        continue;
      }
      const rule = RULE.exec(src.slice(i, i + 40));
      if (rule) {
        const end = skipArgs(src, i + rule[0].length, ARGS[rule[1]] ?? 0);
        if (end < 0) return null;
        rules[rules.length - 1].push({ from: i, to: end, name: rule[1], text: src.slice(i, end) });
        i = end;
        continue;
      }
      if (src.startsWith(close, i)) break;
      row = { from: i, cells: [], raw: i, first: -1, last: -1, colored: false };
      if (/^\\row(?:color|font)(?![A-Za-z])/.test(src.slice(i, i + 12))) {
        i = skipArgs(src, i + (src.startsWith('\\rowcolor', i) ? 9 : 8), 1);
        if (i < 0) return null;
        while (src[i] === ' ' || src[i] === '\t') i++;
        row.raw = i;
      }
      continue;
    }
    const c = src[i];
    if (c === '%') i = lineEnd(src, i);
    else if (space(c)) i++;
    else if (c === '&' && !depth && !envs) {
      if (!closeCell(i, false)) return null;
      i++;
      Object.assign(row, { raw: i, first: -1, last: -1 });
    } else if (c === '\\') {
      const rest = src.slice(i, i + 40);
      const newline = /^\\tabularnewline(?![A-Za-z])/.exec(rest);
      if ((src[i + 1] === '\\' || newline) && !depth && !envs) {
        if (!closeCell(i, false)) return null;
        const to = i;
        i += newline ? newline[0].length : 2;
        if (src[i] === '*') i++;
        const opt = /^\s*\[/.exec(src.slice(i, i + 200));
        if (opt) {
          i = closeOf(src, i + opt[0].length - 1);
          if (i < 0) return null;
        }
        const note = /^[ \t]*%[^\n]*/.exec(src.slice(i, lineEnd(src, i)));
        rows.push({ from: row.from, to, end: i, ended: true, tail: i + (note?.[0].length ?? 0), cells: row.cells });
        rules.push([]);
        i += note?.[0].length ?? 0;
        row = null;
      } else if (rest.startsWith('\\begin')) {
        envs++;
        ink(i, i + 6);
        i += 6;
      } else if (rest.startsWith('\\end') && !/[A-Za-z]/.test(rest[4] ?? '')) {
        if (!envs) {
          if (!src.startsWith(close, i) || depth) return null;
          if (!closeCell(i, true)) return null;
          const last = row.cells[row.cells.length - 1].to;
          rows.push({ from: row.from, to: last, end: last, ended: false, tail: last, cells: row.cells });
          rules.push([]);
          row = null;
          break;
        }
        envs--;
        ink(i, i + 4);
        i += 4;
      } else if (/^\\verb(?![A-Za-z])/.test(rest)) {
        const verb = VERB.exec(src.slice(i, lineEnd(src, i)));
        if (!verb) return null;
        ink(i, i + verb[0].length);
        i += verb[0].length;
      } else {
        if (STRANGE.test(rest) && STRANGE.exec(rest)!.index === 0) return null;
        if (RULE.test(rest) && !envs) return null;
        const word = /^\\(?:[A-Za-z@]+|[^])/.exec(rest)![0].length;
        ink(i, i + word);
        i += word;
      }
    } else {
      if (c === '{') depth++;
      else if (c === '}' && --depth < 0) return null;
      ink(i, i + 1);
      i++;
    }
  }
  if (!rows.length) return null;

  const specText = expandStars(src.slice(spec.from, spec.to));
  const items = readSpec(specText);
  const cols = items?.filter((x) => x.kind === 'col') ?? [];
  const widest = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + c.span, 0)));
  const columns = items && cols.length >= widest && cols.length ? cols : null;
  const width = columns ? columns.length : widest;
  const bars = Array<boolean>(width + 1).fill(false);
  let edge = 0;
  for (const x of items ?? []) {
    if (x.kind === 'col') edge++;
    else if (x.kind === 'bar' && edge <= width) bars[edge] = true;
  }
  return {
    env,
    from,
    to: i + close.length,
    spec,
    body: { from: specEnd, to: i },
    columns: columns?.map((x) => ({ align: alignOf(x), fixed: !/^[lcr]$/.test(x.letter), text: x.text })) ?? null,
    bars,
    width,
    rows,
    rules,
  };
}

/** The table around a position, or null. */
export function tableAround(src: string, pos: number): Table | null {
  for (let from = pos + 1; from > 0 && pos - from < 300_000;) {
    const at = Math.max(...['\\begin{tabular}', '\\begin{tabular*}', '\\begin{tabularx}'].map((b) => src.lastIndexOf(b, from - 1)));
    if (at < 0) return null;
    const t = readTable(src, at);
    if (t && t.from === at && t.to >= pos) return t;
    if (t && t.to < pos) return null;
    from = at;
  }
  return null;
}

export const cellAt = (t: Table, r: number, c: number): Cell | null => t.rows[r]?.cells.find((x) => c >= x.col && c < x.col + x.span) ?? null;

// ---------------------------------------------------------------- what may go in a cell
/** Text that can stand in a cell, or the reason why it can't. */
export function cellText(typed: string, first = false): { text: string } | { why: string } {
  let text = typed.trim().replace(/\n[ \t]*(?:\n[ \t]*)+/g, '\n');
  let out = '';
  let depth = 0;
  let envs = 0;
  let dollars = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      const word = VERB.exec(text.slice(i))?.[0] ?? /^\\(?:[A-Za-z@]+|[^])?/.exec(text.slice(i, i + 60))![0];
      if (word === '\\verb') return { why: 'The \\verb is not closed yet.' };
      if (word === '\\') return { why: 'The text ends with a backslash. Remove it or finish the command.' };
      if (word === '\\begin') envs++;
      if (word === '\\end') envs--;
      if ((word === '\\\\' || word === '\\tabularnewline') && !depth && !envs)
        return { why: 'A \\\\ would end the row here. Add a row with the buttons above.' };
      if (!VERB.test(word) && (STRANGE.test(word) || RULE.test(word))) return { why: `${word} can't go in a cell. Use the code for that.` };
      out += word;
      i += word.length - 1;
    } else if (c === '%' && !text.slice(i).includes('\n')) out += '\\%';
    else if (c === '%') {
      const end = lineEnd(text, i);
      out += text.slice(i, end);
      i = end - 1;
    } else if (c === '&' && !depth && !envs) out += '\\&';
    else if (c === '#') out += '\\#';
    else {
      if (c === '{') depth++;
      if (c === '}' && --depth < 0) return { why: 'There is a } without a { before it.' };
      if (c === '$') dollars++;
      out += c;
    }
  }
  if (depth) return { why: 'A { is not closed yet.' };
  if (envs) return { why: 'A \\begin has no \\end yet.' };
  if (dollars % 2) return { why: 'A $ has no partner yet.' };
  if (first && /^[[*]/.test(out)) out = `{${out[0]}}${out.slice(1)}`;
  return { text: out };
}

// ---------------------------------------------------------------- edits
/** The changes for an edit, or the reason why it can't be made. */
export type Edit = TextChange[] | string;

function fill(src: string, cell: Cell, text: string): TextChange[] {
  if (cell.text || cell.merged || cell.inner.from !== cell.from) return smallest(cell.inner.from, cell.text, text);
  if (!text) return [];
  // An empty cell: a space on both sides, and none twice.
  const spaced = src[cell.raw.from] === ' ' || src[cell.raw.from] === '\t';
  const at = cell.raw.from + (spaced ? 1 : 0);
  const before = spaced || !cell.raw.from || space(src[at - 1]) || src[at - 1] !== '&' ? '' : ' ';
  return [{ from: at, to: at, insert: before + text + (space(src[at]) ? '' : ' ') }];
}

/** Ends the last row with \\. Without it, a last row that becomes empty would be no row at all. */
function endLast(t: Table): TextChange[] {
  const last = t.rows[t.rows.length - 1];
  return last.ended ? [] : [{ from: last.to, to: last.to, insert: ' \\\\' }];
}

/** Puts text in a cell. A row that is too short gets the & it lacks. */
export function setCell(src: string, t: Table, r: number, c: number, text: string): TextChange[] {
  const cell = cellAt(t, r, c);
  if (cell) return [...fill(src, cell, text), ...(!text && cell.text && r === t.rows.length - 1 ? endLast(t) : [])];
  const row = t.rows[r];
  if (!row || !text) return [];
  const last = row.cells[row.cells.length - 1];
  const at = Math.max(last.to, last.raw.from);
  return [{ from: at, to: at, insert: `${' &'.repeat(c - (last.col + last.span) + 1)} ${text}${space(src[at]) || !row.ended ? '' : ' '}` }];
}

const indentOf = (src: string, p: number) => /^[ \t]*/.exec(src.slice(lineStart(src, p), p))![0];
/** A piece of text together with its line, when nothing else is on it. */
function wholeLine(src: string, from: number, to: number): TextChange {
  const a = lineStart(src, from);
  const b = lineEnd(src, to);
  if (src.slice(a, from).trim() || src.slice(to, b).trim()) return { from, to, insert: '' };
  return b < src.length ? { from: a, to: b + 1, insert: '' } : { from: Math.max(0, a - 1), to: b, insert: '' };
}

const isLine = (r: Rule) => /^(hline|toprule|midrule|bottomrule)$/.test(r.name);
export function linesOf(t: Table): Lines {
  const has = t.rules.map((g) => g.some((r) => r.name === 'hline'));
  if (t.rules.flat().some((r) => /^(toprule|midrule|bottomrule)$/.test(r.name))) return t.bars.some(Boolean) ? 'custom' : 'booktabs';
  if (has.every(Boolean) && t.bars.every(Boolean)) return 'all';
  if (!has.some(Boolean) && !t.bars.some(Boolean) && !t.rules.flat().some((r) => /cline|cmidrule|hhline/.test(r.name))) return 'none';
  return 'custom';
}

const blankRow = (width: number) => `${'& '.repeat(width - 1)}\\\\`;

export function addRow(src: string, t: Table, r: number, where: 'above' | 'below'): TextChange[] {
  const row = t.rows[r];
  const indent = indentOf(src, row.from);
  const every = t.rules.length > 2 && t.rules.slice(1).every((g) => g.some((x) => x.name === 'hline'));
  const line = every ? `\\hline\n${indent}` : '';
  if (where === 'above') return [{ from: row.from, to: row.from, insert: `${blankRow(t.width)}\n${indent}${line}` }];
  return [{ from: row.tail, to: row.tail, insert: `${row.ended ? '' : ' \\\\'}\n${indent}${line}${blankRow(t.width)}` }];
}

export function deleteRow(src: string, t: Table, r: number): Edit {
  if (t.rows.length < 2) return 'A table keeps at least one row. Delete the whole table in the code.';
  const row = t.rows[r];
  const out = [wholeLine(src, row.from, row.tail)];
  // With a line under every row, this row's own line goes too.
  const every = t.rules.slice(1).every((g) => g.some((x) => x.name === 'hline'));
  const own = every ? t.rules[r + 1].find((x) => x.name === 'hline') : undefined;
  if (own) {
    const next = wholeLine(src, own.from, own.to);
    if (next.from >= out[0].to) out.push(next);
  }
  return out;
}

const contentEnd = (row: Row) => Math.max(row.cells[row.cells.length - 1].to, row.from);
const content = (src: string, row: Row) => src.slice(row.from, contentEnd(row));

export function moveRow(src: string, t: Table, r: number, by: 1 | -1): Edit {
  const a = t.rows[Math.min(r, r + by)];
  const b = t.rows[Math.max(r, r + by)];
  if (!a || !b) return by < 0 ? 'This is the first row already.' : 'This is the last row already.';
  const lineOf = (x: Row) => {
    const c = wholeLine(src, x.from, x.tail);
    return c.from <= x.from && src[c.to - 1] === '\n' && lineStart(src, x.from) === c.from ? c : null;
  };
  const one = lineOf(a);
  const two = lineOf(b);
  // Two rows on lines of their own, side by side: one line moves and the other stays untouched.
  if (one && two && one.to === two.from && a.ended && b.ended)
    return [
      { from: one.from, to: one.from, insert: src.slice(two.from, two.to) },
      { from: two.from, to: two.to, insert: '' },
    ];
  const [x, y] = [content(src, a), content(src, b)];
  return [{ from: a.from, to: contentEnd(a), insert: y }, { from: b.from, to: contentEnd(b), insert: x }, ...(b.ended ? [] : endLast(t))];
}

const COLUMN_LIST = 'The column list of this table uses something that can only be changed in the code.';

function editSpec(src: string, t: Table, edit: (items: Item[], find: (c: number) => number) => void): TextChange[] {
  const was = src.slice(t.spec.from, t.spec.to);
  const flat = expandStars(was);
  const items = readSpec(flat)!;
  const find = (c: number) => items.findIndex((x, i) => x.kind === 'col' && items.slice(0, i).filter((y) => y.kind === 'col').length === c);
  edit(items, find);
  const now = items.map((x) => x.text).join('');
  return now === flat.replace(/\s+/g, '') || now === flat ? [] : smallest(t.spec.from, was, now);
}

/** Moves the numbers in \cmidrule{2-3} and \cline{2-3} along with the columns. */
function shiftRules(src: string, t: Table, c: number, by: 1 | -1): TextChange[] {
  const out: TextChange[] = [];
  for (const r of t.rules.flat()) {
    if (r.name !== 'cmidrule' && r.name !== 'cline') continue;
    const m = /\{\s*(\d+)\s*-\s*(\d+)\s*\}$/.exec(r.text);
    if (!m) continue;
    let [a, b] = [Number(m[1]), Number(m[2])];
    if (by > 0) {
      if (a - 1 >= c) a++;
      if (b - 1 >= c) b++;
    } else {
      if (a - 1 > c) a--;
      if (b - 1 >= c) b--;
    }
    if (b < a) out.push(wholeLine(src, r.from, r.to));
    else out.push(...smallest(r.from + m.index, m[0], `{${a}-${b}}`));
  }
  return out;
}

/** A new column before column `c`; `c` may be one past the last. */
export function addColumn(src: string, t: Table, c: number): Edit {
  if (!t.columns) return COLUMN_LIST;
  const out: TextChange[] = [];
  for (const row of t.rows) {
    const last = row.cells[row.cells.length - 1];
    const cell = cellAt(t, t.rows.indexOf(row), c);
    if (cell && cell.col < c) {
      const { from, to } = cell.merged!.count;
      out.push({ from, to, insert: String(cell.span + 1) });
    } else if (cell) out.push(c === 0 ? { from: cell.from, to: cell.from, insert: '& ' } : { from: cell.raw.from, to: cell.raw.from, insert: ' &' });
    else if (last.col + last.span === c && c === t.width) out.push({ from: last.to, to: last.to, insert: ' &' });
  }
  const every = t.bars.every(Boolean);
  out.push(
    ...editSpec(src, t, (items, find) => {
      const near = items[find(Math.min(c, t.width - 1))];
      const col: Item = { kind: 'col', text: /^[lcr]$/.test(near.letter) ? near.letter : 'l', letter: 'l', at: 0 };
      const bar: Item = { kind: 'bar', text: '|', letter: '', at: 0 };
      if (c < t.width) items.splice(find(c), 0, col, ...(every ? [bar] : []));
      else items.splice(find(c - 1) + 1, 0, ...(every ? [bar] : []), col);
    }),
    ...shiftRules(src, t, c, 1),
  );
  return out;
}

export function deleteColumn(src: string, t: Table, c: number): Edit {
  if (!t.columns) return COLUMN_LIST;
  if (t.width < 2) return 'A table keeps at least one column. Delete the whole table in the code.';
  const out: TextChange[] = [];
  t.rows.forEach((row, r) => {
    const cell = cellAt(t, r, c);
    if (!cell) return;
    if (cell.span > 1) {
      const { from, to } = cell.merged!.count;
      out.push({ from, to, insert: String(cell.span - 1) });
      return;
    }
    const i = row.cells.indexOf(cell);
    const next = row.cells[i + 1];
    if (!i && !next) {
      if (cell.to > cell.from) out.push({ from: cell.from, to: cell.to, insert: '' });
      return;
    }
    const range = !i
      ? { from: cell.from, to: next.raw.from + (src[next.raw.from] === ' ' ? 1 : 0) }
      : next
        ? { from: cell.raw.from - 1, to: next.raw.from - 1 }
        : { from: Math.max(row.cells[i - 1].to, row.cells[i - 1].raw.from), to: Math.max(cell.to, cell.raw.from) };
    // A comment around the cell stays, so only the text and one & go.
    if (/(^|[^\\])%/.test(src.slice(range.from, range.to).replace(src.slice(cell.from, cell.to), ''))) {
      const and = i ? cell.raw.from - 1 : next.raw.from - 1;
      out.push({ from: and, to: and + 1, insert: '' });
      if (cell.to > cell.from) out.push({ from: cell.from, to: cell.to, insert: '' });
    } else out.push({ ...range, insert: '' });
  });
  const every = t.bars.every(Boolean);
  out.push(
    ...editSpec(src, t, (items, find) => {
      const i = find(c);
      items.splice(i, every ? 2 : 1);
    }),
    ...shiftRules(src, t, c, -1),
    ...endLast(t),
  );
  return out;
}

export function moveColumn(src: string, t: Table, c: number, by: 1 | -1): Edit {
  if (!t.columns) return COLUMN_LIST;
  const a = Math.min(c, c + by);
  const b = a + 1;
  if (a < 0) return 'This is the first column already.';
  if (b >= t.width) return 'This is the last column already.';
  const out: TextChange[] = [];
  for (let r = 0; r < t.rows.length; r++) {
    const x = cellAt(t, r, a);
    const y = cellAt(t, r, b);
    if (x && x === y && x.span === 2) continue;
    if ((x && x.span > 1) || (y && y.span > 1)) return `Row ${r + 1} has merged cells in the way. Split them first.`;
    const [p, q] = [x ? src.slice(x.from, x.to) : '', y ? src.slice(y.from, y.to) : ''];
    if (p === q) continue;
    const whole = (cell: Cell, text: string) =>
      cell.to > cell.from ? [{ from: cell.from, to: cell.to, insert: text }] : fill(src, { ...cell, text: '', merged: null, inner: cell }, text);
    if (x) out.push(...whole(x, q));
    if (y) out.push(...whole(y, p));
    else out.push(...setCell(src, t, r, b, p));
  }
  out.push(
    ...editSpec(src, t, (items, find) => {
      const [i, j] = [find(a), find(b)];
      [items[i], items[j]] = [items[j], items[i]];
    }),
    ...endLast(t),
  );
  return out;
}

export function setAlign(src: string, t: Table, r: number, c: number, align: Align): Edit {
  const cell = cellAt(t, r, c);
  if (cell?.merged) {
    const spec = src.slice(cell.merged.spec.from, cell.merged.spec.to);
    const at = spec.search(/[lcr]/);
    if (!/^[|\s]*[lcr][|\s]*$/.test(spec)) return `This merged cell has the type ${spec}, which can only be changed in the code.`;
    return smallest(cell.merged.spec.from + at, spec[at], LETTER[align]);
  }
  if (!t.columns) return COLUMN_LIST;
  if (t.columns[c].fixed) return `This column has the type ${t.columns[c].text}, which can only be changed in the code.`;
  return editSpec(src, t, (items, find) => {
    const x = items[find(c)];
    x.text = x.text.slice(0, x.at) + LETTER[align] + x.text.slice(x.at + 1);
  });
}

/** Joins a cell with the one to its right. */
export function merge(src: string, t: Table, r: number, c: number): Edit {
  const cell = cellAt(t, r, c);
  if (!cell) return 'There is nothing to merge here yet.';
  const row = t.rows[r];
  const next = row.cells[row.cells.indexOf(cell) + 1];
  const span = cell.span + (next?.span ?? 1);
  if (cell.col + span > t.width) return 'There is no cell to the right to merge with.';
  const out: TextChange[] = [];
  const more = next ? src.slice(next.inner.from, next.inner.to) : '';
  const joined = [cell.text, more].filter(Boolean).join(' ');
  const text = cell.text && more ? ` ${more}` : more;
  if (cell.merged) {
    out.push({ ...cell.merged.count, insert: String(span) });
    if (text) out.push({ from: cell.inner.to, to: cell.inner.to, insert: text });
    if (next) out.push(cut(cell.to, next));
    return out;
  }
  const spec = `${cell.col === 0 && t.bars[0] ? '|' : ''}c${t.bars[cell.col + span] ? '|' : ''}`;
  const open = `\\multicolumn{${span}}{${spec}}{`;
  if (cell.to > cell.from) {
    const gone = next ? cut(cell.to, next) : { from: cell.to, to: cell.to, insert: '' };
    return [
      { from: cell.from, to: cell.from, insert: open },
      { ...gone, insert: `${text}}` },
    ];
  }
  const gone = next ? cut(cell.raw.from, next) : { from: cell.raw.from, to: cell.raw.from, insert: '' };
  const lead = src[gone.from - 1] === '&' ? ' ' : '';
  return [{ ...gone, insert: `${lead}${open}${joined}}${space(src[gone.to]) ? '' : ' '}` }];

  function cut(from: number, n: Cell): TextChange {
    return { from, to: Math.max(n.to, n.raw.from), insert: '' };
  }
}

export function split(src: string, t: Table, r: number, c: number): Edit {
  const cell = cellAt(t, r, c);
  if (!cell?.merged) return 'This cell is not merged.';
  return [
    { from: cell.from, to: cell.inner.from, insert: '' },
    { from: cell.inner.to, to: cell.to, insert: ' &'.repeat(cell.span - 1) },
  ].filter((x) => x.to > x.from || x.insert);
}

export function setLines(src: string, t: Table, lines: Exclude<Lines, 'custom'>): Edit {
  if (!t.columns) return COLUMN_LIST;
  const out: TextChange[] = [];
  const last = t.rows.length;
  t.rules.forEach((gap, g) => {
    const want = lines === 'all' ? 'hline' : lines === 'none' ? '' : g === 0 ? 'toprule' : g === last ? 'bottomrule' : g === 1 && last > 1 ? 'midrule' : '';
    const have = gap.filter(isLine);
    const drop = gap.filter((r) => (lines === 'none' && /^(cline|cmidrule|hhline)$/.test(r.name)) || (lines === 'all' && r.name === 'hhline'));
    const kept = want ? have[0] : undefined;
    if (kept)
      out.push(
        ...smallest(kept.from + 1, kept.name, want),
        ...(want === 'hline' && kept.to > kept.from + kept.name.length + 1 ? [{ from: kept.from + kept.name.length + 1, to: kept.to, insert: '' }] : []),
      );
    for (const r of [...have.slice(kept ? 1 : 0), ...drop]) out.push(wholeLine(src, r.from, r.to));
    if (!want || kept) return;
    if (g < last) out.push({ from: t.rows[g].from, to: t.rows[g].from, insert: `\\${want}\n${indentOf(src, t.rows[g].from)}` });
    else {
      const row = t.rows[last - 1];
      out.push({ from: row.tail, to: row.tail, insert: `${row.ended ? '' : ' \\\\'}\n${indentOf(src, row.from)}\\${want}` });
    }
  });
  out.push(
    ...editSpec(src, t, (items) => {
      const rest = items.filter((x) => x.kind !== 'bar');
      items.splice(0, items.length);
      const bar: Item = { kind: 'bar', text: '|', letter: '', at: 0 };
      if (lines !== 'all') return void items.push(...rest);
      items.push(bar);
      for (const x of rest) items.push(x, ...(x.kind === 'col' ? [bar] : []));
    }),
  );
  // The lines beside a merged cell are in its own column type.
  for (const cell of t.rows.flatMap((r) => r.cells)) {
    if (!cell.merged) continue;
    const spec = src.slice(cell.merged.spec.from, cell.merged.spec.to);
    const bare = spec.replace(/\|/g, '');
    out.push(...smallest(cell.merged.spec.from, spec, lines === 'all' ? `${cell.col ? '' : '|'}${bare}|` : bare));
  }
  return out;
}

// ---------------------------------------------------------------- the float around it
export interface Frame extends Span {
  env: string;
  /** Just past \begin{table}[ht] and a \centering that follows. */
  top: number;
  caption: (Span & { inner: Span; text: string }) | null;
  label: (Span & { name: string }) | null;
  place: Place;
  /** False when the float holds more than one table, so a caption is not this one's alone. */
  alone: boolean;
}

export function frameOf(src: string, t: Table): Frame | null {
  const before = src.slice(Math.max(0, t.from - 5000), t.from);
  const m = [...before.matchAll(/\\begin\{((?:side(?:ways)?|wrap)?table\*?|longtable)\}/g)].pop();
  if (!m) return null;
  const from = Math.max(0, t.from - 5000) + m.index;
  const close = `\\end{${m[1]}}`;
  const end = src.indexOf(close, from);
  if (end < t.to) return null;
  let top = skipArgs(src, from + m[0].length, /wrap/.test(m[1]) ? 2 : 0);
  if (top < 0) return null;
  const centering = /^\s*\\centering(?![A-Za-z])/.exec(src.slice(top, t.from));
  if (centering) top += centering[0].length;
  let caption: Frame['caption'] = null;
  let label: Frame['label'] = null;
  // Outside the tabular only: a \label in a cell is not the table's.
  for (const [a, b] of [
    [from, t.from],
    [t.to, end],
  ]) {
    for (const c of src.slice(a, b).matchAll(/\\(caption|label)\*?(?![A-Za-z])\s*(?=[[{])/g)) {
      const at = a + c.index;
      let open = at + c[0].length;
      if (src[open] === '[') open = closeOf(src, open);
      const stop = open > 0 && src[open] === '{' ? closeOf(src, open) : -1;
      if (stop < 0 || /(^|[^\\])%/.test(src.slice(lineStart(src, at), at))) continue;
      if (c[1] === 'label') label ??= { from: at, to: stop, name: src.slice(open + 1, stop - 1) };
      else caption ??= { from: at, to: stop, inner: { from: open + 1, to: stop - 1 }, text: src.slice(open + 1, stop - 1) };
    }
  }
  const others = src.slice(from, end).match(/\\begin\s*\{(?:tabular\*?|tabularx|subtable)\}/g)?.length ?? 0;
  const rest = src.slice(from, end).match(/\\caption/g)?.length ?? 0;
  return {
    env: m[1],
    from,
    to: end + close.length,
    top,
    caption,
    label,
    place: !caption ? 'none' : caption.from < t.from ? 'above' : 'below',
    alone: others < 2 && rest < 2,
  };
}

const SHARED = 'This float holds more than one table. Change its caption in the code.';

/** The caption and the label right after it, as one piece. */
function captionBlock(src: string, f: Frame): Span {
  const c = f.caption!;
  const between = f.label && f.label.from >= c.to ? src.slice(c.to, f.label.from) : null;
  return { from: c.from, to: between !== null && !between.trim() ? f.label!.to : c.to };
}

export function setCaption(src: string, t: Table, place: Place, text?: string): Edit {
  const f = frameOf(src, t);
  if (f && !f.alone) return SHARED;
  const indent = indentOf(src, t.from);
  if (!f) {
    if (place === 'none') return [];
    const caption = `${indent}\\caption{${text ?? ''}}`;
    const start = lineStart(src, t.from);
    if (src.slice(start, t.from).trim() || src.slice(t.to, lineEnd(src, t.to)).trim())
      return 'This table shares its line with other text, so a caption has to be added in the code.';
    return [
      { from: start, to: start, insert: `\\begin{table}[ht]\n${indent}\\centering\n${place === 'above' ? `${caption}\n` : ''}` },
      { from: t.to, to: t.to, insert: `${place === 'below' ? `\n${caption}` : ''}\n\\end{table}` },
    ];
  }
  if (f.place === place) return text === undefined || !f.caption ? [] : smallest(f.caption.inner.from, f.caption.text, text);
  const out: TextChange[] = [];
  let block = `\\caption{${text ?? ''}}`;
  if (f.caption) {
    const whole = captionBlock(src, f);
    block = src.slice(whole.from, whole.to);
    if (text !== undefined) block = block.replace(f.caption.text, () => text);
    out.push(wholeLine(src, whole.from, whole.to));
  }
  if (place === 'none' && f.label && !out.some((c) => c.from <= f.label!.from && c.to >= f.label!.to)) out.push(wholeLine(src, f.label.from, f.label.to));
  if (place === 'above') {
    const at = lineStart(src, t.from);
    const own = !src.slice(at, t.from).trim();
    out.push(own ? { from: at, to: at, insert: `${indent}${block}\n` } : { from: f.top, to: f.top, insert: `\n${indent}${block}` });
  } else if (place === 'below') {
    const end = lineEnd(src, t.to);
    const own = !src.slice(t.to, end).trim();
    const at = own ? t.to : lineStart(src, f.to - 1);
    out.push(own ? { from: at, to: at, insert: `\n${indent}${block}` } : { from: at, to: at, insert: `${indent}${block}\n` });
  }
  return out;
}

export function setLabel(src: string, t: Table, name: string): Edit {
  const f = frameOf(src, t);
  if (!f?.caption && !f?.label) return 'Add a caption first. The number that a label refers to comes from it.';
  if (!f.alone) return SHARED;
  if (f.label) return name ? smallest(f.label.to - 1 - f.label.name.length, f.label.name, name) : [wholeLine(src, f.label.from, f.label.to)];
  if (!name) return [];
  const c = f.caption!;
  return [{ from: c.to, to: c.to, insert: `\n${indentOf(src, c.from)}\\label{${name}}` }];
}

/** A new table with empty cells. */
export function newTable(rows: number, cols: number, nice: boolean): string {
  const rule = (name: string) => `    \\${nice ? name : 'hline'}\n`;
  const line = `    ${blankRow(cols)}\n`;
  return (
    `\\begin{table}[ht]\n  \\centering\n  \\caption{}\n  \\begin{tabular}{l${'c'.repeat(cols - 1)}}\n${rule('toprule')}${line}` +
    `${rows > 1 ? rule('midrule') + line.repeat(rows - 1) : ''}${rule('bottomrule')}  \\end{tabular}\n\\end{table}\n`
  );
}
