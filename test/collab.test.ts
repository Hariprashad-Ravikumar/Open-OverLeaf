import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import * as decoding from 'lib0/decoding';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { docLink } from '../client/src/live.js';
import { startServer, signedIn, client, waitFor, sleep, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let id: string;
const providers: WebsocketProvider[] = [];

function connect(c: Client, projectId: string, docId: string) {
  const cookie = c.cookie;
  class CookieWS extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie } });
    }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(c.base.replace('http', 'ws') + '/ws/doc', `${projectId}/${docId}`, doc, {
    WebSocketPolyfill: CookieWS as any,
    disableBc: true,
  });
  providers.push(provider);
  return { doc, text: doc.getText('content'), provider };
}

const synced = (p: WebsocketProvider) => new Promise<void>((r) => (p.synced ? r() : p.once('sync', () => r())));

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = client(srv.base);
  await bob.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Shared', template: 'blank' }));
});
after(async () => {
  for (const p of providers) {
    p.destroy();
    p.awareness.destroy();
  }
  await srv.stop();
});

test('people outside a project cannot see it', async () => {
  await assert.rejects(bob.call('GET', `/api/projects/${id}`), (e: any) => e.status === 404);
});

test('a share link adds a collaborator', async () => {
  const { token } = await ada.call('POST', `/api/projects/${id}/share-links`, { role: 'editor' });
  await bob.call('POST', `/api/join/${token}`);
  const p = await bob.call('GET', `/api/projects/${id}`);
  assert.equal(p.role, 'editor');
});

test('two people edit the same file in real time and it lands on disk', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const a = connect(ada, id, docId);
  const b = connect(bob, id, docId);
  await Promise.all([synced(a.provider), synced(b.provider)]);
  assert.match(a.text.toString(), /Start writing here/);
  a.text.insert(a.text.toString().indexOf('Start'), 'Ada was here. ');
  b.text.insert(b.text.toString().indexOf('\\end{document}'), 'Bob too.\n');
  await waitFor(() => a.text.toString() === b.text.toString() && a.text.toString().includes('Bob too') && a.text.toString().includes('Ada was here'));
  const file = path.join(srv.dataDir, 'projects', id, 'main.tex');
  await waitFor(() => fs.readFileSync(file, 'utf8') === a.text.toString(), 4000);
});

test('viewers can read but not change a file', async () => {
  await ada.call('PATCH', `/api/projects/${id}/members/${(await bob.call('GET', '/api/me')).user.id}`, { role: 'viewer' });
  const { docId } = await bob.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const b = connect(bob, id, docId);
  await synced(b.provider);
  const before = fs.readFileSync(path.join(srv.dataDir, 'projects', id, 'main.tex'), 'utf8');
  b.text.insert(0, 'VANDAL ');
  await sleep(1200);
  assert.equal(fs.readFileSync(path.join(srv.dataDir, 'projects', id, 'main.tex'), 'utf8'), before);
  await assert.rejects(bob.call('POST', `/api/projects/${id}/files`, { path: 'x.tex' }), (e: any) => e.status === 403);
  await ada.call('PATCH', `/api/projects/${id}/members/${(await bob.call('GET', '/api/me')).user.id}`, { role: 'editor' });
});

test('a change on disk (restore) merges into the open doc without losing typing', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const a = connect(ada, id, docId);
  await synced(a.provider);
  const hist0 = await ada.call('GET', `/api/projects/${id}/history`);
  const oldest = hist0[hist0.length - 1];
  assert.equal(oldest.kind, 'commit');
  a.text.insert(0, '% typed after the snapshot\n');
  await ada.call('POST', `/api/projects/${id}/history/restore`, { sha: oldest.sha, path: 'main.tex' });
  await waitFor(() => !a.text.toString().includes('Ada was here'));
  const hist = await ada.call('GET', `/api/projects/${id}/history`);
  assert.ok(hist.length >= 3, `history has ${hist.length} entries`);
  assert.ok(hist.some((h: any) => h.kind === 'snapshot' && /Restored/.test(h.message)));
});

