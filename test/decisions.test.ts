/** Two people decide on the same suggestion before either hears of the other. The text has to come out right whoever is first. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { mend } from '../shared/letters.js';
import { applyTracked, listChanges, settle, type Edit } from '../shared/tracking.js';
import { Undo } from '../shared/undo.js';
import { startServer, signedIn, waitFor, type Client } from './helpers.js';
import { disk, join, leaveAll } from './live.js';

const TEXT = 'The quick brown fox jumps over the lazy dog.';
const cut = (words: string, insert = ''): Edit => ({ from: TEXT.indexOf(words), to: TEXT.indexOf(words) + words.length, insert });
/** As the editor does it, in one step. */
const decide = (doc: Y.Doc, ids: string[] | null, accept: boolean, origin?: string) => doc.transact(() => settle(doc, ids, accept), origin);
const zoe = { id: 'zoe', name: 'Zoe' };

/** A server's document and two people who have the same text with the same suggestions. */
function table(edits: Edit[], who = zoe) {
  const server = new Y.Doc();
  server.getText('content').insert(0, TEXT);
  for (const e of edits.toReversed()) applyTracked(server, [e], who);
  const people = [1, 2].map((n) => {
    const doc = new Y.Doc();
    doc.clientID = n;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    const sent: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array, origin: unknown) => origin !== 'server' && sent.push(u));
    return { doc, sent, text: () => doc.getText('content').toString() };
  });
  const take = (u: Uint8Array) => {
    Y.applyUpdate(server, u);
    mend(server, 'server');
  };
  server.on('update', (u: Uint8Array) => people.forEach((p) => Y.applyUpdate(p.doc, u, 'server')));
  /** Everything they did apart from each other arrives, one after the other. */
  const meet = (order: number[]) => {
    for (const i of order) for (const u of people[i].sent.splice(0)) take(u);
    const all = [server.getText('content').toString(), ...people.map((p) => p.text())];
    assert.equal(new Set(all).size, 1, all.join('\n'));
    return all[0];
  };
  return { server, people, take, meet };
}

for (const order of [
  [0, 1],
  [1, 0],
]) {
  const first = order[0] ? 'the second' : 'the first';

  test(`both reject a deletion, ${first} is heard first: the words are back once`, () => {
    const t = table([cut('quick brown ')]);
    for (const p of t.people) decide(p.doc, null, false);
    assert.equal(t.meet(order), TEXT);
    assert.deepEqual(listChanges(t.server), []);
  });

  test(`both reject everything, ${first} is heard first`, () => {
    const t = table([cut('quick ', 'slow '), cut('over '), cut('lazy ')]);
    for (const p of t.people) decide(p.doc, null, false);
    assert.equal(t.meet(order), TEXT);
  });

  test(`both reject and go on typing in the same place, ${first} is heard first`, () => {
    const t = table([cut('quick brown ')]);
    for (const [i, p] of t.people.entries()) {
      decide(p.doc, null, false);
      p.doc.getText('content').insert(p.text().indexOf('fox'), i ? 'red ' : 'big ');
    }
    // The struck words are there once, and both new ones, next to them.
    const text = t.meet(order);
    assert.equal(text.replace(/big |red /g, ''), TEXT);
    assert.match(text, /^The (big |red )*quick brown (big |red )*fox/);
    assert.equal(text.match(/big |red /g)?.length, 2);
  });

  test(`one accepts and one rejects, ${first} is heard first: the words stay in either case`, () => {
    const t = table([cut('quick brown ')]);
    decide(t.people[0].doc, null, true);
    decide(t.people[1].doc, null, false);
    assert.equal(t.meet(order), TEXT);
    assert.deepEqual(listChanges(t.server), []);
  });

  test(`both accept, or both reject new words, ${first} is heard first`, () => {
    const add = { from: 4, to: 4, insert: 'very ' };
    const yes = table([add]);
    for (const p of yes.people) decide(p.doc, null, true);
    assert.equal(yes.meet(order), TEXT.replace('quick', 'very quick'));
    const no = table([add]);
    for (const p of no.people) decide(p.doc, null, false);
    assert.equal(no.meet(order), TEXT);
  });

  test(`both reject, and ${first} takes it back: the suggestion is there again and the words are not there twice`, () => {
    const t = table([cut('quick brown ')]);
    const undo = t.people.map((p) => new Undo(p.doc, { trackedOrigins: new Set(['review']) }));
    for (const p of t.people) decide(p.doc, null, false, 'review');
    assert.equal(t.meet(order), TEXT);
    undo[order[0]].undo();
    assert.equal(t.meet(order), TEXT.replace('quick brown ', ''));
    assert.equal(listChanges(t.server)[0].deleted, 'quick brown ');
    decide(t.people[0].doc, null, false);
    assert.equal(t.meet(order), TEXT);
  });
}

