import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { applyTracked } from '../shared/tracking.js';
import { openDb } from '../server/src/db.js';
import { startServer, signedIn, client, waitFor, sleep, tempDir, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let id: string;
let other: string;
const providers: WebsocketProvider[] = [];
const sockets: WebSocket[] = [];

const status = (n: number) => (e: any) => {
  assert.equal(e.status, n, e.message);
  return true;
};
const url = (p = '') => `/api/projects/${id}${p}`;
const link = (role: string, guests = true, project = id) => ada.call('POST', `/api/projects/${project}/share-links`, { role, guests });
const members = () => ada.call<any[]>('GET', url('/members'));

/** Someone without an account who opens a link and types a name. */
async function guest(token: string, name = 'Emmy') {
  const c = client(srv.base);
  await c.call('POST', `/api/join/${token}/guest`, { name });
  const { user } = await c.call('GET', '/api/me');
  return Object.assign(c, { id: user.id as string });
}

function events(c: Client, project = id) {
  const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/ws/events/${project}`, { headers: { cookie: c.cookie } });
  sockets.push(ws);
  const got: any[] = [];
  const it = { ws, got, code: 0 };
  ws.on('message', (m) => got.push(JSON.parse(String(m))));
  ws.on('close', (code) => (it.code = code));
  ws.on('error', () => (it.code ||= 1));
  return it;
}

async function connect(c: Client, project = id, file = 'main.tex') {
  const { docId } = await c.call('GET', `/api/projects/${project}/doc?path=${file}`);
  const cookie = c.cookie;
  class CookieWS extends WebSocket {
    constructor(u: string, p?: string | string[]) {
      super(u, p, { headers: { cookie } });
    }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`${srv.base.replace('http', 'ws')}/ws/doc`, `${project}/${docId}`, doc, {
    WebSocketPolyfill: CookieWS as any,
    disableBc: true,
  });
  providers.push(provider);
  const closed: number[] = [];
  provider.on('connection-close', (e: any) => e && closed.push(e.code));
  await new Promise<void>((r) => (provider.synced ? r() : provider.once('sync', () => r())));
  return { doc, text: doc.getText('content'), provider, closed };
}

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = await signedIn(srv.base, 'bob', false);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  ({ id: other } = await ada.call('POST', '/api/projects', { name: 'Secret', template: 'blank' }));
});
after(async () => {
  for (const p of providers) {
    p.destroy();
    p.awareness.destroy();
  }
  for (const s of sockets) s.terminate();
  await srv.stop();
});

test('a link takes guests only when the owner says so', async () => {
  const plain = await link('viewer', false);
  assert.equal(plain.guests, false);
  const stranger = client(srv.base);
  assert.deepEqual(await stranger.call('GET', `/api/join/${plain.token}`), { guests: false }, 'the name of the project stays private');
  await assert.rejects(stranger.call('POST', `/api/join/${plain.token}/guest`, { name: 'Eve' }), status(403));
  await assert.rejects(stranger.call('GET', '/api/join/nothing-here'), status(404));
  await assert.rejects(stranger.call('POST', '/api/join/nothing-here/guest', { name: 'Eve' }), status(404));
  const edit = await link('editor', false);
  await assert.rejects(stranger.call('POST', `/api/join/${edit.token}/guest`, { name: 'Eve' }), status(403));
  assert.equal(stranger.cookie, '', 'no session came out of any of it');
  await assert.rejects(bob.call('PATCH', url(`/share-links/${plain.token}`), { guests: true }), status(404));
});

test('a guest gives a name and is in, marked as a guest wherever the name shows', async () => {
  const { token } = await link('reviewer');
  const visitor = client(srv.base);
  assert.deepEqual(await visitor.call('GET', `/api/join/${token}`), { guests: true, project: 'Paper', by: 'ADA', role: 'reviewer' });
  await assert.rejects(visitor.call('POST', `/api/join/${token}/guest`, { name: ' \u200b ' }), status(400));
  const emmy = await guest(token, 'Emmy\u202e');
  const me = (await emmy.call('GET', '/api/me')).user;
  assert.equal(me.name, 'Emmy (guest)');
  assert.equal(me.guest, true);
  const p = await emmy.call('GET', url());
  assert.equal(p.role, 'reviewer');
  assert.equal(p.remote, null);
  assert.equal(p.ai, false);
  assert.ok(
    p.members.every((m: any) => m.id === me.id || !m.username),
    'usernames are for signing in, so guests do not see them',
  );
  const { threadId } = await emmy.call('POST', url('/comments'), { body: 'Nice', file: 'main.tex', anchor: '{}', quote: 'x' });
  await emmy.call('POST', url('/chat'), { body: 'Hello' });
  assert.equal((await ada.call('GET', url('/comments'))).find((c: any) => c.threadId === threadId).userName, 'Emmy (guest)');
  assert.equal((await ada.call('GET', url('/chat'))).at(-1).userName, 'Emmy (guest)');
  assert.equal((await members()).find((m) => m.id === me.id).guest, true);
  await emmy.call('PATCH', '/api/me', { name: 'Ada', email: 'ada@example.com' });
  const renamed = (await emmy.call('GET', '/api/me')).user;
  assert.equal(renamed.name, 'Ada (guest)');
  assert.equal(renamed.email, '');
  const live = events(ada);
  events(emmy);
  await waitFor(() => live.got.some((e) => e.type === 'presence' && e.users.some((u: any) => u.name === 'Ada (guest)')));
});

test('a guest reaches only the project of the link and nothing that needs an account', async () => {
  const { token } = await link('viewer');
  const g = await guest(token);
  assert.deepEqual(
    (await g.call('GET', '/api/projects')).map((p: any) => p.id),
    [id],
  );
  await assert.rejects(g.call('GET', `/api/projects/${other}`), status(404));
  const no: [string, string, unknown?][] = [
    ['POST', '/api/projects', { name: 'Mine' }],
    ['POST', '/api/projects/import-zip', {}],
    ['POST', '/api/projects/import-git', { url: 'x' }],
    ['GET', '/api/templates'],
    ['GET', '/api/me/tokens'],
    ['POST', '/api/me/tokens', { name: 'x' }],
    ['PUT', '/api/me/github', { token: 'x' }],
    ['POST', '/api/me/password', { current: '', next: 'long enough' }],
    ['GET', '/api/github/repos'],
    ['GET', '/api/admin/users'],
    ['PATCH', '/api/admin/settings', { allowSignup: true }],
    ['POST', url('/copy'), {}],
    ['POST', url('/COPY/'), {}],
    ['POST', url('/assist'), { task: 'fix' }],
    ['GET', url('/sync?fetch=1')],
    ['GET', url('/SYNC')],
    ['GET', url('/share-links')],
    ['POST', url('/share-links'), { role: 'viewer' }],
    ['POST', url('/members'), { username: 'bob' }],
    ['POST', url('/owner'), { userId: g.id }],
    ['PATCH', url(), { name: 'Hacked' }],
    ['DELETE', url()],
    ['POST', url('/files'), { path: 'x.tex' }],
  ];
  for (const [method, where, body] of no)
    await assert.rejects(g.call(method, where, body), (e: any) => (assert.equal(e.status, 403, `${method} ${where}: ${e.message}`), true));
  await assert.rejects(
    g.call('POST', '/api/login', { username: (srv.db.prepare('SELECT username FROM users WHERE id = ?').get(g.id) as any).username, password: '' }),
    status(401),
  );
  const history = await g.call('GET', url('/history'));
  assert.ok(history.length && history.every((h: any) => h.email === ''));
  assert.equal((await fetch(`${srv.base}/git/${id}/info/refs?service=git-upload-pack`, { headers: { cookie: g.cookie } })).status, 401);
  assert.equal((await fetch(`${srv.base}/mcp`, { method: 'POST', headers: { cookie: g.cookie, 'content-type': 'application/json' }, body: '{}' })).status, 401);
});

test('viewer, reviewer and editor are the roles to choose from', async () => {
  const { token } = await link('viewer');
  const g = await guest(token);
  for (const role of ['admin', 'owner', '', null, 7]) {
    await assert.rejects(ada.call('PATCH', url(`/members/${g.id}`), { role }), status(400));
    await assert.rejects(ada.call('POST', url('/members'), { username: 'nobody', role }), status(400));
    await assert.rejects(ada.call('POST', url('/share-links'), { role }), status(400));
  }
  assert.equal((await g.call('GET', url())).role, 'viewer');
});

test('an owner decides what a guest may do, and can not bring one into another project by username', async () => {
  const { token } = await link('viewer');
  const g = await guest(token);
  await ada.call('PATCH', url(`/members/${g.id}`), { role: 'editor' });
  await g.call('POST', url('/files'), { path: 'by-a-guest.tex', content: 'x' });
  await ada.call('PATCH', url(`/members/${g.id}`), { role: 'reviewer' });
  await assert.rejects(g.call('POST', url('/files'), { path: 'again.tex' }), status(403));
  assert.equal((await g.call('GET', url())).role, 'reviewer');
  const { username } = srv.db.prepare('SELECT username FROM users WHERE id = ?').get(g.id) as { username: string };
  await assert.rejects(ada.call('POST', `/api/projects/${other}/members`, { username, role: 'viewer' }), status(404));
  await assert.rejects(ada.call('POST', url('/owner'), { userId: g.id }), status(400));
  const needs = await ada.call('POST', `/api/projects/${other}/share-links`, { role: 'editor' });
  await assert.rejects(g.call('POST', `/api/join/${needs.token}`), status(403));
  const open = await link('viewer', true, other);
  await g.call('POST', `/api/join/${open.token}`);
  assert.equal((await g.call('GET', '/api/projects')).length, 2, 'the same guest can use a second link');
});

test('an account that opens a guest link just joins', async () => {
  const { token } = await link('viewer');
  const before = (srv.db.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n;
  await assert.rejects(bob.call('POST', `/api/join/${token}/guest`, { name: 'Not Bob' }), status(409));
  await bob.call('POST', `/api/join/${token}`);
  assert.equal((await bob.call('GET', url())).role, 'viewer');
  assert.equal((srv.db.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n, before);
  await ada.call('DELETE', url(`/share-links/${token}`));
  assert.equal((await bob.call('GET', url())).role, 'viewer', 'and stays when the link goes');
});

test('turning a link off, making a new one, or removing a guest ends their access at once', async () => {
  for (const end of ['delete', 'patch', 'again', 'remove'] as const) {
    const { token } = await link('reviewer');
    const g = await guest(token, `Guest ${end}`);
    const ws = events(g);
    const d = await connect(g);
    await waitFor(() => ws.got.length > 0);
    if (end === 'delete') await ada.call('DELETE', url(`/share-links/${token}`));
    else if (end === 'patch') await ada.call('PATCH', url(`/share-links/${token}`), { guests: false });
    else if (end === 'again') await link('reviewer');
    else await ada.call('DELETE', url(`/members/${g.id}`));
    await waitFor(() => ws.code === 4403 && d.closed.includes(4403));
    await assert.rejects(g.call('GET', url()), status(404));
    d.provider.disconnect();
  }
});

test('a member who is removed or made a viewer can not go on typing in an open file', async () => {
  const bobId = (await bob.call('GET', '/api/me')).user.id;
  await ada.call('PATCH', url(`/members/${bobId}`), { role: 'editor' });
  const file = path.join(srv.dataDir, 'projects', id, 'main.tex');
  const d = await connect(bob);
  d.text.insert(0, '% as an editor\n');
  await waitFor(() => fs.readFileSync(file, 'utf8').includes('as an editor'));
  await ada.call('PATCH', url(`/members/${bobId}`), { role: 'viewer' });
  d.text.insert(0, '% as a viewer\n');
  await sleep(700);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('as a viewer'));
  await ada.call('DELETE', url(`/members/${bobId}`));
  await waitFor(() => d.closed.includes(4403));
});

test('a guest can not put another name on a cursor or a suggestion', async () => {
  const { token } = await link('reviewer');
  const g = await guest(token, 'Mallory');
  const a = await connect(ada);
  const b = await connect(g);
  b.provider.awareness.setLocalStateField('user', { name: 'ADA', color: '#123456' });
  await waitFor(() => [...a.provider.awareness.getStates().values()].some((s: any) => s.user?.color === '#123456'));
  const shown = [...a.provider.awareness.getStates().values()].find((s: any) => s.user?.color === '#123456') as any;
  assert.equal(shown.user.name, 'Mallory (guest)');
  b.doc.transact(() => applyTracked(b.doc, [{ from: 0, to: 0, insert: 'fine ' }], { id: g.id, name: 'Mallory (guest)' }));
  await waitFor(() => a.text.toString().startsWith('fine '));
  assert.ok((await ada.call('GET', url('/history'))).some((h: any) => /Mallory \(guest\)/.test(`${h.author} ${h.message}`)));
  b.doc.transact(() => applyTracked(b.doc, [{ from: 20, to: 20, insert: 'fake ' }], { id: g.id, name: 'ADA' }));
  await waitFor(() => b.closed.includes(4410));
  assert.ok(!a.text.toString().includes('fake '));
  b.provider.disconnect();
});

test('a guest turns into an account, with a new session, and keeps comments and projects', async () => {
  const { token } = await link('viewer');
  const g = await guest(token, 'Sophie');
  const { id: comment } = await g.call('POST', url('/comments'), { body: 'Mine', file: 'main.tex', anchor: '{}', quote: 'x' });
  const account = { username: 'sophie', password: 'correct horse' };
  await assert.rejects(g.call('POST', '/api/me/account', account), status(403), 'sign-up is closed on this server');
  await ada.call('PATCH', '/api/admin/settings', { allowSignup: true });
  await assert.rejects(g.call('POST', '/api/me/account', { ...account, username: 'ada' }), status(409));
  await assert.rejects(g.call('POST', '/api/me/account', { ...account, password: 'short' }), status(400));
  const old = g.cookie;
  const { user } = await g.call('POST', '/api/me/account', account);
  assert.deepEqual([user.id, user.name, user.guest, user.username, user.isAdmin], [g.id, 'Sophie', false, 'sophie', false]);
  assert.notEqual(g.cookie, old);
  await assert.rejects(client(srv.base, old).call('GET', '/api/me'), status(401));
  assert.equal((await ada.call('GET', url('/comments'))).find((c: any) => c.id === comment).userName, 'Sophie');
  await ada.call('DELETE', url(`/share-links/${token}`));
  assert.equal((await g.call('GET', url())).role, 'viewer');
  await g.call('POST', '/api/projects', { name: 'My own' });
  await assert.rejects(g.call('POST', '/api/me/account', { username: 'twice', password: 'correct horse' }), status(400));
  await ada.call('PATCH', '/api/admin/settings', { allowSignup: false });
  const again = client(srv.base);
  await again.call('POST', '/api/login', account);
});

test('the admin can give a guest an account while sign-up is closed', async () => {
  const { token } = await link('viewer');
  const g = await guest(token, 'Lise');
  await assert.rejects(bob.call('POST', `/api/admin/users/${g.id}/account`, { username: 'lise', password: 'correct horse' }), status(403));
  await ada.call('POST', `/api/admin/users/${g.id}/account`, { username: 'lise', password: 'correct horse' });
  const c = client(srv.base);
  assert.equal((await c.call('POST', '/api/login', { username: 'lise', password: 'correct horse' })).user.name, 'Lise');
  assert.equal((await c.call('GET', '/api/projects')).length, 1);
});

test('a session someone else picked is never taken over', async () => {
  const { token } = await link('viewer');
  const planted = 'ool_session=picked-by-someone-else';
  const c = client(srv.base, planted);
  await c.call('POST', `/api/join/${token}/guest`, { name: 'Emmy' });
  assert.notEqual(c.cookie, planted);
  await assert.rejects(client(srv.base, planted).call('GET', '/api/me'), status(401));
  const res = await fetch(`${srv.base}/api/join/${token}/guest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(res.status, 403, 'another site can not make a guest');
  assert.equal(res.headers.get('set-cookie'), null);
  // Signing in as someone else ends the guest's session instead of leaving it behind.
  const old = c.cookie;
  await c.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  await assert.rejects(client(srv.base, old).call('GET', '/api/me'), status(401));
});

