import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Icon, Menu, keys } from '../components/ui';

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
  /** Goes first in the toolbar. */
  lead?: ReactNode;
  /** Goes over the pages: a message, or the whole log when `covered`. */
  cover?: ReactNode;
  covered?: boolean;
  /** A new PDF is being made. */
  busy?: boolean;
  /** Gets the first page once per PDF, for the picture on the projects page. */
  onFirstPage?: (canvas: HTMLCanvasElement) => void;
}

interface PageSize {
  width: number;
  height: number;
}

type Zoom = 'width' | 'page' | number;

/** Every place `needle` turns up in the text of a page, as positions in `text`. */
export function findAll(text: string, needle: string): number[] {
  const hay = text.toLowerCase();
  const n = needle.toLowerCase();
  const out: number[] = [];
  for (let i = n ? hay.indexOf(n) : -1; i >= 0; i = hay.indexOf(n, i + n.length)) out.push(i);
  return out;
}

export function PdfViewer({ url, downloadUrl, highlight, onBackward, dark, lead, cover, covered, busy, onFirstPage }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [zoom, setZoom] = useState<Zoom>(() => {
    const z = localStorage.getItem('ool.pdfZoom');
    return z === null ? 'width' : z === 'width' || z === 'page' ? z : Number(z);
  });
  const [width, setWidth] = useState(600);
  const [height, setHeight] = useState(800);
  const [current, setCurrent] = useState(1);
  const [invert, setInvert] = useState(() => localStorage.getItem('ool.pdfInvert') === '1');
  const [error, setError] = useState<string | null>(null);
  const keepScroll = useRef<{ ratio: number; left: number } | null>(null);
  const flash = useRef<{ boxes: PdfBox[]; until: number } | null>(null);
  const taskRef = useRef<pdfjs.PDFDocumentLoadingTask | null>(null);
  const [finding, setFinding] = useState(false);
  const [needle, setNeedle] = useState('');
  const [texts, setTexts] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    localStorage.setItem('ool.pdfZoom', String(zoom));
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
  const shown = useRef(0);
  useEffect(() => {
    if (!highlight?.boxes.length || !scroller.current || shown.current === highlight.nonce) return;
    const b = highlight.boxes[0];
    const pageEl = scroller.current.querySelector<HTMLElement>(`[data-page="${b.page}"]`);
    if (!pageEl) return;
    shown.current = highlight.nonce;
    const top = pageEl.offsetTop + (b.v - b.height) * scale - scroller.current.clientHeight / 3;
    scroller.current.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    flash.current = { boxes: highlight.boxes, until: Date.now() + 2200 };
    window.dispatchEvent(new Event('ool:pdf-flash'));
    // The pages may still have to appear when the PDF was closed.
  }, [highlight?.nonce, sizes]);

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

  // Text of every page, read when someone searches.
  useEffect(() => {
    if (!finding || !doc) return;
    let off = false;
    void (async () => {
      const out: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const c = await page.getTextContent();
        out.push(c.items.reduce((s, x) => ('str' in x ? newLine(s + x.str, x.hasEOL) : s), ''));
        if (off) return;
      }
      setTexts(out);
    })().catch(() => {});
    return () => {
      off = true;
    };
  }, [finding, doc]);
  const q = needle.trim().length > 1 ? needle : '';
  const hits = useMemo(() => (q ? texts.flatMap((t, page) => findAll(t, q).map((_, nth) => ({ page: page + 1, nth }))) : []), [texts, q]);
  useEffect(() => setAt(0), [q]);
  const hit = finding ? hits[Math.min(at, hits.length - 1)] : undefined;
  useEffect(() => {
    if (!hit || !scroller.current) return;
    const el = scroller.current.querySelector<HTMLElement>(`[data-page="${hit.page}"]`);
    if (el) scroller.current.scrollTo({ top: el.offsetTop - 60 });
  }, [hit?.page, hit?.nth, q]);
  const step = (n: number) => hits.length && setAt((i) => (Math.min(i, hits.length - 1) + n + hits.length) % hits.length);
  const openFind = () => {
    setFinding(true);
    setTimeout(() => findInput.current?.select(), 0);
  };

  const zoomBy = (f: number) => setZoom(Math.min(5, Math.max(0.25, Math.round(scale * f * 100) / 100)));

  const goPage = (n: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (el && scroller.current) scroller.current.scrollTo({ top: el.offsetTop - 8 });
  };

  return (
    <div
      className={`pdf-viewer ${dark && invert ? 'inverted' : ''}`}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f' && doc) {
          e.preventDefault();
          openFind();
        }
      }}
    >
      <div className="pdf-toolbar">
        {lead}
        <div className="spacer" />
        {doc && !covered && (
          <>
            <div className="pdf-pages">
              <PageBox current={current} count={sizes.length} onGo={goPage} />
              <span className="muted">of {sizes.length}</span>
            </div>
            <div className="pdf-zoom">
              <button className="icon-btn" onClick={() => zoomBy(1 / 1.15)} title="Zoom out" aria-label="Zoom out">
                <Icon name="zoomOut" />
              </button>
              <Menu
                align="right"
                trigger={(open, isOpen) => (
                  <button className="ghost small zoom-label" onClick={open} title="Zoom" aria-haspopup="menu" aria-expanded={isOpen}>
                    {Math.round(scale * 100)}%
                  </button>
                )}
              >
                {(close) => (
                  <>
                    {(
                      [
                        ['width', 'Fit width'],
                        ['page', 'Fit page'],
                        [0.75, '75%'],
                        [1, '100%'],
                        [1.5, '150%'],
                        [2, '200%'],
                      ] as [Zoom, string][]
                    ).map(([z, label]) => (
                      <button key={label} onClick={() => (close(), setZoom(z))} role="menuitemradio" aria-checked={zoom === z}>
                        {label}
                        {zoom === z && (
                          <span className="menu-note">
                            <Icon name="check" size={14} />
                          </span>
                        )}
                      </button>
                    ))}
                  </>
                )}
              </Menu>
              <button className="icon-btn" onClick={() => zoomBy(1.15)} title="Zoom in" aria-label="Zoom in">
                <Icon name="zoomIn" />
              </button>
            </div>
            <button
              className={`icon-btn pdf-find-btn ${finding ? 'on' : ''}`}
              onClick={() => (finding ? setFinding(false) : openFind())}
              title="Find in the PDF"
              aria-label="Find in the PDF"
              aria-pressed={finding}
            >
              <Icon name="search" />
            </button>
            <Menu
              align="right"
              trigger={(open) => (
                <button className="icon-btn" onClick={open} title="More" aria-label="More for the PDF">
                  <Icon name="more" />
                </button>
              )}
            >
              {(close) => (
                <>
                  <a href={downloadUrl} onClick={close}>
                    <Icon name="download" /> Download PDF
                  </a>
                  <a href={url!} target="_blank" rel="noreferrer" onClick={close}>
                    <Icon name="external" /> Open in a new tab
                  </a>
                  <button onClick={() => (close(), openFind())}>
                    <Icon name="search" /> Find in the PDF
                  </button>
                  {dark && (
                    <button
                      onClick={() => {
                        close();
                        localStorage.setItem('ool.pdfInvert', invert ? '0' : '1');
                        setInvert(!invert);
                      }}
                    >
                      <Icon name={invert ? 'sun' : 'moon'} /> {invert ? 'White pages' : 'Dark pages'}
                    </button>
                  )}
                </>
              )}
            </Menu>
          </>
        )}
      </div>
      {busy && <div className="pdf-progress" aria-hidden />}
      <div className="pdf-stage">
        {cover}
        {finding && !covered && (
          <div className="pdf-find" role="search">
            <Icon name="search" size={14} />
            <input
              ref={findInput}
              value={needle}
              onChange={(e) => setNeedle(e.target.value)}
              placeholder="Find in the PDF"
              aria-label="Find in the PDF"
              onKeyDown={(e) => {
                if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') setFinding(false);
              }}
            />
            <span className="muted small" role="status">
              {q ? (hits.length ? `${Math.min(at, hits.length - 1) + 1} of ${hits.length}` : 'None') : ''}
            </span>
            <button className="icon-btn" onClick={() => step(-1)} disabled={!hits.length} aria-label="Previous match">
              <Icon name="arrowUp" size={14} />
            </button>
            <button className="icon-btn" onClick={() => step(1)} disabled={!hits.length} aria-label="Next match">
              <Icon name="arrowDown" size={14} />
            </button>
            <button className="icon-btn" onClick={() => setFinding(false)} aria-label="Close search">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        <div className="pdf-scroll" ref={scroller} onScroll={onScroll} tabIndex={0} aria-label="PDF pages">
          {error && (
            <div className="empty">
              <Icon name="alert" size={30} />
              <b>The PDF could not be shown</b>
              <p>{error}</p>
            </div>
          )}
          {!url && !error && (
            <div className="empty">
              <Icon name="pdf" size={34} />
              <b>{busy ? 'Making the PDF' : 'No PDF yet'}</b>
              <p>{busy ? 'The first compile takes the longest.' : `Press Compile, or ${keys('Mod+Enter')}.`}</p>
            </div>
          )}
          {url && !doc && !error && <div className="pdf-page skeleton" style={{ width: Math.min(width - 32, 620), aspectRatio: '1 / 1.414' }} />}
          {doc &&
            sizes.map((s, i) => (
              <PdfPage
                key={i}
                doc={doc}
                num={i + 1}
                size={s}
                scale={scale}
                root={scroller}
                flash={flash}
                find={finding ? q : ''}
                active={hit?.page === i + 1 ? hit.nth : -1}
                onDrawn={i === 0 ? onFirstPage : undefined}
                onDoubleClick={(x, y) => onBackward(i + 1, x, y)}
              />
            ))}
        </div>
      </div>
    </div>
  );
}

