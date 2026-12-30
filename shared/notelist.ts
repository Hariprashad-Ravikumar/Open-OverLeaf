import type { Note, NoteReply } from './notes.js';
import type { OutlineEntry } from './outline.js';
import { indexOf, locate, type Flow } from './pagetext.js';
import { readable } from './people.js';
import { plainTex } from './letter.js';
import type { PdfBox } from './synctex.js';

/** The remarks and suggestions of a paper to take along: as Markdown, and on the pages of the PDF itself. */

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
  const out = [`# Remarks on ${escaped(one(name))}`];
  const count = (k: Note['kind'], word: string) => {
    const n = notes.filter((x) => x.kind === k).length;
    return n ? [`${n} ${word}${n === 1 ? '' : 's'}`] : [];
  };
  out.push([...count('comment', 'remark'), ...count('suggestion', 'suggestion')].join(' and ') || 'There are no open remarks.');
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
  if (!words || !rough.length) return rough;
  const inside = all.filter((w) => {
    const [x, y] = [(w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2];
    return boxes.some((b) => b.page === w.page && x > b.h - 3 && x < b.h + b.width + 3 && y < b.v + 2 && y > b.v - b.height - 3);
  });
  // SyncTeX doesn't know about text that a package turned on its side, so the rest of the page is worth a look.
  return found(inside, words, rough[0], 0) ?? found(all, words, rough[0], 0.95) ?? rough;
}

