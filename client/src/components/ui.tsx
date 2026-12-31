import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useKeptFocus } from './focus';

// ---------------------------------------------------------------- icons
const paths: Record<string, string> = {
  print: 'M7 8V3h10v5M7 17H4V8h16v9h-3M7 13h10v8H7z',
  play: 'M7 5l12 7-12 7z',
  stop: 'M7 7h10v10H7z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  folderOpen: 'M3 6h6l2 2h8v3H7l-2 8H3zM7 11h14l-2 8H5z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  history: 'M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2',
  github:
    'M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.4 1.1 3 .8.1-.6.3-1.1.6-1.3-2.2-.3-4.6-1.1-4.6-5a3.9 3.9 0 0 1 1-2.7c-.1-.3-.4-1.3.1-2.7 0 0 .8-.3 2.7 1a9.4 9.4 0 0 1 5 0c1.9-1.3 2.7-1 2.7-1 .5 1.4.2 2.4.1 2.7a3.9 3.9 0 0 1 1 2.7c0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9V21c0 .3.2.6.7.5A10 10 0 0 0 12 2z',
  git: 'M4.5 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M4.5 19a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M14.5 8a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M7 7.5v9M17 10.5c0 4-10 2-10 6',
  share: 'M15 5.5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 18.5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M8.7 10.6l6.6-3.7M8.7 13.4l6.6 3.7',
  comment: 'M4 5h16v11H9l-5 4z',
  chat: 'M3 4h13v9H8l-5 4zM19 8h2v12l-4-3h-7v-2',
  settings:
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.4 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.4-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.2-.8.2-1.2z',
  sync: 'M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4',
  close: 'M6 6l12 12M18 6L6 18',
  chevronRight: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronLeft: 'M15 6l-6 6 6 6',
  check: 'M5 12l5 5 9-10',
  alert: 'M12 3l10 18H2zM12 10v5M12 18v.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.01',
  zoomIn: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-5.6-5.6M10 7v6M7 10h6',
  zoomOut: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-5.6-5.6M7 10h6',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  arrowLeft: 'M19 12H5M11 6l-6 6 6 6',
  arrowRight: 'M5 12h14M13 6l6 6-6 6',
  list: 'M8 6h12M8 12h12M8 18h12M4 6v.01M4 12v.01M4 18v.01',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  moon: 'M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-5.6-5.6',
  restore: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  outline: 'M4 6h16M8 12h12M12 18h8',
  menu: 'M4 6h16M4 12h16M4 18h16',
  pdf: 'M6 3h8l4 4v14H6zM9 13h6M9 17h4',
  log: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  split: 'M4 5h16v14H4zM12 5v14',
  column: 'M4 5h16v14H4zM9 5v14',
  wand: 'M5 19l9-9M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3M19 3v2M18 4h2',
  sigma: 'M17 6V4H6l6 8-6 8h11v-2',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  terminal: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  files: 'M8 3h7l4 4v10H8zM15 3v4h4M5 7v14h10',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  rows: 'M4 6h16M4 12h16M4 18h16',
  tag: 'M4 4h8l8 8-8 8-8-8zM8.5 8.5h.01',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  send: 'M4 12l16-8-6 16-3-6zM11 14l9-10',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M17 14h.01M7 14h7',
  monitor: 'M3 5h18v11H3zM9 20h6M12 16v4',
  pin: 'M9 4h6l-1 6 4 4H6l4-4zM12 14v6',
  diff: 'M7 4v12M7 20h.01M3 10l4-4 4 4M17 20V8M17 4h.01M13 14l4 4 4-4',
  replace: 'M4 7h11l-3-3M20 17H9l3 3',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 17h.01',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  box: 'M3 5h18v4H3zM5 9v10h14V9M10 13h4',
};

