/** Somebody who may only suggest, and who sends what no editor would send. Nothing may change that shows as no suggestion, now or later. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as encoding from 'lib0/encoding';
import { writeUpdate } from 'y-protocols/sync';
import * as Y from 'yjs';
import { Trial } from '../server/src/reviewer.js';
import { Letters, mend } from '../shared/letters.js';
import { applyPlain, applyTracked, deletionMap, listChanges, settle, textBefore } from '../shared/tracking.js';
import { Undo } from '../shared/undo.js';
import { client, signedIn, startServer, waitFor, type Client } from './helpers.js';
import { disk, join, leaveAll } from './live.js';
import { seeded, textOf } from './together.js';

const LINE = 'The effect is not significant here and nobody disagrees.\n';
const eve = { id: 'eve', name: 'Eve' };
const copyOf = (d: Y.Doc, client?: number) => {
  const c = new Y.Doc();
  if (client) c.clientID = client;
  Y.applyUpdate(c, Y.encodeStateAsUpdate(d));
  return c;
};
const make = (s = LINE) => {
  const d = new Y.Doc();
  d.clientID = 1;
  d.getText('content').insert(0, s);
  return d;
};
/** What the server does with a change of a reviewer. */
function send(server: Y.Doc, act: (d: Y.Doc) => void, who = 'eve'): boolean {
  const c = copyOf(server);
  const had = Y.encodeStateVector(c);
  c.transact(() => act(c));
  const next = new Trial(server).take(Y.encodeStateAsUpdate(c, had), who);
  if (next) Y.applyUpdate(server, next);
  return !!next;
}
const set = (d: Y.Doc, key: string, value: unknown) => deletionMap(d).set(key, value as never);
const notes = (d: Y.Doc) => [...deletionMap(d).keys()].filter((k) => /^(again|left|took|yes)-/.test(k));
const at = LINE.indexOf('not ');

test('words that a reviewer hides behind their own strike do not come when it is accepted', () => {
  for (const form of [
    (s: string, by: string) => ({ left: [{ at: [1, at, 4], s, by: [by] }] }),
    (s: string, by: string) => ({ of: by, id: by, left: [{ at: [1, at, 4], s, by: [by] }] }),
  ]) {
    const s = make();
    send(s, (d) => {
      applyTracked(d, [{ from: at, to: at + 4, insert: '' }], eve);
      set(d, 'left-p', form('now ', 'q'));
      set(d, 'left-q', form('now ', 'p'));
    });
    assert.deepEqual(notes(s), [], 'nothing of it is kept');
    s.transact(() => settle(s, null, true));
    mend(s, 'server');
    assert.equal(textOf(s), LINE.replace(listChanges(s).length ? '' : 'not ', ''));
    assert.ok(!textOf(s).includes('now'));
  }
});

test('notes about letters that a reviewer makes up change nothing for anybody', () => {
  const here = LINE.indexOf('here');
  for (const [key, note] of [
    ['again-x', { was: [[1, here, 4, 1, at]] }],
    ['left-x', { left: [{ at: [1, at, 4], s: 'now ' }] }],
    ['took-x', { took: [[1, 0, 20]] }],
    ['yes-x', { yes: [[1, 0, 20]] }],
  ] as const) {
    const s = make();
    const undo = new Undo(s, { captureTimeout: 0, trackedOrigins: new Set(['own']) });
    s.transact(() => s.getText('content').delete(here, 4), 'own');
    send(s, (d) => set(d, key, note));
    assert.deepEqual(notes(s), []);
    undo.undo();
    mend(s, 'server');
    assert.equal(textOf(s), LINE, key);
    assert.ok(send(s, (d) => applyTracked(d, [{ from: at, to: at + 4, insert: 'very ' }], { id: 'bob', name: 'Bob' }), 'bob'));
    assert.equal(textBefore(s), LINE);
    settle(s, null, false);
    mend(s, 'server');
    assert.equal(textOf(s), LINE, key);
  }
});

