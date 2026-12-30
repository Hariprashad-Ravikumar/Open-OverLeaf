import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** What the Tab key can reach, or a script can give the focus to. */
export const STOPS =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]';

const nowhere = () => !document.activeElement || document.activeElement === document.body;

/**
 * For places where things come and go. When what has the focus goes away, a browser puts it on the page as a whole: the next
 * Tab starts at the top, and a screen reader falls silent. With this the item gets it that took the place of the one that
 * went, or else `rest`. `items` says what an item is, and `target` which part of it takes the focus.
 */
export function useKeptFocus(box: RefObject<HTMLElement | null>, rest: () => HTMLElement | null | undefined | void, items?: string, target = STOPS) {
  const had = useRef<{ el: Element; item: Element | null; at: number } | null>(null);
  const all = () => (items && box.current ? [...box.current.querySelectorAll<HTMLElement>(items)] : []);
  useEffect(() => {
    // Some browsers don't give the focus to a button that is clicked, so a press counts too.
    const on = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.(STOPS);
      if (e.type === 'mousedown' && !el) return;
      if (!el || !box.current?.contains(el)) return void (had.current = null);
      const list = all();
      const at = list.findIndex((x) => x.contains(el));
      had.current = { el, item: list[at] ?? null, at };
    };
    document.addEventListener('focusin', on);
    document.addEventListener('mousedown', on);
    return () => {
      document.removeEventListener('focusin', on);
      document.removeEventListener('mousedown', on);
    };
  }, []);
  useLayoutEffect(() => {
    const was = had.current;
    if (!was || was.el.isConnected) return;
    had.current = null;
    if (!nowhere()) return;
    const list = all();
    const next = was.item?.isConnected ? (was.item as HTMLElement) : was.at < 0 ? undefined : list[Math.min(was.at, list.length - 1)];
    const el = next && (next.matches(target) ? next : next.querySelector<HTMLElement>(target));
    (el ?? rest())?.focus({ preventScroll: true });
  });
}
