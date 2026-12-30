// Keeps the page and the parts of LaTeX that were used, so writing and compiling go on without a connection.
const APP = 'open-overleaf-app';
const TEX = 'open-overleaf-tex';
const SHELL = self.SHELL; // the files of this version, filled in by the build

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(APP)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(APP);
      const now = new Set(SHELL.map((p) => new URL(p, self.registration.scope).href));
      for (const r of await c.keys()) if (!now.has(r.url)) await c.delete(r);
      await self.clients.claim();
    })(),
  );
});

const keep = async (name, request, answer) => {
  if (answer.ok) await (await caches.open(name)).put(request, answer.clone()).catch(() => {});
  return answer;
};

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  const path = url.href.slice(self.registration.scope.length).split(/[?#]/)[0];
  // These have their contents in their name, so a kept copy is always right.
  const fixed = /^(assets|tex\/packs)\//.test(path);
  const name = path.startsWith('tex/') ? TEX : APP;
  e.respondWith(
    (async () => {
      const kept = await caches.match(e.request, { ignoreSearch: true });
      if (fixed && kept) return kept;
      try {
        return await keep(name, e.request, await fetch(e.request));
      } catch (error) {
        if (kept) return kept;
        throw error;
      }
    })(),
  );
});
