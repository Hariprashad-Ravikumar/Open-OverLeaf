/** What the owner hears about new comments, over the server. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Note } from '../shared/notes.js';
import { placeOf, sayWaiting, type WaitingItem } from '../shared/waiting.js';
import { client, signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
const url = (p = '') => `/api/projects/${id}${p}`;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'article' }));
});
after(() => srv.stop());

let token = '';
async function reader(name: string) {
  token ||= (await ada.call('POST', url('/share-links'), { role: 'viewer', guests: true })).token;
  const c = client(srv.base);
  await c.call('POST', `/api/join/${token}/guest`, { name });
  return c;
}
const say = async (c: Client, body: string, place = {}) => ((await c.call('POST', url('/notes'), { ...place, body })) as { note: Note }).note;
const waiting = async (c = ada) => (await c.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items;
const lines = async () => (await waiting()).map((i) => `${i.who.name} ${sayWaiting(i)}`);

test('the owner has one line for the new comments of each person', async () => {
  const [berg, kim] = [await reader('Prof. Berg'), await reader('Kim')];
  const first = await say(berg, 'Which one?', { file: 'main.tex', line: 1 });
  const [one] = await waiting();
  assert.deepEqual([one.kind, one.count, one.text, one.threadId], ['commented', 1, 'Which one?', first.id]);
  assert.match(sayWaiting(one), /^left a comment on “/);
  assert.match(placeOf(one), /thread=.*mode=read/);
  await say(berg, 'And this?');
  const third = await say(berg, 'Hm.');
  await say(kim, 'Nice.');
  assert.deepEqual(await lines(), ['Kim (guest) left a comment', 'Prof. Berg (guest) left 3 comments']);
  // One that is taken back no longer counts, and an answer in a thread is no new comment.
  await berg.call('DELETE', url(`/comments/${third.id}`));
  await berg.call('POST', url('/comments'), { threadId: first.id, body: 'I mean the first.' });
  assert.deepEqual(await lines(), ['Kim (guest) left a comment', 'Prof. Berg (guest) left 2 comments']);
  // Looking at it takes it off the list, and counting starts again.
  await ada.call('POST', `/api/waiting/${(await waiting())[1].id}/open`);
  await berg.call('DELETE', url(`/comments/${first.id}`));
  await say(berg, 'One more.');
  assert.deepEqual(await lines(), ['Prof. Berg (guest) left a comment', 'Kim (guest) left a comment']);
  // Someone who says they are done says how many they left, so that stands alone.
  await berg.call('POST', url('/finished'), { body: 'Done.' });
  assert.deepEqual(
    (await waiting()).map((i) => [i.kind, i.who.name]),
    [
      ['finished', 'Prof. Berg (guest)'],
      ['commented', 'Kim (guest)'],
    ],
  );
  // The others hear nothing, and neither does the owner of their own comments.
  await say(ada, 'Mine.');
  assert.deepEqual([(await waiting(kim)).length, (await waiting()).length], [0, 2]);
  await ada.call('POST', url(`/comments/${(await ada.call<{ notes: Note[] }>('GET', url('/notes'))).notes.find((n) => n.body === 'Nice.')!.id}/resolve`), {
    resolved: true,
  });
  assert.deepEqual(
    (await waiting()).map((i) => i.kind),
    ['finished'],
  );
});

test('a comment that mentions the owner is one line and not two', async () => {
  const lee = await reader('Lee');
  const owner = (await ada.call<{ id: string; role: string }[]>('GET', url('/members'))).find((m) => m.role === 'owner')!;
  await say(lee, `@[${owner.id}] look here`);
  assert.deepEqual(
    (await waiting()).filter((i) => /Lee/.test(i.who.name)).map((i) => i.kind),
    ['mention'],
  );
});
