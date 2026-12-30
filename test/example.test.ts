/** The example paper: it compiles fast, and its suggestion and remarks work like real ones. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { listChanges, settle } from '../shared/tracking.js';
import { guideNotes } from '../shared/example.js';
import { startServer, signedIn, sleep, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Example paper', template: 'example' }));
});
after(() => srv.stop());

test('the example is two pages and compiles without a warning', async () => {
  const at = Date.now();
  const r = await ada.call('POST', `/api/projects/${id}/compile`, {});
  assert.equal(r.status, 'success', JSON.stringify(r.entries));
  assert.deepEqual(r.entries, []);
  assert.equal(r.pages, 2);
  assert.ok(Date.now() - at < 5000, `${Date.now() - at} ms, and it should be under 2 s on a normal computer`);
});

test('a suggestion and two remarks from nobody on this server wait in it, and nothing is on the waiting list', async () => {
  await sleep(700);
  const [row] = await ada.call('GET', '/api/projects');
  assert.deepEqual([row.suggestions, row.remarks], [1, 2]);
  assert.deepEqual((await ada.call('GET', '/api/waiting')).items, []);
  const remarks = await ada.call('GET', `/api/projects/${id}/comments`);
  assert.deepEqual(
    remarks.map((c: any) => [c.userName, c.userId]),
    [
      ['Open-OverLeaf', ''],
      ['Open-OverLeaf', ''],
    ],
  );
  // They can be answered and deleted like any other.
  const { threadId } = await ada.call('POST', `/api/projects/${id}/comments`, { body: 'Good to know', threadId: remarks[0].id });
  assert.equal(threadId, remarks[0].id);
  assert.equal((await ada.call('GET', `/api/projects/${id}/comments`)).at(-1).userName, 'ADA');
  await ada.call('DELETE', `/api/projects/${id}/comments/${remarks[1].id}`);
  assert.equal((await ada.call('GET', `/api/projects/${id}/comments`)).length, 2);
});

test('it is not one of the templates', async () => {
  const list = await ada.call('GET', '/api/templates');
  assert.ok(list.length > 5);
  assert.ok(!list.some((t: any) => t.id === 'example'));
  assert.ok(list.every((t: any) => t.group && t.group !== 'More'));
});

test('the remarks stand on their words, and the suggestion reads well both ways', () => {
  const doc = new Y.Doc();
  const text = doc.getText('content');
  text.insert(0, fs.readFileSync(path.resolve('templates/example/main.tex'), 'utf8'));
  const notes = guideNotes(doc);
  for (const n of notes) {
    const at = (json: unknown) => Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc)!.index;
    const { from, to } = JSON.parse(n.anchor);
    assert.equal(text.toString().slice(at(from), at(to)), n.quote);
  }
  const [change, ...rest] = listChanges(doc);
  assert.equal(rest.length, 0);
  assert.equal(change.name, 'Open-OverLeaf');
  settle(doc, change.ids, true);
  assert.match(text.toString(), /A hot cup in a cool room loses half of its extra warmth in the first 23 minutes, and then more and more slowly\./);
});
