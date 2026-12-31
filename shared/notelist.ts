import type { Note, NoteReply, Spot } from './notes.js';
import type { OutlineEntry } from './outline.js';
import { foldText, indexOf, locate, type Flow } from './pagetext.js';
import { bareName, readable } from './people.js';
import { foliosOf, pageName } from './folios.js';
import { plainTex } from './letter.js';
import type { PdfBox } from './synctex.js';

/** The comments and suggestions of a paper to take along: as Markdown, and on the pages of the PDF itself. */

const day = (at: number) => {
  const d = new Date(at);
  const months = 'January February March April May June July August September October November December'.split(' ');
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const said = (m: { body?: string; names?: Record<string, string> }) => readable(m.body ?? '', (id) => m.names?.[id]);
const one = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, most: number) => (s.length > most ? `${s.slice(0, most - 1).trimEnd()}…` : s);

/** What a suggestion would do, in words. */
export function change(n: Note): string[] {
  const shown = (s = '') => s.trim() || (s && 'a space');
  const [out, into] = [shown(n.deleted), shown(n.inserted)];
  if (out && into) return [`Replace: ${out}`, `With: ${into}`];
  return out ? [`Take out: ${out}`] : [`Add: ${into}`];
}

/** The heading that a note stands under. */
function under(n: Note, outline: OutlineEntry[]): OutlineEntry | null {
  let at: OutlineEntry | null = null;
  let before: OutlineEntry | null = null;
  let met = false;
  for (const o of outline) {
    if (o.kind !== 'section') continue;
    if (o.file === n.file) {
      met = true;
      if (n.line !== null && o.line <= n.line) at = o;
    } else if (!met) before = o;
  }
  // A file that starts with text belongs to the last heading of the file before it.
  return at ?? (met ? before : null);
}
const heading = (o: OutlineEntry) => [o.number, o.title].filter(Boolean).join(' ');

