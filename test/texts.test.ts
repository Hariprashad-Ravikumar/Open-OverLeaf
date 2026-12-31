import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { ApiError } from '../client/src/api.js';
import { memoryStore, type Store } from '../client/src/local/store.js';
import { mergeTexts, Texts, type TextServer } from '../client/src/texts.js';
import { listChanges, viewWithout } from '../shared/tracking.js';
import { sleep, waitFor } from './helpers.js';

const user = { id: 'ada', name: 'Ada' };

/** A server with documents in memory, that can go away, forget and refuse. */
function fakeServer() {
  const docs = new Map<string, Y.Doc>();
  const ids = new Map<string, string>();
  const links = new Set<any>();
  const s = {
    up: true,
    /** Answers that something is on disk. */
    stores: true,
    writes: true,
    suggestOnly: false,
    access: true,
    docs,
    ids,
    put(path: string, id: string, text: string) {
      const d = new Y.Doc();
      d.getText('content').insert(0, text);
      docs.set(id, d);
      ids.set(path, id);
    },
    text: (path: string) => docs.get(ids.get(path)!)!.getText('content').toString(),
    down() {
      s.up = false;
      for (const l of links) l.drop();
    },
    back() {
      s.up = true;
      for (const l of links) l.connect();
    },
    async find(_p: string, path: string, doc?: string) {
      if (!s.up) throw new ApiError('no connection', 0);
      const at = [...ids].find(([, id]) => id === doc)?.[0] ?? path;
      if (!ids.has(at)) throw new ApiError('No such file', 404);
      return { docId: ids.get(at)!, path: at, suggest: s.suggestOnly };
    },
    mine: async () => {
      if (!s.up) throw new ApiError('no connection', 0);
      return s.access ? ['p', 'q'] : ['q'];
    },
    link(_p: string, docId: string, ydoc: Y.Doc) {
      const heard: Record<string, ((e: any) => void)[]> = {};
      const once: (() => void)[] = [];
      const say = (event: string, e: unknown) => heard[event]?.forEach((f) => f(e));
      const theirs = docs.get(docId);
      const awareness = new Awareness(ydoc);
      let on = false;
      const inn = (u: Uint8Array, origin: unknown) => origin !== link && Y.applyUpdate(ydoc, u, link);
      const out = (u: Uint8Array, origin: unknown) => origin !== link && on && take(u);
      const take = (u: Uint8Array) => {
        if (!s.writes) return;
        if (s.suggestOnly) {
          const trial = new Y.Doc();
          Y.applyUpdate(trial, Y.encodeStateAsUpdate(theirs!));
          Y.applyUpdate(trial, u);
          if (viewWithout(trial, user.id) !== viewWithout(theirs!, user.id)) return void queueMicrotask(() => link.drop(4410));
        }
        Y.applyUpdate(theirs!, u, link);
      };
      const link: any = {
        awareness,
        synced: false,
        on: (event: string, f: any) => void (heard[event] ??= []).push(f),
        once: (_e: string, f: any) => void once.push(f),
        ask: (n: number) => on && s.stores && setTimeout(() => on && say('stored', s.writes ? n : 0), 1),
        connect() {
          setTimeout(() => {
            if (!s.up || on || !links.has(link)) return;
            if (docs.get(docId) !== theirs || !theirs) return say('connection-close', { code: 4409 });
            on = true;
            say('status', { status: 'connected' });
            const missing = Y.encodeStateAsUpdate(ydoc, Y.encodeStateVector(theirs));
            Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(ydoc)), link);
            theirs.on('update', inn);
            if (missing.length > 2) take(missing);
            if (!on) return;
            link.synced = true;
            for (const f of once.splice(0)) f();
          }, 2);
        },
        drop(code?: number) {
          if (!on) return;
          on = false;
          link.synced = false;
          theirs?.off('update', inn);
          say('status', { status: 'disconnected' });
          if (code) say('connection-close', { code, reason: '' });
        },
        disconnect: () => link.drop(),
        destroy() {
          link.drop();
          links.delete(link);
          ydoc.off('update', out);
          awareness.destroy();
        },
      };
      links.add(link);
      ydoc.on('update', out);
      link.connect();
      return link;
    },
  };
  return s;
}
const made: Texts[] = [];
const texts = (s: TextServer, store: Store, more = {}) => {
  made.push(new Texts(store, s, { user, ...more }));
  return made.at(-1)!;
};
after(() => Promise.all(made.map((t) => t.forget())));
const changes = async (store: Store) => (await store.keys('ada/')).filter((k) => k.includes('/u/'));

