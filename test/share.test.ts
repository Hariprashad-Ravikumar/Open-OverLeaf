/** Sharing a project between browsers: several backends as in several browsers, with a real relay between them. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8 } from 'fflate';
import WS, { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { Backend, type Compiler, type TemplateSource } from '../client/src/local/backend';
import { memoryStore, type Store } from '../client/src/local/store';
import type { RelayServer } from '../server/src/relay';
import { Kind, newRoom, openRoom, prove, seal } from '../shared/room';
import { readLink, linkPath } from '../shared/sharelink';
import type { SharingState } from '../shared/sharing';
import { applyTracked, listChanges } from '../shared/tracking';
import { startServer, sleep, waitFor } from './helpers';

const templates: TemplateSource[] = [
  {
    id: 'blank',
    name: 'Blank',
    description: '',
    group: 'Papers',
    main: 'main.tex',
    files: { 'main.tex': '\\title{{{TITLE}}}\\input{ch/one}\n', 'ch/one.tex': 'One two three\n' },
  },
];
const tex: Compiler = {
  compile: async () => ({ pdf: strToU8('%PDF-1.5'), synctex: null, log: '', blg: '', output: '', aux: new Map(), read: [], part: null }),
  stop() {},
};
const stops: (() => unknown)[] = [];
after(async () => {
  for (const s of stops.reverse()) await s();
});
/** The address of another relay to try, such as the one for Cloudflare. What needs a hand on the relay itself is left out then. */
const OTHER = process.env.TRY_RELAY;
const skip = !!OTHER;
async function server(extra = {}) {
  const srv = await startServer({ relay: true, ...extra });
  let on = true;
  const stop = async () => on && ((on = false), await srv.stop());
  stops.push(stop);
  return { ...srv, stop, address: OTHER ?? srv.base.replace('http', 'ws') };
}

