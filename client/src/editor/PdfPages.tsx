import { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Icon } from '../components/ui';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** The pages of a PDF, one below the other and as wide as the place they are in. For looking only. */
export function PdfPages({ data }: { data: Blob }) {
  const box = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<{ pdf: pdfjs.PDFDocumentProxy; shapes: number[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let off = false;
    let task: pdfjs.PDFDocumentLoadingTask | null = null;
    setDoc(null);
    setFailed(false);
    (async () => {
      const bytes = new Uint8Array(await data.arrayBuffer());
      if (off) return;
      task = pdfjs.getDocument({ data: bytes });
      const pdf = await task.promise;
      const shapes: number[] = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const { width, height } = (await pdf.getPage(n)).getViewport({ scale: 1 });
        shapes.push(width / height);
      }
      if (!off) setDoc({ pdf, shapes });
    })().catch(() => off || setFailed(true));
    return () => {
      off = true;
      void task?.destroy();
    };
  }, [data]);

  useEffect(() => {
    const see = new ResizeObserver(() => setWidth(box.current?.clientWidth ?? 0));
    see.observe(box.current!);
    return () => see.disconnect();
  }, []);

  return (
    <div className="pages" ref={box}>
      {failed && (
        <div className="empty">
          <Icon name="alert" size={28} />
          <b>The PDF could not be shown</b>
          <p>Download it to read it in another program.</p>
        </div>
      )}
      {doc?.shapes.map((shape, i) => (
        <Page key={i} pdf={doc.pdf} number={i + 1} shape={shape} width={width} />
      ))}
    </div>
  );
}

function Page({ pdf, number, shape, width }: { pdf: pdfjs.PDFDocumentProxy; number: number; shape: number; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const see = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: '800px 0px' });
    see.observe(canvas.current!);
    return () => see.disconnect();
  }, []);
  useEffect(() => {
    if (!near || !width) return;
    let task: ReturnType<pdfjs.PDFPageProxy['render']> | null = null;
    let off = false;
    void pdf
      .getPage(number)
      .then(async (page) => {
        if (off) return;
        // As sharp as the screen, for the width that the style sheet gives the page.
        const wide = canvas.current!.clientWidth * Math.min(window.devicePixelRatio || 1, 3);
        const viewport = page.getViewport({ scale: wide / page.getViewport({ scale: 1 }).width });
        const drawn = Object.assign(document.createElement('canvas'), { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
        task = page.render({ canvas: drawn, viewport });
        await task.promise;
        if (off || !canvas.current) return;
        Object.assign(canvas.current, { width: drawn.width, height: drawn.height });
        canvas.current.getContext('2d')!.drawImage(drawn, 0, 0);
      })
      .catch(() => {
        // The window changed size, or the page scrolled away. The next round draws it.
      });
    return () => {
      off = true;
      task?.cancel();
    };
  }, [near, width, pdf, number]);
  return <canvas ref={canvas} role="img" aria-label={`Page ${number}`} style={{ aspectRatio: String(shape) }} />;
}
