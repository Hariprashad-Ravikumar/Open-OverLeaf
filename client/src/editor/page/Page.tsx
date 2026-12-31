import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import * as pdfjs from 'pdfjs-dist';
import type { NoteBox } from '../notes/model';
import { under, type PageSize } from './geometry';
import type { TextPieces } from './layer';
import { linksOf, type PageLink } from './links';
import { steady } from './steady';
import { drawPage } from './usePdf';
import { markMatches, unmark } from './find';

export interface Flash {
  boxes: NoteBox[];
  until: number;
}
/** What stands on a page: its text once pdf.js has laid it out, and its element. */
export interface Laid {
  text: TextPieces;
  el: HTMLElement;
  scale: number;
}

/** What a click met: the note whose mark lies there, and whether there are words. */
export interface Met {
  note: string | null;
  words: boolean;
}

interface Props {
  doc: pdfjs.PDFDocumentProxy;
  num: number;
  /** "Page 4 of 9", for people who hear the paper. */
  name: string;
  size: PageSize;
  scale: number;
  root: RefObject<HTMLDivElement | null>;
  flash: RefObject<Flash | null>;
  find: string;
  /** Which match on this page is the current one, or -1. */
  active: number;
  onDrawn?: (canvas: HTMLCanvasElement) => void;
  onDoubleClick?: (x: number, y: number) => void;
  /** A click that is no link and selects nothing, in points. */
  onPoint?: (x: number, y: number, met: Met) => void;
  onLink: (dest: unknown) => void;
  /** Marks and notes over the page. The text is null until it is there. */
  over?: (laid: Laid | null) => ReactNode;
  onLaid?: (num: number, laid: Laid | null) => void;
}

/** The note whose mark lies under the pointer. The marks themselves let everything through, so that words under them can be selected. */
function noteUnder(page: HTMLElement, x: number, y: number): string | null {
  const marks = [...page.querySelectorAll<HTMLElement>('.page-mark')].map((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    // A thin line beside a paragraph is hard to hit.
    const pad = el.classList.contains('beside') ? 10 : 2;
    return { left: left - pad, top: top - 2, width: width + 2 * pad, height: height + 4, id: el.dataset.mark! };
  });
  return under(marks, x, y)?.id ?? null;
}

/** The words of a page that is not drawn yet, for people who hear the paper. */
function useHeard(doc: pdfjs.PDFDocumentProxy, num: number, needed: boolean): string {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!needed) return;
    let off = false;
    // One after the other, so that a long thesis doesn't hold up the pages that are on screen.
    const t = setTimeout(
      async () => {
        const c = await (await doc.getPage(num)).getTextContent();
        if (!off) setText(c.items.map((x) => ('str' in x ? x.str + (x.hasEOL ? ' ' : '') : '')).join(''));
      },
      500 + num * 40,
    );
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [doc, num, needed]);
  return needed ? text : '';
}

/** One page. It is drawn when it comes near the screen. */
export function Page({ doc, num, name, size, scale, root, flash, find, active, onDrawn, onDoubleClick, onPoint, onLink, over, onLaid }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const heading = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [marks, setMarks] = useState<NoteBox[]>([]);
  const [laid, setLaid] = useState<Laid | null>(null);
  const [links, setLinks] = useState<PageLink[]>([]);
  const heard = useHeard(doc, num, !laid);
  const drawn = useRef(onDrawn);
  drawn.current = onDrawn;
  const told = useRef(onLaid);
  told.current = onLaid;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { root: root.current, rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => steady(textRef.current!), []);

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
    let off = false;
    let stop = () => {};
    let layer: pdfjs.TextLayer | null = null;
    void (async () => {
      const page = await doc.getPage(num);
      // Drawn aside first, so the old page stays until the new one is ready.
      const canvas = document.createElement('canvas');
      await drawPage(page, canvas, scale, (s) => (stop = s));
      if (off || !canvasRef.current || !textRef.current) return;
      const c = canvasRef.current;
      c.width = canvas.width;
      c.height = canvas.height;
      c.getContext('2d')!.drawImage(canvas, 0, 0);
      drawn.current?.(c);
      const content = await page.getTextContent();
      if (off) return;
      for (const old of [...textRef.current.children]) if (!old.classList.contains('endOfContent')) old.remove();
      layer = new pdfjs.TextLayer({ textContentSource: content, container: textRef.current, viewport: page.getViewport({ scale }) });
      await layer.render();
      const items = content.items.filter((x) => 'str' in x);
      const found = await linksOf(page, items);
      if (off || !ref.current) return;
      setLaid({ text: { divs: layer.textDivs, strs: layer.textContentItemsStr, ends: items.map((x) => x.hasEOL) }, el: ref.current, scale });
      setLinks(found);
    })().catch(() => {});
    return () => {
      off = true;
      stop();
      layer?.cancel();
    };
  }, [visible, scale, doc, num]);
  useEffect(() => void told.current?.(num, laid), [laid, num]);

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
    return () => unmark(num);
  }, [find, active, laid, visible, num]);

  const at = (e: React.MouseEvent): [number, number] => {
    const rect = ref.current!.getBoundingClientRect();
    return [(e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale];
  };
  const place = (b: { left: number; top: number; width: number; height: number }) => ({
    left: b.left * scale,
    top: b.top * scale,
    width: b.width * scale,
    height: b.height * scale,
  });
  /** Links let the pointer through as well, so a click finds the one that lies under it. */
  const linkUnder = (e: React.MouseEvent) => under(links, ...at(e));
  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('a, button, .page-pop') || getSelection()?.isCollapsed === false) return;
    const link = linkUnder(e);
    if (link?.href) return void window.open(link.href, '_blank', 'noopener,noreferrer');
    if (link) return onLink(link.dest);
    onPoint?.(...at(e), { note: noteUnder(ref.current!, e.clientX, e.clientY), words: !!t.closest('.textLayer span') });
  };
  const onMove = (e: React.MouseEvent) => {
    const link = e.buttons ? null : linkUnder(e);
    ref.current!.classList.toggle('over-link', !!link);
    ref.current!.title = link?.href ?? '';
  };
  return (
    <div
      className="pdf-page"
      role="group"
      aria-labelledby={heading}
      tabIndex={-1}
      data-page={num}
      ref={ref}
      style={{ width: size.width * scale, height: size.height * scale, ['--total-scale-factor' as string]: scale }}
      onDoubleClick={(e) => onDoubleClick?.(...at(e))}
      onClick={onClick}
      onAuxClick={(e) => {
        const link = e.button === 1 && linkUnder(e);
        if (link && link.href) window.open(link.href, '_blank', 'noopener,noreferrer');
      }}
      onMouseMove={links.length ? onMove : undefined}
    >
      <h2 id={heading} className="visually-hidden">
        {name}
      </h2>
      <canvas ref={canvasRef} style={{ width: size.width * scale, height: size.height * scale }} />
      <div className="textLayer" ref={textRef} />
      {heard && <div className="visually-hidden">{heard}</div>}
      {links.map((l, i) =>
        l.href ? (
          <a
            key={i}
            className="page-link"
            style={place(l)}
            href={l.href}
            target="_blank"
            rel="noopener noreferrer"
            title={l.href}
            aria-label={l.words || l.href}
          />
        ) : (
          <button key={i} className="page-link" style={place(l)} aria-label={l.words || 'Go to that place in the paper'} onClick={() => onLink(l.dest)} />
        ),
      )}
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
      {over?.(laid?.scale === scale ? laid : null)}
    </div>
  );
}