/** The boxes of the words that fit, those nearest to `first`. */
function found(inside: PageWord[], words: string, first: Quad, least: number): Quad[] | null {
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
  const out: Quad[] = [];
  for (let i = hit.from; i < hit.to; i++) {
    const [n, a, b] = at[i];
    const w = inside[n];
    if (a === b) continue;
    const q = { page: w.page, x0: w.x0 + (w.x1 - w.x0) * a, y0: w.y0, x1: w.x0 + (w.x1 - w.x0) * b, y1: w.y1 };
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
  for (const r of n.replies ?? []) parts.push(`${r.user.name}, ${day(r.at)}:\n${said(r)}`);
  return clip(parts.join('\n\n'), most);
}

export interface Marked {
  note: Note;
  quads: Quad[];
}
export interface PdfInput {
  name: string;
  /** The file name of the finished PDF, which lies beside this document. */
  pdf: string;
  pages: number;
  /** The paper of the list. */
  a4: boolean;
  marked: Marked[];
  outline: OutlineEntry[];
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
  const color = n.kind === 'comment' ? COLORS.comment : n.inserted ? COLORS.add : COLORS.drop;
  return `\\note{${bp(x0)}}{${bp(y0)}}{${bp(x1 - x0)}}{${bp(y1 - y0)}}{/Subtype /Highlight /QuadPoints [${points.join('\n')}] /C [${color}]${about(n, most, again)}}`;
}
const about = (n: Note, most: number, again = false) =>
  ` /F 4 /T ${pdfString(n.user.name)} /Subj (${n.kind === 'comment' ? 'Remark' : 'Suggestion'}) /CreationDate ${pdfDate(n.at)} /M ${pdfDate(n.at)}
/Contents ${pdfString(again ? 'Goes on from the page before.' : told(n, most))}`;

/** The outline of the paper as bookmarks, since a page that is put into another document leaves them behind. */
function bookmarks(outline: OutlineEntry[], pages: number): string[] {
  const list = outline.filter((o) => o.kind === 'section' && o.page !== null && o.page >= 1 && o.page <= pages).slice(0, 2000);
  return list.map((o, i) => {
    let kids = 0;
    let child = Infinity;
    for (const x of list.slice(i + 1)) {
      if (x.level <= o.level) break;
      if (x.level <= child) (kids++, (child = x.level));
    }
    return `\\pdfoutline goto page ${o.page} {/Fit} count ${-kids} {${pdfString(heading(o).replace(/\$/g, ''))}}`;
  });
}

/** How the list says something. `tex` turns plain text into LaTeX. */
export function listBody(input: Pick<PdfInput, 'name' | 'marked' | 'outline' | 'at'>, links: boolean, tex: (s: string) => string = plainTex): string {
  const lines = (s: string) =>
    clip(s.trim(), 20_000)
      .split(/\n+/)
      .map((l) => tex(one(l)))
      .join('\\par\n');
  const out = [`\\title{Remarks on ${tex(one(input.name))}}{${tex(day(input.at))}}`];
  let page: number | null | undefined;
  for (const { note: n, quads } of input.marked) {
    const at = quads[0]?.page ?? null;
    if (at !== page) {
      page = at;
      const name = at === null ? (n.file === null ? 'The whole paper' : 'Not on a page') : `Page ${at}`;
      out.push(`\\group{${at !== null && links ? `\\pagelink{${at}}{${name}}` : name}}`);
    }
    const s = n.file === null ? null : under(n, input.outline);
    out.push(`\\who{${tex(n.user.name)}}{${day(n.at)}${s ? `, ${tex(clip(heading(s).replace(/\$/g, ''), 80))}` : ''}}`);
    if (n.kind === 'comment' && n.quote) out.push(`\\passage{${tex(clip(one(n.quote), 400))}}`);
    if (n.kind === 'suggestion')
      out.push(
        change(n)
          .map((c) => `\\body{${lines(clip(c, 3000))}}`)
          .join('\n'),
      );
    else out.push(`\\body{${lines(said(n))}}`);
    for (const r of n.replies ?? []) out.push(`\\answer{${tex(r.user.name)}}{${day(r.at)}}{${lines(said(r as NoteReply))}}`);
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
\\newcommand{\\who}[2]{\\par\\pagebreak[1]\\medskip\\textbf{#1}, {\\small #2}\\par\\nobreak}
\\newcommand{\\passage}[1]{{\\leftskip=1em\\itshape #1\\par}\\nobreak}
\\newcommand{\\body}[1]{{#1\\par}}
\\newcommand{\\answer}[3]{{\\leftskip=2em\\textbf{#1}, {\\small #2}\\par\\nobreak #3\\par}}`;

/** A document that puts the finished pages, whatever made them, into a new PDF with the notes as highlights and a list at the end. */
export function annotatedTex(input: PdfInput): string {
  const onPage = new Map<number, string[]>();
  const put = (page: number, s: string) => onPage.set(page, [...(onPage.get(page) ?? []), s]);
  let papers = 0;
  // TeX holds a whole page in its memory, so the more notes there are, the less each can say there. The list has the rest.
  const most = Math.min(30_000, Math.max(1500, Math.round(600_000 / Math.max(1, input.marked.length))));
  for (const m of input.marked) {
    const pages = [...new Set(m.quads.map((q) => q.page))].filter((p) => p >= 1 && p <= input.pages);
    pages.forEach((p, i) => {
      put(
        p,
        annotation(
          m,
          m.quads.filter((q) => q.page === p),
          i > 0,
          most,
        ),
      );
    });
    // A remark on the whole paper is a small note in the corner of the first page.
    if (m.note.file === null)
      put(1, `\\note{${bp(12 + 26 * papers++)}}{12.00}{20.00}{20.00}{/Subtype /Text /Name /Comment /C [${COLORS.comment}]${about(m.note, most)}}`);
  }
  const pages = Array.from({ length: input.pages }, (_, i) => `\\sheet{${input.pdf}}{${i + 1}}{${(onPage.get(i + 1) ?? []).join('\n')}}`);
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
\\makeatletter
% Places count from the top of a page, and a PDF counts from its bottom.
\\def\\up#1{\\strip@pt\\dimexpr0.99626401\\dimen0-#1pt\\relax}
\\long\\def\\note#1#2#3#4#5{\\vbox to 0pt{\\kern #2bp\\hbox to 0pt{\\kern #1bp\\pdfannot width #3bp height 0pt depth #4bp {#5}\\hss}\\vss}}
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
${bookmarks(input.outline, input.pages).join('\n')}
${pages.join('\n')}
${input.marked.length ? list : ''}
\\end{document}
`;
}
