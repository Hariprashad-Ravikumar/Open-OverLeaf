/** Sharing between browsers when a page dies at any moment, or a line is slow. What a database says has to fit together after every write. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';
import WS, { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { memoryStore, type Store } from '../client/src/local/store';
import { Kind, openRoom, prove, seal } from '../shared/room';
import { packBatch } from '../shared/shared-project';
import { readLink } from '../shared/sharelink';
import { browser, same, server, skip, stops, type Browser } from './browsers';
import { sleep, waitFor } from './helpers';

/** A database of which there is a copy from after every write, as a page would find it that died right then. */
function copied() {
  const kept = memoryStore();
  const copies: { wrote: string[]; all: Record<string, unknown> }[] = [];
  const store: Store = {
    ...kept,
    async save(changes) {
      await kept.save(changes);
      copies.push({ wrote: Object.keys(changes), all: Object.fromEntries(await kept.list('')) });
    },
  };
  return { store, copies };
}
async function from(all: Record<string, unknown>, id: string): Promise<Browser> {
  const store = memoryStore();
  await store.save(all);
  const b = await browser('', store);
  await b.open(id);
  return b;
}
/** Goes on in the same moment in which it is so. */
const once = async (is: () => Promise<boolean>) => {
  for (const until = Date.now() + 10_000; !(await is()); await new Promise(setImmediate)) assert.ok(Date.now() < until, 'It never came');
};

