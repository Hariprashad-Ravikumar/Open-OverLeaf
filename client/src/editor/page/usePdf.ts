import { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PageSize } from './geometry';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface Pdf {
  doc: pdfjs.PDFDocumentProxy;
  sizes: PageSize[];
}

/** Opens a PDF. The one before stays until the next is ready, so the pages never blink. */
export function usePdf(url: string | null): { pdf: Pdf | null; error: string | null } {
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useRef<pdfjs.PDFDocumentLoadingTask | null>(null);
  useEffect(() => {
    if (!url) return;
    let off = false;
    const task = pdfjs.getDocument({ url });
    task.promise
      .then(async (doc) => {
        const sizes: PageSize[] = [];
        for (let i = 1; i <= doc.numPages && !off; i++) {
          const { width, height } = (await doc.getPage(i)).getViewport({ scale: 1 });
          sizes.push({ width, height });
        }
        if (off) return void task.destroy();
        const old = open.current;
        open.current = task;
        setError(null);
        setPdf({ doc, sizes });
        // Frees the one before once React has swapped it out.
        setTimeout(() => old?.destroy(), 1000);
      })
      .catch((e) => off || setError(String(e?.message ?? e)));
    return () => {
      off = true;
    };
  }, [url]);
  useEffect(() => () => void open.current?.destroy(), []);
  return { pdf, error };
}

/** Draws a page. What a package put there for the screen only, like hyperref's colored boxes, stays out. */
export async function drawPage(page: pdfjs.PDFPageProxy, canvas: HTMLCanvasElement, scale: number, started?: (stop: () => void) => void) {
  const viewport = page.getViewport({ scale });
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  const others = (await page.getAnnotations()).some((a) => a.subtype !== 'Link');
  const task = page.render({
    canvas,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    // Highlights and stamps that belong on the paper are the ones that print.
    ...(others ? { intent: 'print' } : { annotationMode: pdfjs.AnnotationMode.DISABLE }),
  });
  started?.(() => task.cancel());
  await task.promise;
}
