import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { askText, Icon, Menu, keys } from '../components/ui';
import type { NoteBox } from './notes/model';
import { differ, foliosOf, pageName, sheetOf } from '../../../shared/folios';
import { findAll, newLine } from './page/find';
import { PAGE_TOP, pageTops, scaleFor, type Zoom } from './page/geometry';
import { placeOf } from './page/links';
import { Page, type Flash, type Laid, type Met } from './page/Page';
import { usePdf, type Pdf } from './page/usePdf';

export type PdfBox = NoteBox;

export interface PageSide {
  tops: number[];
  scale: number;
}
export interface PdfViewerHandle {
  /** With `there`, the page takes the focus: whoever pressed a heading or a link goes on reading at that place. */
  goTo(page: number, y?: number, there?: boolean): void;
  current(): number;
  /** The place at the top of the screen, in points. */
  here(): { page: number; y: number };
  /** Opens the search. */
  find(): void;
}

interface Props {
  ref?: Ref<PdfViewerHandle>;
  url: string | null;
  highlight?: { boxes: PdfBox[]; nonce: number } | null;
  /** A double click on the page. */
  onBackward?: (page: number, x: number, y: number) => void;
  dark: boolean;
  /** The right end of the bar. */
  end?: ReactNode;
  /** More buttons beside the search. */
  tools?: ReactNode;
  /** What the More menu holds besides the pages themselves. */
  more?: (close: () => void, doc: Pdf) => ReactNode;
  /** Goes over the pages: a message, or the whole log when `covered`. */
  cover?: ReactNode;
  covered?: boolean;
  /** Puts away what covers the pages. */
  onUncover?: () => void;
  /** A new PDF is being made. */
  busy?: boolean;
  /** Tells which numbers are printed on the pages. */
  outline?: { page: number | null; folio?: string | null }[];
  /** A name under which this device keeps the place someone was reading at. */
  remember?: string;
  /** Pages that fit the width don't grow wider than this. */
  maxWidth?: number;
  /** Stands above the first page. */
  above?: ReactNode;
  /** Stands to the right of the pages and scrolls with them. `room` is how wide it is. */
  beside?: { room: number; draw: (side: PageSide) => ReactNode } | null;
  /** Goes on a page. */
  over?: (page: number, scale: number, laid: Laid | null) => ReactNode;
  onLaid?: (page: number, laid: Laid | null) => void;
  onPoint?: (page: number, x: number, y: number, met: Met) => void;
  /** Buttons for the words that the search stands at. */
  found?: (page: number) => ReactNode;
  onPage?: (page: number) => void;
  onPdf?: (pdf: Pdf | null) => void;
  /** Gets the first page once per PDF, for the picture on the projects page. */
  onFirstPage?: (canvas: HTMLCanvasElement) => void;
  /** Shown while there is no PDF, in place of how to make one. */
  none?: ReactNode;
}

