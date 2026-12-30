import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PageShape, PageWord } from '../../../shared/notelist';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** The words of some pages with their boxes as they are shown, and the shape of every page. */
export async function pageWords(pdf: Uint8Array, pages: number[]): Promise<{ words: PageWord[]; shapes: PageShape[] }> {
  // pdf.js takes the bytes for itself, and the project still needs them.
  const task = pdfjs.getDocument({ data: pdf.slice() });
  try {
    const doc = await task.promise;
    const words: PageWord[] = [];
    const shapes: PageShape[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const [x0, y0, x1, y1] = page.view;
      shapes.push({ width: x1 - x0, height: y1 - y0, turn: page.rotate });
      if (!pages.includes(n)) continue;
      const view = page.getViewport({ scale: 1 });
      for (const i of (await page.getTextContent()).items) {
        if (!('str' in i) || !i.str) continue;
        const [a, b] = i.transform as number[];
        const size = Math.hypot(a, b) || 1;
        // A piece can hold several words. Its letters are taken as equally wide.
        for (const m of i.str.matchAll(/\S+/g)) {
          const along = [m.index, m.index + m[0].length].map((k) => (i.width * k) / i.str.length);
          const corner = (d: number, up: number) =>
            view.convertToViewportPoint(i.transform[4] + (a / size) * d - (b / size) * up, i.transform[5] + (b / size) * d + (a / size) * up) as number[];
          const [p, q] = [corner(along[0], -0.2 * i.height), corner(along[1], 0.75 * i.height)];
          words.push({ page: n, text: m[0], x0: Math.min(p[0], q[0]), y0: Math.min(p[1], q[1]), x1: Math.max(p[0], q[0]), y1: Math.max(p[1], q[1]) });
        }
      }
    }
    return { words, shapes };
  } finally {
    void task.destroy();
  }
}
