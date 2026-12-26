import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Icon } from '../components/ui';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfBox {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

interface Props {
  url: string | null;
  downloadUrl: string;
  highlight: { boxes: PdfBox[]; nonce: number } | null;
  onBackward: (page: number, x: number, y: number) => void;
  dark: boolean;
}

interface PageSize {
  width: number;
  height: number;
}

type Zoom = 'width' | 'page' | number;

export function PdfViewer({ url, downloadUrl, highlight, onBackward, dark }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [zoom, setZoom] = useState<Zoom>(() => {
    const z = localStorage.getItem('recto.pdfZoom');
    return z === null ? 'width' : z === 'width' || z === 'page' ? z : Number(z);
  });
  const [width, setWidth] = useState(600);
  const [height, setHeight] = useState(800);
  const [current, setCurrent] = useState(1);
  const [invert, setInvert] = useState(() => localStorage.getItem('recto.pdfInvert') === '1');
  const [error, setError] = useState<string | null>(null);
  const keepScroll = useRef<{ ratio: number; left: number } | null>(null);
  const flash = useRef<{ boxes: PdfBox[]; until: number } | null>(null);
  const taskRef = useRef<pdfjs.PDFDocumentLoadingTask | null>(null);

  useEffect(() => {
    localStorage.setItem('recto.pdfZoom', String(zoom));
  }, [zoom]);

  // Track the panel size for "fit width".
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      setHeight(el.clientHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load a new PDF, keeping the reading position.
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const task = pdfjs.getDocument({ url });
    task.promise
      .then(async (d) => {
        if (cancelled) return void task.destroy();
        const s: PageSize[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const p = await d.getPage(i);
          const vp = p.getViewport({ scale: 1 });
          s.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) return void task.destroy();
        const el = scroller.current;
        if (el && el.scrollHeight > 0) keepScroll.current = { ratio: el.scrollTop / el.scrollHeight, left: el.scrollLeft };
        setError(null);
        const old = taskRef.current;
        taskRef.current = task;
        setDoc(d);
        // Free the previous document once React has swapped it out.
        setTimeout(() => old?.destroy(), 1000);
        setSizes(s);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message ?? e));
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => () => void taskRef.current?.destroy(), []);

  const scale = (() => {
    const maxW = Math.max(...sizes.map((s) => s.width), 1);
    if (zoom === 'width') return Math.max(0.3, (width - 32) / maxW);
    if (zoom === 'page') {
      const maxH = Math.max(...sizes.map((s) => s.height), 1);
      return Math.max(0.2, Math.min((width - 32) / maxW, (height - 24) / maxH));
    }
    return zoom;
  })();

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && keepScroll.current) {
      el.scrollTop = keepScroll.current.ratio * el.scrollHeight;
      el.scrollLeft = keepScroll.current.left;
      keepScroll.current = null;
    }
  }, [sizes]);

  // Forward search: scroll to the box and flash it.
  useEffect(() => {
    if (!highlight?.boxes.length || !scroller.current) return;
    const b = highlight.boxes[0];
    const pageEl = scroller.current.querySelector<HTMLElement>(`[data-page="${b.page}"]`);
    if (!pageEl) return;
    const top = pageEl.offsetTop + (b.v - b.height) * scale - scroller.current.clientHeight / 3;
    scroller.current.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    flash.current = { boxes: highlight.boxes, until: Date.now() + 2200 };
    window.dispatchEvent(new Event('recto:pdf-flash'));
  }, [highlight?.nonce]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    const pages = el.querySelectorAll<HTMLElement>('[data-page]');
    for (const p of pages) {
      if (p.offsetTop + p.offsetHeight > mid) {
        setCurrent(Number(p.dataset.page));
        break;
      }
    }
  }, []);

  const zoomBy = (f: number) => setZoom(Math.min(5, Math.max(0.25, Math.round(scale * f * 100) / 100)));

  const goPage = (n: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (el && scroller.current) scroller.current.scrollTo({ top: el.offsetTop - 8 });
  };

  return (
    <div className={`pdf-viewer ${dark && invert ? 'inverted' : ''}`}>
      <div className="pdf-toolbar">
        <div className="pdf-pages">
          <input
            aria-label="Page"
            value={current}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n >= 1 && n <= sizes.length) goPage(n);
            }}
          />
          <span className="muted">/ {sizes.length || 0}</span>
        </div>
        <div className="spacer" />
        <button className="icon-btn" onClick={() => zoomBy(1 / 1.15)} title="Zoom out" aria-label="Zoom out">
          <Icon name="zoomOut" />
        </button>
        <span className="zoom-label">{Math.round(scale * 100)}%</span>
        <button className="icon-btn" onClick={() => zoomBy(1.15)} title="Zoom in" aria-label="Zoom in">
          <Icon name="zoomIn" />
        </button>
        <button
          className={`icon-btn ${zoom === 'width' ? 'on' : ''}`}
          onClick={() => setZoom(zoom === 'width' ? 'page' : 'width')}
          title={zoom === 'width' ? 'Fit page' : 'Fit width'}
          aria-label="Fit"
        >
          <Icon name="fit" />
        </button>
        {dark && (
          <button
            className={`icon-btn ${invert ? 'on' : ''}`}
            onClick={() => {
              localStorage.setItem('recto.pdfInvert', invert ? '0' : '1');
              setInvert(!invert);
            }}
            title="Dark PDF"
            aria-label="Dark PDF"
          >
            <Icon name="moon" />
          </button>
        )}
        <a className="icon-btn" href={downloadUrl} title="Download PDF" aria-label="Download PDF">
          <Icon name="download" />
        </a>
      </div>
      <div className="pdf-scroll" ref={scroller} onScroll={onScroll}>
        {error && <div className="pdf-empty">Could not show the PDF: {error}</div>}
        {!url && !error && (
          <div className="pdf-empty">
            <Icon name="pdf" size={40} />
            <p>Compile to see your document here.</p>
            <p className="muted small">Ctrl+Enter or Cmd+Enter compiles. Double-click the PDF to jump to the source.</p>
          </div>
        )}
        {doc &&
          sizes.map((s, i) => (
            <PdfPage key={i} doc={doc} num={i + 1} size={s} scale={scale} root={scroller} flash={flash} onDoubleClick={(x, y) => onBackward(i + 1, x, y)} />
          ))}
      </div>
    </div>
  );
}

