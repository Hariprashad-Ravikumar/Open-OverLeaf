import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { start } from '../server/src/index.js';
import { client, signedIn, startServer, tempDir, waitFor } from './helpers.js';

test('after a server restart, an open editor reconnects to the same document without duplicating text', async () => {
  const dataDir = await tempDir();
  const port = 20000 + Math.floor(Math.random() * 20000);
  let srv = await start({ port, host: '127.0.0.1', dataDir, snapshotMinutes: 60 } as any);
  const base = `http://127.0.0.1:${port}`;
  const c = client(base);
  await c.call('POST', '/api/setup', { username: 'ada', password: 'correct horse' });
  const { id } = await c.call('POST', '/api/projects', { name: 'R', template: 'blank' });
  const { docId } = await c.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const cookie = c.cookie;
  class CookieWS extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie } });
    }
  }
  const doc = new Y.Doc();
  const text = doc.getText('content');
  const p = new WebsocketProvider(`ws://127.0.0.1:${port}/ws/doc`, `${id}/${docId}`, doc, {
    WebSocketPolyfill: CookieWS as any,
    disableBc: true,
    maxBackoffTime: 300,
  });
  const closes: number[] = [];
  p.on('connection-close', (e: any) => e && closes.push(e.code));
  await new Promise<void>((r) => p.once('sync', () => r()));
  text.insert(0, 'Before restart. ');
  const file = path.join(dataDir, 'projects', id, 'main.tex');
  await waitFor(() => fs.readFileSync(file, 'utf8').startsWith('Before restart.'));

  await srv.stop();
  text.insert(0, 'Typed offline. ');
  srv = await start({ port, host: '127.0.0.1', dataDir, snapshotMinutes: 60 } as any);
  // The browser asks the server to load the file again when it sees close code 4409.
  await waitFor(() => closes.includes(4409), 8000);
  const again = await c.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  assert.equal(again.docId, docId, 'the document keeps its id across restarts');
  p.connect();
  await waitFor(() => fs.readFileSync(file, 'utf8').startsWith('Typed offline. Before restart.'), 8000);
  const content = fs.readFileSync(file, 'utf8');
  assert.equal(content.split('Before restart.').length, 2, content);
  assert.equal(content.split('Start writing here.').length, 2, content);
  p.destroy();
  p.awareness.destroy();
  await srv.stop();
});

test('a version that a power cut stopped halfway does not leave a project without History', async () => {
  const srv = await startServer();
  const ada = await signedIn(srv.base);
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  await ada.call('GET', `/api/projects/${id}/history`);
  await srv.stop();
  const git = path.join(srv.dataDir, 'projects', id, '.git');
  const locks = ['ool-snapshot-index.lock', 'index.lock', 'refs/open-overleaf/snapshots.lock', 'refs/heads/main.lock'].map((f) => path.join(git, f));
  for (const f of locks) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '');
  }
  const next = await startServer({ dataDir: srv.dataDir });
  const again = client(next.base, ada.cookie);
  await again.call('PUT', `/api/projects/${id}/upload?path=new.tex`, 'Words', true);
  assert.equal((await again.call('GET', `/api/projects/${id}/history`))[0].files[0].path, 'new.tex');
  await again.call('DELETE', `/api/projects/${id}/files?path=new.tex`);
  assert.deepEqual(
    locks.filter((f) => fs.existsSync(f)),
    [],
  );
  await next.stop();
});
