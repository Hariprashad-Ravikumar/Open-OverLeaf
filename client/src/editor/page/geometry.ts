import type { NoteBox } from '../notes/model';

export interface PageSize {
  width: number;
  height: number;
}
export type Zoom = 'width' | 'page' | number;

/** Space above the first page, and between pages. styles/page.css uses the same. */
export const PAGE_TOP = 16;
export const PAGE_GAP = 16;

/** How large a page is drawn. `max` keeps a page that fits the width from growing beyond a good size for reading. */
export function scaleFor(zoom: Zoom, sizes: PageSize[], width: number, height: number, max = Infinity): number {
  const w = Math.max(...sizes.map((s) => s.width), 1);
  if (zoom === 'width') return Math.max(0.3, Math.min(width, max) / w);
  if (zoom === 'page') return Math.max(0.2, Math.min(width / w, (height - PAGE_TOP * 2) / Math.max(...sizes.map((s) => s.height), 1)));
  return zoom;
}

/** Where each page starts, in pixels from the top of the first page's sheet. */
export function pageTops(sizes: PageSize[], scale: number): number[] {
  let top = 0;
  return sizes.map((s) => {
    const mine = top;
    top += s.height * scale + PAGE_GAP;
    return mine;
  });
}

/** Where a note's words start, on the same measure. Null when the PDF doesn't have the place. */
export function boxTop(boxes: NoteBox[] | undefined, tops: number[], scale: number): number | null {
  const b = boxes?.[0];
  const top = b && tops[b.page - 1];
  return b && top !== undefined ? top + (b.v - b.height) * scale : null;
}

/** Where a note stands in the PDF: its first line, or a small box around the point that was chosen on a figure. */
export function noteBox(n: { boxes?: NoteBox[]; spot?: { page: number; x: number; y: number } }): NoteBox | undefined {
  return n.spot ? { page: n.spot.page, h: n.spot.x - 6, v: n.spot.y + 6, width: 12, height: 12 } : n.boxes?.[0];
}

/** Only addresses that a link in a paper has any business with. */
export function safeLink(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

/** The page a key or a click leads to while presenting. Null leaves. Undefined is a key for something else. */
export function presentStep(key: string, page: number, count: number): number | null | undefined {
  const to = (n: number) => Math.max(1, Math.min(count, n));
  if (key === 'Escape') return null;
  if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'click'].includes(key)) return to(page + 1);
  if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key)) return to(page - 1);
  if (key === 'Home') return 1;
  if (key === 'End') return count;
  return undefined;
}

/** Where a bar of some width goes that belongs to words at `want`, so that all of it stays on the page. */
export const keepOn = (want: number, width: number, page: number, edge = 8) => Math.max(edge, Math.min(want, page - width - edge));

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** The smallest box under a point: a mark on one word wins over a mark on its paragraph. */
export function under<T extends Box>(boxes: T[], x: number, y: number): T | null {
  let best: T | null = null;
  for (const b of boxes)
    if (x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height && (!best || b.width * b.height < best.width * best.height)) best = b;
  return best;
}

/** The room beside the pages for notes. It gives way a little, and it goes before a page becomes smaller than it is on paper. */
export const columnFor = (width: number) => (width >= 960 ? 324 : width >= 920 ? 292 : 0);