/** The pages of a PDF in one long column, with the bar above them. */
export function PdfViewer(p: Props) {
  const { url, highlight, dark, covered, busy, beside, remember } = p;
  const scroller = useRef<HTMLDivElement>(null);
  const { pdf, error } = usePdf(url);
  const doc = pdf?.doc ?? null;
  const sizes = pdf?.sizes ?? [];
  const [zoom, setZoom] = useState<Zoom>(() => {
    const z = localStorage.getItem('ool.pdfZoom');
    return z === null ? 'width' : z === 'width' || z === 'page' ? z : Number(z);
  });
  const [box, setBox] = useState({ width: 600, height: 800 });
  const [current, setCurrent] = useState(() => (p.remember && readPlace(p.remember)?.page) || 1);
  const [invert, setInvert] = useState(() => localStorage.getItem('ool.pdfInvert') === '1');
  const flash = useRef<Flash | null>(null);
  const [finding, setFinding] = useState(false);
  const [needle, setNeedle] = useState('');
  const [texts, setTexts] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  /** Where a link inside the paper was followed from. */
  const [from, setFrom] = useState<{ page: number; top: number } | null>(null);
  useEffect(() => localStorage.setItem('ool.pdfZoom', String(zoom)), [zoom]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const edge = box.width < 560 ? 8 : PAGE_TOP;
  const scale = sizes.length ? scaleFor(zoom, sizes, box.width - 2 * edge - (beside?.room ?? 0), box.height, p.maxWidth) : 1;
  const tops = useMemo(() => pageTops(sizes, scale), [sizes, scale]);
  const pageEl = (n: number) => scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);

  // The place someone reads stays put when a new PDF comes or the pages change their size.
  const reading = useRef((remember && readPlace(remember)) || { page: 1, part: -1, left: 0 });
  const keeping = useRef(0);
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    let top: HTMLElement | null = null;
    for (const page of el.querySelectorAll<HTMLElement>('[data-page]')) {
      if (!top && page.offsetTop + page.offsetHeight > el.scrollTop) top = page;
      if (page.offsetTop + page.offsetHeight <= mid) continue;
      setCurrent(Number(page.dataset.page));
      break;
    }
    if (!top) return;
    reading.current = { page: Number(top.dataset.page), part: (el.scrollTop - top.offsetTop) / (top.offsetHeight || 1), left: el.scrollLeft };
    if (!remember) return;
    clearTimeout(keeping.current);
    keeping.current = window.setTimeout(() => keepPlace(remember, reading.current), 400);
  }, [remember]);
  useLayoutEffect(() => {
    const { page, part, left } = reading.current;
    const el = pageEl(Math.min(page, sizes.length));
    if (!el || !scroller.current || (page === 1 && part < 0)) return;
    scroller.current.scrollTop = el.offsetTop + part * el.offsetHeight;
    scroller.current.scrollLeft = left;
  }, [pdf, scale]);
  const told = useRef(p.onPage);
  told.current = p.onPage;
  useEffect(() => void told.current?.(current), [current]);
  useEffect(() => void p.onPdf?.(pdf), [pdf]);

  const goTo = (page: number, y = 0, there = false) => {
    const el = pageEl(page);
    if (!el || !scroller.current) return;
    const top = Math.max(0, el.offsetTop + y * scale - (y ? 80 : 8));
    // Pages that change their size right after this keep the new place, not the one before.
    reading.current = { page, part: (top - el.offsetTop) / (el.offsetHeight || 1), left: scroller.current.scrollLeft };
    scroller.current.scrollTo({ top });
    if (there) el.focus({ preventScroll: true });
  };
  useImperativeHandle(p.ref, () => ({
    goTo,
    current: () => current,
    here: () => {
      const { page, part } = reading.current;
      const height = sizes[page - 1]?.height ?? 0;
      return { page, y: Math.max(0, Math.min(height - 60, part * height)) + 8 };
    },
    find: openFind,
  }));
  const follow = async (dest: unknown) => {
    const place = doc && (await placeOf(doc, dest).catch(() => null));
    if (!place) return;
    setFrom({ page: current, top: scroller.current?.scrollTop ?? 0 });
    goTo(place.page, place.y, true);
  };

  // From the source: scroll to the box and flash it.
  const shown = useRef(0);
  useEffect(() => {
    const el = scroller.current;
    if (!highlight?.boxes.length || !el || shown.current === highlight.nonce) return;
    const b = highlight.boxes[0];
    const page = pageEl(b.page);
    if (!page) return;
    shown.current = highlight.nonce;
    el.scrollTo({ top: Math.max(0, page.offsetTop + (b.v - b.height) * scale - el.clientHeight / 3), behavior: 'smooth' });
    flash.current = { boxes: highlight.boxes, until: Date.now() + 2200 };
    window.dispatchEvent(new Event('ool:pdf-flash'));
    // The pages may still have to appear when the PDF was closed.
  }, [highlight?.nonce, pdf]);

  // Text of every page, read when someone searches.
  useEffect(() => {
    if (!finding || !doc) return;
    let off = false;
    void (async () => {
      const out: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const c = await (await doc.getPage(i)).getTextContent();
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
    const el = hit && pageEl(hit.page);
    if (el) scroller.current?.scrollTo({ top: el.offsetTop - 60 });
  }, [hit?.page, hit?.nth, q]);
  const step = (n: number) => hits.length && setAt((i) => (Math.min(i, hits.length - 1) + n + hits.length) % hits.length);
  const openFind = () => {
    setFinding(true);
    setTimeout(() => (findInput.current?.focus(), findInput.current?.select()), 0);
  };
  /** What had the focus goes with the search, and reading goes on at the page. */
  const closeFind = () => {
    setFinding(false);
    scroller.current?.focus({ preventScroll: true });
  };
  /** The number on each page. Papers with a title page or a foreword don't count their sheets. */
  const folios = useMemo(() => foliosOf(p.outline ?? [], sizes.length), [sizes.length, p.outline]);
  const numbered = differ(folios);
  const zoomBy = (f: number) => setZoom(Math.min(5, Math.max(0.25, Math.round(scale * f * 100) / 100)));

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
      <div className="pdf-toolbar" role="toolbar" aria-label="Pages">
        {covered && doc && p.onUncover && (
          <button className="ghost small" onClick={() => (p.onUncover!(), scroller.current?.focus({ preventScroll: true }))}>
            <Icon name="arrowLeft" size={14} /> Pages
          </button>
        )}
        {doc && !covered && (
          <>
            <div className="pdf-pages">
              <PageBox current={current} folios={folios} onGo={goTo} />
              <span className="muted">{numbered ? `(${current} of ${sizes.length})` : `of ${sizes.length}`}</span>
            </div>
            <div className="pdf-zoom">
              <button className="icon-btn" onClick={() => zoomBy(1 / 1.15)} title="Zoom out" aria-label="Zoom out">
                <Icon name="zoomOut" />
              </button>
              <Menu
                trigger={(open, isOpen) => (
                  <button className="ghost small zoom-label" onClick={open} title="Zoom" aria-haspopup="menu" aria-expanded={isOpen}>
                    {Math.round(scale * 100)}%
                  </button>
                )}
              >
                {(close) =>
                  (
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
                  ))
                }
              </Menu>
              <button className="icon-btn" onClick={() => zoomBy(1.15)} title="Zoom in" aria-label="Zoom in">
                <Icon name="zoomIn" />
              </button>
            </div>
            <button
              className={`icon-btn pdf-find-btn ${finding ? 'on' : ''}`}
              onClick={() => (finding ? setFinding(false) : openFind())}
              title={`Find in the PDF (${keys('Mod+F')})`}
              aria-label="Find in the PDF"
              aria-pressed={finding}
            >
              <Icon name="search" />
            </button>
            {p.tools}
            <Menu
              trigger={(open, isOpen) => (
                <button className="icon-btn" onClick={open} title="More" aria-label="More for the PDF" aria-haspopup="menu" aria-expanded={isOpen}>
                  <Icon name="more" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {/* What the bar has no room for. The widths are those in shell.css. */}
                  {box.width < 440 && (
                    <button onClick={() => (close(), openFind())}>
                      <Icon name="search" /> Find in the PDF
                    </button>
                  )}
                  {box.width < 390 && (
                    <button
                      onClick={async () => {
                        close();
                        const typed = await askText({
                          title: 'Go to a page',
                          label: numbered ? 'Page, as printed on it' : `Page, 1 to ${sizes.length}`,
                          value: (numbered && folios[current - 1]) || String(current),
                          action: 'Go',
                        });
                        const n = sheetOf(numbered ? folios : sizes.map(() => null), typed ?? '');
                        if (n) goTo(n, 0, true);
                      }}
                    >
                      <Icon name="arrowRight" /> Go to a page
                    </button>
                  )}
                  {box.width < 520 && (
                    <>
                      <button onClick={() => (close(), zoomBy(1.15))}>
                        <Icon name="zoomIn" /> Zoom in
                      </button>
                      <button onClick={() => (close(), zoomBy(1 / 1.15))}>
                        <Icon name="zoomOut" /> Zoom out
                      </button>
                      <hr />
                    </>
                  )}
                  {p.more?.(close, pdf!)}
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
            {from && (
              <button
                className="small ghost pdf-return"
                onClick={() => {
                  scroller.current?.scrollTo({ top: from.top });
                  pageEl(from.page)?.focus({ preventScroll: true });
                  setFrom(null);
                }}
              >
                <Icon name="arrowLeft" size={14} /> Back to page {from.page}
              </button>
            )}
          </>
        )}
        <div className="spacer" />
        {p.end}
      </div>
      {busy && <div className="pdf-progress" aria-hidden />}
      <div className="pdf-stage">
        {p.cover}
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
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                closeFind();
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
            <button className="icon-btn" onClick={closeFind} aria-label="Close search">
              <Icon name="close" size={14} />
            </button>
            {hit && p.found && <span className="pdf-find-acts">{p.found(hit.page)}</span>}
          </div>
        )}
        <div
          className="pdf-scroll"
          ref={scroller}
          onScroll={onScroll}
          tabIndex={0}
          aria-label="PDF pages"
          role="region"
          data-region-start
          style={{ paddingInline: edge }}
        >
          {error && (
            <div className="empty">
              <Icon name="alert" size={30} />
              <b>The PDF could not be shown</b>
              <p>{error}</p>
            </div>
          )}
          {!url &&
            !error &&
            (p.none ?? (
              <div className="empty">
                <Icon name="pdf" size={34} />
                <b>{busy ? 'Making the PDF' : 'No PDF yet'}</b>
                <p>{busy ? 'The first compile takes the longest.' : `Press Compile, or ${keys('Mod+Enter')}.`}</p>
              </div>
            ))}
          {url && !doc && !error && <div className="pdf-page skeleton" style={{ width: Math.min(box.width - 2 * edge, 620), aspectRatio: '1 / 1.414' }} />}
          {doc && p.above}
          {doc && (
            <div className="pdf-row">
              <div className="pdf-column">
                {sizes.map((s, i) => (
                  <Page
                    key={i}
                    doc={doc}
                    num={i + 1}
                    name={numbered ? pageName(folios, i + 1) : `Page ${i + 1} of ${sizes.length}`}
                    size={s}
                    scale={scale}
                    root={scroller}
                    flash={flash}
                    find={finding ? q : ''}
                    active={hit?.page === i + 1 ? hit.nth : -1}
                    onDrawn={i === 0 ? p.onFirstPage : undefined}
                    onDoubleClick={p.onBackward && ((x, y) => p.onBackward!(i + 1, x, y))}
                    onPoint={p.onPoint && ((x, y, met) => p.onPoint!(i + 1, x, y, met))}
                    onLink={follow}
                    onLaid={p.onLaid}
                    over={p.over && ((laid) => p.over!(i + 1, scale, laid))}
                  />
                ))}
              </div>
              {beside && (
                <aside className="page-notes" data-region="notes" aria-label="Notes" style={{ width: beside.room - 24 }}>
                  {beside.draw({ tops, scale })}
                </aside>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const placeKey = (name: string) => `ool.place.${name}`;
function readPlace(name: string): { page: number; part: number; left: number } | null {
  try {
    const [page, part] = JSON.parse(localStorage.getItem(placeKey(name)) ?? '') as number[];
    return page >= 1 && Number.isFinite(part) ? { page, part, left: 0 } : null;
  } catch {
    return null;
  }
}
function keepPlace(name: string, { page, part }: { page: number; part: number }) {
  try {
    localStorage.setItem(placeKey(name), JSON.stringify([page, Math.round(part * 1000) / 1000]));
  } catch {
    /* Storage is full or off. The next visit starts on the first page. */
  }
}

/** The page number, which can be typed over. It is the printed one where the pages have other numbers than the sheets. */
function PageBox({ current, folios, onGo }: { current: number; folios: (string | null)[]; onGo: (n: number) => void }) {
  const own = differ(folios);
  const [typed, setTyped] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const go = () => {
    const n = typed === null ? null : sheetOf(own ? folios : folios.map(() => null), typed);
    if (n) onGo(n);
    setTyped(null);
  };
  // The field keeps the focus after Enter, with the number ready to type over.
  useEffect(() => {
    if (typed === null && document.activeElement === field.current) field.current?.select();
  }, [typed]);
  return (
    <input
      ref={field}
      aria-label="Page"
      inputMode={own ? 'text' : 'numeric'}
      value={typed ?? (own ? (folios[current - 1] ?? '') : current)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={go}
      onKeyDown={(e) => e.key === 'Enter' && go()}
    />
  );
}