/** A browser of its own, with one project open. */
async function browser(name: string, store: Store = memoryStore()) {
  const b = await Backend.start(store, tex, templates, '1');
  if (name) await b.handle('PATCH', '/api/me', { name });
  const call = <T = any>(method: string, url: string, body?: unknown) => b.handle(method, url, body) as Promise<T>;
  const me = {
    b,
    store,
    call,
    id: '',
    news: [] as any[],
    off: () => {},
    at: (rest = '') => `/api/projects/${me.id}${rest}`,
    async open(id: string) {
      me.off();
      me.id = id;
      me.off = b.listen(id, (e) => me.news.push(e));
      await b.connect(id);
    },
    async leave() {
      me.off();
      await b.close(me.id);
    },
    make: async () => (await call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id as string,
    share: (address: string) => call<SharingState>('POST', me.at('/share'), { address }),
    state: () => call<SharingState>('GET', me.at('/share')),
    async join(link: string, as = name) {
      const { room, secret, address } = readLink(link)!;
      const { id } = await call('POST', '/api/share/open', { room, secret, address, name: as });
      await me.open(id);
    },
    type: async (file: string, at: number, text: string) => {
      const doc = await b.doc(me.id, file);
      doc.transact(() => doc.getText('content').insert(at, text), 'editor');
    },
    text: async (file: string) => (await b.doc(me.id, file)).getText('content').toString(),
    /** All there is, file by file, with suggestions and comments. */
    async all() {
      const info = await call('GET', me.at());
      const files: Record<string, unknown> = {};
      for (const f of info.tree) {
        if (f.type !== 'file') continue;
        const data = (await call('GET', me.at(`/raw?path=${encodeURIComponent(f.path)}`))).data;
        files[f.path] = data;
        if (typeof data === 'string') {
          const doc = await b.doc(me.id, f.path);
          assert.equal(doc.getText('content').toString(), data, `${name}: the document and the file ${f.path} are the same`);
          files[`${f.path} suggestions`] = listChanges(doc).map((c) => [c.user, c.inserted, c.deleted]);
        }
      }
      return {
        files,
        comments: await call('GET', me.at('/comments')),
        settings: [info.name, info.mainFile, info.trackAll, info.compiler, info.wordGoal, info.spelling],
      };
    },
  };
  stops.push(() => me.leave().catch(() => {}));
  return me;
}
type Browser = Awaited<ReturnType<typeof browser>>;
/** Waits until nothing is on its way, and checks that all have the same. */
async function same(...all: Browser[]) {
  let last = '';
  await waitFor(async () => {
    const states = await Promise.all(all.map((b) => b.state()));
    if (states.some((s) => s && (s.state !== 'shared' || s.waiting || s.missing))) return false;
    const now = JSON.stringify(await Promise.all(all.map((b) => b.all())));
    const still = now === last;
    last = now;
    if (!still) await sleep(100);
    return still;
  }, 15_000);
  const [first, ...rest] = await Promise.all(all.map((b) => b.all()));
  for (const r of rest) assert.deepEqual(r, first);
  return first;
}
const pair = async (srv: { address: string }) => {
  const [ada, bob] = [await browser('Ada'), await browser('Bob')];
  await ada.open(await ada.make());
  const { edit, read } = await ada.share(srv.address);
  await bob.join(edit!);
  return { ada, bob, edit: edit!, read };
};

test('a link opens the project in another browser, and both see what the other types', async () => {
  const srv = await server();
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  await ada.call('PUT', ada.at('/upload?path=fig.png'), new Uint8Array([1, 2, 3]));
  await ada.type('main.tex', 0, '% mine\n');
  const doc = await ada.b.doc(ada.id, 'ch/one.tex');
  doc.transact(() => applyTracked(doc, [{ from: 0, to: 3, insert: 'Uno' }], { id: 'me', name: 'Ada' }), 'editor');
  await ada.call('POST', ada.at('/comments'), { body: 'Why?', file: 'ch/one.tex', anchor: '{}', quote: 'two' });
  const s = await ada.share(srv.address);
  assert.equal(s.role, 'owner');
  assert.equal(s.host, new URL(srv.address).host);
  const bob = await browser('Bob');
  await bob.join(s.edit!);
  const all = await same(ada, bob);
  assert.ok('fig.png' in all.files && 'ch/one.tex' in all.files);
  assert.equal(all.settings[0], 'Paper');
  const info = await bob.call('GET', bob.at());
  assert.equal(info.role, 'editor');
  assert.notEqual(info.me.id, (await ada.call('GET', ada.at())).me.id, 'nobody is just "me" any more');
  // Suggestions and comments from before belong to Ada, also for Bob.
  assert.deepEqual(
    (all.files['ch/one.tex suggestions'] as any[]).map((c) => c[0]),
    [
      (await ada.call('GET', ada.at())).me.id,
      ...Array((all.files['ch/one.tex suggestions'] as any[]).length - 1).fill((await ada.call('GET', ada.at())).me.id),
    ],
  );
  await assert.rejects(bob.call('PATCH', bob.at(`/comments/${all.comments[0].id}`), { body: 'x' }), /your own/);
  // Both at once in the same paragraph.
  await Promise.all([ada.type('ch/one.tex', 4, 'ADA '), bob.type('ch/one.tex', 4, 'BOB ')]);
  await same(ada, bob);
  assert.match(await ada.text('ch/one.tex'), /BOB/);
  assert.match(await bob.text('ch/one.tex'), /ADA/);
  assert.deepEqual((await bob.call('GET', bob.at('/members'))).map((m: any) => m.name).sort(), ['Ada', 'Bob']);
});

test('files, folders, names, pictures, settings and comments go both ways', async () => {
  const { ada, bob } = await pair(await server());
  await bob.call('POST', bob.at('/files'), { path: 'new.tex', content: 'New\r\ntext' });
  await bob.call('POST', bob.at('/files'), { path: 'figs', type: 'folder' });
  await bob.call('PUT', bob.at('/upload?path=figs/a.png'), new Uint8Array(2_500_000).fill(3));
  await ada.call('POST', ada.at('/rename'), { from: 'ch', to: 'chapters' });
  await ada.call('PATCH', ada.at(), { name: 'Better name', trackAll: true, wordGoal: { words: 500, kind: 'goal' } });
  const { threadId } = await bob.call('POST', bob.at('/comments'), { body: 'Hm', file: 'main.tex', anchor: '{}', quote: 'x' });
  await same(ada, bob);
  await ada.call('POST', ada.at('/comments'), { body: 'Yes', threadId });
  await ada.call('POST', ada.at(`/comments/${threadId}/resolve`), { resolved: true });
  await ada.call('POST', ada.at('/rename'), { from: 'main.tex', to: 'paper.tex' });
  await bob.call('DELETE', bob.at('/files?path=new.tex'));
  await bob.call('PUT', bob.at('/upload?path=figs/a.png'), new Uint8Array([9]));
  const all = await same(ada, bob);
  assert.deepEqual(
    Object.keys(all.files)
      .filter((f) => !f.endsWith('suggestions'))
      .sort(),
    ['chapters/one.tex', 'figs/.gitkeep', 'figs/a.png', 'paper.tex'],
  );
  assert.deepEqual(all.settings.slice(0, 3), ['Better name', 'paper.tex', true]);
  assert.deepEqual([all.comments.length, all.comments[0].resolved, all.comments[0].file], [2, 1, 'paper.tex']);
  // What Bob deleted is in Ada's history, with his name.
  await waitFor(async () => (await ada.call('GET', ada.at('/history'))).some((v: any) => /^Before Bob deleted new\.tex/.test(v.message)));
  // A text that is typed in while it gets another name stays one text.
  await Promise.all([ada.call('POST', ada.at('/rename'), { from: 'chapters/one.tex', to: 'intro.tex' }), bob.type('chapters/one.tex', 0, 'Typed ')]);
  await same(ada, bob);
  assert.match(await ada.text('intro.tex'), /^Typed /);
});

test('without a connection both go on, and in the end nothing is lost or there twice', { skip }, async () => {
  const srv = await server();
  const { ada, bob } = await pair(srv);
  await ada.call('PUT', ada.at('/upload?path=p.png'), new Uint8Array([1]));
  await same(ada, bob);
  const port = srv.port;
  await srv.stop();
  await waitFor(async () => (await ada.state()).state !== 'shared' && (await bob.state()).state !== 'shared');
  await ada.type('ch/one.tex', 0, 'Offline Ada. ');
  await bob.type('ch/one.tex', 0, 'Offline Bob. ');
  await ada.call('POST', ada.at('/rename'), { from: 'p.png', to: 'ada.png' });
  await bob.call('POST', bob.at('/rename'), { from: 'p.png', to: 'bob.png' });
  await ada.call('POST', ada.at('/files'), { path: 'same.tex', content: 'by Ada' });
  await bob.call('POST', bob.at('/files'), { path: 'same.tex', content: 'by Bob' });
  await bob.call('POST', bob.at('/files'), { path: 'gone.tex', content: 'x' });
  await bob.call('DELETE', bob.at('/files?path=gone.tex'));
  assert.ok((await bob.state()).waiting > 0);
  // Bob closes his browser with all of that in it.
  await bob.leave();
  const back = await browser('', bob.store);
  const again = await server({ dataDir: srv.dataDir, port });
  assert.equal(again.port, port);
  await back.open(bob.id);
  const all = await same(ada, back);
  const text = await ada.text('ch/one.tex');
  for (const who of ['Ada', 'Bob']) assert.equal(text.split(`Offline ${who}. `).length, 2, text);
  assert.deepEqual([all.files['same.tex'], all.files['same (2).tex']].sort(), ['by Ada', 'by Bob']);
  assert.equal(Object.keys(all.files).filter((f) => f.endsWith('.png')).length, 1, 'one picture, with one of the two names');
});

test('someone with the link to read sees everything and changes nothing, whatever their program sends', async () => {
  const srv = await server();
  const { ada, read } = await pair(srv);
  const eve = await browser('Eve');
  await eve.join(read);
  await same(ada, eve);
  assert.equal((await eve.call('GET', eve.at())).role, 'viewer');
  assert.equal((await eve.state()).edit, null);
  for (const [m, u, b] of [
    ['POST', '/files', { path: 'x.tex' }],
    ['PUT', '/upload?path=x.png', new Uint8Array([1])],
    ['DELETE', '/files?path=main.tex'],
    ['PATCH', '', { name: 'x' }],
    ['POST', '/comments', { body: 'x', file: 'main.tex', anchor: '{}' }],
    ['POST', '/notes', { body: 'x' }],
    ['POST', '/replace', { query: 'One', replacement: 'x' }],
    ['POST', '/history/restore', { sha: 'x' }],
    ['POST', '/refs/add', { bibtex: '@book{x,}' }],
    ['POST', '/paragraph', { file: 'main.tex', old: 'x', text: 'y' }],
  ] as [string, string, unknown?][])
    await assert.rejects(eve.call(m, eve.at(u), b), (e: any) => (assert.equal(e.status, 403, `${m} ${u}`), true));
  await eve.call('POST', eve.at('/compile'), {});
  const before = await ada.all();
  await eve.type('main.tex', 0, 'EVE ');
  await sleep(900);
  assert.deepEqual(await ada.all(), before);
  // She shows while she is here, and is not on the list of those who write.
  await waitFor(async () => (await ada.state()).here.some((p) => p.name === 'Eve'));
  await eve.leave();
  await waitFor(async () => !(await ada.state()).here.some((p) => p.name === 'Eve'));
});

test('the relay stores no word of the paper, no name of a file or a person', { skip }, async () => {
  const srv = await server();
  const { ada, bob } = await pair(srv);
  await ada.call('POST', ada.at('/files'), { path: 'Confidential.tex', content: 'Kaleidoscope theory' });
  await ada.call('PUT', ada.at('/upload?path=plot.png'), strToU8('PictureOfAKaleidoscope'));
  await ada.call('POST', ada.at('/comments'), { body: 'Kaleidoscope remark', file: 'main.tex', anchor: '{}', quote: 'x' });
  await same(ada, bob);
  await srv.stop();
  const raw = fs
    .readdirSync(srv.dataDir)
    .filter((f) => f.startsWith('relay'))
    .map((f) => fs.readFileSync(path.join(srv.dataDir, f)));
  assert.ok(raw.some((b) => b.length > 1000));
  for (const word of ['Kaleidoscope', 'Confidential', 'main.tex', 'Ada', 'Bob', 'title', 'plot.png'])
    for (const b of raw) assert.ok(!b.includes(Buffer.from(word)) && !b.includes(Buffer.from(word, 'utf16le')), word);
});

test('a relay that lost everything gets it again from whoever may write', { skip }, async () => {
  const srv = await server();
  const { ada, bob, read } = await pair(srv);
  await ada.call('PUT', ada.at('/upload?path=p.png'), new Uint8Array([1, 2]));
  await same(ada, bob);
  const { port } = srv;
  await srv.stop();
  await bob.leave();
  for (const f of fs.readdirSync(srv.dataDir)) if (f.startsWith('relay')) fs.rmSync(path.join(srv.dataDir, f));
  await ada.type('main.tex', 0, '% while away\n');
  const again = await server({ dataDir: srv.dataDir, port });
  const eve = await browser('Eve');
  await waitFor(async () => (await ada.state()).state === 'shared' && !(await ada.state()).waiting, 15_000);
  await eve.join(read);
  assert.ok('p.png' in (await same(ada, eve)).files);
  const back = await browser('', bob.store);
  await back.open(bob.id);
  await same(ada, eve, back);
  void again;
});

test('snapshots take the place of the log, unused files go, and who was away longest still catches up', { skip }, async () => {
  const srv = await server();
  const { ada, bob, edit } = await pair(srv);
  await ada.call('PUT', ada.at('/upload?path=old.png'), new Uint8Array(5000));
  await same(ada, bob);
  await bob.leave();
  await ada.call('DELETE', ada.at('/files?path=old.png'));
  const p = srv.relay as RelayServer;
  const rooms = (p as any).rooms as Map<string, any>;
  const relay = [...rooms.values()][0];
  relay.limits.tidyAfter = 5;
  for (let i = 0; i < 12; i++) {
    await ada.type('main.tex', 0, `${i} `);
    await sleep(560);
  }
  await waitFor(() => relay.store.tidied() > 0);
  assert.ok([...relay.store.frames(0)].length < 12);
  assert.ok(relay.store.size() < 5000, 'the picture that nobody uses is gone');
  const late = await browser('Late');
  await late.join(edit);
  const back = await browser('', bob.store);
  await back.open(bob.id);
  await same(ada, late, back);
});

test('the same link leads to the same project, and the link to edit makes a writer of a reader', async () => {
  const srv = await server();
  const { ada, edit, read } = await pair(srv);
  const eve = await browser('Eve');
  await eve.join(read);
  const first = eve.id;
  await eve.leave();
  await eve.join(read);
  assert.equal(eve.id, first);
  await eve.leave();
  await eve.join(edit);
  assert.equal(eve.id, first);
  assert.equal((await eve.call('GET', eve.at())).role, 'editor');
  await eve.type('main.tex', 0, 'Eve writes. ');
  await same(ada, eve);
  assert.match(await ada.text('main.tex'), /Eve writes/);
  // And back with the link to read, which takes nothing away.
  await eve.join(read);
  assert.equal((await eve.state()).role, 'editor');
});

test('links that lead nowhere say so and leave nothing behind', async () => {
  const srv = await server();
  const { edit } = await pair(srv);
  const link = readLink(edit)!;
  const eve = await browser('Eve');
  await assert.rejects(eve.join(linkPath({ ...link, secret: link.secret.slice(0, -2) + (link.secret.endsWith('AA') ? 'BA' : 'AA') })), /not complete/);
  const fresh = await newRoom();
  await assert.rejects(eve.join(linkPath({ room: fresh.room, secret: fresh.read, address: srv.address })), /nothing at this link/);
  const off = await server({ relay: false });
  await assert.rejects(eve.call('POST', '/api/share/relay', { address: off.base.replace('http', 'ws') }), /No relay answers/);
  await assert.rejects(eve.call('POST', '/api/share/relay', { address: 'http://papers.example.org' }), /wss:/);
  assert.deepEqual(await eve.call('GET', '/api/projects'), []);
  assert.deepEqual(await eve.store.keys('room/'), []);
  assert.equal((await eve.call('POST', '/api/share/relay', { address: srv.address })).address, srv.address);
  assert.deepEqual(await eve.call('GET', '/api/share/relay'), { address: srv.address });
});

test('after "Stop sharing" everybody keeps their copy, and new changes stay', async () => {
  const srv = await server();
  const { ada, bob } = await pair(srv);
  await same(ada, bob);
  await ada.call('DELETE', ada.at('/share'));
  assert.equal(await ada.call('GET', ada.at('/share')), null);
  await ada.type('main.tex', 0, 'Only mine. ');
  await sleep(800);
  assert.doesNotMatch(await bob.text('main.tex'), /Only mine/);
  for (const kind of ['room/', 'manifest/', 'out/', 'stray/']) assert.deepEqual(await ada.store.keys(kind), [], kind);
  // Comments from the time before are still theirs to change.
  const { id } = await ada.call('POST', ada.at('/comments'), { body: 'x', file: 'main.tex', anchor: '{}', quote: '' });
  await ada.call('PATCH', ada.at(`/comments/${id}`), { body: 'y' });
  // Sharing again makes a new link.
  const s = await ada.share(srv.address);
  const eve = await browser('Eve');
  await eve.join(s.edit!);
  await same(ada, eve);
});

test('a deleted project takes its keys with it', async () => {
  const { bob } = await pair(await server());
  bob.off();
  await bob.call('DELETE', bob.at());
  await sleep(600);
  await bob.b.flush();
  assert.deepEqual(
    (await bob.store.keys('')).filter((k) => k.includes(bob.id)),
    [],
  );
});

test('cursors and names of others show, and nobody moves the cursor of someone else', async () => {
  const srv = await server();
  const [ada, bob] = [await browser('Ada'), await browser('Bob')];
  await ada.open(await ada.make());
  const link = async (who: Browser) => {
    const kept = await who.b.doc(who.id, 'main.tex');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(kept));
    const awareness = new Awareness(doc);
    const stop = await who.b.watch(who.id, kept, awareness);
    stops.push(() => (stop(), awareness.destroy()));
    return { awareness, stop };
  };
  // The file is open already when Ada shares the project.
  const a = await link(ada);
  await ada.b.focus(ada.id, 'main.tex');
  await bob.join((await ada.share(srv.address)).edit!);
  const b = await link(bob);
  await waitFor(async () => (await bob.state()).here[0]?.file === 'main.tex');
  await waitFor(async () => (await ada.state()).here.length === 1 && (await bob.state()).here.length === 1);
  b.awareness.setLocalStateField('user', { name: 'Bob', color: 'red;background:url(//x)', colorLight: '"><b>' });
  const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(b.awareness.doc.getText('content'), 3));
  b.awareness.setLocalStateField('cursor', { anchor: at, head: at });
  const seen = () => a.awareness.getStates().get(b.awareness.clientID) as any;
  await waitFor(() => seen()?.cursor);
  assert.deepEqual(seen().user, { name: 'Bob', color: '#4353d9', colorLight: '#4353d933' });
  // What is no place in the text doesn't reach the editor, which would stop on it.
  for (const bad of [1, 'x', { item: 5 }, { type: { client: 1 } }, { tname: 'other' }]) {
    b.awareness.setLocalStateField('cursor', { anchor: bad, head: at });
    await waitFor(() => seen() && !seen().cursor);
    b.awareness.setLocalStateField('cursor', { anchor: at, head: at });
    await waitFor(() => seen()?.cursor);
  }
  await bob.b.focus(bob.id, 'ch/one.tex');
  await waitFor(() => ada.news.some((e) => e.type === 'presence' && e.users.some((u: any) => u.name === 'Bob' && u.file === 'ch/one.tex')));
  b.stop();
  await waitFor(() => !seen());
  await bob.call('PATCH', '/api/me', { name: 'Robert' });
  await waitFor(async () => (await ada.call('GET', ada.at('/members'))).some((m: any) => m.name === 'Robert'));
});

