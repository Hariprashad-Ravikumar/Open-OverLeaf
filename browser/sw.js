// Keeps the page and the parts of LaTeX that were used, so writing and compiling go on without a connection.
const SHELL = self.SHELL; // the files of this version, filled in by the build
const APP = `open-overleaf-app-${self.VERSION}`;
const TEX = 'open-overleaf-tex';

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(APP)
      .then((c) => c.addAll(SHELL.map((p) => new Request(p, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      // A tab that is still open on the version before this one goes on asking for its files, so those stay one round longer.
      const old = (await caches.keys()).filter((k) => k.startsWith('open-overleaf-app-') && k !== APP);
      for (const k of old.slice(0, -1)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  // What stands after the # can be the key to a shared project, and that is nothing to keep here.
  const page = url.href.split('#')[0];
  const path = url.href.slice(self.registration.scope.length).split(/[?#]/)[0];
  // These have their contents in their name, so a kept copy is always right.
  const fixed = /^(assets|tex\/packs)\//.test(path);
  e.respondWith(
    (async () => {
      const mine = await caches.open(path.startsWith('tex/') ? TEX : APP);
      const kept = (await mine.match(page, { ignoreSearch: true })) ?? (fixed ? await caches.match(page, { ignoreSearch: true }) : undefined);
      if (fixed && kept) return kept;
      const answer = await fetch(e.request).catch((error) => {
        if (kept) return kept;
        throw error;
      });
      if (answer === kept) return kept;
      if (!answer.ok) return kept ?? answer;
      await mine.put(page, answer.clone()).catch(() => {});
      return answer;
    })(),
  );
});