test('what the server wrote down stays when a reviewer takes it out or changes it', () => {
  const s = make();
  s.transact(() => applyTracked(s, [{ from: at, to: at + 4, insert: '' }], { id: 'own', name: 'Own' }));
  s.transact(() => settle(s, null, false));
  s.transact(() => applyTracked(s, [{ from: 0, to: 4, insert: 'One ' }], { id: 'own', name: 'Own' }));
  s.transact(() => settle(s, null, true));
  const was = Object.fromEntries(notes(s).map((k) => [k, deletionMap(s).get(k)]));
  assert.ok(Object.keys(was).length >= 3);
  for (const change of [(d: Y.Doc, k: string) => deletionMap(d).delete(k), (d: Y.Doc, k: string) => set(d, k, { was: [], yes: [], took: [] })]) {
    send(s, (d) => {
      for (const k of notes(d)) change(d, k);
      applyTracked(d, [{ from: 20, to: 22, insert: 'E' }], eve);
    });
    assert.deepEqual(Object.fromEntries(notes(s).map((k) => [k, deletionMap(s).get(k)])), was);
  }
});

test('a reviewer’s suggestion can’t go under the name of somebody else’s, or say what is not true', () => {
  const s = make();
  applyTracked(s, [{ from: at, to: at + 4, insert: 'so ' }], { id: 'bob', name: 'Bob' });
  const [strike, words] = listChanges(s)[0].ids;
  const mark = (id: string) => ({ ins: { id, u: 'eve', n: 'Eve', t: 1 } });
  assert.ok(!send(s, (d) => d.getText('content').insert(0, 'Never ', mark(words))));
  const strikes = (id: string, run: object) => ({ id, u: 'eve', n: 'Eve', t: 1, pos: null, runs: [{ s: 'The ', at: [[1, 0, 4]], ...run }] });
  const cut = (d: Y.Doc) => d.getText('content').delete(0, 4);
  assert.ok(!send(s, (d) => (cut(d), set(d, 'x', strikes(strike, {})))));
  assert.ok(!send(s, (d) => (cut(d), set(d, 'x', strikes('x', { s: 'She ' })))));
  assert.ok(!send(s, (d) => (cut(d), set(d, 'x', strikes('x', mark('m'))))));
  assert.ok(!send(s, (d) => set(d, strike, { ...deletionMap(d).get(strike), u: 'eve' })));
  assert.ok(send(s, (d) => (cut(d), set(d, 'x', strikes('x', {})))));
  settle(s, null, false);
  assert.equal(textOf(s), LINE);
});

test('what a reviewer says of letters that were here before them moves none of those', () => {
  // Rows are gone through by the numbers of the windows, so it is tried with a smaller one and a bigger one.
  for (const other of [2, 900]) {
    const s = new Y.Doc();
    s.clientID = 50;
    s.getText('content').insert(0, LINE);
    const typed = copyOf(s, other);
    typed.getText('content').insert(0, 'word ');
    typed.getText('content').delete(0, 5);
    Y.applyUpdate(s, Y.encodeStateAsUpdate(typed));
    const before = Letters.of(s).text();
    send(s, (d) => {
      set(d, 'again-circle', { was: Array.from({ length: 5 }, (_, k) => [other, k, 1, other, (k + 1) % 5]) });
      set(d, 'again-star', { was: Array.from({ length: 4 }, (_, k) => [other, k + 1, 1, 50, 0]) });
    });
    assert.deepEqual(Letters.of(s).text(), before);
    assert.deepEqual(notes(s), []);
  }
});

