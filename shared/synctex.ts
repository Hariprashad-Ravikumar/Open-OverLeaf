/**
 * Reads the SyncTeX file that TeX writes next to a PDF: which box on the page came from which
 * line of which file. Positions come out as PDF points from the top left of the page.
 */

export interface PdfBox {
  page: number;
  h: number;
  /** The lower edge. */
  v: number;
  width: number;
  height: number;
}

/** A box of the page, usually one line of text. */
export interface Box {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
  depth: number;
  /** The box around it. */
  outer: Box | null;
  /** Holds a column or something else with lines of its own. */
  holds: boolean;
  /** The line at the top or the bottom that every page has. TeX counts it as whatever line it was reading when the page was full. */
  margin: boolean;
  /** What TeX noted inside it, four numbers each: how far right, the line, the file, and the width when it is a space between words. */
  marks: number[];
}
export interface Sync {
  files: Map<number, string>;
  pages: Map<number, Box[]>;
  /** The boxes of each line of a file, made when they are first asked for. */
  lines: Map<string, Map<number, Box[]>>;
}
const MARK = 4;

/** Scaled points to PDF points. */
const BP = 72 / 72.27 / 65536;

/** Reads the file bit by bit, so that a long thesis doesn't hold up everybody else. It pauses after each page. */
export function* reading(text: string, root = '/work'): Generator<void, Sync> {
  const files = new Map<number, string>();
  const pages: Sync['pages'] = new Map();
  let page = null as Box[] | null;
  let number = 0;
  let open: (Box | null)[] = [];
  let unit = 1;
  const offset = { x: 0, y: 0 };
  // The last vertical position, since `=` stands for "the same as before".
  let v = 0;
  const start = (line: string) => {
    number = Number(line.slice(1));
    pages.set(number, (page = []));
    open = [];
  };
  // On Windows TeX writes C:/papers/main.tex or c:\papers\main.tex, whatever the folder was called when it started.
  const windows = /^[a-z]:[\\/]/i.test(root);
  const slashes = (path: string) => (windows ? path.replaceAll('\\', '/') : path);
  const top = `${slashes(root)}/`;
  const inside = (path: string) => (windows ? path.slice(0, top.length).toLowerCase() === top.toLowerCase() : path.startsWith(top));
  const name = (written: string) => {
    const path = slashes(written);
    return (inside(path) ? path.slice(top.length) : path).replace(/^(\.\/)+/, '').replaceAll('/./', '/');
  };
  for (let from = 0, end = 0; from < text.length; from = end + 1) {
    end = text.indexOf('\n', from);
    if (end < 0) end = text.length;
    const c = text[from];
    if (c === 'I' && text.startsWith('Input:', from)) {
      const m = /^Input:(\d+):(.*)$/.exec(text.slice(from, end));
      if (m) files.set(Number(m[1]), name(m[2]));
    } else if (!page) {
      const line = text.slice(from, end);
      const m = /^(Unit|X Offset|Y Offset):(-?\d+)/.exec(line);
      if (m?.[1] === 'Unit') unit = Number(m[2]) || 1;
      else if (m) offset[m[1] === 'X Offset' ? 'x' : 'y'] = Number(m[2]);
      if (c === '{') start(line);
    } else if (c === '{') start(text.slice(from, end));
    else if (c === '}') {
      page = null;
      yield;
    } else if (c === ']' || c === ')') open.pop();
    else if ('[(hvxkg$'.includes(c)) {
      const m = /^.(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+|=)(?::(-?\d+)(?:,(-?\d+|=),(-?\d+))?)?/.exec(text.slice(from, end));
      if (!m) {
        if (c === '[' || c === '(') open.push(null);
        continue;
      }
      if (m[4] !== '=') v = Number(m[4]);
      const [file, line] = [Number(m[1]), Number(m[2])];
      const h = (Number(m[3]) * unit + offset.x) * BP;
      const inside = open.at(-1) ?? null;
      const size = (s?: string) => Number(s === '=' ? 0 : (s ?? 0)) * unit * BP;
      if (c === '(') {
        const at = { page: number, h, v: (v * unit + offset.y) * BP };
        const box: Box = { ...at, width: size(m[5]), height: size(m[6]), depth: size(m[7]), outer: inside, holds: false, margin: false, marks: [] };
        page.push(box);
        open.push(box);
      } else if (c === '[') {
        open.push(inside);
        if (inside) inside.holds = true;
      } else if (c !== 'v') {
        // pdfTeX and XeTeX write a space between words as a kern with a width, LuaTeX as glue without one.
        const gap = c === 'k' ? size(m[5]) : c === 'g' ? 0.01 : 0;
        // LuaTeX also writes kerns with numbers that stand for nothing.
        if (files.has(file)) inside?.marks.push(h, line, file, gap > 0 ? gap : 0);
      }
    }
  }
  markMargins(pages);
  return { files, pages, lines: new Map() };
}

