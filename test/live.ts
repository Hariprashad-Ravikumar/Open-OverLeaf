import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import type { Client } from './helpers.js';

export const withCookie = (cookie: string) =>
  class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie } });
    }
  };

const open: WebsocketProvider[] = [];

/** Opens a file as the editor does, with its live text. */
export async function join(c: Client, project: string, file: string) {
  const { docId } = await c.call('GET', `/api/projects/${project}/doc?path=${encodeURIComponent(file)}`);
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`${c.base.replace('http', 'ws')}/ws/doc`, `${project}/${docId}`, doc, {
    WebSocketPolyfill: withCookie(c.cookie) as any,
    disableBc: true,
  });
  open.push(provider);
  await new Promise<void>((r) => (provider.synced ? r() : provider.once('sync', () => r())));
  return { doc, text: doc.getText('content'), provider };
}

export function leaveAll() {
  for (const p of open.splice(0)) {
    p.destroy();
    p.awareness.destroy();
  }
}

/** Listens to the news of a project. */
export async function listen(c: Client, project: string) {
  const news: any[] = [];
  const ws = new (withCookie(c.cookie))(`${c.base.replace('http', 'ws')}/ws/events/${project}`);
  ws.on('message', (m) => news.push(JSON.parse(String(m))));
  await new Promise((r) => ws.once('open', r));
  return { news, close: () => ws.close(), said: (what: RegExp) => news.some((n) => n.type === 'notice' && what.test(n.text)) };
}

/** A project's files as they lie in the data folder. */
export const disk = (dataDir: string, project: string) => ({
  at: (file: string) => path.join(dataDir, 'projects', project, file),
  bytes: (file: string) => fs.readFileSync(path.join(dataDir, 'projects', project, file)),
  read: (file: string) => fs.readFileSync(path.join(dataDir, 'projects', project, file), 'utf8'),
});