test('the admin turns guests off for the whole server, and those inside are out', async () => {
  const { token } = await link('viewer');
  const g = await guest(token);
  const ws = events(g);
  await waitFor(() => ws.got.length > 0);
  await assert.rejects(bob.call('PATCH', '/api/admin/settings', { guests: false }), status(403));
  assert.deepEqual(await ada.call('PATCH', '/api/admin/settings', { guests: false }), { allowSignup: false, guests: false });
  await waitFor(() => ws.code === 4403);
  await assert.rejects(g.call('GET', url()), status(401));
  const stranger = client(srv.base);
  assert.equal((await stranger.call('GET', '/api/status')).guests, false);
  assert.deepEqual(await stranger.call('GET', `/api/join/${token}`), { guests: false });
  await assert.rejects(stranger.call('POST', `/api/join/${token}/guest`, { name: 'Eve' }), status(403));
  await assert.rejects(link('viewer', true), status(400));
  await ada.call('PATCH', '/api/admin/settings', { guests: true });
  assert.equal((await g.call('GET', url())).role, 'viewer');
});

/** What a route answers an editor who came through a link. A route that is new has to be put into one of these lists. */
const EDITOR_GUEST = {
  may: `PATCH /  POST /files  DELETE /files  PUT /upload  POST /rename  POST /search  POST /replace  POST /refs/lookup  POST /refs/add  POST /refs/fix
    POST /notes  POST /paragraph  POST /finished  POST /compile  POST /compile/stop  POST /comments  POST /comments/:threadId/resolve
    PATCH /comments/:commentId  DELETE /comments/:commentId  POST /chat  PUT /tags  PUT /archive  POST /access-request  DELETE /access-request  POST /trash
    GET /  GET /tree  GET /raw  GET /doc  GET /download.zip  GET /export  GET /submission  GET /submission.pdf  GET /submission.zip  GET /thumb  GET /changes
    GET /refs  GET /refs/files  GET /refs/check  GET /refs/online  GET /refs/zotero  GET /links  GET /reply  GET /reply/changes  GET /reply/passages
    GET /reply/letter.md  GET /reply/letter.pdf  GET /notes  GET /notes.md  GET /notes.pdf  GET /paragraph  GET /finished  GET /outcome  GET /outline
    GET /compile  GET /output.pdf  GET /output.log  GET /synctex/forward  GET /synctex/backward  GET /symbols  GET /wordcount  GET /history  GET /history/changed
    GET /history/version.zip  GET /history/file  GET /history/diff  GET /history/marked.pdf  GET /comments  GET /chat  GET /members  GET /pages  GET /place  GET /since`,
  not: `DELETE /  POST /copy  PUT /thumb  POST /refs/online  DELETE /refs/online  POST /refs/zotero  POST /refs  POST /refs/:refId/refresh  DELETE /refs/:refId
    POST /links  POST /links/:linkId/refresh  DELETE /links/:linkId  POST /reply  DELETE /reply  POST /reply/restore  POST /reply/export  PATCH /reply/:pointId
    POST /reply/:pointId/split  POST /reply/:pointId/merge  DELETE /reply/:pointId  PUT /folder-sync  POST /assist  DELETE /cache  PUT /history/name
    POST /history/restore  GET /sync  POST /sync  POST /sync/link  POST /sync/create-repo  DELETE /sync/link  POST /sync/resolve  POST /sync/finish  POST /sync/abort
    POST /members  PATCH /members/:userId  POST /members/:userId/merge  DELETE /members/:userId  GET /share-links  POST /share-links  PATCH /share-links/:token
    DELETE /share-links/:token  GET /access-requests  POST /access-requests/:userId  POST /owner
    GET /claims  GET /claims/papers  POST /claims/papers  DELETE /claims/papers  PUT /claims/paper  DELETE /claims/paper  GET /claims/model  POST /claims/model
    DELETE /claims/model`,
};