test('ten people typing at once end with the same project', async () => {
  const srv = await server();
  const { ada, bob, edit } = await pair(srv);
  const more = await Promise.all(Array.from({ length: 8 }, async (_, i) => browser(`P${i}`)));
  await Promise.all(more.map((p) => p.join(edit)));
  const all = [ada, bob, ...more];
  for (let round = 0; round < 15; round++) {
    await Promise.all(all.map((p, i) => p.type(i % 2 ? 'main.tex' : 'ch/one.tex', round % 5, `<${i}.${round}>`)));
    await sleep(40);
  }
  await same(...all);
  const text = (await ada.text('main.tex')) + (await ada.text('ch/one.tex'));
  for (let i = 0; i < 10; i++) assert.ok(text.includes(`<${i}.14>`) || text.length > 150 * 5, `P${i}`);
  assert.equal(text.match(/[<>]/g)!.length, 300);
});

test('a paper of 60,000 words opens in less than 5 seconds', async () => {
  const srv = await server();
  const ada = await browser('Ada');
  await ada.open(await ada.make());
  const words = Array.from({ length: 6000 }, (_, i) => `Sentence ${i} has some words in it, ten of them.`).join('\n');
  await ada.call('POST', ada.at('/files'), { path: 'long.tex', content: words });
  await ada.call('POST', ada.at('/files'), { path: 'data.csv', content: '1.2345,'.repeat(300_000) });
  const { edit } = await ada.share(srv.address);
  const bob = await browser('Bob');
  const at = Date.now();
  await bob.join(edit!);
  const ms = Date.now() - at;
  assert.equal(await bob.text('long.tex'), words);
  assert.ok(ms < 5000, `${ms} ms`);
  await same(ada, bob);
});

