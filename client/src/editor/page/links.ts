import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { safeLink } from './geometry';

/** A link on a page: to a place in the PDF, or to an address outside. */
export interface PageLink {
  left: number;
  top: number;
  width: number;
  height: number;
  href: string | null;
  dest: unknown;
  /** The words it covers, such as "[1]". */
  words: string;
}
/** A piece of text as pdf.js reads it from the page. */
export interface TextPiece {
  str: string;
  transform: number[];
  width: number;
}
export interface PagePlace {
  page: number;
  /** From the top of the page, in points. */
  y: number;
}

/** How wide letters are beside each other in the fonts of papers, from narrow to wide. Good enough to tell which word lies where. */
const wide = (c: string) =>
  /[ijl.,;:'|!]/.test(c) ? 28 : /[frst()[\]\s-]/.test(c) ? 36 : /[ceaz\d]/.test(c) ? 47 : /[mwMW]/.test(c) ? 85 : /\p{Lu}/u.test(c) ? 70 : 54;

/** The words in a box of the page, in the PDF's own measure. */
export function wordsIn(pieces: TextPiece[], [x1, y1, x2, y2]: number[]): string {
  const [left, right, low, high] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)];
  const out: string[] = [];
  for (const { str, transform, width } of pieces) {
    const [x, y] = [transform[4], transform[5] + Math.abs(transform[3]) * 0.3];
    if (!str.trim() || !width || y < low || y > high || x > right || x + width < left) continue;
    const all = [...str].reduce((n, c) => n + wide(c), 0);
    let at = x;
    // A word counts when most of it is in the box.
    const inside = [...str.matchAll(/\s+|[([]*[\p{L}\p{N}][\p{L}\p{N}'’.:-]*[\p{L}\p{N}][)\]]*|[([]*[\p{L}\p{N}][)\]]*|./gu)].filter(([word]) => {
      const size = ([...word].reduce((n, c) => n + wide(c), 0) / all) * width;
      const covered = Math.min(right, at + size) - Math.max(left, at);
      at += size;
      return covered > size * 0.5;
    });
    if (inside.length)
      out.push(
        inside
          .map(([word]) => word)
          .join('')
          .trim(),
      );
  }
  return out.filter(Boolean).join(' ').slice(0, 120);
}

export async function linksOf(page: PDFPageProxy, pieces: TextPiece[] = []): Promise<PageLink[]> {
  const view = page.getViewport({ scale: 1 });
  return (await page.getAnnotations()).flatMap((a) => {
    if (a.subtype !== 'Link') return [];
    const href = safeLink(a.url ?? a.unsafeUrl);
    if (!href && !a.dest) return [];
    const [[x1, y1], [x2, y2]] = [view.convertToViewportPoint(a.rect[0], a.rect[1]), view.convertToViewportPoint(a.rect[2], a.rect[3])];
    return [
      {
        left: Math.min(x1, x2),
        top: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
        href,
        dest: a.dest,
        words: wordsIn(pieces, a.rect),
      },
    ];
  });
}

/** Where in the PDF an inside link leads. */
export async function placeOf(doc: PDFDocumentProxy, dest: unknown): Promise<PagePlace | null> {
  const to = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!Array.isArray(to) || !to[0]) return null;
  const page = typeof to[0] === 'number' ? to[0] + 1 : (await doc.getPageIndex(to[0])) + 1;
  const kind = to[1]?.name;
  const top = kind === 'XYZ' ? to[3] : kind === 'FitH' || kind === 'FitBH' ? to[2] : null;
  if (typeof top !== 'number') return { page, y: 0 };
  const view = (await doc.getPage(page)).getViewport({ scale: 1 });
  return { page, y: Math.max(0, view.convertToViewportPoint(0, top)[1]) };
}