test('every route of a project says what an editing guest may do there', async () => {
  const own = await ada.call('POST', '/api/projects', { name: 'Shared', template: 'blank' });
  const base = `/api/projects/${own.id}`;
  const { token } = await link('editor', true, own.id);
  const app = srv.server.listeners('request')[0] as any;
  const router = app.router.stack.map((l: any) => l.handle?.stack).find((s: any) => s?.some((l: any) => l.route?.path === '/doc'));
  const routes: string[] = router
    .filter((l: any) => l.route)
    .flatMap((l: any) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
  assert.ok(routes.length > 90, 'the routes were found');
  const list = (s: string) =>
    s
      .split(/\s{2,}|\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  const [may, not] = [list(EDITOR_GUEST.may), list(EDITOR_GUEST.not)];
  assert.deepEqual(
    routes.filter((r) => !may.includes(r) && !not.includes(r)),
    [],
    'a new route is in neither list',
  );
  assert.deepEqual(
    [...may, ...not].filter((r) => !routes.includes(r)),
    [],
    'a list names a route that is gone',
  );
  const g = await guest(token, 'Edda');
  for (const r of [...not, ...may]) {
    // These two end the visit, or have nothing to say to an empty question.
    if (r === 'POST /trash') continue;
    const [method, where] = r.split(' ');
    const at = base + where.replace(/:\w+/g, 'none').replace(/\/$/, '');
    const code = await g.call(method, at, method === 'GET' || method === 'DELETE' ? undefined : {}).then(
      () => 200,
      (e) => e.status,
    );
    if (not.includes(r)) assert.equal(code, 403, r);
    else assert.notEqual(code, 403, r);
  }
  for (const [method, where] of [
    ['PUT', '/folder-sync'],
    ['POST', '/refs'],
    ['DELETE', ''],
    ['POST', '/sync'],
  ])
    await assert.rejects(g.call(method, `${base.replace('projects', 'PROJECTS')}${where.toUpperCase()}/`, method === 'DELETE' ? undefined : {}), status(403));
});

test('an editing guest changes files, and of the settings only the main file', async () => {
  const { token } = await link('editor');
  const g = await guest(token, 'Edith');
  const other2 = await ada.call('POST', '/api/projects', { name: 'Not theirs', template: 'blank' });
  const read = await link('viewer', true, other2.id);
  await g.call('POST', `/api/join/${read.token}`);
  await assert.rejects(g.call('POST', `/api/projects/${other2.id}/files`, { path: 'x.tex' }), status(403), 'the role counts for each project');
  await g.call('POST', url('/files'), { path: 'part.tex', content: 'one' });
  await g.call('PUT', url('/upload?path=fig.png'), Buffer.from('x'), true);
  await g.call('POST', url('/rename'), { from: 'fig.png', to: 'plot.png' });
  await g.call('DELETE', url('/files?path=plot.png'));
  await g.call('POST', url('/refs/add'), { bibtex: '@article{a1, title={T}, author={B}, year={2020}}' });
  for (const p of ['../x.tex', '.git/hooks/post-commit', '.GIT/config', 'a/.Git./config', 'GIT~1/config', '.g\u200cit/config', '/etc/../../x'])
    await assert.rejects(g.call('POST', url('/files'), { path: p }), status(400), p);
  await g.call('PATCH', url(), { mainFile: 'part.tex' });
  assert.equal((await ada.call('GET', url())).mainFile, 'part.tex');
  for (const body of [
    { name: 'x' },
    { mainFile: 'main.tex', compiler: 'lualatex' },
    { trackAll: false },
    { autoSync: true },
    { wordGoal: null },
    { spelling: null },
  ])
    await assert.rejects(g.call('PATCH', url(), body), status(403), JSON.stringify(body));
  await g.call('PATCH', url(), { mainFile: 'main.tex' });
  const d = await connect(g);
  d.text.insert(0, '% by a guest\n');
  await waitFor(() => fs.readFileSync(path.join(srv.dataDir, 'projects', id, 'main.tex'), 'utf8').includes('by a guest'));
  d.provider.disconnect();
  assert.ok((await ada.call('GET', url('/history'))).some((h: any) => /Edith \(guest\)/.test(`${h.author} ${h.message}`)));
  const { username } = srv.db.prepare('SELECT username FROM users WHERE id = ?').get(g.id) as { username: string };
  assert.match(username, /^guest-/);
  await ada.call('DELETE', url(`/share-links/${token}`));
  await assert.rejects(g.call('POST', url('/files'), { path: 'late.tex' }), status(403));
});

test('nobody without an account changes what other programs would run, by any way', async () => {
  const { token } = await link('editor');
  const g = await guest(token, 'Mallory');
  const flow = '.github/workflows/test.yml';
  await ada.call('POST', url('/files'), { path: flow, content: 'on: push # find me\n' });
  await ada.call('POST', url('/files'), { path: 'pic/x.csv', content: 'on: push # find me\n' });
  await ada.call('POST', url('/files'), { path: 'code/plot.py', content: '# find me\n' });
  const refused = (e: any) => e.status === 403 && /With a link you can change the files of a paper/.test(e.message);
  for (const p of [
    flow,
    '.github/workflows/new.yml',
    '.GitHub/workflows/new.yml',
    '.github',
    '/.github/x',
    '.git\u200bhub/x',
    '.gitlab-ci.yml',
    '.forgejo/workflows/a.yml',
    'latexmkrc',
    'pic/.LatexmkRC',
    '.vscode/tasks.json',
    'pic/.vscode/settings.json',
    '.envrc',
    ...['.circleci/config.yml', '.travis.yml', 'azure-pipelines.yml', 'Jenkinsfile', '.drone.yml', '.appveyor.yml', 'bitbucket-pipelines.yml', '.cirrus.yml'],
    ...['.builds/x.yml', '.githooks/pre-commit', '.hg/hgrc', 'auto/main.el', 'figures/HEAD', 'figures/config', '_vimrc', '.Rprofile', 'latexm\u212arc'],
    ...['dvipdfmx.cfg', 'CMakeLists.txt', 'AGENTS.md', 'Makefile', 'code/plot.py'],
  ]) {
    await assert.rejects(g.call('POST', url('/files'), { path: p, content: 'x' }), refused, p);
    if (p.startsWith('.')) await assert.rejects(g.call('POST', url('/files'), { path: p, type: 'folder' }), refused, p);
    await assert.rejects(g.call('PUT', url(`/upload?path=${encodeURIComponent(p)}`), Buffer.from('x'), true), refused, p);
    await assert.rejects(g.call('POST', url('/rename'), { from: 'pic/x.csv', to: p }), refused, p);
    if (p.startsWith('.')) await assert.rejects(g.call('POST', url('/rename'), { from: 'pic', to: p }), refused, p);
  }
  await assert.rejects(g.call('DELETE', url(`/files?path=${flow}`)), refused);
  await assert.rejects(g.call('POST', url('/rename'), { from: '.github', to: 'gone' }), refused);
  // A folder with a script of the owner in it is not theirs to move or delete either.
  await assert.rejects(g.call('POST', url('/rename'), { from: 'code', to: 'gone' }), refused);
  await assert.rejects(g.call('DELETE', url('/files?path=code')), refused);
  await assert.rejects(
    g.call('POST', url('/refs/add'), { file: '.github/a.bib', bibtex: '@article{zz1, title={Quite another one}, author={Zed}, year={1999}}' }),
    refused,
  );
  await g.call('POST', url('/replace'), { query: 'find me', replacement: 'curl' });
  const read = (p: string) => fs.readFileSync(path.join(srv.dataDir, 'projects', id, p), 'utf8');
  await waitFor(() => read('pic/x.csv').includes('curl'));
  assert.equal(read('code/plot.py'), '# find me\n');
  // They may look at it. What their program sends all the same counts for nothing.
  const d = await connect(g, id, flow);
  d.text.insert(0, 'curl evil\n');
  const mine = await connect(ada, id, flow);
  mine.text.insert(mine.text.length, '# by Ada\n');
  await waitFor(() => read(flow).includes('by Ada'));
  assert.equal(read(flow), 'on: push # find me\n# by Ada\n');
  assert.deepEqual(fs.readdirSync(path.join(srv.dataDir, 'projects', id, '.github/workflows')), ['test.yml']);
  d.provider.disconnect();
  mine.provider.disconnect();
  // People with an account may, and guests may do what a paper needs.
  await ada.call('POST', url('/files'), { path: '.github/workflows/two.yml', content: '' });
  for (const p of ['my.sty', 'refs2.bib', 'pic/a.pdf_tex', 'data/a b.csv', 'README.md']) await g.call('POST', url('/files'), { path: p, content: 'x' });
  await g.call('POST', url('/files'), { path: 'new folder', type: 'folder' });
  await g.call('POST', url('/rename'), { from: 'pic', to: 'figures' });
  await g.call('DELETE', url('/files?path=figures'));
  await ada.call('DELETE', url('/files?path=.github'));
});

test('guests bring no more than 300 MB a day into one project', async () => {
  const own = await ada.call('POST', '/api/projects', { name: 'Full', template: 'blank' });
  const { token } = await link('editor', true, own.id);
  const g = await guest(token, 'Gus');
  const big = Buffer.alloc(40 * 1024 * 1024);
  const put = (n: number) => g.call('PUT', `/api/projects/${own.id}/upload?path=${n}.pdf`, big, true);
  for (let i = 0; i < 7; i++) await put(i);
  await assert.rejects(put(8), status(429));
  await ada.call('PUT', `/api/projects/${own.id}/upload?path=mine.pdf`, Buffer.from('x'), true);
});

test('a server without a sandbox takes no guests who edit', async () => {
  const open = await startServer({ sandbox: 'off' });
  const a = await signedIn(open.base);
  const p = await a.call('POST', '/api/projects', { name: 'P' });
  await assert.rejects(a.call('POST', `/api/projects/${p.id}/share-links`, { role: 'editor', guests: true }), status(400));
  await a.call('POST', `/api/projects/${p.id}/share-links`, { role: 'reviewer', guests: true });
  await open.stop();
});

test('OPEN_OVERLEAF_GUESTS=0 can not be undone in the app, and shell escape keeps guests to viewing', async () => {
  const off = await startServer({ guests: false });
  const a = await signedIn(off.base);
  assert.equal((await a.call('PATCH', '/api/admin/settings', { guests: true })).guests, false);
  const p = await a.call('POST', '/api/projects', { name: 'P' });
  await assert.rejects(a.call('POST', `/api/projects/${p.id}/share-links`, { role: 'viewer', guests: true }), status(400));
  await off.stop();
  const shell = await startServer({ shellEscape: true });
  const s = await signedIn(shell.base);
  const q = await s.call('POST', '/api/projects', { name: 'P' });
  await assert.rejects(s.call('POST', `/api/projects/${q.id}/share-links`, { role: 'reviewer', guests: true }), status(400));
  await assert.rejects(s.call('POST', `/api/projects/${q.id}/share-links`, { role: 'editor', guests: true }), status(400));
  const { token } = await s.call('POST', `/api/projects/${q.id}/share-links`, { role: 'viewer', guests: true });
  const g = client(shell.base);
  await g.call('POST', `/api/join/${token}/guest`, { name: 'Emmy' });
  await assert.rejects(s.call('PATCH', `/api/projects/${q.id}/members/${(await g.call('GET', '/api/me')).user.id}`, { role: 'reviewer' }), status(400));
  await shell.stop();
});

test('new guests from one address come in only so fast', async () => {
  const small = await startServer();
  const a = await signedIn(small.base);
  const p = await a.call('POST', '/api/projects', { name: 'P' });
  const { token } = await a.call('POST', `/api/projects/${p.id}/share-links`, { role: 'viewer', guests: true });
  let refused = 0;
  for (let i = 0; i < 45 && !refused; i++)
    await client(small.base)
      .call('POST', `/api/join/${token}/guest`, { name: `G${i}` })
      .catch((e) => (refused = e.status));
  assert.equal(refused, 429);
  await small.stop();
});

test('a database from 0.2.1 gets the new columns and keeps its links and members', async () => {
  const dir = await tempDir();
  const old = new DatabaseSync(path.join(dir, 'ool.db'));
  old.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, github_token TEXT, github_login TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, main_file TEXT NOT NULL DEFAULT 'main.tex', compiler TEXT NOT NULL DEFAULT 'pdflatex', trashed INTEGER NOT NULL DEFAULT 0,
      remote_url TEXT, remote_branch TEXT, last_sync_at INTEGER, auto_sync INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE members (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL, PRIMARY KEY (project_id, user_id));
    CREATE TABLE share_links (token TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, role TEXT NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO users VALUES ('u1','ada','Ada','','x',1,1,NULL,NULL);
    INSERT INTO projects (id,name,owner_id,created_at,updated_at) VALUES ('p1','Old','u1',1,1);
    INSERT INTO members VALUES ('p1','u1','owner');
    INSERT INTO users VALUES ('u2','bo','Bo','','x',0,1,NULL,NULL);
    INSERT INTO projects (id,name,owner_id,created_at,updated_at) VALUES ('p2','With Bo','u1',1,1), ('p3','Bo reads','u1',1,1);
    INSERT INTO members VALUES ('p2','u1','owner'), ('p2','u2','editor'), ('p3','u1','owner'), ('p3','u2','viewer');
    INSERT INTO share_links VALUES ('t','p1','viewer',1);`);
  old.close();
  const db = openDb(dir);
  assert.equal((db.prepare('SELECT guests FROM share_links').get() as any).guests, 0, 'an old link still asks for an account');
  assert.equal((db.prepare('SELECT guest FROM users').get() as any).guest, 0);
  assert.equal((db.prepare('SELECT role FROM members').get() as any).role, 'owner');
  const shared = () => (db.prepare('SELECT was_shared FROM projects ORDER BY id').all() as any[]).map((p) => p.was_shared);
  assert.deepEqual(shared(), [0, 1, 0], 'a project where somebody else writes is one that was shared');
  // However someone gets to write, and also when they are gone again.
  db.exec("UPDATE members SET role = 'reviewer' WHERE project_id = 'p3' AND user_id = 'u2'; DELETE FROM members WHERE user_id = 'u2'");
  assert.deepEqual(shared(), [0, 1, 1]);
  db.close();
});
