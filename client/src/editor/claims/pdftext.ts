import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** The text of each page of a PDF, line by line. It is read here, and the file goes nowhere. */
export async function pdfText(file: Blob): Promise<string[]> {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, 2000); n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      pages.push(items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join(''));
      page.cleanup();
    }
    return pages;
  } catch (e) {
    throw new Error((e as Error).name === 'PasswordException' ? 'This PDF has a password' : 'This file could not be read as a PDF');
  } finally {
    void task.destroy();
  }
}
