/** Sharing between browsers when much happens at the same moment, in several tabs, or on purpose. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';
import WS, { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { Backend } from '../client/src/local/backend';
import { memoryStore, type Store } from '../client/src/local/store';
import { readLink } from '../shared/sharelink';
import { applyTracked, listChanges, settle } from '../shared/tracking';
import { Undo } from '../shared/undo';
import { browser, pair, same, server, skip, stops, type Browser } from './browsers';
import { sleep, waitFor } from './helpers';

/** A database that is busy. It keeps the order, and what is asked of it after `hold` waits for the function that this gives. */
function busyStore(wait: () => Promise<unknown> = async () => {}) {
  const kept = memoryStore();
  let line: Promise<unknown> = Promise.resolve();
  let gate: Promise<unknown> = Promise.resolve();
  const next = <T>(fn: () => Promise<T>): Promise<T> => {
    const closed = gate;
    const mine = line.then(async () => (await closed, await wait(), fn()));
    line = mine.catch(() => {});
    return mine;
  };
  const store: Store = {
    get: (k) => next(() => kept.get(k)),
    list: (k) => next(() => kept.list(k)),
    keys: (k) => next(() => kept.keys(k)),
    save(changes) {
      const now = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v === undefined ? v : structuredClone(v)]));
      return next(() => kept.save(now));
    },
  };
  const hold = () => {
    let go = () => {};
    gate = new Promise<void>((r) => (go = r));
    return () => ((gate = Promise.resolve()), go());
  };
  return { store, kept, hold };
}
const words = (v: unknown) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : v);
/** What each file holds, pictures too, as letters. */
const files = async (b: Browser): Promise<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries((await b.all()).files)
      .filter(([f]) => !f.endsWith(' suggestions') && !/^(main|ch\/one)\.tex$/.test(f))
      .map(([f, v]) => [f, words(v)]),
  );
/** The same after the page was loaded again, from nothing but its database. */
async function reloaded(b: Browser, store: Store): Promise<Browser> {
  await b.leave();
  const back = await browser('', store);
  await back.open(b.id);
  return back;
}

/** Ada does one thing while her database is busy, and in the middle of it Bob does another, which arrives at once. */
async function meanwhile(adas: (ada: Browser) => Promise<unknown>, bobs: (bob: Browser) => Promise<unknown>, before?: (ada: Browser) => Promise<unknown>) {
  const srv = await server();
  const slow = busyStore();
  const [ada, bob] = [await browser('Ada', slow.store), await browser('Bob')];
  await ada.open(await ada.make());
  await ada.call('POST', ada.at('/files'), { path: 'notes.tex', content: 'Notes of Ada' });
  await ada.call('PUT', ada.at('/upload?path=fig.png'), strToU8('the old one'));
  await bob.join((await ada.share(srv.address)).edit!);
  await before?.(ada);
  await same(ada, bob);
  const go = slow.hold();
  const mine = adas(ada).catch((e) => assert.ok(e.status, e.stack));
  await sleep(30);
  await bobs(bob);
  await sleep(700);
  go();
  await mine;
  await same(ada, bob);
  const there = await files(bob);
  assert.deepEqual(await files(await reloaded(ada, slow.kept)), there, 'and the same after a reload');
  return there;
}
const upload = (path: string, what: string) => (b: Browser) => b.call('PUT', b.at(`/upload?path=${path}`), strToU8(what));
const rename = (from: string, to: string) => (b: Browser) => b.call('POST', b.at('/rename'), { from, to });
const write = (path: string, content: string) => (b: Browser) => b.call('POST', b.at('/files'), { path, content });

