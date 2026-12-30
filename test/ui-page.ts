import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { bundleClient } from './ui-bundle.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One person's browser: the real app in jsdom, talking to a real server with its own cookie. */
export function openPage(base: string, code: string, path = '/', cookie = '', setUp?: (w: any) => void) {
  const errors: string[] = [];
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: base + path,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window as any;
  // Requests go through the fetch below, which has the cookie.
  w.XMLHttpRequest = undefined;
  const page = { w, errors, cookie, $, $$, text, byText, until, press, click, type, choose, field, key, sleep, close: () => w.close() };
  w.__oolTest = true;
  w.fetch = async (input: any, init: any = {}) => {
    const body = init.body instanceof w.Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
    const res = await fetch(new URL(String(input), w.location.href), { ...init, body, headers: { ...init.headers, cookie: page.cookie }, signal: undefined });
    const set = res.headers.get('set-cookie');
    if (set) page.cookie = set.split(';')[0];
    return res;
  };
  w.WebSocket = class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie: page.cookie } });
      this.on('error', () => {});
    }
  };
  const watcher = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  Object.assign(w, { ResizeObserver: watcher, IntersectionObserver: watcher, scrollTo() {} });
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.Element.prototype.scrollTo = function () {};
  w.Element.prototype.scrollIntoView = function () {};
  w.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  w.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
  w.document.elementFromPoint = () => null;
  w.addEventListener('error', (e: any) => errors.push(String(e.error?.stack ?? e.message)));
  w.console.error = (...a: any[]) => {
    const msg = a.map(String).join(' ');
    if (!/pdf|worker|canvas|Not implemented/i.test(msg)) errors.push(msg);
  };
  setUp?.(w);
  w.eval(code);

  function $(sel: string) {
    return w.document.querySelector(sel);
  }
  function $$(sel: string): any[] {
    return [...w.document.querySelectorAll(sel)];
  }
  function text(el: any): string {
    return el.textContent.replace(/\s+/g, ' ').trim();
  }
  function byText(sel: string, what: string | RegExp) {
    return $$(sel).find((e) => (typeof what === 'string' ? text(e) === what : what.test(text(e))));
  }
  async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 15_000): Promise<T> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(30);
    }
    throw new Error(`Timed out waiting for ${what}\nPage text: ${w.document.body.textContent.slice(0, 1500)}\nErrors: ${errors.join('\n')}`);
  }
  function click(el: any) {
    el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
    el.click();
  }
  async function press(sel: string, text: string | RegExp) {
    click(await until(() => byText(sel, text), `${sel} ${text}`));
    await sleep(20);
  }
  async function type(el: any, value: string) {
    const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.setSelectionRange?.(value.length, value.length);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    await sleep(20);
  }
  function choose(el: any, value: string) {
    Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
  }
  /** The field that belongs to a label, by its words. */
  function field(label: string | RegExp): any {
    const inside = byText('label', label)?.querySelector('input, textarea, select');
    const says = (e: any) => e.getAttribute('aria-label') ?? '';
    return inside ?? $$('input, textarea, select').find((e) => (typeof label === 'string' ? says(e) === label : label.test(says(e))));
  }
  async function key(el: any, k: string, extra = {}) {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
    await sleep(20);
  }
  return page;
}
export type Page = ReturnType<typeof openPage>;

/** What pdf.js takes from a browser and jsdom doesn't have. Everything is on screen, and drawing goes nowhere. For a client bundled with `pages`. */
export function withPages(w: any, width: number) {
  Object.assign(w, {
    Uint8Array,
    ArrayBuffer,
    structuredClone,
    Response,
    Request,
    Headers,
    ReadableStream,
    Path2D: class {},
    DOMMatrix: class {},
    ImageData: class {},
    IntersectionObserver: class {
      constructor(private fn: any) {}
      observe(el: any) {
        this.fn([{ isIntersecting: true, target: el }]);
      }
      disconnect() {}
    },
  });
  const answers: Record<string, any> = { measureText: () => ({ width: 10 }), getImageData: () => ({ data: [] }) };
  const nothing: any = new Proxy(function () {}, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : (answers[k as string] ?? nothing)),
    set: () => true,
    apply: () => nothing,
  });
  w.HTMLCanvasElement.prototype.getContext = () => nothing;
  w.HTMLCanvasElement.prototype.toBlob = (done: any) => done(null);
  Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => width });
}

let code: Promise<string> | undefined;
/** The same for someone who is signed in already. */
export async function openApp(base: string, cookie: string, at = '/') {
  return openPage(base, await (code ??= bundleClient()), at, cookie);
}