/** Finds the headers and footers: at the same height on every page, away from the text, and in a header later lines than below it. */
function markMargins(pages: Sync['pages']) {
  const ends = [...pages.values()].map((boxes) => {
    const own = boxes.filter((b) => b.marks.length && b.width > 1);
    let [top, bottom] = [Infinity, -Infinity];
    for (const b of own) [top, bottom] = [Math.min(top, b.v), Math.max(bottom, b.v)];
    return { own, top, bottom };
  });
  const [first, last] = [Math.min(...ends.map((e) => e.top)), Math.max(...ends.map((e) => e.bottom))];
  const lines = (b: Box) => b.marks.filter((_, i) => i % MARK === 1);
  for (const { own, top, bottom } of ends) {
    const rest = own.filter((b) => b.v > top + 1);
    if (Math.abs(top - first) < 1 && rest.every((b) => b.v > top + 16)) {
      const header = own.filter((b) => b.v <= top + 1);
      const at = Math.max(...header.flatMap(lines));
      const same = rest.filter((b) => b.marks[2] === header[0].marks[2]);
      if (same.some((b) => lines(b).some((l) => l < at)) && same.every((b) => lines(b).every((l) => l <= at))) for (const b of header) b.margin = true;
    }
    if (Math.abs(bottom - last) < 1 && own.every((b) => b.v > bottom - 1 || b.v < bottom - 20)) for (const b of own) if (b.v > bottom - 1) b.margin = true;
  }
}