test('a file gets a name that somebody else just gave to a new one: both stay', async () => {
  const there = await meanwhile(rename('notes.tex', 'intro.tex'), write('intro.tex', 'Intro of Bob'));
  assert.deepEqual(Object.keys(there).sort(), ['fig.png', 'intro (2).tex', 'intro.tex']);
  assert.deepEqual([there['intro.tex'], there['intro (2).tex']].sort(), ['Intro of Bob', 'Notes of Ada']);
});
test('a picture is replaced while somebody else gives it another name', async () => {
  assert.deepEqual(await meanwhile(upload('fig.png', 'new'), rename('fig.png', 'plot.png')), { 'notes.tex': 'Notes of Ada', 'plot.png': 'new' });
});
test('a picture is replaced while somebody else deletes it', async () => {
  const there = await meanwhile(upload('fig.png', 'new'), (bob) => bob.call('DELETE', bob.at('/files?path=fig.png')));
  assert.deepEqual(there, { 'notes.tex': 'Notes of Ada', 'fig.png': 'new' });
});
test('two people replace a picture at once: all have the same one', async () => {
  const there = await meanwhile(upload('fig.png', 'of Ada'), upload('fig.png', 'of Bob'));
  assert.match(String(there['fig.png']), /^of (Ada|Bob)$/);
});
test('two people add a picture with one name at once: both stay', async () => {
  const there = await meanwhile(upload('new.png', 'of Ada'), upload('new.png', 'of Bob'));
  assert.deepEqual([there['new.png'], there['new (2).png']].sort(), ['of Ada', 'of Bob']);
});
test('a file is deleted while somebody else moves it away and puts a new one there', async () => {
  const there = await meanwhile(
    (ada) => ada.call('DELETE', ada.at('/files?path=notes.tex')),
    async (bob) => {
      await rename('notes.tex', 'keep.tex')(bob);
      await write('notes.tex', 'New from Bob')(bob);
    },
  );
  assert.deepEqual(there, { 'fig.png': 'the old one', 'keep.tex': 'Notes of Ada', 'notes.tex': 'New from Bob' });
});
test('a file is uploaded over one that somebody else just moved away: the new one of theirs stays', async () => {
  const there = await meanwhile(
    (ada) => ada.call('PUT', ada.at('/upload?path=notes.tex&keep=1'), strToU8('Second notes of Ada')),
    async (bob) => {
      await rename('notes.tex', 'keep.tex')(bob);
      await write('notes.tex', 'New from Bob')(bob);
    },
  );
  assert.deepEqual(there, {
    'fig.png': 'the old one',
    'keep.tex': 'Notes of Ada',
    'notes (2).tex': 'Second notes of Ada',
    'notes.tex': 'New from Bob',
  });
});

test('a picture with the name of a text is opened while somebody else moves it away and puts another one there', async () => {
  const there = await meanwhile(
    async (ada) => {
      await sleep(300);
      await ada.type('fig.tex', 0, 'Typed. ').catch((e) => assert.equal(e.status, 404));
    },
    async (bob) => {
      await sleep(1000);
      await rename('fig.tex', 'keep.tex')(bob);
      await rename('second.png', 'fig.tex')(bob);
    },
    async (ada) => {
      await upload('second.png', 'the second one')(ada);
      await rename('fig.png', 'fig.tex')(ada);
    },
  );
  assert.deepEqual(Object.keys(there).sort(), ['fig.tex', 'keep.tex', 'notes.tex']);
  assert.match(String(there['fig.tex']), /the second one$/);
  assert.match(String(there['keep.tex']), /the old one$/);
});

test('three people add, rename and delete the same few names with busy databases, and end with one project', async () => {
  for (const seed of (process.env.SEEDS ?? '1 2 4 19').split(' ').map(Number)) {
    let s = seed;
    const roll = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
    let calm = false;
    const stores = [0, 1, 2].map(() => busyStore(async () => calm || sleep(roll() * Number(process.env.DELAY ?? 8))));
    const srv = await server();
    const all: Browser[] = [];
    for (const [i, name] of ['Ada', 'Bob', 'Cy'].entries()) all.push(await browser(name, stores[i].store));
    const [ada, ...others] = all;
    await ada.open(await ada.make());
    const { edit } = await ada.share(srv.address);
    for (const b of others) await b.join(edit!);
    const names = ['a.tex', 'b.tex', 'x/a.tex', 'p.png', 'q.png'];
    const running: Promise<unknown>[] = [];
    for (let i = 0; i < 60; i++) {
      const who = all[Math.floor(roll() * 3)];
      const here = (await who.call('GET', who.at('/tree'))).filter((f: any) => f.type === 'file').map((f: any) => f.path);
      const [f, n, what] = [here[Math.floor(roll() * here.length)], names[Math.floor(roll() * names.length)], roll()];
      const act = async () => {
        if (what < 0.25) return upload(n, `contents ${i}`)(who);
        if (!f) return;
        if (what < 0.6) return f.endsWith('.png') ? undefined : who.type(f, 0, `${i} `);
        if (what < 0.85) return rename(f, names.filter((x) => x.slice(-3) === f.slice(-3))[Math.floor(roll() * 2)] ?? n)(who);
        if (what < 0.92) return who.call('DELETE', who.at(`/files?path=${encodeURIComponent(f)}`));
        return who.call('POST', who.at('/comments'), { body: `c${i}`, file: f, anchor: '{}', quote: '' });
      };
      running.push(act().catch((e) => assert.ok(e.status, e.stack)));
      if (roll() < 0.4) await sleep(roll() * 60);
    }
    await Promise.all(running);
    calm = true;
    const want = await same(...all);
    const back = [];
    for (const [i, b] of all.entries()) back.push(await reloaded(b, stores[i].kept));
    assert.deepEqual(await same(...back), want, `seed ${seed}, after a reload`);
    for (const b of back) await b.leave();
  }
});

