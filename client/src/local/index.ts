import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { relayAddress } from '../../../shared/sharelink';
import { folders, here, live, tellHere as tell, type EventLink } from '../live';
import { Backend, FileAnswer, type TemplateSource } from './backend';
import { WorkerCompiler } from './compiler';
import { memoryStore, openStore, type Store } from './store';

const sources = import.meta.glob('../../../templates/**', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

function templates(): TemplateSource[] {
  const byId = new Map<string, { info: Record<string, unknown>; files: Record<string, string> }>();
  for (const [key, text] of Object.entries(sources)) {
    const [, id, rel] = /templates\/([^/]+)\/(.+)$/.exec(key)!;
    const t = byId.get(id) ?? { info: {}, files: {} };
    byId.set(id, t);
    if (rel === 'template.json') t.info = JSON.parse(text);
    else t.files[rel] = text;
  }
  return [...byId]
    .sort((a, b) => Number(a[1].info.order ?? 99) - Number(b[1].info.order ?? 99))
    .map(([id, { info, files }]) => ({
      id,
      files,
      name: String(info.name),
      description: String(info.description),
      main: String(info.main ?? 'main.tex'),
      group: String(info.group ?? 'More'),
      example: !!info.example,
    }));
}

/** Puts a server inside the page: every request to /api/ is answered here and nothing leaves the browser. */
export async function install(version: string) {
  let store: Store;
  try {
    store = await openStore();
  } catch {
    store = memoryStore();
    here.keeps = false;
  }
  // Asks the browser not to clear the projects when the disk gets full.
  void navigator.storage?.persist?.().catch(() => {});

  const compiler = new WorkerCompiler(new URL(`${import.meta.env.BASE_URL}tex/`, location.href).href, (fetching) => tell({ fetching }));
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('open-overleaf') : null;
  const backend = await Backend.start(
    store,
    compiler,
    templates(),
    version,
    channel ? { tell: (id) => channel.postMessage(id), hear: (fn) => channel.addEventListener('message', (e) => fn(String(e.data))) } : undefined,
  );
  backend.readPages = async (pdf, pages) => (await import('./pagewords')).pageWords(pdf, pages);
  backend.onSaveError = (e) => tell({ problem: e.message });
  // Whoever puts this page online can name a relay for their visitors. The project itself names none.
  void fetch(new URL(`${import.meta.env.BASE_URL}relay.json`, location.href))
    .then((r) => (r.ok ? r.json() : null))
    .then((r) => typeof r?.address === 'string' && (backend.relay = relayAddress(r.address)))
    .catch(() => {});
  backend.onSaved = () => here.problem && tell({ problem: null });
  const leave = () => backend.flushNow();
  addEventListener('beforeunload', (e) => {
    if (here.problem && backend.unsaved) e.preventDefault();
  });
  // A newer version of the site is there and this page asked for a part of the old one.
  addEventListener('vite:preloadError', () => {
    leave();
    location.reload();
  });
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    backend.folders.lookNow();
    if (document.visibilityState === 'hidden') leave();
  });

  // Chrome, Edge and Opera have this. A test puts a folder of its own in place of the window.
  const pick = () =>
    (window as { __oolFolder?: FileSystemDirectoryHandle }).__oolFolder ?? window.showDirectoryPicker?.({ id: 'open-overleaf', mode: 'readwrite' });
  backend.folders.can = here.keeps && 'showDirectoryPicker' in window;
  if (backend.folders.can) {
    folders.choose = async () => {
      try {
        return !!(backend.folders.picked = (await pick()) ?? null);
      } catch (e) {
        if ((e as Error).name === 'AbortError') return false;
        throw e;
      }
    };
    folders.allow = (id) => backend.folders.allow(id);
  }

  const web = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return web(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    const type = new Headers(init?.headers).get('content-type') ?? '';
    const body = init?.body;
    try {
      const sent =
        body === undefined || body === null
          ? undefined
          : type.includes('json')
            ? JSON.parse(String(body))
            : new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
      const answer = await backend.handle(method, url.pathname + url.search, sent);
      if (init?.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      if (answer instanceof FileAnswer)
        return new Response(answer.data as BodyInit, { headers: { 'Content-Type': answer.type, 'X-File-Name': encodeURIComponent(answer.name) } });
      return typeof answer === 'string' ? new Response(answer, { headers: { 'Content-Type': 'text/plain' } }) : Response.json(answer ?? null);
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      return Response.json({ error: (e as Error).message }, { status: (e as { status?: number }).status ?? 500 });
    }
  };

  const save = async (url: string, open: boolean) => {
    const r = await fetch(url);
    if (!r.ok) return tell({ problem: (await r.json()).error });
    const link = URL.createObjectURL(await r.blob());
    if (open) window.open(link, '_blank');
    else Object.assign(document.createElement('a'), { href: link, download: decodeURIComponent(r.headers.get('x-file-name') ?? 'file') }).click();
    setTimeout(() => URL.revokeObjectURL(link), 60_000);
  };
  addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href^="/api/"]');
    if (!a) return;
    e.preventDefault();
    void save(a.getAttribute('href')!, a.getAttribute('target') === '_blank');
  });

  live.file = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error('No such file');
    return URL.createObjectURL(await r.blob());
  };

  live.events = (projectId) => {
    let off = () => {};
    let held = () => {};
    let closed = false;
    const connect = () => closed || void backend.connect(projectId).catch(() => {});
    const link: EventLink = {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      send: (data) => {
        const m = JSON.parse(String(data));
        if (m.type === 'focus') void backend.focus(projectId, m.file ?? null).catch(() => {});
      },
      close() {
        closed = true;
        off();
        held();
        backend.hold(projectId, false);
        void backend.close(projectId).catch(() => {});
      },
    };
    const say = (event: unknown) => link.onmessage?.call(link as WebSocket, new MessageEvent('message', { data: JSON.stringify(event) }));
    off = backend.listen(projectId, say);
    queueMicrotask(() => {
      Object.assign(link, { readyState: 1 });
      link.onopen?.call(link as WebSocket, new Event('open'));
    });
    // Two tabs with the same project would write over each other, so the second one says so.
    if (!navigator.locks) connect();
    else
      void navigator.locks
        .request(`open-overleaf/${projectId}`, { ifAvailable: true }, (lock) => {
          // The page may have gone on while it waited.
          if (closed) return;
          if (!lock) return say({ type: 'elsewhere' });
          backend.hold(projectId, true);
          connect();
          return new Promise<void>((resolve) => (held = resolve));
        })
        .catch(() => {});
    return link;
  };

  live.doc = (projectId, path, ydoc) => {
    const awareness = new Awareness(ydoc);
    let unwatch = () => {};
    const waiting: (() => void)[] = [];
    const link = {
      awareness,
      synced: false,
      on() {},
      once: (_event: 'sync', fn: () => void) => void waiting.push(fn),
      connect() {},
      disconnect() {},
      gone: false,
      destroy() {
        link.gone = true;
        awareness.destroy();
      },
    };
    void backend.doc(projectId, path).then((kept) => {
      if (link.gone) return;
      Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(kept), 'kept');
      const out = (u: Uint8Array, origin: unknown) => origin !== 'kept' && backend.mayType(projectId) && Y.applyUpdate(kept, u, 'editor');
      const back = (u: Uint8Array, origin: unknown) => origin !== 'editor' && Y.applyUpdate(ydoc, u, 'kept');
      ydoc.on('update', out);
      kept.on('update', back);
      void backend.watch(projectId, kept, awareness).then((stop) => (link.gone ? stop() : (unwatch = stop)));
      link.destroy = () => {
        link.gone = true;
        unwatch();
        ydoc.off('update', out);
        kept.off('update', back);
        awareness.destroy();
      };
      link.synced = true;
      for (const fn of waiting) fn();
    });
    return link;
  };

  // LaTeX comes in through the service worker, so that it is there without a connection from the first visit on.
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const ready = navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then(
      () =>
        navigator.serviceWorker.controller
          ? undefined
          : new Promise<void>((resolve) => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })),
      () => {},
    );
    void Promise.race([ready, new Promise((r) => setTimeout(r, 4000))]).then(() => compiler.start());
  } else compiler.start();
}