test('5000 changes made up at random: what gets in is a suggestion, and leaves nothing behind when it is rejected', () => {
  const text = 'aa ab ba bb aa ab ba bb \n';
  let taken = 0;
  const sent = new Set<string>();
  for (let r = 1; r <= Number(process.env.RUNS ?? 5000); r++) {
    const rnd = seeded(r * 7919 + 3);
    const s = make(text);
    const own = (d: Y.Doc, f: () => void) => (d.transact(f, 'own'), mend(d, 'server'));
    const undos = new Map<Y.Doc, Undo>([[s, new Undo(s, { captureTimeout: 0, trackedOrigins: new Set(['own']) })]]);
    own(s, () => s.getText('content').delete(rnd(12), 2));
    if (rnd(2)) {
      const from = rnd(10);
      own(s, () => applyTracked(s, [{ from, to: from + 3, insert: rnd(2) ? 'Q' : '' }], { id: 'bob', name: 'Bob' }));
      if (!rnd(3)) own(s, () => settle(s, null, !!rnd(2)));
    }
    // The same document, where Eve never was.
    const clean = copyOf(s, 7);
    undos.set(clean, new Undo(clean, { captureTimeout: 0, trackedOrigins: new Set(['own']) }));
    const [shown, paper, listed] = [textBefore(s), textOf(s), listChanges(s)];
    const log: string[] = [];
    const theirs = listChanges(s).flatMap((c) => c.ids);
    const ok = send(s, (d) => {
      const t = d.getText('content');
      for (let k = 0; k <= rnd(3); k++) {
        const len = 1 + rnd(3);
        const letters = [1, rnd(24), len];
        const words = Array.from({ length: len }, () => 'ab '[rnd(3)]).join('');
        const ins = { id: [theirs[0] ?? 'q', 'x1', 'x2'][rnd(3)], u: ['eve', 'bob'][rnd(2)], n: 'Eve', t: 1 };
        const what = rnd(10);
        log.push(`${what} ${letters} "${words}" ${ins.id} ${ins.u}`);
        sent.add(String(what));
        const from = rnd(Math.max(1, t.length - 4));
        if (what === 0 || what === 1) {
          set(d, `e${k}`, {
            id: [`e${k}`, ins.id][rnd(2)],
            u: 'eve',
            n: 'Eve',
            t: 1,
            pos: null,
            runs: [{ s: rnd(2) ? words : text.slice(letters[1], letters[1] + len), at: rnd(6) ? [letters] : null, ...(!rnd(3) && { ins }) }],
          });
          if (rnd(3)) t.delete(from, len);
        } else if (what === 2) applyTracked(d, [{ from, to: from + rnd(4), insert: rnd(2) ? 'E' : '' }], eve);
        else if (what === 3) set(d, `left-l${k}`, { left: [{ at: letters, s: words, by: ['e0'], ...(rnd(2) && { ins }) }] });
        else if (what === 4) set(d, `again-${k}`, { was: [[...letters, 1, rnd(24)]] });
        else if (what === 5) set(d, `${['yes', 'took'][rnd(2)]}-${k}`, { yes: [letters], took: [letters] });
        else if (what === 6) t.insert(from, words, rnd(4) ? { ins } : {});
        else if (what === 7) t.format(from, len, { ins: rnd(2) ? ins : null });
        else if (what === 8) t.delete(from, len);
        else settle(d, null, false);
      }
    });
    if (process.env.ONLY === String(r)) console.dir([ok, textOf(s), shown, [...deletionMap(s).entries()]], { depth: 9 });
    if (!ok) continue;
    taken++;
    const why = `run ${r}: ${log.join('; ')}`;
    assert.equal(textBefore(s), shown, why);
    assert.equal(paperWithout(s), paper, why);
    const all = copyOf(s);
    settle(all, null, true);
    assert.equal(textOf(all), textOf(s), `${why}: accepting changes no word that is in the text`);
    own(s, () =>
      settle(
        s,
        listChanges(s).flatMap((c) => (c.user === 'eve' ? c.ids : [])),
        false,
      ),
    );
    assert.deepEqual([textOf(s), listChanges(s).map(what)], [paper, listed.map(what)], why);
    undos.get(s)!.clear();
    // Whatever the owner does then comes out as if Eve had never been there.
    for (let k = 0; k < 6; k++) {
      const [w, from] = [rnd(5), rnd(Math.max(1, textOf(s).length - 4))];
      const said = [s, clean].map((d) => {
        const undo = undos.get(d)!;
        if (w === 1) own(d, () => applyPlain(d, [{ from, to: from + 2, insert: '' }], true));
        else if (w === 2) own(d, () => applyTracked(d, [{ from, to: from + 3, insert: '' }], { id: 'own', name: 'Own' }));
        else if (w === 3) own(d, () => settle(d, null, false));
        else if (w === 4) own(d, () => settle(d, null, true));
        else undo.undo();
        return textOf(d);
      });
      assert.equal(said[0], said[1], `${why}: later step ${k}, ${w}`);
      assert.equal(textBefore(s), textBefore(clean), `${why}: later step ${k}, ${w}`);
    }
  }
  assert.ok(taken * 10 > Number(process.env.RUNS ?? 5000), `${taken} got in`);
  assert.equal(sent.size, 10);
});
const what = (c: { user: string; deleted: string; inserted: string }) => [c.user, c.deleted, c.inserted].join('|');
/** The paper as it was before Eve: her words gone, and what only she has struck back. */
function paperWithout(d: Y.Doc) {
  const c = copyOf(d);
  settle(
    c,
    listChanges(c).flatMap((x) => (x.user === 'eve' ? x.ids : [])),
    false,
  );
  mend(c, 'server');
  return textOf(c);
}

