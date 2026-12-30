import { toast, toastError } from '../../components/ui';

let frame: HTMLIFrameElement | null = null;

/** What a server answered in place of a PDF, as a sentence. */
function refusal(doc: Document | null): string | null {
  if (!doc || !/json/.test(doc.contentType)) return null;
  try {
    return String(JSON.parse(doc.body.textContent ?? '').error);
  } catch {
    return 'That did not work. Try again.';
  }
}

/**
 * Prints a PDF and not the page around it: the browser opens it out of sight and prints that. A phone or a tablet prints only
 * what is on screen, so there it opens in a tab of its own.
 */
export async function printPdf(url: string) {
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  if (touch) {
    if (window.open(url, '_blank')) toast('The PDF opened in a new tab. Print it from there.');
    else toast('The browser kept the new tab closed. Download the PDF and print that.', 'error');
    return;
  }
  let src = url;
  if (__BROWSER_EDITION__) {
    // Only this page can answer the address, so the frame gets the file itself.
    try {
      src = URL.createObjectURL(new Blob([await (await fetch(url)).arrayBuffer()], { type: 'application/pdf' }));
    } catch (e) {
      return toastError(e);
    }
  }
  frame?.remove();
  const f = document.createElement('iframe');
  frame = f;
  f.title = 'The paper, for the printer';
  f.className = 'print-frame';
  f.tabIndex = -1;
  f.setAttribute('aria-hidden', 'true');
  f.onload = () => {
    let doc: Document | null = null;
    try {
      doc = f.contentDocument;
    } catch {
      // The browser's own viewer is closed to this page.
    }
    const said = refusal(doc);
    if (said) return toast(said, 'error');
    try {
      f.contentWindow!.focus();
      f.contentWindow!.print();
    } catch {
      window.open(url, '_blank');
    }
  };
  f.src = src;
  // It stays until the next one: taking it away would close the browser's print window.
  document.body.append(f);
}

/** Whether these keys ask to print. */
export const printKeys = (e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p';
