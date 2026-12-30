import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { applyTracked, settle } from '../shared/tracking.js';
import { placeOf, sayWaiting, type WaitingItem } from '../shared/waiting.js';
import { startServer, signedIn, client, waitFor, sleep, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
type Person = Client & { id: string };
let ada: Person;
let bob: Person;
let cleo: Person;
let id: string;
const providers: WebsocketProvider[] = [];
const sockets: WebSocket[] = [];

const status = (n: number) => (e: any) => (assert.equal(e.status, n, e.message), true);
const url = (p = '') => `/api/projects/${id}${p}`;
const list = async (c: Client) => (await c.call<{ items: WaitingItem[] }>('GET', '/api/waiting')).items;
const kinds = async (c: Client) => (await list(c)).map((i) => i.kind);
const clear = async (c: Client) => {
  for (const i of await list(c)) await c.call('DELETE', `/api/waiting/${i.id}`);
};
const comment = (c: Client, body: string, threadId?: string) =>
  c.call('POST', url('/comments'), { body, ...(threadId ? { threadId } : { file: 'main.tex', anchor: '{}', quote: 'x' }) });

async function account(username: string, name: string): Promise<Person> {
  const { id } = await ada.call('POST', '/api/admin/users', { username, name, password: 'correct horse' });
  return Object.assign(await signedIn(srv.base, username, false), { id });
}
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
  bob = await account('bob', 'Bob');
  cleo = await account('cleo', 'Cleo');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
});
after(async () => {
  for (const p of providers) {
    p.destroy();
    p.awareness.destroy();
  }
  for (const s of sockets) s.terminate();
  await srv.stop();
});

test('being added waits for the person until they look', async () => {
  await ada.call('POST', url('/members'), { username: 'bob', role: 'viewer' });
  await ada.call('POST', url('/members'), { username: 'cleo', role: 'editor' });
  const [item] = await list(bob);
  assert.deepEqual([item.kind, item.role, item.project.name, item.who.name, item.seen], ['added', 'viewer', 'Paper', 'ADA', false]);
  assert.equal(sayWaiting(item), 'added you. You can view this project');
  assert.equal(placeOf(item), `/project/${id}`);
  await bob.call('POST', `/api/waiting/${item.id}/open`);
  assert.deepEqual(await list(bob), []);
  await clear(cleo);
  await assert.rejects(client(srv.base).call('GET', '/api/waiting'), status(401));
});

test('a mention keeps the person, not the name, and waits until the thread is resolved', async () => {
  const { threadId } = await comment(ada, `Is this right, @[${bob.id}]? @[nobody]`);
  const [item] = await list(bob);
  assert.deepEqual([item.kind, item.file, item.threadId, item.text], ['mention', 'main.tex', threadId, 'Is this right, @Bob? @nobody']);
  assert.equal(sayWaiting(item), 'mentioned you in a comment on “x”');
  assert.equal(placeOf(item), `/project/${id}?file=main.tex&thread=${threadId}`);
  assert.deepEqual(await list(cleo), []);
  await bob.call('PATCH', '/api/me', { name: 'Robert' });
  const row = (await ada.call('GET', url('/comments'))).find((c: any) => c.threadId === threadId);
  assert.deepEqual(row.names, { [bob.id]: 'Robert' });
  assert.match((await list(bob))[0].text, /@Robert/);
  await bob.call('PATCH', '/api/me', { name: 'Bob' });
  await bob.call('POST', `/api/waiting/${item.id}/open`);
  assert.equal((await list(bob))[0].seen, true, 'looking at it is not dealing with it');
  assert.equal((await bob.call('GET', '/api/waiting')).unseen, 0);
  await ada.call('POST', url('/rename'), { from: 'main.tex', to: 'paper.tex' });
  assert.equal((await list(bob))[0].file, 'paper.tex');
  await ada.call('POST', url('/rename'), { from: 'paper.tex', to: 'main.tex' });
  await cleo.call('POST', url(`/comments/${threadId}/resolve`), { resolved: true });
  assert.deepEqual(await list(bob), []);
  assert.deepEqual(await kinds(ada), ['resolved']);
  await clear(ada);
});