/** A relay between the browsers and the real one that repeats, mixes up and loses what it should pass on. */
async function badRelay(address: string, roll: () => number) {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise((r) => wss.once('listening', r));
  let calm = false;
  wss.on('connection', (ws, req) => {
    const up = new WS(address + req.url);
    const early: [Buffer, boolean][] = [];
    ws.on('message', (d: Buffer, binary) => (up.readyState === 1 ? up.send(d, { binary }) : early.push([d, binary])));
    up.on('open', () => early.forEach(([d, binary]) => up.send(d, { binary })));
    let line: [Buffer, boolean][] = [];
    const flush = () => {
      if (!calm) line.sort(() => roll() - 0.5);
      for (const [d, binary] of line) for (let k = !calm && roll() < 0.3 ? 2 : 1; k > 0; k--) ws.send(d, { binary });
      line = [];
    };
    const timer = setInterval(flush, 30);
    up.on('message', (d: Buffer, binary) => {
      // Greetings keep their place, or nobody would get to know each other.
      if (binary) line.push([d, binary]);
      else (flush(), ws.send(d, { binary }));
      if (!calm && roll() < 0.02) ws.terminate();
    });
    const end = () => (clearInterval(timer), up.terminate(), ws.terminate());
    for (const s of [up, ws]) (s.on('close', end), s.on('error', end));
  });
  stops.push(() => (wss.clients.forEach((c) => c.terminate()), wss.close()));
  return { address: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`, calm: () => (calm = true) };
}

test('a relay that repeats, mixes up and cuts off gets nobody to another project than the others', { skip }, async () => {
  for (const seed of (process.env.SEEDS ?? '1 2 3').split(' ').map(Number)) {
    let s = seed;
    const roll = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
    const srv = await server();
    const bad = await badRelay(srv.address, roll);
    const { ada, bob, edit } = await pair(bad);
    const cy = await browser('Cy');
    await cy.join(edit);
    const all = [ada, bob, cy];
    // Often enough that snapshots come in between everything else.
    for (const r of (srv.relay as any).rooms.values()) r.limits.tidyAfter = 8;
    const names = ['a.tex', 'b.tex', 'x/a.tex', 'p.png'];
    for (let i = 0; i < 60; i++) {
      const place = Math.floor(roll() * 3);
      const who = all[place];
      const files = Object.keys((await who.all()).files).filter((f) => !f.endsWith('suggestions'));
      const f = files[Math.floor(roll() * files.length)];
      const n = names[Math.floor(roll() * names.length)];
      const what = roll();
      const act = async () => {
        if (what < 0.65 && what > 0.5) return who.call('PUT', who.at(`/upload?path=${n}`), strToU8(`contents ${i}`));
        if (!f) return;
        if (what < 0.5) return f.endsWith('.png') ? undefined : who.type(f, 0, `${i} `);
        if (what < 0.75) return who.call('POST', who.at('/rename'), { from: f, to: `${i}-${n}` });
        if (what < 0.82) return who.call('DELETE', who.at(`/files?path=${encodeURIComponent(f)}`));
        if (what < 0.86) {
          // Closes the page and comes back.
          await who.leave();
          return who.open(who.id);
        }
        if (what < 0.9) {
          // The browser crashes, and starts again with what was in its database.
          const left = memoryStore();
          await left.save(Object.fromEntries(await who.store.list('')));
          all[place] = await browser('', left);
          void who.leave();
          return all[place].open(who.id);
        }
        return who.call('POST', who.at('/comments'), { body: `c${i}`, file: f, anchor: '{}', quote: '' });
      };
      await act().catch((e) => assert.ok(e.status, e.stack));
      if (roll() < 0.3) await sleep(40);
    }
    bad.calm();
    await same(...all);
    for (const b of all) await b.leave();
  }
});

test('after 400 changes a snapshot takes their place, and a relay that slept goes on where it was', async () => {
  const srv = await server();
  const r = await newRoom();
  const keys = await openRoom(r.room, r.edit);
  const enter = async (query = 'from=0') => {
    const ws = new WS(`${srv.address}/relay/v1/${r.room}?${query}`);
    const said: any[] = [];
    const got: number[] = [];
    ws.on('message', (d: Buffer, binary) =>
      binary ? got.push(d.readUInt32BE(1)) : String(d) === 'pong' ? said.push({ pong: true }) : said.push(JSON.parse(String(d))),
    );
    stops.push(() => ws.terminate());
    const last = (k: string) => said.findLast((m) => k in m)?.[k];
    await waitFor(() => last('ready') !== undefined);
    ws.send(JSON.stringify({ edit: await prove(keys, last('hello').nonce) }));
    await waitFor(() => last('editor'));
    return { ws, last, got };
  };
  const a = await enter();
  const enc = (s: string) => new TextEncoder().encode(s);
  for (let i = 0; i < 405; i++) {
    a.ws.send(await seal(keys, Kind.LOG, new Uint8Array(), enc(`change ${i}`)));
    if (i > 150) await sleep(27);
  }
  await waitFor(() => a.last('last') === 405, 20_000);
  assert.equal(a.last('tidy'), 400);
  if (OTHER) await sleep(15_000);
  a.ws.send('ping');
  await waitFor(() => a.last('pong'));
  for (const part of [0, 1]) a.ws.send(await seal(keys, Kind.SNAPSHOT, enc(JSON.stringify({ upTo: 400, part, of: 2, id: 'x' })), enc('all')));
  await waitFor(() => a.last('stored').length === 2);
  const b = await enter();
  assert.deepEqual(b.got, [399, 400, 401, 402, 403, 404, 405]);
  if (OTHER) await sleep(15_000);
  a.ws.send(await seal(keys, Kind.LOG, new Uint8Array(), enc('after the sleep')));
  await waitFor(() => b.got.at(-1) === 406);
  const c = await enter(`from=404&epoch=${a.last('hello').epoch}`);
  assert.deepEqual(c.got, [405, 406]);
});
