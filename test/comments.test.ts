/** Correcting a comment after it was sent, by whoever wrote it. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { WaitingItem } from '../shared/waiting.js';
import { client, signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
const status = (n: number) => (e: any) => (assert.equal(e.status, n, e.message), true);
const url = (p = '') => `/api/projects/${id}${p}`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
});
after(() => srv.stop());

test('people correct their own comments and nobody else does', async () => {
  const { token } = await ada.call('POST', url('/share-links'), { role: 'viewer', guests: true });
  const guest = client(srv.base);
  await guest.call('POST', `/api/join/${token}/guest`, { name: 'Emmy' });
  const { id: mine } = await guest.call('POST', url('/comments'), { body: 'Add unis.', file: 'main.tex', anchor: '{}', quote: 'x' });
  const { id: answer } = await ada.call('POST', url('/comments'), { body: 'Which?', threadId: mine });
  await guest.call('PATCH', url(`/comments/${mine}`), { body: ' Add units. @[nobody]' });
  const rows = await ada.call<any[]>('GET', url('/comments'));
  const now = rows.find((c) => c.id === mine);
  assert.equal(now.body, 'Add units. @nobody');
  assert.ok(now.editedAt >= now.createdAt);
  assert.equal(rows.find((c) => c.id === answer).editedAt, null);
  await assert.rejects(ada.call('PATCH', url(`/comments/${mine}`), { body: 'Fine as it is.' }), status(403), 'not even the owner');
  await assert.rejects(guest.call('PATCH', url(`/comments/${answer}`), { body: 'No' }), status(403));
  await assert.rejects(guest.call('PATCH', url(`/comments/${mine}`), { body: '  ' }), status(400));
  await assert.rejects(guest.call('PATCH', url('/comments/nothing'), { body: 'x' }), status(404));
  await assert.rejects(client(srv.base).call('PATCH', url(`/comments/${mine}`), { body: 'x' }), status(401));
  // Whoever has not looked yet reads the corrected words.
  await ada.call('PATCH', url(`/comments/${answer}`), { body: 'Which units?' });
  const [news] = (await guest.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items;
  assert.equal(news.text, 'Which units?');
});