test('what is typed online is kept until the server has it on disk, and then let go', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'Hello');
  s.stores = false;
  const store = memoryStore();
  const all = texts(s, store);
  const t = await all.open('p', 'main.tex');
  t.ytext.insert(5, ' world');
  assert.ok(all.atRisk(), 'nothing holds the words yet');
  await t.settled();
  assert.equal(all.atRisk(), false);
  assert.equal(all.askToStay(), false);
  assert.equal((await changes(store)).length, 1);
  assert.equal(s.text('main.tex'), 'Hello world');
  s.stores = true;
  t.ytext.insert(11, '!');
  await waitFor(async () => !(await changes(store)).length);
  assert.equal(t.unsent, false);
  t.leave();
});

test('text typed without a connection comes back in a new tab and reaches the server', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'Hello');
  const store = memoryStore();
  const first = await texts(s, store).open('p', 'main.tex');
  await waitFor(async () => (await store.keys('ada/p/s/')).length > 0);
  s.down();
  first.ytext.insert(0, 'Typed on a train. ');
  await first.settled();
  assert.ok(!first.atRisk && first.cutOff, 'the text is safe, and the page can only load again with a connection');
  // The tab is gone, and nobody says goodbye. A new one still finds no server.
  const second = texts(s, store);
  const t = await second.open('p', 'main.tex');
  assert.equal(t.ytext.toString(), 'Typed on a train. Hello');
  t.ytext.insert(0, 'Still offline. ');
  await t.settled();
  // On the third try the server is there, and the project page is not even open.
  s.back();
  s.docs.get('d1')!.getText('content').insert(5, ', all');
  const third = texts(s, store);
  assert.equal((await third.waiting()).length, 1);
  await third.sendWaiting();
  await waitFor(() => s.text('main.tex') === 'Still offline. Typed on a train. Hello, all');
  await waitFor(async () => !(await third.waiting()).length);
});

test('two tabs that type without a connection both keep their words', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'Hello');
  const store = memoryStore();
  const a = await texts(s, store).open('p', 'main.tex');
  const b = await texts(s, store).open('p', 'main.tex');
  await sleep(20);
  s.down();
  a.ytext.insert(0, 'A ');
  b.ytext.insert(0, 'B ');
  await Promise.all([a.settled(), b.settled()]);
  s.up = true;
  await texts(s, store).sendWaiting();
  await waitFor(() => /A /.test(s.text('main.tex')) && /B /.test(s.text('main.tex')));
});

test('a file that was never open needs the server, and one that was does not', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One');
  s.put('two.tex', 'd2', 'Two');
  const all = texts(s, memoryStore());
  (await all.open('p', 'main.tex')).leave();
  await waitFor(() => all.knows('p', 'main.tex'));
  await sleep(20);
  s.down();
  assert.equal(await all.knows('p', 'two.tex'), false);
  await assert.rejects(all.open('p', 'two.tex'), /never open on this device/);
  assert.equal((await all.open('p', 'main.tex')).ytext.toString(), 'One');
});

test('a closed editor hands over to the connection that comes back', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One');
  const all = texts(s, memoryStore());
  const t = await all.open('p', 'main.tex');
  s.down();
  t.ytext.insert(3, ' more');
  t.leave();
  assert.equal(t.gone, false, 'it waits');
  s.back();
  await waitFor(() => s.text('main.tex') === 'One more');
  await waitFor(() => t.gone);
});

test('when the document was replaced meanwhile, the typing is merged into the new one', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One. Two. Three.');
  const store = memoryStore();
  const t = await texts(s, store).open('p', 'main.tex');
  await sleep(20);
  s.down();
  t.ytext.insert(4, ' And a half.');
  await t.settled();
  s.put('main.tex', 'd9', 'One. Two. Three. Four.');
  s.up = true;
  const again = await texts(s, store).open('p', 'main.tex');
  assert.equal(again.ytext.toString(), 'One. And a half. Two. Three. Four.');
  await waitFor(() => s.text('main.tex') === 'One. And a half. Two. Three. Four.');
  await waitFor(async () => !(await changes(store)).length);
});