test('words that someone types themselves are no second copy', () => {
  const t = table([cut('quick brown ')]);
  decide(t.people[0].doc, null, false);
  t.meet([0, 1]);
  const p = t.people[1];
  p.doc.getText('content').insert(4, 'quick brown ');
  assert.equal(t.meet([0, 1]), TEXT.replace('quick', 'quick brown quick'));
});

test('a decision made without a connection is noticed as well', () => {
  const t = table([cut('quick brown ')]);
  for (const p of t.people) decide(p.doc, null, false);
  t.take(t.people[0].sent.splice(0)[0]);
  // This one comes back and sends all it has at once. By then it has heard what happened here.
  const [, p] = t.people;
  p.sent.length = 0;
  t.take(Y.encodeStateAsUpdate(p.doc, Y.encodeStateVector(t.server)));
  assert.equal(t.server.getText('content').toString(), TEXT);
  // The same words typed far away while offline stay.
  p.doc.getText('content').insert(p.text().length, ' quick brown ');
  t.take(Y.encodeStateAsUpdate(p.doc, Y.encodeStateVector(t.server)));
  assert.equal(t.server.getText('content').toString(), `${TEXT} quick brown `);
});

// ---------------------------------------------------------------- through a real server
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  leaveAll();
  await srv.stop();
});

test('an editor and the reviewer who suggested it reject the same deletion', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  await ada.call('PUT', `/api/projects/${id}/upload?path=a.tex`, TEXT, true);
  await ada.call('POST', '/api/admin/users', { username: 'rev', name: 'Rev', password: 'correct horse' });
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'rev', role: 'reviewer' });
  const rev = await signedIn(srv.base, 'rev', false);
  await rev.call('POST', `/api/projects/${id}/replace`, { query: 'quick brown ', replacement: '' });
  const [a, b] = [await join(ada, id, 'a.tex'), await join(rev, id, 'a.tex')];
  assert.equal(listChanges(a.doc).length, 1);
  const closed: number[] = [];
  b.provider.on('connection-close', (e: any) => e && closed.push(e.code));
  decide(a.doc, null, false);
  decide(b.doc, null, false);
  await waitFor(() => a.text.toString() === TEXT && b.text.toString() === TEXT && disk(srv.dataDir, id).read('a.tex') === TEXT);
  assert.deepEqual(closed, [], 'nobody is thrown out for it');
  assert.deepEqual(await ada.call('GET', `/api/projects/${id}/changes`), []);
});

const HERE = 'We find no strong effect here.\n';
for (const role of ['editor', 'reviewer'])
  test(`strike, strike, reject, undo on a real server, by a co-author who is ${role}`, async () => {
    const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
    await ada.call('PUT', `/api/projects/${id}/upload?path=a.tex`, HERE, true);
    await ada.call('POST', `/api/projects/${id}/members`, { username: 'rev', role });
    const rev = await signedIn(srv.base, 'rev', false);
    const [a, e] = [await join(ada, id, 'a.tex'), await join(rev, id, 'a.tex')];
    const me = (await rev.call('GET', '/api/me')).user;
    const undo = new Undo(e.doc, { captureTimeout: 0, trackedOrigins: new Set(['me']) });
    const both = async (text: string) => {
      await waitFor(() => a.text.toString() === text && e.text.toString() === text);
      await waitFor(() => disk(srv.dataDir, id).read('a.tex') === text);
    };
    const strike = (w: string) => {
      const from = e.text.toString().indexOf(w);
      e.doc.transact(() => applyTracked(e.doc, [{ from, to: from + w.length, insert: '' }], { id: me.id, name: me.name }), 'me');
    };
    strike('strong ');
    strike('no ');
    await both('We find effect here.\n');
    a.doc.transact(() => settle(a.doc, null, false));
    await both(HERE);
    undo.undo();
    await new Promise((r) => setTimeout(r, 300));
    await both(HERE);
    assert.deepEqual(listChanges(a.doc), []);
  });