// ---------------------------------------------------------------- through a real server
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  leaveAll();
  // What was typed is written into the list of projects a second later.
  await new Promise((r) => setTimeout(r, 1200));
  await srv.stop();
});
async function project() {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  await ada.call('PUT', `/api/projects/${id}/upload?path=a.tex`, LINE, true);
  const { token } = await ada.call('POST', `/api/projects/${id}/share-links`, { role: 'reviewer', guests: true });
  const guest = client(srv.base);
  await guest.call('POST', `/api/join/${token}/guest`, { name: 'Eve' });
  const me = (await guest.call('GET', '/api/me')).user;
  return { id, a: await join(ada, id, 'a.tex'), e: await join(guest, id, 'a.tex'), me: { id: me.id, name: me.name } };
}

test('a guest strikes a word and hides another one behind it: accepted, only the strike counts', async () => {
  const { id, a, e, me } = await project();
  const { client: c, clock } = e.text._start!.id;
  const row = (by: string) => ({ left: [{ at: [c, clock + at, 4], s: 'now ', by: [by] }] });
  e.doc.transact(() => {
    applyTracked(e.doc, [{ from: at, to: at + 4, insert: '' }], me);
    set(e.doc, 'left-p', row('q'));
    set(e.doc, 'left-q', row('p'));
  });
  await waitFor(() => listChanges(a.doc).length === 1);
  a.doc.transact(() => settle(a.doc, null, true));
  const want = LINE.replace('not ', '');
  await waitFor(() => disk(srv.dataDir, id).read('a.tex') === want && e.text.toString() === want);
  assert.equal(a.text.toString(), want);
});

test('a guest can’t write under the number of somebody else’s window, which would push out what that one types next', async () => {
  const { id, a, e, me } = await project();
  const forged = copyOf(e.doc, a.doc.clientID);
  const had = Y.encodeStateVector(forged);
  applyTracked(forged, [{ from: 0, to: 0, insert: 'Eve was here. ' }], me);
  // As the editor does it when it opens.
  a.provider.awareness.setLocalStateField('user', { name: 'Ada' });
  await waitFor(() => e.provider.awareness.getStates().has(a.doc.clientID));
  const closed: number[] = [];
  e.provider.on('connection-close', (x: { code: number } | null) => x && closed.push(x.code));
  const message = encoding.createEncoder();
  encoding.writeVarUint(message, 0);
  writeUpdate(message, Y.encodeStateAsUpdate(forged, had));
  e.provider.ws!.send(encoding.toUint8Array(message));
  await waitFor(() => closed.length > 0);
  a.text.insert(0, 'First. ');
  await waitFor(() => disk(srv.dataDir, id).read('a.tex') === `First. ${LINE}`);
});

test('thousands of made-up notes hold nobody up', async () => {
  const { a, e } = await project();
  const { client: c, clock } = e.text._start!.id;
  const n = 8000;
  const letters = 'word '.repeat(n / 5);
  a.text.insert(0, letters);
  await waitFor(() => e.text.toString().startsWith(letters));
  a.text.delete(0, n);
  await waitFor(() => e.text.toString() === LINE);
  const first = a.doc.clientID;
  e.doc.transact(() => {
    set(e.doc, 'again-circle', { was: Array.from({ length: n }, (_, k) => [first, k, 1, first, (k + 1) % n]) });
    set(e.doc, 'again-star', { was: Array.from({ length: n - 1 }, (_, k) => [first, k + 1, 1, c, clock]) });
    set(e.doc, 'left-all', { left: Array.from({ length: n }, (_, k) => ({ at: [first, k, 1], s: 'x', by: ['p'] })) });
  });
  const begun = Date.now();
  await ada.call('GET', '/api/me');
  await waitFor(() => notes(a.doc).length === 0, 10_000);
  assert.ok(Date.now() - begun < 5000, `${Date.now() - begun} ms`);
  a.text.insert(0, 'Still here. ');
  await waitFor(() => notes(e.doc).length === 0 || e.text.toString().startsWith('Still'), 10_000);
});