test('replies reach everyone in the thread but the one who wrote, one line for each thread', async () => {
  const { threadId } = await comment(ada, 'Why so?');
  await comment(cleo, 'Because.', threadId);
  assert.deepEqual(await kinds(ada), ['reply']);
  const { id: second } = await comment(cleo, `Also this, @[${bob.id}]`, threadId);
  assert.deepEqual(await kinds(ada), ['reply']);
  assert.match((await list(ada))[0].text, /^Also this, @Bob$/);
  assert.deepEqual(await kinds(bob), ['mention']);
  assert.deepEqual(await kinds(cleo), []);
  await cleo.call('DELETE', url(`/comments/${second}`));
  assert.deepEqual([await kinds(ada), await kinds(bob)], [[], []], 'nothing points at a deleted message');
  await comment(cleo, 'Again.', threadId);
  await comment(ada, 'Fine.', threadId);
  assert.deepEqual(await kinds(ada), [], 'whoever answers has seen it');
  assert.deepEqual(await kinds(cleo), ['reply']);
  await ada.call('DELETE', url(`/comments/${threadId}`));
  assert.deepEqual(await kinds(cleo), []);
});

test('a mention in the chat waits too', async () => {
  await ada.call('POST', url('/chat'), { body: `@[${bob.id}] coffee? @[${ada.id}]` });
  const [item] = await list(bob);
  assert.equal(sayWaiting(item), 'mentioned you in the chat');
  assert.equal(placeOf(item), `/project/${id}?open=chat`);
  assert.deepEqual(await kinds(ada), [], 'nobody hears from themselves');
  assert.deepEqual((await bob.call('GET', url('/chat'))).at(-1).names, { [ada.id]: 'ADA', [bob.id]: 'Bob' });
  await bob.call('POST', `/api/waiting/${item.id}/open`);
  assert.deepEqual(await list(bob), []);
});

test('new suggestions wait for the people who decide, until all are decided', async () => {
  await ada.call('PATCH', url(`/members/${bob.id}`), { role: 'reviewer' });
  const b = await connect(bob);
  b.transact(() => applyTracked(b, [{ from: 0, to: 0, insert: 'One. ' }], { id: bob.id, name: 'Bob' }));
  await waitFor(async () => (await kinds(ada)).length === 1);
  const [item] = await list(ada);
  assert.equal(sayWaiting(item), 'suggested a change in main.tex');
  assert.equal(placeOf(item), `/project/${id}?file=main.tex&open=suggestions`);
  assert.deepEqual(await kinds(cleo), ['suggestion'], 'an editor decides as well');
  assert.deepEqual(await kinds(bob), []);
  await ada.call('POST', '/api/waiting/seen');
  b.transact(() => applyTracked(b, [{ from: 5, to: 5, insert: 'more ' }], { id: bob.id, name: 'Bob' }));
  await sleep(1800);
  assert.equal((await list(ada))[0].seen, true, 'typing on in the same suggestion is no news');
  b.transact(() => applyTracked(b, [{ from: 40, to: 40, insert: 'Two. ' }], { id: bob.id, name: 'Bob' }));
  await waitFor(async () => (await list(ada))[0].count === 2);
  assert.equal((await list(ada)).length, 1);
  assert.equal((await list(ada))[0].seen, false);
  const a = await connect(ada);
  a.transact(() => settle(a, null, true));
  await waitFor(async () => !(await kinds(ada)).length && !(await kinds(cleo)).length);
});

test('asking for more access reaches the owner, who answers with one press', async () => {
  await assert.rejects(cleo.call('POST', url('/access-request'), { role: 'editor' }), status(400));
  await assert.rejects(bob.call('POST', url('/access-request'), { role: 'owner' }), status(400));
  await bob.call('POST', url('/access-request'), { role: 'editor' });
  await bob.call('POST', url('/access-request'), { role: 'editor' });
  assert.equal((await bob.call('GET', url())).asked, 'editor');
  assert.equal((await list(ada)).length, 1, 'one open request for each person');
  assert.equal(sayWaiting((await list(ada))[0]), 'asks to edit this project');
  assert.deepEqual(
    (await ada.call('GET', url('/access-requests'))).map((r: any) => [r.id, r.name, r.role]),
    [[bob.id, 'Bob', 'editor']],
  );
  await assert.rejects(cleo.call('GET', url('/access-requests')), status(403));
  await assert.rejects(bob.call('POST', url(`/access-requests/${bob.id}`), { accept: true }), status(403));
  await ada.call('POST', url(`/access-requests/${bob.id}`), { accept: false });
  assert.equal((await bob.call('GET', url())).role, 'reviewer');
  assert.deepEqual([(await list(ada)).length, sayWaiting((await list(bob))[0])], [0, 'said no to more access']);
  await bob.call('POST', url('/access-request'), { role: 'editor' });
  await bob.call('DELETE', url('/access-request'));
  assert.deepEqual(await list(ada), []);
  await assert.rejects(ada.call('POST', url(`/access-requests/${bob.id}`), { accept: true }), status(404));
  await bob.call('POST', url('/access-request'), { role: 'editor' });
  await ada.call('POST', url(`/access-requests/${bob.id}`), { accept: true });
  assert.equal((await bob.call('GET', url())).role, 'editor');
  assert.equal((await bob.call('GET', url())).asked, null);
  assert.equal(sayWaiting((await list(bob))[0]), 'said yes: you can edit this project now');
  await clear(bob);
  await ada.call('PATCH', url(`/members/${bob.id}`), { role: 'viewer' });
  for (let i = 0; i < 2; i++) await bob.call('POST', url('/access-request'), { role: 'reviewer' }).catch(() => {});
  await assert.rejects(bob.call('POST', url('/access-request'), { role: 'reviewer' }), status(429));
  await ada.call('PATCH', url(`/members/${bob.id}`), { role: 'reviewer' });
  assert.deepEqual(await list(ada), [], 'giving the role by hand answers it too');
});

