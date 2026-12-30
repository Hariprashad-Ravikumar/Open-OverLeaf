import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { bundleClient } from './ui-bundle.js';

let code: Promise<string> | undefined;

/** The real app in a page without a layout engine, signed in with a cookie and talking to a real server. */
export async function openPage(base: string, cookie: string, at = '/') {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: base + at,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w: any = dom.window;
  const errors: string[] = [];
  w.__oolTest = true;
  w.fetch = async (input: any, init: any = {}) => {
    const url = new URL(String(input), w.location.href);
    // Newer Node versions refuse files and abort signals that jsdom made.
    const body = init.body instanceof w.Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
    return fetch(url, { ...init, body, headers: { ...(init.headers ?? {}), cookie }, signal: undefined });
  };
  // Requests go through fetch above, which has the cookie.
  w.XMLHttpRequest = undefined;
  w.WebSocket = class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie } });
    }
  };
  w.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  w.IntersectionObserver = w.ResizeObserver;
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
  w.eval(await (code ??= bundleClient()));

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const $ = (sel: string): any => w.document.querySelector(sel);
  const $$ = (sel: string): any[] => [...w.document.querySelectorAll(sel)];
  const text = (el: any) => el.textContent.replace(/\s+/g, ' ').trim();
  const byText = (sel: string, what: string | RegExp) => $$(sel).find((e) => (typeof what === 'string' ? text(e) === what : what.test(text(e))));
  async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 15_000): Promise<T> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(30);
    }
    throw new Error(`Timed out waiting for ${what}\nPage text: ${text(w.document.body).slice(0, 2500)}\nErrors: ${errors.join('\n')}`);
  }
  const click = (el: any) => {
    el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
    el.click();
  };
  const press = async (sel: string, what: string | RegExp) => {
    click(await until(() => byText(sel, what), String(what)));
    await sleep(20);
  };
  const setValue = (el: any, proto: any, value: string, event: string) => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new w.Event(event, { bubbles: true }));
  };
  const type = (el: any, value: string) =>
    setValue(el, el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype, value, 'input');
  const choose = (el: any, value: string) => setValue(el, w.HTMLSelectElement.prototype, value, 'change');
  /** The field that belongs to a label, by its words. */
  const field = (label: string | RegExp): any => {
    const inside = byText('label', label)?.querySelector('input, textarea, select');
    const says = (e: any) => e.getAttribute('aria-label') ?? '';
    return inside ?? $$('input, textarea, select').find((e) => (typeof label === 'string' ? says(e) === label : label.test(says(e))));
  };
  return { w, $, $$, text, byText, until, click, press, type, choose, field, errors, sleep, close: () => w.close() };
}
