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
}
export interface PagePlace {
  page: number;
  /** From the top of the page, in points. */
  y: number;
}

export async function linksOf(page: PDFPageProxy): Promise<PageLink[]> {
  const view = page.getViewport({ scale: 1 });
  return (await page.getAnnotations()).flatMap((a) => {
    if (a.subtype !== 'Link') return [];
    const href = safeLink(a.url ?? a.unsafeUrl);
    if (!href && !a.dest) return [];
    const [[x1, y1], [x2, y2]] = [view.convertToViewportPoint(a.rect[0], a.rect[1]), view.convertToViewportPoint(a.rect[2], a.rect[3])];
    return [{ left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), href, dest: a.dest }];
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