test('the link to edit in a second tab makes a writer of the first one, and what it types arrives', async () => {
  const srv = await server();
  const { ada, edit, read } = await pair(srv);
  // Two tabs of one browser hear of each other's changes, and the second one never connects.
  const ears: ((id: string) => void)[] = [];
  const store = memoryStore();
  const tab = async (name: string) => {
    const mine = ears.length;
    ears.push(() => {});
    const others = {
      tell: (id: string) => ears.forEach((f, i) => i !== mine && setTimeout(() => f(id), 1)),
      hear: (f: (id: string) => void) => void (ears[mine] = f),
    };
    return browser(name, store, others);
  };
  const eve = await tab('Eve');
  await eve.join(read);
  assert.equal((await eve.state()).role, 'viewer');
  const second = await tab('');
  await second.call('POST', '/api/share/open', { ...readLink(edit)!, name: 'Eve' });
  const role = async () => [(await eve.state()).role, (await eve.call('GET', eve.at())).role, eve.b.mayType(eve.id), !!(await eve.state()).edit];
  await waitFor(async () => (await role())[0] === 'editor');
  assert.deepEqual(await role(), ['editor', 'editor', true, true]);
  await eve.type('main.tex', 0, '% from the first tab\n');
  await waitFor(async () => (await ada.text('main.tex')).startsWith('% from the first tab'));
  await eve.leave();
  const back = await browser('', store);
  await back.open(eve.id);
  await back.type('main.tex', 0, '% and later\n');
  await waitFor(async () => (await ada.text('main.tex')).startsWith('% and later'));
});

