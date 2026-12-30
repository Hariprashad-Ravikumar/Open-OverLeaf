/** Several people type in a file with a great many suggestions. The server may not look through all of them for each letter. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { applyTracked, listChanges, readDeletions, settle, viewWithout, type Edit } from '../shared/tracking.js';
import { keep } from '../shared/outcome.js';
import { startServer, signedIn, sleep, waitFor, type Client } from './helpers.js';
import { join, leaveAll } from './live.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
const people: Record<string, Client> = {};
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  for (const username of ['bob', 'zoe']) {
    await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
    people[username] = await signedIn(srv.base, username, false);
  }
});
after(async () => {
  leaveAll();
  await srv.stop();
});

const TEXT = Array.from({ length: 1000 }, (_, i) => `Sentence ${i} has a word in it that somebody wants to change.\n`).join('');
const many = (n: number): Edit[] =>
  Array.from({ length: n }, (_, i) => {
    const from = TEXT.indexOf('word', TEXT.indexOf(`Sentence ${i} `));
    return { from, to: from + 4, insert: i % 3 ? 'term' : '' };
  });

/** A project with this text, and the file as each of the three has it open. */
async function open(text: string) {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  await ada.call('PUT', `/api/projects/${id}/upload?path=a.tex`, text, true);
  for (const username of ['bob', 'zoe']) await ada.call('POST', `/api/projects/${id}/members`, { username, role: 'editor' });
  const [a, b, z] = [await join(ada, id, 'a.tex'), await join(people.bob, id, 'a.tex'), await join(people.zoe, id, 'a.tex')];
  const zoe = { id: (await people.zoe.call('GET', '/api/me')).user.id, name: 'zoe' };
  return { id, a, b, z, zoe, doc: srv.core.docs.loadedDocs(id)[0] };
}

test('two people typing by turns do not have the server look through 1000 suggestions for each letter', async () => {
  const { id, a, b, z, zoe, doc } = await open(TEXT);
  z.doc.transact(() => applyTracked(z.doc, many(1000), zoe));
  await waitFor(() => a.text.toString() === z.text.toString() && b.text.toString() === z.text.toString(), 20_000);
  await sleep(1800);
  let looks = 0;
  const look = (doc as any).lookAtSuggestions;
  (doc as any).lookAtSuggestions = function () {
    looks++;
    return look.call(this);
  };
  const begun = Date.now();
  for (let i = 0; i < 60; i++) {
    // One of them types inside somebody's suggested word, which is no decision either.
    const at = i % 2 ? b.text.toString().indexOf('term') + 2 : 100 + i;
    const who = i % 2 ? b : a;
    const mark = i % 2 ? listChanges(b.doc).find((c) => c.inserted) : undefined;
    who.text.insert(at, 'x', mark ? { ins: { id: mark.ids.at(-1), u: zoe.id, n: 'zoe', t: 1 } } : {});
    await sleep(20);
  }
  await waitFor(() => doc.text.toString() === a.text.toString() && doc.text.toString() === b.text.toString());
  const rounds = Math.ceil((Date.now() - begun) / 1500) + 1;
  assert.ok(looks <= rounds, `${looks} looks for 60 letters, at most ${rounds} are due`);
  assert.equal((await ada.call('GET', `/api/projects/${id}/changes`))[0].count, 1000);
});