test('news arrives at once for someone who has the project open', async () => {
  const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/ws/events/${id}`, { headers: { cookie: bob.cookie } });
  const others = new WebSocket(`${srv.base.replace('http', 'ws')}/ws/events/${id}`, { headers: { cookie: cleo.cookie } });
  sockets.push(ws, others);
  const got: any[] = [];
  const elsewhere: any[] = [];
  ws.on('message', (m) => got.push(JSON.parse(String(m))));
  others.on('message', (m) => elsewhere.push(JSON.parse(String(m))));
  await waitFor(() => got.length > 0 && elsewhere.length > 0);
  await comment(ada, `Look, @[${bob.id}]`);
  await waitFor(() => got.some((e) => e.type === 'waiting' && e.item?.kind === 'mention'));
  await sleep(50);
  assert.ok(!elsewhere.some((e) => e.type === 'waiting'), 'and for nobody else');
  await clear(bob);
});

test('nobody can read or clear what waits for someone else', async () => {
  await comment(ada, `Hey @[${bob.id}]`);
  const [item] = await list(bob);
  await cleo.call('DELETE', `/api/waiting/${item.id}`);
  await cleo.call('POST', `/api/waiting/${item.id}/open`);
  assert.equal((await list(bob))[0].seen, false);
});

test('leaving a project clears its lines, and the list stays short', async () => {
  assert.ok((await list(bob)).length);
  await ada.call('DELETE', url(`/members/${bob.id}`));
  assert.deepEqual(await list(bob), []);
  await ada.call('POST', url('/members'), { username: 'bob', role: 'editor' });
  for (let i = 0; i < 130; i++) await comment(ada, `${i} @[${bob.id}]`);
  assert.equal((srv.db.prepare('SELECT COUNT(*) AS n FROM waiting WHERE user_id = ?').get(bob.id) as any).n, 100);
  assert.match((await list(bob))[0].text, /^129 /);
  await clear(bob);
});

test('the owner hands the project over and stays as an editor', async () => {
  await assert.rejects(cleo.call('POST', url('/owner'), { userId: cleo.id }), status(403));
  await assert.rejects(ada.call('POST', url('/owner'), { userId: ada.id }), status(400));
  await assert.rejects(ada.call('POST', url('/owner'), { userId: 'nobody' }), status(404));
  await ada.call('PATCH', url(`/members/${bob.id}`), { role: 'viewer' });
  srv.db.prepare('INSERT INTO access_requests VALUES (?, ?, ?, ?)').run(id, bob.id, 'editor', 1);
  await ada.call('POST', url('/owner'), { userId: cleo.id });
  assert.equal((await cleo.call('GET', url())).role, 'owner');
  assert.equal((await ada.call('GET', url())).role, 'editor');
  const row = (await ada.call('GET', '/api/projects')).find((p: any) => p.id === id);
  assert.deepEqual([row.role, row.owner], ['editor', 'Cleo']);
  assert.ok((await kinds(cleo)).includes('owner'));
  assert.ok((await kinds(cleo)).includes('access'), 'open requests go to the new owner');
  await assert.rejects(ada.call('DELETE', url()), status(403));
  await cleo.call('POST', url(`/access-requests/${bob.id}`), { accept: true });
  await cleo.call('POST', url('/owner'), { userId: ada.id });
});

test('archiving is for one person only', async () => {
  const row = async (c: Client) => (await c.call('GET', '/api/projects')).find((p: any) => p.id === id);
  assert.equal((await row(bob)).archived, false);
  await bob.call('PUT', url('/archive'), { archived: true });
  await bob.call('PUT', url('/archive'), { archived: true });
  assert.deepEqual([(await row(bob)).archived, (await row(ada)).archived], [true, false]);
  await bob.call('PUT', url('/archive'), { archived: false });
  assert.equal((await row(bob)).archived, false);
  const eve = await account('eve', 'Eve');
  await assert.rejects(eve.call('PUT', url('/archive'), { archived: true }), status(404));
});