test('a tab that only looks at a shared project writes nothing over the one that has it open', async () => {
  const { ada, bob } = await pair(await server());
  await same(ada, bob);
  await bob.b.flush();
  const before = JSON.stringify(await bob.store.get(`room/${bob.id}`));
  const saved: string[] = [];
  const looks = { ...bob.store, save: (c: Record<string, unknown>) => (saved.push(...Object.keys(c)), bob.store.save(c)) } as Store;
  const second = await Backend.start(looks, null as never, [], '1');
  await second.handle('GET', `/api/projects/${bob.id}/tree`);
  await sleep(600);
  assert.deepEqual(
    saved.filter((k) => /^(room|manifest|file|doc|out)\//.test(k)),
    [],
  );
  assert.equal(JSON.stringify(await bob.store.get(`room/${bob.id}`)), before);
});

test('a link to edit with a changed letter in its key is turned away, and the project goes on', async () => {
  const srv = await server();
  const { ada, bob, edit } = await pair(srv);
  const { room, secret, address } = readLink(edit)!;
  const [w, content, seed] = secret.split('.');
  const bad = { room, address, name: 'X', secret: [w, (content[0] === 'A' ? 'B' : 'A') + content.slice(1), seed].join('.') };
  await assert.rejects(bob.call('POST', '/api/share/open', bad), /mistake/);
  const dee = await browser('Dee');
  await assert.rejects(dee.call('POST', '/api/share/open', bad), /mistake/);
  assert.deepEqual(await dee.call('GET', '/api/projects'), []);
  await bob.type('main.tex', 0, 'still here ');
  await same(ada, bob);
  assert.equal((await ada.state()).trouble, null);
  assert.match(await ada.text('main.tex'), /^still here/);
});

test('a picture for which the disk had no room is fetched again after a reload', async () => {
  const srv = await server();
  const kept = memoryStore();
  let full = false;
  const picture = (v: unknown) => (v as { data?: unknown } | undefined)?.data instanceof Uint8Array;
  const store = {
    ...kept,
    save: async (c: Record<string, unknown>) => {
      if (full && Object.values(c).some(picture)) throw new Error('No room');
      return kept.save(c);
    },
  } as Store;
  const ada = await browser('Ada', store);
  await ada.open(await ada.make());
  await upload('plot.png', 'as it was')(ada);
  const bob = await browser('Bob');
  await bob.join((await ada.share(srv.address)).edit!);
  await same(ada, bob);
  full = true;
  await upload('fig.png', 'the picture')(bob);
  await upload('plot.png', 'as it is now')(bob);
  const want = { 'fig.png': 'the picture', 'plot.png': 'as it is now' };
  await waitFor(async () => JSON.stringify(await files(ada)) === JSON.stringify(want));
  await sleep(600);
  // One of one's own is refused, and the others hear nothing of it.
  await assert.rejects(upload('mine.png', 'too much')(ada), /No room/);
  await assert.rejects(upload('fig.png', 'too much')(ada), /No room/);
  assert.deepEqual(await files(ada), want);
  await ada.leave().catch(() => {});
  full = false;
  const back = await browser('', kept);
  await back.open(ada.id);
  await waitFor(async () => (await files(back))['fig.png'] === 'the picture');
  await same(back, bob);
  assert.deepEqual(await files(back), want, 'the one that was replaced too');
});

test('a picture that somebody else replaces can be brought back from the history', async () => {
  const { ada, bob } = await pair(await server());
  await upload('fig.png', 'by Ada')(ada);
  await same(ada, bob);
  await upload('fig.png', 'by Bob')(bob);
  await same(ada, bob);
  const version = async () => (await ada.call('GET', ada.at('/history'))).find((v: any) => /fig\.png came in/.test(v.message));
  await waitFor(version);
  const { data } = await ada.call('GET', ada.at(`/history/file?sha=${(await version()).sha}&path=fig.png`));
  assert.equal(words(data), 'by Ada');
});

test('two people strike the same words without a connection, and each takes it back: they are there once', { skip }, async () => {
  const { ada, bob } = await pair(await server());
  await same(ada, bob);
  const docs = [await ada.b.doc(ada.id, 'ch/one.tex'), await bob.b.doc(bob.id, 'ch/one.tex')];
  const both = [ada, bob];
  const strike = (i: number, from: number, to: number) =>
    docs[i].transact(() => applyTracked(docs[i], [{ from, to, insert: '' }], { id: `u${i}`, name: `u${i}` }), 'editor');
  const back = (i: number) => {
    const ids = listChanges(docs[i]).flatMap((c) => (c.user === `u${i}` ? c.ids : []));
    docs[i].transact(() => settle(docs[i], ids, false), 'editor');
  };
  const before = docs[0].getText('content').toString();
  // Both at once, before either hears of the other.
  strike(0, 0, 8);
  strike(1, 4, 14);
  await same(...both);
  back(0);
  back(1);
  await same(...both);
  assert.equal(docs[0].getText('content').toString(), before);
});

test('what someone with the link to edit makes up on purpose stops nobody', async () => {
  const { ada, bob } = await pair(await server());
  await upload('ok.png', 'x'.repeat(1000))(bob);
  await same(ada, bob);
  const inside = async (b: Browser) => (await (b.b as any).open.get(b.id)).shared;
  const { manifest, texts, record } = await inside(bob);
  const list = manifest.doc.getMap('files');
  const made = (o: object) => new Y.Map(Object.entries(o));
  manifest.change(() => {
    list.set('deep', made({ path: `${'a/'.repeat(100_000)}x.tex`, kind: 'text' }));
    list.set('wide', made({ path: `${'a'.repeat(250)}/${'b'.repeat(250)}/x.tex`, kind: 'text' }));
    list.set('__proto__', made({ path: 'loop.png', kind: 'blob', blob: Object.values(record.blobs)[0], size: 1 }));
  });
  const text: Y.Doc = [...texts.values()][0].doc;
  text.getText('content').format(0, 5, { ins: { a: 1 } });
  text.getText('content').format(5, 5, { ins: 'x' });
  let asked = 0;
  const hers = await inside(ada);
  const ask = hers.ask.bind(hers);
  hers.ask = (what: any) => (what.get && asked++, ask(what));
  await sleep(1200);
  assert.equal(asked, 0);
  for (const what of ['', '/tree', '/notes', '/changes', '/history', '/submission', '/outline', '/notes.md']) await ada.call('GET', ada.at(what));
  assert.deepEqual(
    (await ada.call('GET', ada.at('/tree'))).map((f: any) => f.path),
    ['ch', 'ch/one.tex', 'main.tex', 'ok.png'],
  );
  // Nobody makes such a path here either, or the others would not see the file.
  await assert.rejects(write(`${'a/'.repeat(40)}x.tex`, '')(ada), /folders deep/);
  await assert.rejects(rename('ch', `${'a/'.repeat(30)}b`)(ada), /folders deep/);
  await same(ada, bob);
});

test('pictures that are replaced again and again do not fill the room for good', { skip }, async () => {
  const srv = await server();
  const { ada, bob } = await pair(srv);
  for (const r of (srv.relay as any).rooms.values()) r.limits.room = 400_000;
  for (let i = 0; i < 12; i++) {
    await ada.call('PUT', ada.at('/upload?path=fig.png'), new Uint8Array(60_000).fill(i));
    await sleep(120);
  }
  await ada.type('main.tex', 0, 'and text ');
  await same(ada, bob);
  assert.equal((await ada.state()).trouble, null);
  assert.equal(((await files(bob))['fig.png'] as string).charCodeAt(0), 11);
  assert.match(await bob.text('main.tex'), /^and text/);
});

test('old news of who is here, said again, brings nobody back, and without a connection no cursor stays', { skip }, async () => {
  const srv = await server();
  // Between Ada and the relay stands something that remembers what goes to her, and can say it again.
  const wss = new WebSocketServer({ port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const old: Buffer[] = [];
  let line: WS | null = null;
  wss.on('connection', (ws, req) => {
    const up = new WS(srv.address + req.url);
    line = ws;
    ws.on('message', (d: Buffer, binary) => up.readyState === 1 && up.send(d, { binary }));
    up.on('message', (d: Buffer, binary) => {
      if (binary && d[0] === 2) old.push(d);
      ws.send(d, { binary });
    });
    ws.on('close', () => up.close());
    up.on('close', () => ws.close());
    up.on('error', () => ws.close());
  });
  stops.push(() => (wss.clients.forEach((c) => c.terminate()), wss.close()));
  const { port } = wss.address() as { port: number };
  const { ada, bob } = await pair({ address: `ws://127.0.0.1:${port}` });
  const cursor = async (b: Browser) => {
    const doc = await b.b.doc(b.id, 'main.tex');
    const awareness = new Awareness(doc);
    stops.push(() => awareness.destroy());
    await b.b.watch(b.id, doc, awareness);
    const at = Y.createRelativePositionFromTypeIndex(doc.getText('content'), 2);
    awareness.setLocalState({ user: { name: 'B', color: '#112233' }, cursor: { anchor: at, head: at } });
    return awareness;
  };
  const cy = await browser('Cy');
  await cy.join((await ada.state()).edit!);
  const here = async () => (await ada.state()).here.map((p) => p.name).sort();
  await waitFor(async () => (await here()).length === 2);
  const hers = await cursor(ada);
  await cursor(bob);
  await waitFor(() => hers.getStates().size === 2);
  await cy.leave();
  await waitFor(async () => (await here()).join() === 'Bob');
  for (const d of [...old, ...old]) line!.send(d, { binary: true });
  await sleep(400);
  assert.deepEqual(await here(), ['Bob']);
  wss.clients.forEach((c) => c.terminate());
  await waitFor(() => hers.getStates().size === 1);
});

const HERE = 'We find no strong effect here.\n';
const content = (d: Y.Doc) => d.getText('content').toString();
test('strike, strike, reject, undo, undo in two browsers that share a project', async () => {
  const { ada, bob } = await pair(await server());
  await ada.call('POST', ada.at('/files'), { path: 'a.tex', content: HERE });
  await same(ada, bob);
  const [a, b] = [await ada.b.doc(ada.id, 'a.tex'), await bob.b.doc(bob.id, 'a.tex')];
  const undo = [a, b].map((d) => new Undo(d, { captureTimeout: 0, trackedOrigins: new Set(['me']) }));
  const both = async (text: string, struck: string[]) => {
    await same(ada, bob);
    for (const d of [a, b]) assert.deepEqual([content(d), listChanges(d).map((c) => c.deleted)], [text, struck]);
  };
  for (const w of ['strong ', 'no ']) {
    const from = content(b).indexOf(w);
    b.transact(() => applyTracked(b, [{ from, to: from + w.length, insert: '' }], { id: 'bob', name: 'Bob' }), 'me');
  }
  await both('We find effect here.\n', ['no strong ']);
  a.transact(() => settle(a, null, false), 'me');
  await both(HERE, []);
  undo[1].undo();
  await both(HERE, []);
  undo[0].undo();
  await both('We find effect here.\n', ['no strong ']);
});