/** The page number, which can be typed over. */
function PageBox({ current, count, onGo }: { current: number; count: number; onGo: (n: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const go = () => {
    const n = Number(typed);
    if (typed && n >= 1 && n <= count) onGo(Math.round(n));
    setTyped(null);
  };
  return (
    <input
      aria-label="Page"
      inputMode="numeric"
      value={typed ?? current}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={go}
      onKeyDown={(e) => e.key === 'Enter' && (go(), (e.target as HTMLInputElement).blur())}
    />
  );
}

/** Marks the matches in a page's text layer. Browsers without CSS highlights still scroll to the page. */
/** The end of a line separates words, as a space does. Both the search and the marks go by this. */
const newLine = (s: string, end: boolean) => (end && s && !/\s$/.test(s) ? `${s} ` : s);

function markMatches(layer: HTMLElement, page: number, needle: string, active: number) {
  const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const Highlight = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!reg || !Highlight) return null;
  if (!needle) {
    marksByPage.delete(page);
  } else {
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.nodeType !== Node.TEXT_NODE) {
        text = newLine(text, n.nodeName === 'BR');
        continue;
      }
      nodes.push({ node: n as Text, start: text.length });
      text += (n as Text).data;
    }
    const place = (pos: number, end: boolean) => {
      let i = nodes.length - 1;
      while (i > 0 && (end ? nodes[i].start >= pos : nodes[i].start > pos)) i--;
      return { node: nodes[i].node, offset: Math.min(pos - nodes[i].start, nodes[i].node.length) };
    };
    const ranges = findAll(text, needle).map((s) => {
      const a = place(s, false);
      const b = place(s + needle.length, true);
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      return r;
    });
    marksByPage.set(page, { ranges, active });
  }
  const rest: Range[] = [];
  const now: Range[] = [];
  for (const m of marksByPage.values()) m.ranges.forEach((r, i) => (i === m.active ? now : rest).push(r));
  reg.set('pdf-find', new Highlight(...rest));
  reg.set('pdf-find-now', new Highlight(...now));
  return now[0] ?? null;
}
const marksByPage = new Map<number, { ranges: Range[]; active: number }>();