test('a change that a reviewer may not make turns into a suggestion', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One. Two.');
  const store = memoryStore();
  const all = texts(s, store);
  let again = 0;
  const t = await all.open('p', 'main.tex', { onAgain: () => again++ });
  await sleep(20);
  s.down();
  t.ytext.insert(4, ' Half.');
  s.suggestOnly = true;
  s.back();
  await waitFor(() => again === 1);
  assert.equal(s.text('main.tex'), 'One. Two.');
  const next = await all.open('p', 'main.tex');
  assert.equal(listChanges(next.ydoc).length, 1);
  await waitFor(() => s.text('main.tex') === 'One. Half. Two.');
  await waitFor(async () => !(await changes(store)).length);
  assert.equal(listChanges(s.docs.get('d1')!).length, 1, 'to the others it is a suggestion too');
});

test('text that has no place any more is offered as a copy', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One.');
  const store = memoryStore();
  const t = await texts(s, store).open('p', 'main.tex');
  await sleep(20);
  s.down();
  t.ytext.insert(4, ' Lost?');
  await t.settled();
  s.ids.clear();
  s.up = true;
  const told: string[] = [];
  let taken = false;
  const all = texts(s, store, { onStranded: async (path: string, text: string) => (told.push(`${path}: ${text}`), taken) });
  await all.sendWaiting();
  assert.deepEqual(told, ['main.tex: One. Lost?']);
  assert.equal((await all.waiting()).length, 1, 'it stays until someone took the copy');
  taken = true;
  await all.sendWaiting();
  assert.equal((await all.waiting()).length, 0);
});

test('someone who may only read is told once, and the text is not pushed again and again', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One.');
  const store = memoryStore();
  const told: string[] = [];
  const all = texts(s, store, { onStranded: async (_p: string, text: string) => (told.push(text), false) });
  let again = 0;
  const t = await all.open('p', 'main.tex', { onAgain: () => again++ });
  await sleep(20);
  s.down();
  t.ytext.insert(4, ' More.');
  s.writes = false;
  s.back();
  await waitFor(() => again === 1);
  const next = await all.open('p', 'main.tex', { onAgain: () => again++ });
  assert.equal(next.ytext.toString(), 'One.');
  await sleep(400);
  assert.deepEqual(told, ['One. More.']);
  assert.equal(again, 1);
});

test('signing out or losing access leaves nothing on the device', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One.');
  const store = memoryStore();
  const all = texts(s, store);
  const t = await all.open('p', 'main.tex');
  await all.open('q', 'main.tex');
  await sleep(20);
  s.down();
  t.ytext.insert(4, ' More.');
  await all.forget('p');
  assert.equal((await store.keys('ada/p/')).length, 0);
  assert.ok((await store.keys('ada/q/')).length);
  await all.forget();
  await sleep(50);
  assert.equal((await store.keys('')).length, 0);
});

test('a project that was lost while nobody was here is cleared on the next visit, and only then', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One.');
  const store = memoryStore();
  const all = texts(s, store);
  for (const p of ['p', 'q']) (await all.open(p, 'main.tex')).leave();
  await waitFor(async () => (await store.keys('')).filter((k) => k.includes('/s/')).length === 2);
  s.access = false;
  s.up = false;
  await texts(s, store).sendWaiting();
  assert.ok((await store.keys('ada/p/')).length, 'without an answer nothing is deleted');
  s.up = true;
  await texts(s, store).sendWaiting();
  assert.equal((await store.keys('ada/p/')).length, 0);
  assert.ok((await store.keys('ada/q/')).length);
});

test('without a database the tab has to stay open', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', 'One.');
  const all = texts(s, memoryStore(), { lasts: false });
  const t = await all.open('p', 'main.tex');
  s.down();
  t.ytext.insert(4, ' More.');
  await t.settled();
  assert.ok(all.atRisk());
  s.back();
  await waitFor(() => !all.atRisk());
});

test('a long time offline does not pile up records', async () => {
  const s = fakeServer();
  s.put('main.tex', 'd1', '');
  const store = memoryStore();
  const t = await texts(s, store).open('p', 'main.tex');
  await sleep(20);
  s.down();
  for (let i = 0; i < 450; i++) {
    t.ytext.insert(t.ytext.length, 'x');
    await t.settled();
  }
  assert.ok((await changes(store)).length <= 201);
  assert.equal((await texts(s, store).open('p', 'main.tex')).ytext.length, 450);
});

test('two sides of a text are merged', () => {
  assert.equal(mergeTexts('a b c', 'a B c', 'a b c d'), 'a B c d');
  assert.equal(mergeTexts('same', 'ours', 'same'), 'ours');
});