test('renaming a file keeps the live document and the main file setting', async () => {
  await ada.call('POST', `/api/projects/${id}/rename`, { from: 'main.tex', to: 'paper.tex' });
  const p = await ada.call('GET', `/api/projects/${id}`);
  assert.equal(p.mainFile, 'paper.tex');
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=paper.tex`);
  const a = connect(ada, id, docId);
  await synced(a.provider);
  a.text.insert(0, '% renamed\n');
  await waitFor(() => fs.readFileSync(path.join(srv.dataDir, 'projects', id, 'paper.tex'), 'utf8').startsWith('% renamed'));
});

test('the server says when a change is on its disk, finds a renamed file by its document, and takes nothing from viewers', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=paper.tex`);
  class CookieWS extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie: ada.cookie } });
    }
  }
  const doc = new Y.Doc();
  const link = docLink(srv.base.replace('http', 'ws') + '/ws/doc', id, docId, doc, { WebSocketPolyfill: CookieWS });
  const heard: number[] = [];
  link.on('stored', (n: number) => heard.push(n));
  await new Promise<void>((r) => link.once('sync', r));
  doc.getText('content').insert(0, '% stored?\n');
  link.ask!(7);
  await waitFor(() => heard.length > 0);
  assert.deepEqual(heard, [7]);
  const onDisk = new Y.Doc();
  Y.applyUpdate(onDisk, fs.readFileSync(path.join(srv.dataDir, 'state', id, 'ydocs', `${docId}.bin`)));
  assert.match(onDisk.getText('content').toString(), /^% stored\?/);
  link.ask!(8);
  await waitFor(() => heard.length > 1);
  assert.deepEqual(heard, [7, 8], 'with nothing left to write it answers at once');

  await ada.call('POST', `/api/projects/${id}/rename`, { from: 'paper.tex', to: 'moved.tex' });
  assert.equal((await ada.call('GET', `/api/projects/${id}/doc?path=paper.tex&doc=${docId}`)).path, 'moved.tex');
  await ada.call('POST', `/api/projects/${id}/rename`, { from: 'moved.tex', to: 'paper.tex' });
  await assert.rejects(ada.call('GET', `/api/projects/${id}/doc?path=none.tex&doc=../../x`), (e: any) => e.status === 404);
  link.destroy();
  link.awareness.destroy();

  const me = (await bob.call('GET', '/api/me')).user.id;
  await ada.call('PATCH', `/api/projects/${id}/members/${me}`, { role: 'viewer' });
  const b = connect(bob, id, docId);
  const told: number[] = [];
  b.provider.messageHandlers[4] = (_e, dec) => told.push(decoding.readVarUint(dec));
  await synced(b.provider);
  b.provider.ws!.send(new Uint8Array([4, 9]));
  await waitFor(() => told.length > 0);
  assert.deepEqual(told, [0]);
  await ada.call('PATCH', `/api/projects/${id}/members/${me}`, { role: 'editor' });
});

test('paths cannot escape the project', async () => {
  for (const bad of ['../x.tex', '.git/config', 'a/../../b', '..']) {
    await assert.rejects(ada.call('POST', `/api/projects/${id}/files`, { path: bad }), (e: any) => e.status === 400, bad);
  }
  await assert.rejects(ada.call('GET', `/api/projects/${id}/raw?path=..%2F..%2Fopen-overleaf.db`), (e: any) => e.status === 400);
  // A leading slash means the project root, never the server's root.
  await ada.call('POST', `/api/projects/${id}/files`, { path: '/etc/passwd' });
  assert.ok(fs.existsSync(path.join(srv.dataDir, 'projects', id, 'etc', 'passwd')));
  await ada.call('DELETE', `/api/projects/${id}/files?path=etc`);
});

test('requests without the X-Open-Overleaf header are refused', async () => {
  const res = await fetch(`${srv.base}/api/projects`, { method: 'POST', headers: { cookie: ada.cookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 403);
});

test('zip export and import round trip', async () => {
  const zip = Buffer.from(await (await ada.fetchRaw(`/api/projects/${id}/download.zip`)).arrayBuffer());
  const { id: copy } = await ada.call('POST', '/api/projects/import-zip?name=Round%20trip', zip, true);
  const p = await ada.call('GET', `/api/projects/${copy}`);
  assert.equal(p.mainFile, 'paper.tex');
});
