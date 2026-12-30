import { JSDOM } from 'jsdom';
import WebSocket from 'ws';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One person's browser: the real app in jsdom, talking to a real server with its own cookie. */
export function openPage(base: string, code: string, path = '/', cookie = '') {
  const errors: string[] = [];
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: base + path,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window as any;
  const page = { w, errors, cookie, $, $$, byText, until, press, click, type, key, close: () => w.close() };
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
  w.eval(code);

  function $(sel: string) {
    return w.document.querySelector(sel);
  }
  function $$(sel: string): any[] {
    return [...w.document.querySelectorAll(sel)];
  }
  function byText(sel: string, text: string | RegExp) {
    return $$(sel).find((e) => (typeof text === 'string' ? e.textContent.trim() === text : text.test(e.textContent)));
  }
  async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 12_000): Promise<T> {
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
  async function key(el: any, k: string, extra = {}) {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
    await sleep(20);
  }
  return page;
}
export type Page = ReturnType<typeof openPage>;