test('who decided is still known when others type in the same moment', async () => {
  const text = 'One two three. Four five six. Seven eight nine. Ten eleven twelve.';
  const { id, a, b, z, zoe } = await open(text);
  const cut = (w: string, insert = ''): Edit => ({ from: text.indexOf(w), to: text.indexOf(w) + w.length, insert });
  z.doc.transact(() => applyTracked(z.doc, [cut('two ')], zoe));
  z.doc.transact(() => applyTracked(z.doc, [{ from: z.text.toString().indexOf('Seven'), to: z.text.toString().indexOf('Seven'), insert: 'Very soon ' }], zoe));
  z.doc.transact(() => applyTracked(z.doc, [{ from: z.text.toString().indexOf('Ten'), to: z.text.toString().indexOf('Ten'), insert: 'About ' }], zoe));
  await waitFor(() => a.text.toString() === z.text.toString() && b.text.toString() === z.text.toString());
  const change = (d: Y.Doc, s: string) => listChanges(d).find((c) => (c.inserted || c.deleted) === s)!.ids;
  // Bob writes right behind the struck word, and Ada puts it back before a second has gone by.
  b.text.insert(b.text.toString().indexOf('three'), 'or ');
  await waitFor(() => a.text.toString().includes('or three'));
  a.doc.transact(() => settle(a.doc, change(a.doc, 'two '), false));
  await waitFor(() => b.text.toString().includes('two '));
  b.text.insert(0, 'x');
  await waitFor(() => a.text.toString().startsWith('x'));
  a.doc.transact(() => settle(a.doc, change(a.doc, 'Very soon '), true));
  await waitFor(() => listChanges(b.doc).length === 1);
  b.doc.transact(() => settle(b.doc, change(b.doc, 'About '), false));
  await waitFor(() => listChanges(a.doc).length === 0);
  a.text.insert(0, 'y');
  const got = async () => (await people.zoe.call('GET', `/api/projects/${id}/outcome`)).decided;
  await waitFor(async () => (await got()).length === 3);
  const say = Object.fromEntries((await got()).map((d: any) => [d.inserted || d.deleted, `${d.accepted ? 'accepted' : 'rejected'} by ${d.by}`]));
  assert.deepEqual(say, { 'two ': 'rejected by ADA', 'Very soon ': 'accepted by ADA', 'About ': 'rejected by bob' });
});

test('words typed between struck ones and new ones make two suggestions, and each decision is told', async () => {
  const { id, a, z, zoe } = await open('One two three.');
  z.doc.transact(() => applyTracked(z.doc, [{ from: 4, to: 8, insert: 'five ' }], zoe));
  await waitFor(() => listChanges(a.doc).length === 1);
  // The server has looked at the list by then.
  await waitFor(async () => (await ada.call('GET', `/api/projects/${id}/changes`))[0]?.count === 1);
  a.text.insert(4, 'or ', {});
  await waitFor(() => z.text.toString() === 'One or five three.');
  const put = listChanges(a.doc).find((c) => c.inserted)!;
  a.doc.transact(() => settle(a.doc, put.ids, false));
  await waitFor(async () => (await people.zoe.call('GET', `/api/projects/${id}/outcome`)).suggestions.rejected === 1);
});

test('a suggestion that is decided at once is told to its author as well', async () => {
  const { id, a, z, zoe } = await open('One two three.');
  z.doc.transact(() => applyTracked(z.doc, [{ from: 4, to: 8, insert: '' }], zoe));
  await waitFor(() => listChanges(a.doc).length === 1);
  a.doc.transact(() => settle(a.doc, null, true));
  await waitFor(async () => (await people.zoe.call('GET', `/api/projects/${id}/outcome`)).suggestions.accepted === 1);
});

test('one walk through the text finds the same places as one walk for each', () => {
  const doc = new Y.Doc();
  const text = doc.getText('content');
  text.insert(0, TEXT.slice(0, 6000));
  applyTracked(doc, many(90), { id: 'z', name: 'Z' });
  // Gaps, joined pieces and words that came back with an undo.
  const undo = new Y.UndoManager([text, doc.getMap('deletions')]);
  for (let i = 0; i < 40; i++) {
    doc.transact(() => text.delete((i * 137) % (text.length - 5), 3), 'x');
    text.insert((i * 91) % text.length, 'ab');
    undo.stopCapturing();
  }
  text.delete(50, 400);
  undo.undo();
  for (const d of readDeletions(doc)) {
    const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(d.del.pos), doc);
    assert.equal(d.index, Math.min(abs?.index ?? 0, text.length));
  }
  const list = listChanges(doc);
  assert.ok(list.length > 50);
  for (const k of keep(doc, list)) {
    const slow = (index: number, assoc: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, assoc));
    assert.deepEqual(Y.relativePositionToJSON(k.from), slow(k.change.from, k.change.inserted || !k.change.from ? 0 : -1));
    assert.deepEqual(Y.relativePositionToJSON(k.to), slow(k.change.to, -1));
  }
  assert.ok(viewWithout(doc, 'z').includes('word'));
});
