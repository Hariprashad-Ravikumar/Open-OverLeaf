import type { PdfBox } from '../editor/PdfViewer';

/**
 * Reads the SyncTeX file that pdfTeX writes next to a PDF: which box on the page came from which
 * line of which file. Positions come out as PDF points from the top left of the page.
 */

interface Box {
  file: number;
  line: number;
  h: number;
  v: number;
  width: number;
  height: number;
  depth: number;
}
interface Spot {
  file: number;
  line: number;
  h: number;
  v: number;
  box: Box | null;
}
export interface Sync {
  files: Map<number, string>;
  pages: Map<number, { boxes: Box[]; spots: Spot[] }>;
}

/** Scaled points to PDF points. */
const BP = 72 / 72.27 / 65536;

export function parseSync(text: string): Sync {
  const files = new Map<number, string>();
  const pages: Sync['pages'] = new Map();
  let page: { boxes: Box[]; spots: Spot[] } | null = null;
  let open: (Box | null)[] = [];
  let unit = 1;
  const offset = { x: 0, y: 0 };
  // The last vertical position, since `=` stands for "the same as before".
  let v = 0;
  for (const line of text.split('\n')) {
    const c = line[0];
    if (c === 'I' && line.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(line);
      if (m) files.set(Number(m[1]), m[2].replace(/^\/work\//, '').replace(/^(\.\/)+/, ''));
    } else if (!page) {
      const m = /^(Unit|X Offset|Y Offset):(-?\d+)/.exec(line);
      if (m?.[1] === 'Unit') unit = Number(m[2]) || 1;
      else if (m) offset[m[1] === 'X Offset' ? 'x' : 'y'] = Number(m[2]);
      if (c === '{') {
        page = { boxes: [], spots: [] };
        pages.set(Number(line.slice(1)), page);
        open = [];
      }
    } else if (c === '{') {
      page = { boxes: [], spots: [] };
      pages.set(Number(line.slice(1)), page);
      open = [];
    } else if (c === '}') page = null;
    else if (c === ']' || c === ')') open.pop();
    else if ('[(hvxkg$'.includes(c)) {
      const m = /^.(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+|=)(?::(-?\d+)(?:,(-?\d+|=),(-?\d+))?)?/.exec(line);
      if (!m) {
        if (c === '[' || c === '(') open.push(null);
        continue;
      }
      if (m[4] !== '=') v = Number(m[4]);
      const at = { file: Number(m[1]), line: Number(m[2]), h: Number(m[3]) * unit * BP + offset.x * BP, v: v * unit * BP + offset.y * BP };
      if ('[(hv'.includes(c)) {
        const size = (s?: string) => Number(s === '=' ? 0 : (s ?? 0)) * unit * BP;
        const box: Box = { ...at, width: size(m[5]), height: size(m[6]), depth: size(m[7]) };
        if (c === '(') page.boxes.push(box);
        if (c === '[' || c === '(') open.push(c === '(' ? box : (open.at(-1) ?? null));
        if (c === 'h') page.spots.push({ ...at, box: open.at(-1) ?? null });
      } else page.spots.push({ ...at, box: open.at(-1) ?? null });
    }
  }
  return { files, pages };
}

const toPdfBox = (page: number, b: Box): PdfBox => ({ page, h: b.h, v: b.v + b.depth, width: b.width, height: b.height + b.depth });

/** Where a line of a file ended up. If TeX left no trace of that line, the nearest one that has is used. */
export function sourceToPdf(sync: Sync, file: string, line: number): PdfBox[] {
  const ids = new Set([...sync.files].filter(([, name]) => name === file).map(([id]) => id));
  let best = Infinity;
  let found: { page: number; box: Box }[] = [];
  for (const [page, { spots }] of sync.pages)
    for (const s of spots) {
      if (!ids.has(s.file) || !s.box || s.box.width <= 0) continue;
      // A paragraph is set when it ends, so a later line is a better guess than an earlier one.
      const far = s.line >= line ? (s.line - line) * 2 : (line - s.line) * 2 + 1;
      if (far > best || far > 60) continue;
      if (far < best) found = [];
      best = far;
      if (!found.some((f) => f.box === s.box)) found.push({ page, box: s.box });
    }
  return found.slice(0, 20).map((f) => toPdfBox(f.page, f.box));
}

/** The file and line that made what is at a point on a page. */
export function pdfToSource(sync: Sync, page: number, x: number, y: number): { file: string; line: number } | null {
  const p = sync.pages.get(page);
  if (!p) return null;
  const apart = (b: Box) =>
    Math.hypot(Math.max(b.h - x, 0, x - b.h - b.width), Math.max(b.v - b.height - y, 0, y - b.v - b.depth)) + (b.width * (b.height + b.depth)) / 1e9;
  let box: Box | null = null;
  for (const b of p.boxes) if (sync.files.has(b.file) && p.spots.some((s) => s.box === b) && (!box || apart(b) < apart(box))) box = b;
  if (!box) return null;
  const spots = p.spots.filter((s) => s.box === box);
  const near = spots.reduce((a, b) => (Math.abs(b.h - x) < Math.abs(a.h - x) ? b : a));
  const file = sync.files.get(near.file);
  return file && !file.startsWith('/') ? { file, line: near.line } : null;
}
