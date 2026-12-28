import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { applyTracked, listChanges, settle } from '../shared/tracking.js';
import { startServer, signedIn, client, waitFor, sleep, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let rev: Client;
let revId: string;
let id: string;
const open: WebsocketProvider[] = [];

async function connect(c: Client, file = 'main.tex') {
  const { docId } = await c.call('GET', `/api/projects/${id}/doc?path=${file}`);
  const cookie = c.cookie;
  class CookieWS extends WebSocket {
    constructor(url: string, p?: string | string[]) {
      super(url, p, { headers: { cookie } });
    }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(c.base.replace('http', 'ws') + '/ws/doc', `${id}/${docId}`, doc, {
    WebSocketPolyfill: CookieWS as any,
    disableBc: true,
  });
  open.push(provider);
  const closed: number[] = [];
  provider.on('connection-close', (e: any) => e && closed.push(e.code));
  await new Promise<void>((r) => (provider.synced ? r() : provider.once('sync', () => r())));
  return { doc, text: doc.getText('content'), provider, closed };
}

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'rev', name: 'Rev', password: 'correct horse' });
  rev = client(srv.base);
  ({
    user: { id: revId },
  } = await rev.call('POST', '/api/login', { username: 'rev', password: 'correct horse' }));
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'rev', role: 'reviewer' });
});
after(async () => {
  for (const p of open) {
    p.destroy();
    p.awareness.destroy();
  }
  await srv.stop();
});

const disk = () => fs.readFileSync(path.join(srv.dataDir, 'projects', id, 'main.tex'), 'utf8');

test('a reviewer suggests, the editor sees it and accepts it', async () => {
  const a = await connect(ada);
  const r = await connect(rev);
  const at = r.text.toString().indexOf('Start');
  r.doc.transact(() => applyTracked(r.doc, [{ from: at, to: at + 5, insert: 'Begin' }], { id: revId, name: 'Rev' }));
  await waitFor(() => listChanges(a.doc).length === 1);
  assert.equal(listChanges(a.doc)[0].deleted, 'Start');
  assert.deepEqual(await ada.call('GET', `/api/projects/${id}/changes`), [{ path: 'main.tex', count: 1 }]);
  a.doc.transact(() => settle(a.doc, null, true));
  await waitFor(() => listChanges(r.doc).length === 0);
  await waitFor(() => disk().includes('Begin writing'));
  assert.deepEqual(r.closed, []);
});

test('the server refuses direct edits and self-acceptance from a reviewer', async () => {
  const a = await connect(ada);
  const good = a.text.toString();
  const sneaky = await connect(rev);
  sneaky.text.insert(0, '% direct edit\n');
  await waitFor(() => sneaky.closed.includes(4410));
  const accepts = await connect(rev);
  accepts.doc.transact(() => applyTracked(accepts.doc, [{ from: 0, to: 0, insert: '% hi\n' }], { id: revId, name: 'Rev' }));
  await waitFor(() => listChanges(a.doc).length === 1);
  settle(accepts.doc, null, true);
  await waitFor(() => accepts.closed.includes(4410));
  await sleep(100);
  assert.equal(listChanges(a.doc).length, 1);
  a.doc.transact(() => settle(a.doc, null, false));
  assert.equal(a.text.toString(), good);
});

test('reviewers cannot touch files, settings, sync or members', async () => {
  const p = `/api/projects/${id}`;
  for (const [m, u, b] of [
    ['POST', '/files', { path: 'x.tex' }],
    ['PUT', '/upload?path=main.tex', undefined],
    ['DELETE', '/files?path=main.tex', undefined],
    ['PATCH', '', { name: 'Mine' }],
    ['POST', '/sync', {}],
    ['POST', '/history/restore', { sha: 'abcdef1' }],
    ['POST', '/members', { username: 'rev', role: 'editor' }],
  ] as const)
    await assert.rejects(rev.call(m, p + u, b), (e: any) => e.status === 403, `${m} ${u}`);
  await rev.call('POST', `${p}/comments`, { body: 'Unclear', file: 'main.tex', anchor: '{}', quote: 'x' });
});

test('suggestions survive a file being closed and an upload of a new version', async () => {
  const a = await connect(ada);
  a.doc.transact(() => applyTracked(a.doc, [{ from: 0, to: 0, insert: '% later\n' }], { id: 'ada', name: 'Ada' }));
  await waitFor(() => disk().startsWith('% later'));
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, disk().replace('writing', 'typing'), true);
  await waitFor(() => a.text.toString().includes('typing'));
  assert.equal(listChanges(a.doc).length, 1);
  a.provider.disconnect();
  for (const p of open) p.disconnect();
  await sleep(100);
  srv.core.docs.sweep();
  assert.deepEqual(await ada.call('GET', `/api/projects/${id}/changes`), [{ path: 'main.tex', count: 1 }]);
  const again = await connect(ada);
  assert.equal(listChanges(again.doc)[0].inserted, '% later\n');
});

test('a copy of a project keeps its suggestions open', async () => {
  const a = await connect(ada);
  a.doc.transact(() => applyTracked(a.doc, [{ from: 0, to: 0, insert: '% copy me\n' }], { id: 'ada', name: 'Ada' }));
  await sleep(50);
  const n = (await ada.call('GET', `/api/projects/${id}/changes`))[0].count;
  const copy = await ada.call('POST', `/api/projects/${id}/copy`, { name: 'Copy' });
  assert.deepEqual(await ada.call('GET', `/api/projects/${copy.id}/changes`), [{ path: 'main.tex', count: n }]);
});