export function parseSync(text: string, root?: string): Sync {
  const steps = reading(text, root);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

const toPdfBox = (b: Box): PdfBox => ({ page: b.page, h: b.h, v: b.v + b.depth, width: b.width, height: b.height + b.depth });

/** Which boxes hold something from which line of a file, in reading order. */
function linesOf(sync: Sync, file: string): Map<number, Box[]> {
  let lines = sync.lines.get(file);
  if (lines) return lines;
  sync.lines.set(file, (lines = new Map()));
  const ids = new Set([...sync.files].filter(([, name]) => name === file).map(([id]) => id));
  if (ids.size)
    for (const boxes of sync.pages.values())
      for (const b of boxes) {
        if (b.width <= 0 || b.margin) continue;
        for (let i = 0; i < b.marks.length; i += MARK) {
          if (!ids.has(b.marks[i + 2])) continue;
          const list = lines.get(b.marks[i + 1]);
          if (!list) lines.set(b.marks[i + 1], [b]);
          else if (list.at(-1) !== b && !list.includes(b)) list.push(b);
        }
      }
  return lines;
}

/** The boxes of a line. If TeX left no trace of that line, those of the nearest one that has. */
function nearLine(sync: Sync, file: string, line: number): Box[] {
  const lines = linesOf(sync, file);
  // A paragraph is set when it ends, so a later line is a better guess than an earlier one.
  for (let far = 0; far <= 60; far++) {
    const found = lines.get(far % 2 ? line - (far - 1) / 2 : line + far / 2);
    if (found) return found;
  }
  return [];
}

/** Where a line of a file ended up. */
export const sourceToPdf = (sync: Sync, file: string, line: number): PdfBox[] => nearLine(sync, file, line).slice(0, 20).map(toPdfBox);

/** The page that a line of a file is on. */
export const pageOfLine = (sync: Sync, file: string, line: number): number | null => nearLine(sync, file, line)[0]?.page ?? null;
/** Every page that has something of a line. TeX finishes the page before while it reads a chapter's heading, and puts that line's name on it. */
export const pagesOfLine = (sync: Sync, file: string, line: number): number[] => [...new Set(nearLine(sync, file, line).map((b) => b.page))];

/** The line of text that a box is part of, for a fraction or a letter in a formula. */
function wholeLine(b: Box): Box {
  while (b.outer && !b.outer.holds && b.outer.width > 0 && b.outer.height + b.outer.depth < 60) b = b.outer;
  return b;
}

/** A place in a file as the PDF knows it: the line, and how far into it by words, from 0 to 1. */
export interface Spot {
  line: number;
  part: number;
  /** How many words the line has. */
  words: number;
}

/** The spaces between words that one line of a file made, in reading order. */
function gapsOf(sync: Sync, file: string, line: number): { box: Box; h: number }[] {
  const out: { box: Box; h: number }[] = [];
  for (const box of linesOf(sync, file).get(line) ?? [])
    for (let i = 0; i < box.marks.length; i += MARK)
      if (box.marks[i + 1] === line && box.marks[i + 3] > 0 && sync.files.get(box.marks[i + 2]) === file) out.push({ box, h: box.marks[i] });
  return out;
}
/** Whether spaces on the page and words in the source tell the same story, so that one can be counted for the other. */
const agree = (gaps: number, words: number) => words > 3 && gaps >= words * 0.7 && gaps <= words * 1.4 + 2;

/** The lines of text on the page that hold a passage, one box each. */
export function passageToPdf(sync: Sync, file: string, from: Spot, to: Spot): PdfBox[] {
  const lines = linesOf(sync, file);
  const out = new Set<Box>();
  for (let line = from.line; line <= Math.min(to.line, from.line + 400); line++) {
    let boxes = (lines.get(line) ?? []).map(wholeLine);
    // A paragraph can be one long line of source. Only the part of it that is meant counts, give or take a line.
    if ((line === from.line || line === to.line) && boxes.length > 2) {
      const gaps = gapsOf(sync, file, line);
      const spot = line === from.line ? from : to;
      if (agree(gaps.length, spot.words)) {
        const rows = [...new Set(boxes)];
        const row = (part: number) => rows.indexOf(wholeLine(gaps[Math.min(gaps.length - 1, Math.floor(part * gaps.length))].box));
        boxes = rows.slice(line === from.line ? Math.max(0, row(from.part) - 1) : 0, line === to.line ? row(to.part) + 2 : undefined);
      }
    }
    for (const b of boxes) out.add(b);
  }
  // The words of a heading, a caption or a footnote all count as its last line.
  if (!out.size) for (const b of nearLine(sync, file, to.line)) out.add(wholeLine(b));
  return [...out].slice(0, 80).map(toPdfBox);
}

/** About where on their lines the words of a passage stand, counted by the spaces between words. For when nothing can read the PDF. */
export function guessWords(sync: Sync, file: string, from: Spot, to: Spot): PdfBox[] {
  const boxes = passageToPdf(sync, file, from, to);
  const edge = (spot: Spot, end: boolean) => {
    const gaps = gapsOf(sync, file, spot.line);
    if (!agree(gaps.length, spot.words)) return null;
    // Before word n there are n spaces of this line, and one that the line above ended with.
    const i = Math.round(spot.part * spot.words) - (end ? 0 : 1) + (gaps.length > spot.words ? 1 : 0);
    const g = gaps[Math.max(0, Math.min(gaps.length - 1, i))];
    return { box: toPdfBox(wholeLine(g.box)), h: i < 0 ? 0 : g.h };
  };
  const [a, b] = [edge(from, false), edge(to, true)];
  const same = (x: PdfBox, y: PdfBox) => x.page === y.page && Math.abs(x.v - y.v) < 0.5 && Math.abs(x.h - y.h) < 0.5;
  const first = a ? boxes.findIndex((x) => same(x, a.box)) : 0;
  const last = b ? boxes.findIndex((x) => same(x, b.box)) : boxes.length - 1;
  if (first < 0 || last < first) return boxes;
  return boxes.slice(first, last + 1).map((x, i, all) => {
    const left = i === 0 && a ? Math.max(x.h, a.h) : x.h;
    const right = i === all.length - 1 && b ? Math.min(x.h + x.width, b.h) : x.h + x.width;
    return right - left > 1 ? { ...x, h: left, width: right - left } : x;
  });
}

/** The box with something from a file that is nearest to a point. `kind` asks for something from one kind of file. */
function boxNear(sync: Sync, page: number, x: number, y: number, kind?: RegExp): Box | null {
  const apart = (b: Box) =>
    Math.hypot(Math.max(b.h - x, 0, x - b.h - b.width), Math.max(b.v - b.height - y, 0, y - b.v - b.depth)) + (b.width * (b.height + b.depth)) / 1e9;
  const wanted = kind && new Set([...sync.files].filter(([, name]) => kind.test(name)).map(([id]) => id));
  let box: Box | null = null;
  let best = kind ? 6 : Infinity;
  for (const b of sync.pages.get(page) ?? []) {
    if (!b.marks.length || (wanted && !b.marks.some((id, i) => i % MARK === 2 && wanted.has(id)))) continue;
    const far = apart(b);
    if (far < best) [box, best] = [b, far];
  }
  return box;
}

/** The lines of one kind of file that made the line of text at a point, those of its spaces if there are any. The nearest comes first. Null when none did. */
export function linesAt(sync: Sync, page: number, x: number, y: number, kind: RegExp): { file: string; lines: number[] } | null {
  let box = boxNear(sync, page, x, y);
  // Between two lines the point is in what holds them, a column for example, which has the line that TeX was at when it was full.
  const line = boxNear(sync, page, x, y, kind);
  if (box && line && (box.height + box.depth < 1 || box.height + box.depth > 2.5 * (line.height + line.depth))) box = line;
  if (!box || box.margin) return null;
  const list: { file: string; line: number; h: number; space: boolean }[] = [];
  for (let i = 0; i < box.marks.length; i += MARK) {
    const file = sync.files.get(box.marks[i + 2]) ?? '';
    // What a class or a package put there says nothing about the paper.
    if (kind.test(file) || !file.startsWith('/')) list.push({ file, line: box.marks[i + 1], h: box.marks[i], space: box.marks[i + 3] > 0 });
  }
  // A paragraph right in front of the list ends there, but its spaces know where they come from.
  const spaces = list.filter((m) => m.space);
  const those = spaces.length ? spaces : list;
  const own = those.filter((m) => kind.test(m.file));
  if (own.length * 2 <= those.length) return null;
  const { file } = own[0];
  own.sort((a, b) => Math.abs(a.h - x) - Math.abs(b.h - x));
  return { file, lines: [...new Set(own.filter((m) => m.file === file).map((m) => m.line))] };
}

/** The file and line that made what is at a point on a page, and how far into the line it is by words. */
export function pdfToSource(sync: Sync, page: number, x: number, y: number): { file: string; line: number; part?: number } | null {
  const box = boxNear(sync, page, x, y);
  if (!box) return null;
  // Marks from a class or a package say nothing about the paper.
  const own = (i: number) => sync.files.get(box.marks[i + 2])?.startsWith('/') === false;
  let at = -1;
  // Spaces know their line. Other marks can have the line where the paragraph ended, so they count when there is nothing else.
  const far = (i: number) => Math.abs(box.marks[i] - x) + (box.marks[i + 3] > 0 ? 0 : 1000);
  for (let i = 0; i < box.marks.length; i += MARK) if (own(i) && (at < 0 || far(i) < far(at))) at = i;
  if (at < 0) return null;
  const file = sync.files.get(box.marks[at + 2])!;
  const line = box.marks[at + 1];
  const gaps = gapsOf(sync, file, line);
  const before = gaps.findLastIndex((g) => g.box === box && g.h <= x + 1);
  const first = gaps.findIndex((g) => g.box === box);
  return gaps.length && first >= 0 ? { file, line, part: (before < 0 ? first : before + 1) / (gaps.length + 1) } : { file, line };
}
