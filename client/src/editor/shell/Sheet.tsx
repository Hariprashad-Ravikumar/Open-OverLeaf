import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../components/ui';

/** Something that comes up from the bottom of a phone and leaves the rest of the screen in view. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!box.current!.contains(document.activeElement)) box.current!.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && close.current();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <section className="sheet" role="dialog" aria-label={label} ref={box} tabIndex={-1}>
      <button className="icon-btn sheet-close" onClick={onClose} aria-label="Close">
        <Icon name="close" />
      </button>
      {children}
    </section>,
    document.body,
  );
}