export function Icon({ name, size = 16, className, title }: { name: keyof typeof paths | string; size?: number; className?: string; title?: string }) {
  const filled = name === 'github' || name === 'play' || name === 'stop';
  return (
    <svg
      className={`icon ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth={name === 'more' ? 2.8 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      <path d={paths[name] ?? paths.file} />
    </svg>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="logo">
      <path d="M9.5 3H19l7 7v16.5a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 7 26.5v-21A2.5 2.5 0 0 1 9.5 3z" fill="var(--brand)" />
      <path d="M19 3v4.5A2.5 2.5 0 0 0 21.5 10H26z" fill="var(--logo-fold)" />
      <circle cx="16.5" cy="18.5" r="4.4" fill="none" stroke="var(--on-brand)" strokeWidth={2.4} />
    </svg>
  );
}

/** For a button that works for a while. `disabled` would take the focus from it, so it stays and only ignores another press. */
export const unlessBusy = (busy: boolean, run: () => void) => ({ 'aria-disabled': busy || undefined, onClick: () => void (busy || run()) });

// ---------------------------------------------------------------- dialogs
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function Modal({
  title,
  onClose,
  children,
  wide,
  footer,
  className = '',
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  footer?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const heading = useId();
  const close = useRef(onClose);
  close.current = onClose;
  // A field with autoFocus takes the focus before the effect below runs.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const box = ref.current!;
    if (!box.contains(document.activeElement))
      (box.querySelector<HTMLElement>('.modal-body input:not([readonly]), .modal-body textarea, .modal-body select, footer button.primary') ?? box).focus();
    const onKey = (e: KeyboardEvent) => {
      // Only the dialog on top answers.
      const all = document.querySelectorAll('.modal');
      if (all[all.length - 1] !== box) return;
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.stopPropagation();
        close.current();
      } else if (e.key === 'F6') {
        // A message that came up meanwhile lies outside, and F6 goes there and back.
        const there = document.querySelector<HTMLElement>('.toasts button');
        if (!there && box.contains(document.activeElement)) return;
        e.preventDefault();
        (box.contains(document.activeElement) ? there! : (box.querySelector<HTMLElement>('.modal-body')?.querySelector<HTMLElement>(FOCUSABLE) ?? box)).focus();
      } else if (e.key === 'Tab') {
        // A list that is one stop has only one line that Tab comes to.
        const list = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0);
        if (!list.length) return;
        const at = list.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && at <= 0) (e.preventDefault(), list[list.length - 1].focus());
        else if (!e.shiftKey && (at === -1 || at === list.length - 1)) (e.preventDefault(), list[0].focus());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus();
    };
  }, []);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''} ${className}`} role="dialog" aria-modal="true" aria-labelledby={heading} ref={ref} tabIndex={-1}>
        <header>
          <h2 id={heading}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

interface Question {
  title: string;
  body?: ReactNode;
  action: string;
  danger?: boolean;
  /** Set for a question that needs a line of text. */
  field?: { label: string; value: string; placeholder?: string };
  done: (answer: string | null) => void;
}
let showQuestion: ((q: Question | null) => void) | null = null;

/** Asks before something that is hard to undo. */
export const askFirst = (q: { title: string; body?: ReactNode; action: string; danger?: boolean }) =>
  new Promise<boolean>((resolve) => showQuestion?.({ ...q, done: (a) => resolve(a !== null) }));

/** Asks for a line of text. Null means the person changed their mind. */
export const askText = (q: { title: string; body?: ReactNode; action: string; label: string; value?: string; placeholder?: string }) =>
  new Promise<string | null>((resolve) =>
    showQuestion?.({
      title: q.title,
      body: q.body,
      action: q.action,
      field: { label: q.label, value: q.value ?? '', placeholder: q.placeholder },
      done: resolve,
    }),
  );

export function Questions() {
  const [q, setQ] = useState<Question | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    showQuestion = (next) => {
      setText(next?.field?.value ?? '');
      setQ(next);
    };
    return () => {
      showQuestion = null;
    };
  }, []);
  if (!q) return null;
  const answer = (a: string | null) => {
    setQ(null);
    q.done(a);
  };
  return (
    <Modal
      title={q.title}
      className="confirm"
      onClose={() => answer(null)}
      footer={
        <>
          <button onClick={() => answer(null)}>Cancel</button>
          <button className={q.danger ? 'danger-solid primary' : 'primary'} onClick={() => answer(text)}>
            {q.action}
          </button>
        </>
      }
    >
      {q.body && <div className="muted">{q.body}</div>}
      {q.field && (
        <label style={{ marginTop: q.body ? 12 : 0, marginBottom: 0 }}>
          {q.field.label}
          <input
            autoFocus
            value={text}
            placeholder={q.field.placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && answer(text)}
          />
        </label>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- toasts
/** Something to press in a message. `gone` runs once the message is no longer there. */
type Act = { label: string; run: () => void; gone?: () => void };
type Toast = { id: number; text: string; kind: 'info' | 'error' | 'success'; action?: Act; until: number };
let toastId = 0;
const listeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];
let sweep = 0;
/** Somebody points at the messages or has the focus in them. */
let heldSince = 0;
const setToasts = (next: Toast[]) => {
  const gone = toasts.filter((t) => !next.includes(t));
  toasts = next;
  listeners.forEach((l) => l(toasts));
  for (const t of gone) t.action?.gone?.();
  clearTimeout(sweep);
  const first = Math.min(...toasts.map((t) => t.until));
  if (first < Infinity && !heldSince) sweep = window.setTimeout(() => setToasts(toasts.filter((t) => t.until > Date.now())), Math.max(0, first - Date.now()));
};
const closeToast = (id: number) => setToasts(toasts.filter((t) => t.id !== id));
const holdToasts = (on: boolean) => {
  if (on === !!heldSince) return;
  if (on) {
    heldSince = Date.now();
    return clearTimeout(sweep);
  }
  const held = Date.now() - heldSince;
  heldSince = 0;
  for (const t of toasts) t.until += held;
  setToasts([...toasts]);
};

/** Says what happened. A message with something to press stays until someone closes it, and an error long enough to read it twice. */
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4500, action?: Act) {
  const t: Toast = { id: ++toastId, text, kind, action, until: action ? Infinity : Date.now() + (kind === 'error' ? Math.max(ms, 20_000) : ms) };
  // The same message twice in a row is one message, and only the last thing done can be taken back.
  setToasts([...toasts.filter((x) => x.text !== text && !(action && x.action?.label === action.label)), t].slice(-4));
}

export function toastError(e: unknown) {
  toast(e instanceof Error ? e.message : String(e), 'error', 8000);
}

export function Toasts() {
  const [list, setList] = useState<Toast[]>(toasts);
  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);
  const box = useRef<HTMLDivElement>(null);
  /** Where someone was before they came here to press something. */
  const before = useRef<HTMLElement | null>(null);
  useKeptFocus(box, () => (before.current?.isConnected ? before.current : null));
  useLayoutEffect(() => {
    // A message that goes away takes the pointer and the focus with it without a word.
    if (heldSince && (!list.length || !(box.current!.contains(document.activeElement) || box.current!.matches(':hover')))) holdToasts(false);
  }, [list]);
  return (
    <div
      className="toasts"
      role="status"
      aria-live="polite"
      // Only the new message is read, and not once more what is still there.
      aria-atomic="false"
      aria-label="Messages"
      // F6 leads here while there is something.
      data-region={list.length ? 'messages' : undefined}
      tabIndex={-1}
      ref={box}
      onMouseEnter={() => holdToasts(true)}
      onMouseLeave={() => holdToasts(box.current!.contains(document.activeElement))}
      onFocus={(e) => {
        if (!box.current!.contains(e.relatedTarget)) before.current = e.relatedTarget as HTMLElement | null;
        holdToasts(true);
      }}
      onBlur={() => holdToasts(false)}
    >
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'success' ? 'check' : 'info'} />
          <span>{t.text}</span>
          {t.action && (
            <button className="small" onClick={() => (t.action!.run(), closeToast(t.id))}>
              {t.action.label}
            </button>
          )}
          {(t.action || t.kind === 'error') && (
            <button className="icon-btn tiny" onClick={() => closeToast(t.id)} aria-label="Close this message">
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- menus
export interface Spot {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const ITEMS = 'button:not(:disabled), a[href], input';

/** A menu at a place on the screen. It turns up or sideways when there is no room. */
export function Popup({
  at,
  align = 'left',
  onClose,
  owner,
  children,
}: {
  at: Spot;
  align?: 'left' | 'right';
  onClose: (refocus: boolean) => void;
  /** Clicks here don't count as outside. */
  owner?: HTMLElement | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = align === 'right' ? at.right - w : at.left;
    const below = at.bottom + 4;
    const top = below + h > innerHeight - 8 && at.top - h - 4 >= 8 ? at.top - h - 4 : Math.min(below, Math.max(8, innerHeight - h - 8));
    setPos({ left: Math.max(8, Math.min(left, innerWidth - w - 8)), top });
  }, []);
  // What stands in a menu is an item of it, so that a screen reader counts them.
  useLayoutEffect(() => {
    for (const x of ref.current!.querySelectorAll<HTMLElement>(ITEMS))
      if (!x.hasAttribute('role') && (x.tagName !== 'INPUT' || (x as HTMLInputElement).type === 'checkbox'))
        x.setAttribute('role', x.tagName === 'INPUT' ? 'menuitemcheckbox' : 'menuitem');
  });
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current!;
    const items = () => [...el.querySelectorAll<HTMLElement>(ITEMS)];
    if (!el.contains(document.activeElement)) items()[0]?.focus({ preventScroll: true });
    const onDown = (e: MouseEvent) => {
      if (!el.contains(e.target as Node) && !owner?.contains(e.target as Node)) close.current(false);
    };
    const onKey = (e: KeyboardEvent) => {
      const list = items();
      const i = list.indexOf(document.activeElement as HTMLElement);
      const go = (n: number) => (e.preventDefault(), list[(n + list.length) % list.length]?.focus());
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close.current(true);
      } else if (e.key === 'ArrowDown') go(i + 1);
      else if (e.key === 'ArrowUp') go(i < 0 ? list.length - 1 : i - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(list.length - 1);
      else if (e.key === 'Tab') {
        // From the button that opened it, Tab goes on to what comes next. A menu in the text has none, and Tab would leave the text.
        if (!owner) e.preventDefault();
        close.current(true);
      }
    };
    const onAway = () => close.current(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onAway);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onAway);
    };
  }, []);
  return createPortal(
    <div className="menu" role="menu" ref={ref} style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}>
      {children}
    </div>,
    document.body,
  );
}