function PdfPage({
  doc,
  num,
  size,
  scale,
  root,
  flash,
  find,
  active,
  onDrawn,
  onDoubleClick,
}: {
  doc: pdfjs.PDFDocumentProxy;
  num: number;
  size: PageSize;
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
  flash: React.RefObject<{ boxes: PdfBox[]; until: number } | null>;
  find: string;
  /** Which match on this page is the current one. */
  active: number;
  onDrawn?: (canvas: HTMLCanvasElement) => void;
  onDoubleClick: (x: number, y: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [marks, setMarks] = useState<PdfBox[]>([]);
  const [textReady, setTextReady] = useState(0);
  const drawn = useRef(onDrawn);
  drawn.current = onDrawn;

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
    window.addEventListener('ool:pdf-flash', on);
    return () => window.removeEventListener('ool:pdf-flash', on);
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
      drawn.current?.(c);
      if (textRef.current) {
        textRef.current.replaceChildren();
        textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textRef.current, viewport });
        await textLayer.render().catch(() => {});
        if (!cancelled) setTextReady((n) => n + 1);
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [visible, scale, doc, num]);

  useEffect(() => {
    if (!textRef.current || !visible) return;
    const r = markMatches(textRef.current, num, find, active);
    const el = root.current;
    if (r && active >= 0 && el) {
      const box = r.getBoundingClientRect();
      const frame = el.getBoundingClientRect();
      if (box.height && (box.top < frame.top + 60 || box.bottom > frame.bottom - 40))
        el.scrollTo({ top: el.scrollTop + box.top - frame.top - frame.height / 3 });
    }
    return () => void marksByPage.delete(num);
  }, [find, active, textReady, visible, num]);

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
