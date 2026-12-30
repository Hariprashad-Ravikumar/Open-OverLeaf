import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { presentStep } from './geometry';
import { drawPage, type Pdf } from './usePdf';

/** Shows the pages full screen once someone asked for it and the PDF is here, whichever comes last. */
export function usePresent(asked: boolean, onShown: () => void, pdf: RefObject<Pdf | null>, show: (pdf: Pdf) => void) {
  const now = () => {
    if (!wanted.current || !pdf.current) return;
    show(pdf.current);
    onShown();
  };
  const wanted = useRef(asked);
  wanted.current = asked;
  useEffect(now, [asked]);
  return now;
}

/** One page at a time on a black screen. */
export function Present({ pdf, start, onClose }: { pdf: Pdf; start: number; onClose: (page: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState(start);
  const [size, setSize] = useState({ width: innerWidth, height: innerHeight });
  const [hint, setHint] = useState(true);
  const count = pdf.sizes.length;
  const now = useRef({ page, onClose });
  now.current = { page, onClose };

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current!;
    el.focus();
    const leave = () => now.current.onClose(now.current.page);
    const go = (key: string) => {
      const to = presentStep(key, now.current.page, count);
      if (to === null) leave();
      else if (to !== undefined) setPage(to);
      return to !== undefined;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      e.stopPropagation();
      if (go(e.key) || e.key === 'Tab') e.preventDefault();
    };
    const onClick = () => void go('click');
    const onSize = () => setSize({ width: innerWidth, height: innerHeight });
    // Escape leaves the full screen before the page hears of it.
    let was = false;
    const onFull = () => {
      if (document.fullscreenElement === el) was = true;
      else if (was) leave();
      onSize();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onSize);
    document.addEventListener('fullscreenchange', onFull);
    el.addEventListener('click', onClick);
    void el.requestFullscreen?.().catch(() => {});
    const t = setTimeout(() => setHint(false), 4000);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onSize);
      document.removeEventListener('fullscreenchange', onFull);
      if (document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
      before?.focus?.();
    };
  }, []);

  const s = pdf.sizes[Math.min(page, count) - 1];
  const scale = Math.min(size.width / s.width, size.height / s.height);
  useEffect(() => {
    let off = false;
    let stop = () => {};
    void (async () => {
      const p = await pdf.doc.getPage(Math.min(page, count));
      const aside = document.createElement('canvas');
      await drawPage(p, aside, scale, (fn) => (stop = fn));
      const c = canvas.current;
      if (off || !c) return;
      c.width = aside.width;
      c.height = aside.height;
      c.getContext('2d')?.drawImage(aside, 0, 0);
    })().catch(() => {});
    return () => {
      off = true;
      stop();
    };
  }, [pdf, page, scale]);

  return createPortal(
    <div className="present" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Presenting">
      <canvas ref={canvas} style={{ width: s.width * scale, height: s.height * scale }} />
      <span className="visually-hidden" role="status">
        Page {page} of {count}
      </span>
      {hint && <p className="present-hint">Arrow keys or a click turn the page. Escape leaves.</p>}
    </div>,
    document.body,
  );
}
