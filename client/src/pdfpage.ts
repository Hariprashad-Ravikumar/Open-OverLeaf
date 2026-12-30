import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** The first page of a PDF, drawn at this width. */
export async function firstPage(url: string, width: number): Promise<HTMLCanvasElement> {
  const task = pdfjs.getDocument({ url });
  try {
    const page = await (await task.promise).getPage(1);
    const canvas = document.createElement('canvas');
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
    return canvas;
  } finally {
    void task.destroy();
  }
}