// ---------------------------------------------------------------- Markdown
const escaped = (s: string) => s.replace(/([\\`*_[\]<>#|])/g, '\\$1');

export function notesMarkdown(name: string, notes: Note[], outline: OutlineEntry[]): string {
  const out = [`# Notes on ${escaped(one(name))}`];
  const count = (k: Note['kind'], word: string) => {
    const n = notes.filter((x) => x.kind === k).length;
    return n ? [`${n} ${word}${n === 1 ? '' : 's'}`] : [];
  };
  out.push([...count('comment', 'comment'), ...count('suggestion', 'suggestion')].join(' and ') || 'There are no open notes.');
  const code = (s: string) => {
    const fence = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    return `${fence}latex\n${s}\n${fence}`;
  };
  // Typed text stays as it was typed, except where it would turn into a heading or a list of its own.
  const text = (s: string) =>
    s
      .trim()
      .replace(/^(\s*)([#>]|[-+*]\s|\d+[.)]\s)/gm, '$1\\$2')
      .replace(/</g, '&lt;');
  let file: string | null | undefined;
  let section: OutlineEntry | null | undefined;
  for (const n of notes) {
    if (n.file !== file) {
      file = n.file;
      section = undefined;
      out.push(file === null ? '## The whole paper' : `## ${escaped(file)}`);
    }
    const s = file === null ? null : under(n, outline);
    if (s !== section && s) out.push(`### ${escaped(heading(s))}`);
    section = s;
    const page = n.boxes[0]?.page;
    const where = [page && `page ${page}`, n.line !== null && `line ${n.line}`].filter(Boolean).join(', ');
    out.push(`**${escaped(n.user.name)}**, ${day(n.at)}${where ? `, ${where}` : ''}${n.resolved ? ', resolved' : ''}`);
    if (n.kind === 'comment' && n.quote) out.push(`> ${escaped(clip(one(n.quote), 600))}`);
    if (n.kind === 'suggestion') {
      if (n.deleted) out.push(n.inserted ? 'Replace' : 'Take out', code(n.deleted));
      if (n.inserted) out.push(n.deleted ? 'with' : 'Add', code(n.inserted));
    } else out.push(text(said(n)));
    for (const r of n.replies ?? []) out.push(`**${escaped(r.user.name)}** answered on ${day(r.at)}:`, text(said(r)));
  }
  return `${out.join('\n\n')}\n`;
}

// ---------------------------------------------------------------- the exact words on a page
/** A word of the PDF, in points from the top left of the page as it is shown. */
export interface PageWord {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export type Quad = Omit<PageWord, 'text'>;
const asQuad = (b: PdfBox): Quad => ({ page: b.page, x0: b.h, y0: b.v - b.height, x1: b.h + b.width, y1: b.v });

/** Marks the words of a note among those of its lines, one box for each line. `guess` is where they are likely to stand. */
export function markWords(all: PageWord[], boxes: PdfBox[], words: string, guess: PdfBox[]): Quad[] {
  const rough = (guess.length ? guess : boxes).map(asQuad);
  if (foldText(words).length < 3) return shortWord(all, boxes, words, rough) ?? rough;
  return byLine(lettersOf(all, boxes, words, rough) ?? []) ?? rough;
}

const within = (w: PageWord, b: PdfBox) => {
  const [x, y] = [(w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2];
  return b.page === w.page && x > b.h - 3 && x < b.h + b.width + 3 && y < b.v + 2 && y > b.v - b.height - 3;
};
/** A word of one or two letters, such as dT in a formula: only where it stands alone in its lines, the one nearest to its place. */
function shortWord(all: PageWord[], boxes: PdfBox[], word: string, rough: Quad[]): Quad[] | null {
  const want = word.trim();
  const spots = all
    .filter((w) => boxes.some((b) => within(w, b)))
    .flatMap((w) =>
      [...w.text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => {
        const x = (i: number) => w.x0 + ((w.x1 - w.x0) * i) / w.text.length;
        return { text: m[0], at: { page: w.page, x0: x(m.index), x1: x(m.index + m[0].length), y0: w.y0, y1: w.y1 } };
      }),
    );
  const exact = spots.filter((s) => s.text === want);
  const list = exact.length ? exact : spots.filter((s) => foldText(s.text) === foldText(want));
  const [first] = rough;
  const far = (q: Quad) => Math.abs((q.x0 + q.x1 - first.x0 - first.x1) / 2) + Math.abs(q.y1 - first.y1) * 3 + (q.page === first.page ? 0 : 1e6);
  const best = list.sort((a, b) => far(a.at) - far(b.at))[0];
  return best ? [best.at] : null;
}

/** The spot on the page where words were taken out, as a box without width. `gap` counts the letters of `words` before it. */
export function markGap(all: PageWord[], boxes: PdfBox[], words: string, gap: number, guess: PdfBox[]): Quad | null {
  const rough = (guess.length ? guess : boxes).map(asQuad);
  const letters = lettersOf(all, boxes, words, rough);
  if (!letters) return rough[0] ? { ...rough[0], x1: rough[0].x0 } : null;
  let left = gap;
  let at: Quad | undefined;
  for (const l of letters) {
    if (left <= 0) break;
    left -= foldText(l.text).length;
    at = l;
  }
  // Between two words the mark stands in the middle of the space.
  const next = letters[at ? letters.indexOf(at as Letter) + 1 : 0];
  const same = at && next && next.page === at.page && next.x0 >= at.x1 && next.x0 - at.x1 < 20;
  const x = !at ? next.x0 - 1 : same ? (at.x1 + next.x0) / 2 : at.x1 + 1;
  const { page, y0, y1 } = at ?? next;
  return { page, x0: x, x1: x, y0, y1 };
}

type Letter = PageWord;
function lettersOf(all: PageWord[], boxes: PdfBox[], words: string, rough: Quad[]): Letter[] | null {
  if (!words || !rough.length) return null;
  const inside = all.filter((w) => boxes.some((b) => within(w, b)));
  // SyncTeX doesn't know about text that a package turned on its side, so the rest of the page is worth a look.
  return found(inside, words, rough[0], 0) ?? found(all, words, rough[0], 0.95);
}

/** The letters of the words that fit, those nearest to `first`. */
function found(inside: PageWord[], words: string, first: Quad, least: number): Letter[] | null {
  const at: [word: number, from: number, to: number][] = [];
  let text = '';
  let near = 0;
  let far = Infinity;
  inside.forEach((w, i) => {
    const d = w.page === first.page ? Math.abs(w.y0 - first.y0) * 20 + Math.abs(w.x0 - first.x0) : Infinity;
    if (d < far) [near, far] = [text.length, d];
    for (let k = 0; k < w.text.length; k++) at.push([i, k / w.text.length, (k + 1) / w.text.length]);
    at.push([i, 1, 1]);
    text += `${w.text} `;
  });
  const places = Array.from({ length: text.length }, (_, i) => i);
  const flow: Flow = { text, from: places, to: places.map((i) => i + 1), soft: places.map(() => false), gap: places.map(() => null) };
  const hit = locate(indexOf(flow), { quote: words, near, reach: Infinity });
  if (!hit || hit.sure < least) return null;
  const out: Letter[] = [];
  for (let i = hit.from; i < hit.to; i++) {
    const [n, a, b] = at[i];
    const w = inside[n];
    if (a !== b) out.push({ page: w.page, text: text[i], x0: w.x0 + (w.x1 - w.x0) * a, y0: w.y0, x1: w.x0 + (w.x1 - w.x0) * b, y1: w.y1 });
  }
  return out.length ? out : null;
}

/** One box for the letters of each line. */
function byLine(letters: Letter[]): Quad[] | null {
  const out: Quad[] = [];
  for (const { text: _text, ...q } of letters) {
    const last = out.at(-1);
    // A formula goes up and down within its line. A step back to the left is a new one.
    const line = last && last.page === q.page && q.x0 >= last.x0 - 1 && Math.min(last.y1, q.y1) - Math.max(last.y0, q.y0) > (q.y1 - q.y0) * 0.3;
    if (line) Object.assign(last, { x1: Math.max(last.x1, q.x1), y0: Math.min(last.y0, q.y0), y1: Math.max(last.y1, q.y1) });
    else out.push(q);
  }
  return out.length ? out : null;
}

export interface PageShape {
  width: number;
  height: number;
  /** How far a viewer turns the page, clockwise. */
  turn: number;
}
/** A box in the coordinates of the page as it is shown. SyncTeX counts on the page as TeX made it. */
export function turned(b: PdfBox, s: PageShape | undefined): PdfBox {
  if (!s?.turn) return b;
  const point = (x: number, y: number) => (s.turn === 90 ? [s.height - y, x] : s.turn === 180 ? [s.width - x, s.height - y] : [y, s.width - x]);
  const [p, q] = [point(b.h, b.v - b.height), point(b.h + b.width, b.v)];
  const [x0, x1, y0, y1] = [Math.min(p[0], q[0]), Math.max(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[1], q[1])];
  return { page: b.page, h: x0, v: y1, width: x1 - x0, height: y1 - y0 };
}
export function turnedSpot(p: Spot | undefined, s: PageShape | undefined): Spot | undefined {
  if (!p) return undefined;
  const { h, v } = turned({ page: p.page, h: p.x, v: p.y, width: 0, height: 0 }, s);
  return { page: p.page, x: h, y: v };
}

// ---------------------------------------------------------------- the PDF
/** Text of any language as a PDF string. Broken into lines, since TeX takes no line without end. */
export function pdfString(s: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return `<${hex.replace(/.{160}(?=.)/g, '$&\n')}>`;
}
const pdfDate = (at: number) => `(D:${new Date(at).toISOString().replace(/\D/g, '').slice(0, 14)}Z)`;
const COLORS = { comment: '1 0.84 0.3', add: '0.55 0.87 0.55', drop: '1 0.62 0.58' };

/** All that a note says, for the little window beside its highlight. */
function told(n: Note, most: number): string {
  const parts = [n.kind === 'suggestion' ? change(n).join('\n') : said(n)];
  for (const r of n.replies ?? []) parts.push(`${bareName(r.user.name)}, ${day(r.at)}:\n${said(r)}`);
  return clip(parts.join('\n\n'), most);
}

export interface Marked {
  note: Note;
  /** The words of the note, one box for each line. */
  quads: Quad[];
  /** Where the lines of the note stand, to put its number beside them. */
  lines?: Quad[];
  /** In place of the words: the spot where a suggestion takes something out. */
  gap?: Quad | null;
  /** In place of the words: a point that someone chose where there are none. `x0` and `x1` are the edges of the text beside it. */
  spot?: Quad & { x: number };
}

/** A line of text with the words right before and after it: TeX's box of a caption starts behind "Figure 1:". */
function wholeRow(q: Quad, words: PageWord[]): Quad {
  const row = words.filter((w) => w.page === q.page && Math.min(w.y1, q.y1) - Math.max(w.y0, q.y0) > (w.y1 - w.y0) / 2).sort((a, b) => a.x0 - b.x0);
  let [x0, x1] = [q.x0, q.x1];
  // Less than the space between two columns.
  for (const w of row.toReversed()) if (w.x0 < x0 && x0 - w.x1 < 7) x0 = w.x0;
  for (const w of row) if (w.x1 > x1 && w.x0 - x1 < 7) x1 = w.x1;
  return { ...q, x0, x1 };
}

/** Finds the places of a note on the pages. Boxes and words are those of the page as it is shown. */
export function markNote(note: Note, words: PageWord[], boxes: PdfBox[], guess: PdfBox[], spot: Spot | undefined = note.spot): Marked {
  if (!boxes.length) return { note, quads: [] };
  if (spot) {
    const row = words.filter((w) => w.page === spot.page);
    const [x0, x1] = [Math.min(...row.map((w) => w.x0)), Math.max(...row.map((w) => w.x1))];
    return {
      note,
      quads: [],
      spot: { page: spot.page, x: spot.x, y0: spot.y, y1: spot.y, x0: row.length ? x0 : spot.x - 6, x1: row.length ? x1 : spot.x + 6 },
    };
  }
  const lines = boxes.map((b) => wholeRow(asQuad(b), words));
  // A comment that has no words of its own here gets a bar beside its first line. Marked words would be taken for the ones it is about.
  if (note.kind === 'comment' && !note.words && note.quote) return { note, lines, quads: [{ ...lines[0], x0: lines[0].x0 - 6, x1: lines[0].x0 - 3 }] };
  // What stays is left alone, so that nobody takes it for what should go.
  const gap = note.kind === 'suggestion' && !note.inserted && note.gap !== undefined ? markGap(words, boxes, note.words, note.gap, guess) : null;
  // Where nothing can read the words of the page, a guess would mark the ones next to them. The whole line is right.
  if (!gap && !words.length) return { note, lines, quads: lines };
  return gap ? { note, lines, gap, quads: [] } : { note, lines, quads: markWords(words, boxes, note.words, guess) };
}
export interface PdfInput {
  name: string;
  /** The file name of the finished PDF, which lies beside this document. */
  pdf: string;
  pages: number;
  /** How wide the pages are, for the numbers in their margins. */
  width: number;
  /** The paper of the list. */
  a4: boolean;
  marked: Marked[];
  outline: OutlineEntry[];
  /** Only these pages, and the notes on them. */
  range?: { from: number; to: number };
  /** A finished list with this many pages, when the letters need fonts that pdfTeX doesn't have. */
  list?: { pdf: string; pages: number };
  at: number;
}

const bp = (n: number) => n.toFixed(2);

function annotation(m: Marked, quads: Quad[], again: boolean, most: number): string {
  const n = m.note;
  const [x0, y0] = [Math.min(...quads.map((q) => q.x0)), Math.min(...quads.map((q) => q.y0))];
  const [x1, y1] = [Math.max(...quads.map((q) => q.x1)), Math.max(...quads.map((q) => q.y1))];
  const points = quads.map((q) => `${bp(q.x0)} \\up{${bp(q.y0)}} ${bp(q.x1)} \\up{${bp(q.y0)}} ${bp(q.x0)} \\up{${bp(q.y1)}} ${bp(q.x1)} \\up{${bp(q.y1)}}`);
  const color = n.kind === 'comment' ? COLORS.comment : m.gap ? COLORS.drop : COLORS.add;
  return `\\note{${bp(x0)}}{${bp(y0)}}{${bp(x1 - x0)}}{${bp(y1 - y0)}}{/Subtype /Highlight /QuadPoints [${points.join('\n')}] /C [${color}]${about(n, most, again)}}`;
}

/** A thin stroke with a foot under it, drawn on the page itself since many programs leave such marks out when they print. */
const stroke = (q: Quad) => `\\ink{${bp(q.x0)}}{${bp(q.y1)}}{0.8 0.1 0.1 rg -0.5 -1 1 ${bp(q.y1 - q.y0 + 1)} re f -2.6 -3.4 m 2.6 -3.4 l 0 0.6 l f}`;

/** A pin: a yellow dot with a dark edge around the point. */
function pin(q: Quad & { x: number }): string {
  const [r, k] = [3.4, 1.9];
  const round = `${-r} 0 m ${-r} ${k} ${-k} ${r} 0 ${r} c ${k} ${r} ${r} ${k} ${r} 0 c ${r} ${-k} ${k} ${-r} 0 ${-r} c ${-k} ${-r} ${-r} ${-k} ${-r} 0 c b`;
  return `\\ink{${bp(q.x)}}{${bp(q.y0)}}{1 0.78 0.1 rg 0.42 0.31 0 RG 1 w ${round}}`;
}

/** Numbers in the margin, left or right of the column. Those of one line stand side by side. */
function margin(places: { n: number; at: Quad }[], width: number): string[] {
  const sides = { left: [] as { x: number; y: number; ns: number[] }[], right: [] as { x: number; y: number; ns: number[] }[] };
  for (const { n, at } of places.toSorted((a, b) => a.at.y1 - b.at.y1 || a.n - b.n)) {
    // In a paper with two columns the numbers of the second one go to its right.
    const side = (at.x0 + at.x1) / 2 > width / 2 && at.x0 > width * 0.4 ? 'right' : 'left';
    const row = sides[side].findLast((r) => at.y1 - r.y < 7 && Math.abs(r.x - (side === 'left' ? at.x0 : at.x1)) < 60);
    if (row) row.ns.push(n);
    else sides[side].push({ x: side === 'left' ? at.x0 : at.x1, y: at.y1, ns: [n] });
  }
  const say = (side: 'left' | 'right', dx: number) =>
    sides[side].map((r) => `\\${side}number{${bp(Math.max(2, Math.min(width - 2, r.x + dx)))}}{${bp(r.y - 2)}}{${r.ns.join(', ')}}`);
  return [...say('left', -8), ...say('right', 8)];
}
const about = (n: Note, most: number, again = false) =>
  ` /F 4 /T ${pdfString(bareName(n.user.name))} /Subj (${n.kind === 'comment' ? 'Comment' : 'Suggestion'}) /CreationDate ${pdfDate(n.at)} /M ${pdfDate(n.at)}
/Contents ${pdfString(again ? 'Goes on from the page before.' : told(n, most))}`;

/** The outline of the paper as bookmarks, since a page that is put into another document leaves them behind. */
function bookmarks(outline: OutlineEntry[], { from, to }: { from: number; to: number }): string[] {
  const list = outline.filter((o) => o.kind === 'section' && o.page !== null && o.page >= from && o.page <= to).slice(0, 2000);
  return list.map((o, i) => {
    let kids = 0;
    let child = Infinity;
    for (const x of list.slice(i + 1)) {
      if (x.level <= o.level) break;
      if (x.level <= child) (kids++, (child = x.level));
    }
    return `\\pdfoutline goto page ${o.page! - from + 1} {/Fit} count ${-kids} {${pdfString(heading(o).replace(/\$/g, ''))}}`;
  });
}

/** One line above the list, for the marks on the pages before it. */
const LEGEND =
  '\\legend{The number in the margin is the number in this list. Yellow marks a comment, a yellow dot one on a figure, green what a suggestion adds, and a red stroke the spot where one takes something out.}';

/** How the list says something. `tex` turns plain text into LaTeX. */
export function listBody(
  input: Pick<PdfInput, 'name' | 'marked' | 'outline' | 'at' | 'pages' | 'range'>,
  links: boolean,
  tex: (s: string) => string = plainTex,
): string {
  const lines = (s: string) =>
    clip(s.trim(), 20_000)
      .split(/\n+/)
      .map((l) => tex(one(l)))
      .join('\\par\n');
  const out = [`\\title{Notes on ${tex(one(input.name))}}{${tex(day(input.at))}}`];
  out.push(LEGEND);
  const folios = foliosOf(input.outline, input.pages);
  const first = input.range?.from ?? 1;
  let page: number | null | undefined;
  for (const [i, { note: n, quads, gap, spot }] of input.marked.entries()) {
    const at = (spot ?? gap ?? quads[0])?.page ?? null;
    if (at !== page) {
      page = at;
      const name = at === null ? (n.file === null ? 'The whole paper' : 'Not on a page') : pageName(folios, at);
      out.push(`\\group{${at !== null && links ? `\\pagelink{${at - first + 1}}{${name}}` : name}}`);
    }
    const s = n.file === null ? null : under(n, input.outline);
    out.push(`\\who{${i + 1}}{${tex(bareName(n.user.name))}}{${day(n.at)}${s ? `, ${tex(clip(heading(s).replace(/\$/g, ''), 80))}` : ''}}`);
    if (n.kind === 'comment' && n.quote) out.push(`\\passage{${tex(clip(one(n.quote), 400))}}`);
    if (n.kind === 'suggestion')
      out.push(
        change(n)
          .map((c) => `\\body{${lines(clip(c, 3000))}}`)
          .join('\n'),
      );
    else out.push(`\\body{${lines(said(n))}}`);
    for (const r of n.replies ?? []) out.push(`\\answer{${tex(bareName(r.user.name))}}{${day(r.at)}}{${lines(said(r as NoteReply))}}`);
  }
  return out.join('\n');
}

/** How the list looks, the same for every program that sets it. */
export const LIST_STYLE = `\\setlength{\\parindent}{0pt}
\\setlength{\\parskip}{3pt}
\\emergencystretch=3em
\\tolerance=2000
\\raggedbottom
\\pagestyle{empty}
\\renewcommand{\\title}[2]{{\\Large\\bfseries #1\\par}{\\small #2\\par}}
\\newcommand{\\group}[1]{\\par\\pagebreak[2]\\bigskip{\\large\\bfseries #1\\par}\\nobreak}
\\newcommand{\\legend}[1]{{\\small #1\\par}}
\\newcommand{\\who}[3]{\\par\\pagebreak[1]\\medskip\\textbf{#1\\quad #2}, {\\small #3}\\par\\nobreak}
\\newcommand{\\passage}[1]{{\\leftskip=1em\\itshape #1\\par}\\nobreak}
\\newcommand{\\body}[1]{{#1\\par}}
\\newcommand{\\answer}[3]{{\\leftskip=2em\\textbf{#1}, {\\small #2}\\par\\nobreak #3\\par}}`;

/** The notes that stand on some pages, for a print of one chapter. */
export const onPages = (marked: Marked[], { from, to }: { from: number; to: number }) =>
  marked.filter((m) => {
    const page = (m.spot ?? m.gap ?? m.quads[0])?.page;
    return page !== undefined && page >= from && page <= to;
  });

/** "12-30" as a range of sheets. Null without one, or when it says something else. */
export function rangeOf(q: unknown): { from: number; to: number } | null {
  const m = /^(\d{1,5})-(\d{1,5})$/.exec(String(q ?? ''));
  const [from, to] = [Number(m?.[1]), Number(m?.[2])];
  return m && from >= 1 && to >= from ? { from, to } : null;
}

/** A document that puts the finished pages, whatever made them, into a new PDF with the notes as highlights and a list at the end. */
export function annotatedTex(input: PdfInput): string {
  const range = input.range ?? { from: 1, to: input.pages };
  const onPage = new Map<number, string[]>();
  const put = (page: number, s: string) => onPage.set(page, [...(onPage.get(page) ?? []), s]);
  let papers = 0;
  // TeX holds a whole page in its memory, so the more notes there are, the less each can say there. The list has the rest.
  const most = Math.min(30_000, Math.max(1500, Math.round(600_000 / Math.max(1, input.marked.length))));
  const numbers = new Map<number, { n: number; at: Quad }[]>();
  for (const [k, m] of input.marked.entries()) {
    if (m.spot) {
      const { page, x, y0, x0, x1 } = m.spot;
      put(page, pin(m.spot));
      const box = { page, x0: x - 5, x1: x + 5, y0: y0 - 5, y1: y0 + 5 };
      put(page, annotation(m, [box], false, most));
      // The number stands in the margin that is nearer.
      const right = x > input.width / 2;
      put(page, `\\${right ? 'right' : 'left'}number{${bp(right ? Math.min(input.width - 2, x1 + 8) : Math.max(2, x0 - 8))}}{${bp(y0 + 2)}}{${k + 1}}`);
      continue;
    }
    // The stroke itself says nothing in a viewer, so a narrow box over it opens the note.
    const quads = m.gap ? [{ ...m.gap, x0: m.gap.x0 - 1.5, x1: m.gap.x0 + 1.5 }] : m.quads;
    const pages = [...new Set(quads.map((q) => q.page))].filter((p) => p >= 1 && p <= input.pages);
    pages.forEach((p, i) => {
      put(
        p,
        annotation(
          m,
          quads.filter((q) => q.page === p),
          i > 0,
          most,
        ),
      );
      if (m.gap) put(p, stroke(m.gap));
      const first = quads.find((q) => q.page === p)!;
      // Beside the line, and not beside the words in it.
      const line = m.lines?.find((l) => l.page === p && first.y1 > l.y0 - 1 && first.y0 < l.y1 + 1 && first.x0 >= l.x0 - 3 && first.x1 <= l.x1 + 3);
      numbers.set(p, [...(numbers.get(p) ?? []), { n: k + 1, at: { ...first, x0: line?.x0 ?? first.x0, x1: line?.x1 ?? first.x1 } }]);
    });
    // A comment on the whole paper is a small note in the corner of the first page.
    if (m.note.file === null) {
      const x = 12 + 40 * papers++;
      put(1, `\\note{${bp(x)}}{12.00}{20.00}{20.00}{/Subtype /Text /Name /Comment /C [${COLORS.comment}]${about(m.note, most)}}`);
      put(1, `\\rightnumber{${bp(x + 28)}}{25.00}{${k + 1}}`);
    }
  }
  for (const [p, list] of numbers) for (const line of margin(list, input.width)) put(p, line);
  const pages = Array.from({ length: range.to - range.from + 1 }, (_, i) => i + range.from).map(
    (n) => `\\sheet{${input.pdf}}{${n}}{${(onPage.get(n) ?? []).join('\n')}}`,
  );
  const list = input.list
    ? Array.from({ length: input.list.pages }, (_, i) => `\\sheet{${input.list!.pdf}}{${i + 1}}{}`).join('\n')
    : `\\pdfpagewidth=\\paperwidth \\pdfpageheight=\\paperheight\n${listBody(input, true)}`;
  return `\\pdfminorversion=7
\\pdfinclusioncopyfonts=1
\\pdfsuppresswarningpagegroup=1
\\documentclass[10pt]{article}
\\usepackage[T1]{fontenc}
\\usepackage[utf8]{inputenc}
\\usepackage[${input.a4 ? 'a4paper' : 'letterpaper'},margin=54bp]{geometry}
\\usepackage{amssymb}
\\usepackage{color}
\\makeatletter
% Places count from the top of a page, and a PDF counts from its bottom.
\\def\\up#1{\\strip@pt\\dimexpr0.99626401\\dimen0-#1pt\\relax}
\\long\\def\\note#1#2#3#4#5{\\vbox to 0pt{\\kern #2bp\\hbox to 0pt{\\kern #1bp\\pdfannot width #3bp height 0pt depth #4bp {#5}\\hss}\\vss}}
\\def\\ink#1#2#3{\\vbox to 0pt{\\kern #2bp\\hbox to 0pt{\\kern #1bp\\pdfliteral{q #3 Q}\\hss}\\vss}}
\\def\\number@at#1#2#3{\\vbox to 0pt{\\kern #2bp\\hbox to 0pt{\\kern #1bp\\vbox to 0pt{\\vss\\hbox{#3}}\\hss}\\vss}}
\\def\\number@is#1{\\usefont{OT1}{cmss}{bx}{n}\\fontsize{7}{8}\\selectfont\\color[rgb]{0.1,0.2,0.6}#1}
\\def\\leftnumber#1#2#3{\\number@at{#1}{#2}{\\llap{\\number@is{#3}}}}
\\def\\rightnumber#1#2#3{\\number@at{#1}{#2}{\\number@is{#3}}}
\\long\\def\\sheet#1#2#3{\\begingroup
  \\pdfximage page #2 mediabox {#1}%
  \\setbox0=\\hbox{\\pdfrefximage\\pdflastximage}%
  \\pdfpagewidth=\\wd0 \\pdfpageheight=\\dimexpr\\ht0+\\dp0\\relax
  \\dimen0=\\pdfpageheight
  \\setbox1=\\vbox to 0pt{\\offinterlineskip\\hbox to 0pt{\\box0\\hss}\\vss}%
  \\setbox2=\\vbox to 0pt{\\offinterlineskip #3\\vss}%
  \\hoffset=-1in \\voffset=-1in
  \\shipout\\vbox{\\offinterlineskip\\box1\\box2}%
\\endgroup}
\\makeatother
\\newcommand{\\pagelink}[2]{\\leavevmode\\pdfstartlink attr {/Border [0 0 0]} goto page #1 {/Fit}#2\\pdfendlink}
${LIST_STYLE}
\\begin{document}
${bookmarks(input.outline, range).join('\n')}
${pages.join('\n')}
${input.marked.length ? list : ''}
\\end{document}
`;
}
