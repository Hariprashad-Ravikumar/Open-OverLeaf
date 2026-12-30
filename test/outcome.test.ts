/** What became of someone's comments and suggestions, for the person who left them. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { applyTracked, listChanges, settle } from '../shared/tracking.js';
import { keep, sayOutcome, verdict, type Outcome } from '../shared/outcome.js';
import { placeOf, sayWaiting, type WaitingItem } from '../shared/waiting.js';
import { client, startServer, signedIn, waitFor, sleep, type Client } from './helpers.js';

const docOf = (text: string) => {
  const doc = new Y.Doc();
  doc.getText('content').insert(0, text);
  return doc;
};
const max = { id: 'max', name: 'Max' };

test('a suggestion that is gone was accepted or rejected, whatever kind it was', () => {
  const edits: Record<string, [string, { from: number; to: number; insert: string }]> = {
    insertion: ['One two three.', { from: 4, to: 4, insert: 'and ' }],
    deletion: ['One two three.', { from: 4, to: 8, insert: '' }],
    replacement: ['One two three.', { from: 4, to: 7, insert: 'five' }],
    'a word that stands there twice': ['very very cold', { from: 0, to: 5, insert: '' }],
    'the first word': ['One two', { from: 0, to: 4, insert: '' }],
    'the last word': ['One two', { from: 3, to: 7, insert: '' }],
  };
  for (const [what, [text, edit]] of Object.entries(edits))
    for (const accept of [true, false]) {
      const doc = docOf(text);
      applyTracked(doc, [edit], max);
      const [kept] = keep(doc, listChanges(doc));
      doc.getText('content').insert(0, 'Before. ');
      settle(doc, null, accept);
      assert.equal(verdict(doc, kept), accept, `${what}, ${accept ? 'accepted' : 'rejected'}`);
    }
});

test('the line says what happened and nothing about what did not', () => {
  const at = new Date(2026, 11, 23, 15).getTime();
  const o = (comments: Partial<Outcome['comments']>, suggestions: Partial<Outcome['suggestions']> = {}, since: number | null = at): Outcome => ({
    since,
    comments: { total: 6, resolved: 0, answered: 0, ...comments },
    suggestions: { accepted: 0, rejected: 0, ...suggestions },
    decided: [],
  });
  const now = new Date(2026, 11, 30).getTime();
  assert.equal(sayOutcome(o({ resolved: 2, answered: 1 }), now), 'Since you read it on 23 December: 2 of your 6 comments are dealt with, 1 has an answer.');
  assert.equal(sayOutcome(o({ resolved: 6 }), now), 'Since you read it on 23 December: all 6 of your comments are dealt with.');
  assert.equal(sayOutcome(o({ total: 1, resolved: 1 }, {}, null), now), 'Your comment is dealt with.');
  assert.equal(sayOutcome(o({ total: 1, answered: 1 }, {}, null), now), 'Your comment has an answer.');
  assert.equal(
    sayOutcome(o({ answered: 2 }, { accepted: 1, rejected: 2 }, null), now),
    '2 of your 6 comments have an answer, 1 suggestion was accepted, 2 were rejected.',
  );
  assert.equal(sayOutcome(o({}, { rejected: 1 }), now), 'Since you read it on 23 December: 1 of your suggestions was rejected.');
  assert.equal(sayOutcome(o({}), now), null);
  const gone = (...by: string[]) => by.map((name, i) => ({ id: String(i), body: 'State the number.', quote: 'fast', by: name, at }));
  const say = (comments: Partial<Outcome['comments']>, by: string[], suggestions = {}) =>
    sayOutcome({ ...o(comments, suggestions, null), deleted: gone(...by) }, now);
  assert.equal(say({ resolved: 2 }, ['Maya Lind']), '2 of your 6 comments are dealt with, 1 was deleted by Maya Lind.');
  assert.equal(
    say({ answered: 1 }, ['Maya', 'Maya', 'Ada'], { accepted: 1 }),
    '1 of your 6 comments has an answer, 3 were deleted by Maya and Ada, 1 suggestion was accepted.',
  );
  assert.equal(say({ total: 0 }, ['Maya']), '1 of your comments was deleted by Maya.');
  assert.equal(say({ total: 1, resolved: 1 }, ['Maya']), 'Your comment is dealt with, 1 more was deleted by Maya.');
});

let srv: Awaited<ReturnType<typeof startServer>>;
type Person = Client & { id: string };
let ada: Person;
let bob: Person;
let id: string;
const providers: WebsocketProvider[] = [];
const url = (p = '') => `/api/projects/${id}${p}`;
const list = async (c: Client) => (await c.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items;
const say = async (c: Client) => (await list(c)).map(sayWaiting);
const comment = (c: Client, body: string, threadId?: string) =>
  c.call('POST', url('/comments'), { body, ...(threadId ? { threadId } : { file: 'main.tex', anchor: '{}', quote: 'wide swings' }) });
async function connect(c: Client) {
  const { docId } = await c.call('GET', url('/doc?path=main.tex'));
  const cookie = c.cookie;
  class CookieWS extends WebSocket {
    constructor(u: string, p?: string | string[]) {
      super(u, p, { headers: { cookie } });
    }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`${srv.base.replace('http', 'ws')}/ws/doc`, `${id}/${docId}`, doc, {
    WebSocketPolyfill: CookieWS as any,
    disableBc: true,
  });
  providers.push(provider);
  await new Promise<void>((r) => (provider.synced ? r() : provider.once('sync', () => r())));
  return doc;
}

before(async () => {
  srv = await startServer();
  const a = await signedIn(srv.base, 'ada');
  ada = Object.assign(a, { id: (await a.call('GET', '/api/me')).user.id });
  const made = await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = Object.assign(await signedIn(srv.base, 'bob', false), { id: made.id });
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  await ada.call('POST', url('/members'), { username: 'bob', role: 'reviewer' });
  for (const i of await list(bob)) await bob.call('DELETE', `/api/waiting/${i.id}`);
});
after(async () => {
  for (const p of providers) {
    p.destroy();
    p.awareness.destroy();
  }
  await srv.stop();
});

test('resolving a comment tells its author and keeps the answer they have not seen', async () => {
  const one = await comment(bob, 'Which number?');
  const two = await comment(bob, 'By whom?');
  await comment(bob, 'Why?');
  await bob.call('POST', url('/finished'), {});
  await sleep(5);
  await comment(ada, 'Done, the number is there now.', one.threadId);
  await ada.call('POST', url(`/comments/${one.threadId}/resolve`), { resolved: true });
  assert.deepEqual(await say(bob), ['resolved your comment on “wide swings”', 'replied to your comment on “wide swings”']);
  const [done] = await list(bob);
  assert.equal(done.text, 'Which number?');
  assert.equal(placeOf(done), `/project/${id}?thread=${one.threadId}&mode=read`);
  await ada.call('POST', url(`/comments/${two.threadId}/resolve`), { resolved: true });
  assert.equal((await say(bob))[0], 'resolved 2 of your comments');
  assert.equal(placeOf((await list(bob))[0]), `/project/${id}?open=outcome&mode=read`);
  await ada.call('POST', url(`/comments/${two.threadId}/resolve`), { resolved: false });
  assert.equal((await say(bob))[0], 'resolved your comment', 'a comment that was opened again is not dealt with');

  const o = await bob.call<Outcome>('GET', url('/outcome'));
  assert.deepEqual(o.comments, { total: 3, resolved: 1, answered: 0 });
  assert.ok(o.since);
  await comment(ada, 'Good question.', two.threadId);
  assert.deepEqual((await bob.call('GET', url('/outcome'))).comments, { total: 3, resolved: 1, answered: 1 });
  assert.deepEqual((await ada.call('GET', url('/outcome'))).comments, { total: 0, resolved: 0, answered: 0 }, 'they are not hers');

  await assert.rejects(client(srv.base).call('GET', url('/outcome')), (e: any) => e.status === 401);
  // Resolving one's own comment is no news.
  await bob.call('POST', url(`/comments/${two.threadId}/resolve`), { resolved: true });
  assert.ok((await say(bob)).filter((s) => /^resolved/.test(s)).length === 1);
  assert.deepEqual((await bob.call('GET', url('/outcome'))).comments, { total: 2, resolved: 1, answered: 0 });
  // Reading again starts the count again.
  await sleep(5);
  await bob.call('POST', url('/finished'), {});
  assert.deepEqual((await bob.call('GET', url('/outcome'))).comments, { total: 1, resolved: 0, answered: 0 });
  for (const i of await list(bob)) await bob.call('POST', `/api/waiting/${i.id}/open`);
  for (const i of await list(bob)) await bob.call('DELETE', `/api/waiting/${i.id}`);
});

test('whoever suggested something hears what was decided, and an undo takes it back', async () => {
  const b = await connect(bob);
  const text = b.getText('content');
  const at = text.toString().indexOf('\\documentclass');
  const suggest = (from: number, to: number, insert: string) =>
    b.transact(() => applyTracked(b, [{ from: at + from, to: at + to, insert }], { id: bob.id, name: 'Bob' }));
  suggest(0, 0, '% first\n');
  const a = await connect(ada);
  await waitFor(() => listChanges(a).length === 1);
  await sleep(1700);
  const [first] = listChanges(a);
  const undo = new Y.UndoManager([a.getText('content'), a.getMap('deletions')], { trackedOrigins: new Set(['review']) });
  a.transact(() => settle(a, first.ids, true), 'review');
  await waitFor(async () => (await list(bob)).length === 1);
  assert.deepEqual(await say(bob), ['accepted your suggestion']);
  assert.match((await list(bob))[0].text, /% first/);
  let o = await bob.call<Outcome>('GET', url('/outcome'));
  assert.deepEqual(o.suggestions, { accepted: 1, rejected: 0 });
  assert.deepEqual([o.decided[0].inserted, o.decided[0].accepted, o.decided[0].by, o.decided[0].file], ['% first\n', true, 'ADA', 'main.tex']);

  undo.undo();
  await waitFor(async () => !(await list(bob)).length);
  assert.deepEqual((await bob.call('GET', url('/outcome'))).suggestions, { accepted: 0, rejected: 0 });

  a.transact(() => settle(a, null, false), 'review');
  await waitFor(async () => (await list(bob)).length === 1);
  assert.deepEqual(await say(bob), ['rejected your suggestion']);
  // Taking back one's own is nobody's decision.
  suggest(0, 0, '% second\n');
  await sleep(1700);
  b.transact(() => settle(b, null, false));
  await sleep(1700);
  o = await bob.call<Outcome>('GET', url('/outcome'));
  assert.deepEqual(o.suggestions, { accepted: 0, rejected: 1 });
  assert.deepEqual((await ada.call('GET', url('/outcome'))).decided, []);
});

test('an answer to a resolved comment opens it again, and whoever resolved it hears that', async () => {
  const cleoId = (await ada.call('POST', '/api/admin/users', { username: 'cleo', name: 'Cleo', password: 'correct horse' })).id;
  const cleo = Object.assign(await signedIn(srv.base, 'cleo', false), { id: cleoId });
  await ada.call('POST', url('/members'), { username: 'cleo', role: 'editor' });
  // Bob reads with a link that gives no more than that.
  await ada.call('PATCH', url(`/members/${bob.id}`), { role: 'viewer' });
  const clear = async () => {
    for (const c of [ada, bob, cleo]) for (const i of await list(c)) await c.call('DELETE', `/api/waiting/${i.id}`);
  };
  const open = async (thread: string) => !(await ada.call('GET', url('/comments'))).find((c: any) => c.id === thread).resolved;
  const { threadId } = await comment(bob, 'The axis has no label.');
  await clear();
  await cleo.call('POST', url(`/comments/${threadId}/resolve`), { resolved: true });
  assert.deepEqual(await say(bob), ['resolved your comment on “wide swings”']);
  await comment(bob, 'No, the axis still has no label.', threadId);
  assert.ok(await open(threadId));
  for (const c of [ada, cleo]) {
    const [item, ...more] = await list(c);
    assert.equal(sayWaiting(item), 'opened a comment on “wide swings” again');
    assert.deepEqual([item.text, item.who.name, item.threadId, more.length], ['No, the axis still has no label.', 'Bob', threadId, 0]);
    assert.match(placeOf(item), new RegExp(`thread=${threadId}`));
  }
  assert.deepEqual(await say(bob), [], 'it is not dealt with after all');

  // Without a word, and with no right to write.
  await cleo.call('POST', url(`/comments/${threadId}/resolve`), { resolved: true });
  assert.deepEqual(await say(cleo), [], 'to resolve it again deals with the news');
  await clear();
  await bob.call('POST', url(`/comments/${threadId}/resolve`), { resolved: false });
  assert.ok(await open(threadId));
  assert.deepEqual(await say(cleo), ['opened a comment on “wide swings” again']);
  assert.deepEqual(
    (await list(ada)).map((i) => i.text),
    ['The axis has no label.'],
  );
  await assert.rejects(bob.call('POST', url(`/comments/${threadId}/resolve`), { resolved: true }), (e: any) => e.status === 403);

  // Someone else's thread is not his to open, but his answer opens it.
  const other = await comment(cleo, 'Hers');
  await cleo.call('POST', url(`/comments/${other.threadId}/resolve`), { resolved: true });
  await assert.rejects(bob.call('POST', url(`/comments/${other.threadId}/resolve`), { resolved: false }), (e: any) => e.status === 403);
  await clear();
  // Taking back one's own is no news to oneself.
  await cleo.call('POST', url(`/comments/${other.threadId}/resolve`), { resolved: false });
  assert.deepEqual(await say(cleo), []);
  await clear();
});

test('a comment that the owner deletes does not go without a word', async () => {
  const mine = await comment(bob, `State the number, @[${ada.id}].`);
  await comment(ada, 'Which?', mine.threadId);
  await comment(bob, 'The speed.', mine.threadId);
  const own = await comment(bob, 'Never mind');
  const hers = await comment(ada, 'A question of mine');
  const answer = await comment(bob, 'Here is why.', hers.threadId);
  await ada.call('DELETE', url(`/comments/${mine.threadId}`));
  await ada.call('DELETE', url(`/comments/${answer.id}`));
  await bob.call('DELETE', url(`/comments/${own.id}`));
  const { deleted } = await bob.call<Outcome>('GET', url('/outcome'));
  assert.deepEqual(
    deleted!.map((d) => [d.body, d.quote, d.by]),
    [
      ['Here is why.', 'wide swings', 'ADA'],
      ['State the number, @ADA.', 'wide swings', 'ADA'],
    ],
  );
  assert.match(sayOutcome(await bob.call('GET', url('/outcome')))!, /2 of your comments were deleted by ADA/);
  assert.deepEqual((await ada.call('GET', url('/outcome'))).deleted, []);
  await sleep(5);
  await bob.call('POST', url('/finished'), {});
  assert.deepEqual((await bob.call('GET', url('/outcome'))).deleted, [], 'told once');
});