export function Menu({
  trigger,
  children,
  align = 'left',
}: {
  trigger: (open: () => void, isOpen: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
}) {
  const [at, setAt] = useState<Spot | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const toggle = useCallback(() => setAt((a) => (a ? null : ref.current!.getBoundingClientRect())), []);
  useLayoutEffect(() => {
    const button = ref.current!.querySelector('button');
    button?.setAttribute('aria-haspopup', 'menu');
    button?.setAttribute('aria-expanded', String(!!at));
  });
  return (
    <div className="menu-wrap" ref={ref}>
      {trigger(toggle, !!at)}
      {at && (
        <Popup
          at={at}
          align={align}
          owner={ref.current}
          onClose={(refocus) => {
            setAt(null);
            if (refocus) ref.current?.querySelector('button')?.focus();
          }}
        >
          {children(() => {
            // A dialog that opens from here gives the focus back to this button later.
            ref.current?.querySelector('button')?.focus();
            setAt(null);
          })}
        </Popup>
      )}
    </div>
  );
}

export function Avatar({ name, color, size = 26, title }: { name: string; color: string; size?: number; title?: string }) {
  const initials = name
    .split(/\s+/)
    .filter((w) => /^[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return (
    <span className="avatar" style={{ background: color, width: size, height: size, fontSize: size * 0.42 }} title={title ?? name}>
      {initials || '?'}
    </span>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} role="img" aria-label="Working" />;
}

export type Theme = 'light' | 'dark' | 'system';
const systemDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;

export function setTheme(next: Theme) {
  if (next === 'system') localStorage.removeItem('ool.theme');
  else localStorage.setItem('ool.theme', next);
  document.documentElement.dataset.theme = next === 'system' ? (systemDark() ? 'dark' : 'light') : next;
  window.dispatchEvent(new Event('ool:theme'));
}

/** The theme on screen, a switch between light and dark, and what the person chose. */
export function useTheme(): [string, () => void, Theme] {
  const read = () => [document.documentElement.dataset.theme ?? 'light', (localStorage.getItem('ool.theme') as Theme | null) ?? 'system'] as [string, Theme];
  const [[theme, choice], set] = useState(read);
  useEffect(() => {
    const on = () => set(read());
    const system = window.matchMedia?.('(prefers-color-scheme: dark)');
    const follow = () => !localStorage.getItem('ool.theme') && setTheme('system');
    window.addEventListener('ool:theme', on);
    system?.addEventListener('change', follow);
    return () => {
      window.removeEventListener('ool:theme', on);
      system?.removeEventListener('change', follow);
    };
  }, []);
  return [theme, () => setTheme(theme === 'dark' ? 'light' : 'dark'), choice];
}

export function copyText(text: string) {
  const failed = () => toast('Could not copy. Select the text and copy it yourself.', 'error');
  const done = () => toast('Copied', 'success', 1800);
  if (navigator.clipboard) return void navigator.clipboard.writeText(text).then(done, failed);
  // Browsers only have a clipboard for pages on localhost or https, and many servers at home are neither.
  const box = document.createElement('textarea');
  box.value = text;
  box.style.cssText = 'position:fixed;opacity:0';
  // Inside an open dialog, or its focus rules would take the selection away.
  (document.querySelector('.modal') ?? document.body).append(box);
  const before = document.activeElement as HTMLElement | null;
  box.focus();
  box.select();
  const ok = document.execCommand?.('copy');
  box.remove();
  before?.focus?.();
  if (ok) done();
  else failed();
}

/** ⌘ on a Mac, Ctrl elsewhere. */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const keys = (combo: string) =>
  isMac
    ? combo
        .replace(/Mod\+/g, '⌘')
        .replace(/Shift\+/g, '⇧')
        .replace(/Alt\+/g, '⌥')
    : combo.replace(/Mod/g, 'Ctrl');