type Way = 'up' | 'down';
/** A line to the relay with a hand on it. `pass` says for everything on it whether it goes on. */
async function line(address: string, pass: (way: Way, data: Buffer, binary: boolean) => boolean) {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const held: (() => void)[] = [];
  wss.on('connection', (ws, req) => {
    const up = new WS(address + req.url);
    const early: (() => void)[] = [];
    const send = (to: WS, d: Buffer, binary: boolean) => () => to.readyState === 1 && to.send(d, { binary });
    ws.on('message', (d: Buffer, binary) => {
      const go = send(up, d, binary);
      if (!pass('up', d, binary)) held.push(go);
      else if (up.readyState === 0) early.push(go);
      else go();
    });
    up.on('open', () => early.forEach((go) => go()));
    up.on('message', (d: Buffer, binary) => (pass('down', d, binary) ? send(ws, d, binary)() : held.push(send(ws, d, binary))));
    const end = () => (up.terminate(), ws.terminate());
    for (const s of [up, ws]) (s.on('close', end), s.on('error', end));
  });
  stops.push(() => (wss.clients.forEach((c) => c.terminate()), wss.close()));
  return { address: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`, held, cut: () => wss.clients.forEach((c) => c.terminate()) };
}
/** Kinds of frames, as they stand in the first byte. What comes from the relay has a type and a number before that. */
const [LOG, KEPT] = [1, 1];

test('a page that dies right after it kept a picture has not lost what others typed a moment before', async () => {
  const srv = await server();
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const { store, copies } = copied();
  const bob = await browser('Bob', store);
  await bob.join((await ada.share(srv.address)).edit!);
  await same(ada, bob);
  await bob.b.flush();
  await ada.type('main.tex', 0, 'Typed by Ada. ');
  await once(async () => (await bob.text('main.tex')).startsWith('Typed'));
  await bob.call('PUT', bob.at('/upload?path=fig.png'), strToU8('a picture'));
  const died = copies.find((c) => c.wrote.includes(`file/${bob.id}/fig.png`))!;
  await bob.leave();
  const back = await from(died.all, bob.id);
  const all = await same(ada, back);
  assert.match(all.files['main.tex'] as string, /^Typed by Ada/);
  assert.ok('fig.png' in all.files);
});

test('whenever a page dies, it comes back with what everybody has, and with what it kept itself', async () => {
  const srv = await server();
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  await ada.call('PUT', ada.at('/upload?path=old.png'), strToU8('old'));
  await ada.call('POST', ada.at('/files'), { path: 'notes.tex', content: 'Notes' });
  const { store, copies } = copied();
  const bob = await browser('Bob', store);
  await bob.join((await ada.share(srv.address)).edit!);
  await same(ada, bob);
  await bob.b.flush();
  const begin = copies.length;
  const typed: string[] = [];
  const upload = (path: string, what: string) => () => bob.call('PUT', bob.at(`/upload?path=${path}`), strToU8(what));
  const rename = (from: string, to: string) => () => bob.call('POST', bob.at('/rename'), { from, to });
  for (const act of [
    upload('new.png', 'new'),
    upload('old.png', 'newer'),
    rename('notes.tex', 'words.tex'),
    upload('new.png', 'newer still'),
    rename('new.png', 'fig.png'),
    upload('last.png', 'last'),
  ]) {
    const word = `Word${typed.length} `;
    typed.push(word);
    await ada.type('main.tex', 0, word);
    await once(async () => (await bob.text('main.tex')).startsWith(word));
    await act();
  }
  await same(ada, bob);
  await bob.leave();
  for (const [k, c] of copies.slice(begin).entries()) {
    const back = await from(c.all, bob.id);
    const { files } = await same(ada, back);
    const at = `after write ${k} of ${c.wrote.join(', ').replaceAll(bob.id, 'bob')}`;
    for (const w of typed) assert.ok((files['main.tex'] as string).includes(w), `${w}is there ${at}`);
    // The page that did not die went on, so the picture has the name of one or the other.
    const there = Object.keys(files).filter((f) => !f.endsWith(' suggestions'));
    assert.deepEqual(there.map((f) => (f === 'new.png' ? 'fig.png' : f)).sort(), ['ch/one.tex', 'fig.png', 'last.png', 'main.tex', 'old.png', 'words.tex'], at);
    await back.leave();
  }
});

test('an answer about a picture says nothing of texts that are still on their way', async () => {
  const srv = await server();
  const later: Record<Way, boolean> = { up: false, down: false };
  const bobs = await line(srv.address, (way, d, binary) => {
    if (!later[way]) return true;
    return way === 'down' ? !(binary && d[0] === KEPT) : !d.toString().startsWith('{"ask"');
  });
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const link = (await ada.share(srv.address)).edit!;
  const bob = await browser('Bob');
  await bob.join(by(link, bobs));
  await same(ada, bob);
  // His picture goes up after the others wrote something, and the line brings that late. A relay does this to a slow line.
  later.up = true;
  await bob.call('PUT', bob.at('/upload?path=fig.png'), strToU8('a picture'));
  await waitFor(async () => bobs.held.length === 1 && !(await bob.state()).waiting && !!(await ada.state()).missing);
  later.up = false;
  later.down = true;
  await ada.type('main.tex', 0, 'First. ');
  await waitFor(() => bobs.held.length === 2);
  await ada.type('main.tex', 0, 'Second. ');
  await waitFor(() => bobs.held.length === 3);
  const [ask, first] = bobs.held;
  ask();
  await waitFor(async () => !(await ada.state()).missing);
  first();
  await waitFor(async () => (await bob.text('main.tex')).startsWith('First'));
  later.down = false;
  bobs.cut();
  await same(ada, bob);
  assert.match(await bob.text('main.tex'), /^Second. First/);
});

/** The same link by way of another line. */
const by = (link: string, { address }: { address: string }) => link.replace(/[^/]+$/, Buffer.from(address).toString('base64url'));

test('a new name of a file that comes before what was changed earlier takes no text away', async () => {
  const srv = await server();
  let hold = false;
  const bobs = await line(srv.address, (way, d, binary) => !(hold && way === 'down' && binary && d[0] === KEPT));
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  await ada.call('POST', ada.at('/files'), { path: 'notes.tex', content: 'Notes of Ada' });
  const { store, copies } = copied();
  const bob = await browser('Bob', store);
  await bob.join(by((await ada.share(srv.address)).edit!, bobs));
  await same(ada, bob);
  hold = true;
  await ada.call('POST', ada.at('/comments'), { body: 'Hm', file: 'main.tex', anchor: '{}', quote: '' });
  await waitFor(() => bobs.held.length === 1);
  await ada.call('POST', ada.at('/rename'), { from: 'notes.tex', to: 'second.tex' });
  await waitFor(() => bobs.held.length === 2);
  bobs.held[1]();
  await sleep(700);
  // To Yjs the old name is gone and the new one waits.
  assert.equal(await bob.text('notes.tex'), 'Notes of Ada');
  bobs.held[0]();
  hold = false;
  assert.equal((await same(ada, bob)).files['second.tex'], 'Notes of Ada');
  await sleep(500);
  await bob.leave();
  for (const c of copies.slice(-3)) {
    const back = await from(c.all, bob.id);
    assert.equal((await same(ada, back)).files['second.tex'], 'Notes of Ada');
    await back.leave();
  }
});

test('a change goes out only after the relay has the one before it', async () => {
  const srv = await server();
  let drop = 0;
  const adas = await line(srv.address, (way, d, binary) => !(drop && way === 'up' && binary && d[0] === LOG && drop-- > 0));
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const { edit } = await ada.share(adas.address);
  const bob = await browser('Bob');
  await bob.join(by(edit!, srv));
  await same(ada, bob);
  // The first one gets lost on the way to the relay.
  drop = 1;
  await ada.type('main.tex', 0, 'First. ');
  await waitFor(() => adas.held.length === 1);
  await ada.type('main.tex', 7, 'Second. ');
  await ada.call('POST', ada.at('/files'), { path: 'new.tex', content: 'New' });
  await sleep(1200);
  assert.ok(!('new.tex' in (await bob.all()).files));
  adas.cut();
  const { files } = await same(ada, bob);
  assert.match(files['main.tex'] as string, /^First. Second/);
  assert.equal(files['new.tex'], 'New');
});

test('a snapshot that takes the place of the log holds nothing that never was in the log', { skip }, async () => {
  const srv = await server();
  let hold = false;
  let snapshots = 0;
  const adas = await line(srv.address, (way, d, binary) => {
    if (way === 'up' && binary && d[0] === Kind.SNAPSHOT) snapshots++;
    if (way === 'down' && !binary && d.toString().startsWith('{"tidy"')) return false;
    return !(hold && way === 'up' && binary && d[0] === LOG);
  });
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const { edit } = await ada.share(adas.address);
  const bob = await browser('Bob');
  await bob.join(by(edit!, srv));
  await same(ada, bob);
  const room = [...(srv.relay as any).rooms.values()][0];
  room.limits.tidyAfter = 1;
  await ada.type('main.tex', 0, 'Stored. ');
  await waitFor(() => adas.held.length === 1);
  room.limits.tidyAfter = 1000;
  await same(ada, bob);
  // The relay asks for a snapshot while this is on its way. If it never came there, only those who join later would have it.
  hold = true;
  await ada.type('main.tex', 8, 'On its way. ');
  await waitFor(() => adas.held.length === 2);
  await ada.type('main.tex', 20, 'Not even that. ');
  const [ask, change] = adas.held;
  ask();
  await sleep(900);
  assert.equal(snapshots, 0);
  hold = false;
  change();
  await waitFor(() => room.store.tidied() > 0);
  assert.equal(snapshots, 1);
  const cy = await browser('Cy');
  await cy.join(by(edit!, srv));
  const { files } = await same(ada, bob, cy);
  assert.match(files['main.tex'] as string, /^Stored. On its way. Not even that. /);
});

test('when the relay has no more room, a snapshot makes some, also with changes here that it did not take', { skip }, async () => {
  const srv = await server();
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const { edit } = await ada.share(srv.address);
  const bob = await browser('Bob');
  await bob.join(edit!);
  for (const word of ['One ', 'two ', 'three ']) {
    await ada.type('main.tex', 0, word);
    await same(ada, bob);
  }
  const room = [...(srv.relay as any).rooms.values()][0];
  room.limits.room = room.store.size() / 1.05;
  await ada.type('main.tex', 0, 'No room for this. ');
  await waitFor(() => room.store.tidied() > 0);
  const { files } = await same(ada, bob);
  assert.match(files['main.tex'] as string, /^No room for this. three two One /);
  assert.equal((await ada.state()).trouble, null);
});

test('when the database refuses a text and takes a picture, the text is asked for again after the page died', async () => {
  const srv = await server();
  const { store, copies } = copied();
  let refuses = false;
  const picky: Store = {
    ...store,
    save: async (c) => {
      if (refuses && Object.keys(c).some((k) => k.startsWith('doc/'))) throw new Error('Not now');
      return store.save(c);
    },
  };
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const bob = await browser('Bob', picky);
  await bob.join((await ada.share(srv.address)).edit!);
  await same(ada, bob);
  await bob.b.flush();
  refuses = true;
  await ada.call('PUT', ada.at('/upload?path=fig.png'), strToU8('a picture'));
  await ada.type('main.tex', 0, 'Typed by Ada. ');
  await waitFor(() => copies.at(-1)!.wrote.includes(`file/${bob.id}/fig.png`));
  await same(ada, bob);
  await sleep(600);
  await bob.b.flush().catch(() => {});
  const back = await from(copies.at(-1)!.all, bob.id);
  assert.match((await same(ada, back)).files['main.tex'] as string, /^Typed by Ada/);
  refuses = false;
});

test('a picture that was not there yet is soon asked for again, also when the news that it came is lost', async () => {
  const srv = await server();
  let hold = false;
  const adas = await line(srv.address, (way, d, binary) => !(hold && way === 'up' && binary && d[0] === Kind.BLOB));
  // What people say to each other without keeping it does not get to Bob.
  const bobs = await line(srv.address, (way, d, binary) => !(way === 'down' && binary && d[0] === 2));
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const { edit } = await ada.share(adas.address);
  const bob = await browser('Bob');
  await bob.join(by(edit!, bobs));
  await same(ada, bob);
  hold = true;
  await ada.call('PUT', ada.at('/upload?path=fig.png'), strToU8('a picture'));
  await waitFor(async () => adas.held.length === 1 && (await bob.state()).missing === 1);
  await sleep(300);
  hold = false;
  adas.held[0]();
  assert.deepEqual((await same(ada, bob)).files['fig.png'], strToU8('a picture'));
});

test('a change whose beginning somebody keeps back takes no file away, and is still there after the page died', async () => {
  const srv = await server();
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  await ada.call('POST', ada.at('/files'), { path: 'notes.tex', content: 'Notes of Ada' });
  await ada.call('PUT', ada.at('/upload?path=fig.png'), strToU8('a picture'));
  const { edit } = await ada.share(srv.address);
  const { store, copies } = copied();
  const bob = await browser('Bob', store);
  await bob.join(edit!);
  await same(ada, bob);
  // A program that is none of ours, with the link to edit.
  await ada.b.flush();
  const id = Object.entries(((await ada.store.get(`room/${ada.id}`)) as { at: Record<string, string> }).at);
  const [text, picture] = ['notes.tex', 'fig.png'].map((path) => id.find(([, p]) => p === path)![0]);
  const begin = async (key: string) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, (await ada.store.get<Uint8Array>(`${key}`))!);
    const changes: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => changes.push(u));
    return { doc, changes };
  };
  const list = await begin(`manifest/${ada.id}`);
  const notes = await begin(`doc/${ada.id}/notes.tex`);
  const files = list.doc.getMap<Y.Map<unknown>>('files');
  list.doc.getMap('meta').set('name', 'Another name');
  list.doc.transact(() => {
    files.get(text)!.set('path', 'notes-2.tex');
    files.get(picture)!.set('path', 'fig-2.png');
  });
  notes.doc.getText('content').insert(0, 'First. ');
  notes.doc.getText('content').insert(7, 'Second. ');
  const { room, secret } = readLink(edit!)!;
  const keys = await openRoom(room, secret);
  const ws = new WS(`${srv.address}/relay/v1/${room}?from=0`);
  stops.push(() => ws.terminate());
  const said: any[] = [];
  ws.on('message', (d: Buffer, binary) => !binary && said.push(JSON.parse(String(d))));
  await waitFor(() => said.length > 0);
  ws.send(JSON.stringify({ edit: await prove(keys, said[0].hello.nonce), readers: keys.readers }));
  await waitFor(() => said.some((m) => 'ready' in m));
  const send = async (k: number) =>
    ws.send(
      await seal(
        keys,
        Kind.LOG,
        new Uint8Array(),
        packBatch({
          who: 'eve',
          changes: [
            ['', list.changes[k]],
            [text, notes.changes[k]],
          ],
        }),
      ),
    );
  const last = () => said.findLast((m) => 'stored' in m)?.last ?? Infinity;
  await send(1);
  await waitFor(() => (copies.at(-1)!.all[`room/${bob.id}`] as { seen: number }).seen >= last());
  const died = copies.at(-1)!;
  for (const b of [bob, await from(died.all, bob.id)]) {
    const now = (await b.all()).files;
    assert.equal(now['notes.tex'], 'Notes of Ada');
    assert.deepEqual(now['fig.png'], strToU8('a picture'));
    await b.leave();
  }
  await send(0);
  const back = await from(died.all, bob.id);
  const all = await same(ada, back);
  assert.equal(all.files['notes-2.tex'], 'First. Second. Notes of Ada');
  assert.deepEqual(all.files['fig-2.png'], strToU8('a picture'));
});

test('what is typed here is never kept without the note that it has to go out', async () => {
  const srv = await server();
  const { store, copies } = copied();
  const ada = await browser('Ada', store);
  await ada.open(await ada.make());
  await ada.share(srv.address);
  await ada.b.flush();
  const begin = copies.length;
  // Once in a while a change also makes a version for the history, and that writes down what waits.
  (await (ada.b as any).open.get(ada.id)).snapshotAt = 0;
  await ada.type('main.tex', 0, 'Typed. ');
  await waitFor(() => copies.slice(begin).some((c) => c.wrote.includes(`file/${ada.id}/main.tex`)));
  const first = copies.slice(begin).find((c) => c.wrote.includes(`file/${ada.id}/main.tex`))!;
  assert.ok(first.wrote.some((k) => k.startsWith(`out/${ada.id}/`)));
});

test('when the disk refuses a picture twice in a row, everybody has the one from before', async () => {
  for (const early of [false, true]) {
    const srv = await server();
    const kept = memoryStore();
    let full = false;
    const store: Store = {
      ...kept,
      async save(c) {
        await sleep(5);
        if (full && Object.keys(c).some((k) => k.startsWith('file/') && k.endsWith('.png') && c[k])) throw new Error('no room');
        return kept.save(c);
      },
    };
    const ada = await browser('Ada', store);
    await ada.open(await ada.make());
    const put = (text: string) => ada.call('PUT', ada.at('/upload?path=fig.png'), strToU8(text));
    const has = async (b: Browser) => new TextDecoder().decode((await b.call('GET', b.at('/raw?path=fig.png'))).data);
    await put('old picture');
    const { edit } = await ada.share(srv.address);
    const bob = await browser('Bob');
    await bob.join(edit!);
    // Also when the relay may not have the first one yet.
    if (!early) await same(ada, bob);
    full = true;
    const said = await Promise.allSettled([put('new picture 1'), put('new picture 2')]);
    full = false;
    assert.deepEqual(
      said.map((r) => r.status),
      ['rejected', 'rejected'],
    );
    assert.equal(await has(ada), 'old picture');
    await same(ada, bob);
    assert.equal(await has(bob), 'old picture');
    // The first of two that are taken doesn't come back.
    await Promise.all([put('new picture 3'), put('new picture 4')]);
    await same(ada, bob);
    assert.equal(await has(bob), 'new picture 4');
  }
});
