/** The parts of the screen that F6 moves between, in the order they are read. */
const visible = (el: HTMLElement) => !el.closest('[hidden], [inert]');
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

/** Puts the focus in the next part of the screen, or the one before it. */
export function moveRegion(by: 1 | -1, root: ParentNode = document) {
  const all = [...root.querySelectorAll<HTMLElement>('[data-region]')].filter(visible);
  if (!all.length) return;
  // Of a part inside another one, like the notes beside the text, the inner one counts.
  const from = all.findLastIndex((el) => el.contains(document.activeElement));
  const next = all[from < 0 ? (by > 0 ? 0 : all.length - 1) : (from + by + all.length) % all.length];
  const start =
    next.querySelector<HTMLElement>('[data-region-start]') ??
    [...next.querySelectorAll<HTMLElement>(FOCUSABLE)].find((el) => visible(el) && el.closest('[data-region]') === next) ??
    next;
  start.focus();
}
