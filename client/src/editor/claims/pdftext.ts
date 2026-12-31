import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { textOfPage } from '../../../../shared/claims/pdf';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** A server takes 5 MB at once, and each line end and quote takes a sign more on the way. */
const MOST_TEXT = 4_000_000;

/** The text of each page of a PDF, line by line. It is read here, and the file goes nowhere. */
export async function pdfText(file: Blob): Promise<string[]> {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, 2000); n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      pages.push(textOfPage(items.filter((i) => 'str' in i)));
      page.cleanup();
    }
    if (new Blob(pages).size > MOST_TEXT) throw new Error('too long');
    return pages;
  } catch (e) {
    if ((e as Error).message === 'too long') throw new Error('This PDF has more text than can be compared here. Choose one with only the pages that you cite.');
    throw new Error((e as Error).name === 'PasswordException' ? 'This PDF has a password' : 'This file could not be read as a PDF');
  } finally {
    void task.destroy();
  }
}
