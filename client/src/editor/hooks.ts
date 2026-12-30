import { useCallback, useEffect, useState } from 'react';

/** State that survives a reload, kept in this browser. */
export function usePersisted<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key);
      return s === null ? initial : (JSON.parse(s) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T | ((p: T) => T)) =>
      setV((prev) => {
        const val = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        try {
          localStorage.setItem(key, JSON.stringify(val));
        } catch {
          /* storage is full or off; the choice still holds until the page closes */
        }
        return val;
      }),
    [key],
  );
  return [v, set];
}

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const change = () => setOn(m.matches);
    change();
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}

/** One thing at a time, with the views at the bottom. */
export const usePhone = () => useMedia('(max-width: 759px)');
/** Room for the text and the page, but not for the contents beside them. */
export const useTablet = () => useMedia('(min-width: 760px) and (max-width: 1100px)');

/** Drags a divider with the mouse, a pen or a finger. Arrow keys move it too. */
export function dragger(onMove: (x: number, y: number) => void) {
  return (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => onMove(ev.clientX, ev.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
}
