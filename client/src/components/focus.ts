import { useEffect, useRef, type RefObject } from 'react';

/** What the Tab key can reach, or a script can give the focus to. */
export const STOPS =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]';
/** What the Tab key reaches, and headings that take the focus when what they stand over changes. */
const NEXT = STOPS.replace('[tabindex]', '[tabindex="0"], :is(h1, h2, h3)[tabindex]');
/** Where the search for something near ends: a part of the screen, or a window. */
const PART = '[data-region], [role="dialog"], [role="tabpanel"], main';

type Rest = () => HTMLElement | null | undefined | void;
interface Place {
  box: RefObject<HTMLElement | null>;
  rest: Rest;
  items?: string;
  target: string;
}
const places = new Set<Place>();
let lastResort: Rest | null = null;

/** What had the focus last, the boxes around it from the inside out, and where in them it stood. */
let had: { el: Element; places: { place: Place; item: HTMLElement | null; at: number }[]; path: { box: Element; at: number }[] } | null = null;

const itemsOf = (p: Place) => (p.items && p.box.current ? [...p.box.current.querySelectorAll<HTMLElement>(p.items)] : []);
const nowhere = () => !document.activeElement || document.activeElement === document.body;

function remember(e: Event) {
  const el = (e.target as Element | null)?.closest?.(STOPS);
  // Some browsers don't give the focus to a button that is clicked, so a press counts too.
  if (e.type === 'mousedown' && !el) return;
  if (!el) return void (had = null);
  const around = [...places].filter((p) => p.box.current?.contains(el)).sort((a, b) => (a.box.current!.contains(b.box.current) ? 1 : -1));
  const path: { box: Element; at: number }[] = [];
  for (let x = el; x.parentElement && !(x !== el && x.matches(PART)); x = x.parentElement)
    path.push({ box: x.parentElement, at: [...x.parentElement.children].indexOf(x) });
  had = {
    el,
    places: around.map((place) => {
      const list = itemsOf(place);
      const at = list.findIndex((x) => x.contains(el));
      return { place, item: list[at] ?? null, at };
    }),
    path,
  };
}

/** Gives the focus to an element, unless it can't take it, for example because it isn't shown. */
function take(el: Element | null | undefined | void): boolean {
  if (!el?.isConnected || el.closest('[hidden], [inert]')) return false;
  (el as HTMLElement).focus({ preventScroll: true });
  return document.activeElement === el;
}

/** The item of a list that took the place of the one that went. */
function fromLists(was: NonNullable<typeof had>) {
  return was.places.some(({ place, item, at }) => {
    if (at < 0 || !place.box.current?.isConnected) return false;
    const list = itemsOf(place);
    const next = item?.isConnected ? item : list[Math.min(at, list.length - 1)];
    return take(next && (next.matches(place.target) ? next : next.querySelector(place.target)));
  });
}

/** What stands closest to where it was, in the same part of the screen or the same window. */
function near(was: NonNullable<typeof had>) {
  for (const { box, at } of was.path) {
    if (!box.isConnected) continue;
    if (box.id === 'root' || box.querySelector('main')) return false;
    const all = [...box.children];
    const spots = [...all.slice(at), ...all.slice(0, at).reverse()];
    if (spots.some((x) => (x.matches(NEXT) && take(x)) || [...x.querySelectorAll(NEXT)].some(take))) return true;
    if (box.matches(PART)) return take(box);
  }
  return false;
}

function look() {
  const was = had;
  if (!was || was.el.isConnected) return;
  had = null;
  if (!nowhere() || fromLists(was)) return;
  for (const { place } of was.places) if (place.box.current?.isConnected && take(place.rest())) return;
  // A text that closes makes room for another one, which takes the focus itself.
  if (!was.el.matches('[contenteditable]') && near(was)) return;
  take(lastResort?.());
}

let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  document.addEventListener('focusin', remember);
  document.addEventListener('mousedown', remember);
  new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
}

/**
 * For places where things come and go. When what has the focus goes away, a browser puts it on the page as a whole: the next
 * Tab starts at the top, and a screen reader falls silent. With this the item gets it that took the place of the one that
 * went, or else `rest`, or else what stands nearest. `items` says what an item is, and `target` which part of it takes the focus.
 */
export function useKeptFocus(box: RefObject<HTMLElement | null>, rest: Rest, items?: string, target = STOPS) {
  const now = useRef(rest);
  now.current = rest;
  useEffect(() => {
    watch();
    const place = { box, rest: () => now.current(), items, target };
    places.add(place);
    return () => void places.delete(place);
  }, []);
}

/** Where the focus goes on a screen when nothing near what went away can have it. */
export function useLastResort(rest: Rest) {
  const now = useRef(rest);
  now.current = rest;
  useEffect(() => {
    watch();
    const mine = () => now.current();
    lastResort = mine;
    return () => void (lastResort === mine && (lastResort = null));
  }, []);
}