function PdfPage({
  doc,
  num,
  size,
  scale,
  root,
  flash,
  onDoubleClick,
}: {
  doc: pdfjs.PDFDocumentProxy;
  num: number;
  size: PageSize;
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
  flash: React.RefObject<{ boxes: PdfBox[]; until: number } | null>;
  onDoubleClick: (x: number, y: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [marks, setMarks] = useState<PdfBox[]>([]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { root: root.current, rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const on = () => {
      const f = flash.current;
      if (!f) return;
      const mine = f.boxes.filter((b) => b.page === num);
      setMarks(mine);
      if (mine.length) setTimeout(() => setMarks([]), Math.max(0, f.until - Date.now()));
    };
    window.addEventListener('recto:pdf-flash', on);
    return () => window.removeEventListener('recto:pdf-flash', on);
  }, [num]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: ReturnType<pdfjs.PDFPageProxy['render']> | null = null;
    let textLayer: pdfjs.TextLayer | null = null;
    (async () => {
      const page = await doc.getPage(num);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      // Draw into an offscreen canvas first so the old page stays visible until the new one is ready.
      const off = document.createElement('canvas');
      off.width = Math.floor(viewport.width * dpr);
      off.height = Math.floor(viewport.height * dpr);
      renderTask = page.render({ canvas: off, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
      try {
        await renderTask.promise;
      } catch {
        return;
      }
      if (cancelled || !canvasRef.current) return;
      const c = canvasRef.current;
      c.width = off.width;
      c.height = off.height;
      c.getContext('2d')!.drawImage(off, 0, 0);
      if (textRef.current) {
        textRef.current.replaceChildren();
        textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textRef.current, viewport });
        await textLayer.render().catch(() => {});
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [visible, scale, doc, num]);

  return (
    <div
      className="pdf-page"
      data-page={num}
      ref={ref}
      style={{ width: size.width * scale, height: size.height * scale, ['--total-scale-factor' as string]: scale }}
      onDoubleClick={(e) => {
        const rect = ref.current!.getBoundingClientRect();
        onDoubleClick((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
      }}
    >
      <canvas ref={canvasRef} style={{ width: size.width * scale, height: size.height * scale }} />
      <div className="textLayer" ref={textRef} />
      {marks.map((b, i) => (
        <div
          key={i}
          className="synctex-mark"
          style={{
            left: b.h * scale - 2,
            top: (b.v - b.height) * scale - 2,
            width: Math.max(b.width * scale, 20) + 4,
            height: Math.max(b.height * scale, 10) + 4,
          }}
        />
      ))}
    </div>
  );
}
