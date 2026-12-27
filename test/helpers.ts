import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from '../server/src/index.js';

export async function tempDir(prefix = 'ool-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export interface Client {
  base: string;
  cookie: string;
  call<T = any>(method: string, url: string, body?: unknown, raw?: boolean): Promise<T>;
  fetchRaw(url: string): Promise<Response>;
}

export async function startServer(extra: Record<string, unknown> = {}) {
  const dataDir = await tempDir();
  const srv = await start({ port: 0, host: '127.0.0.1', dataDir, snapshotMinutes: 60, ...extra } as any);
  const base = `http://127.0.0.1:${srv.port}`;
  return { ...srv, base, dataDir };
}

export function client(base: string, cookie = ''): Client {
  const c: Client = {
    base,
    cookie,
    async call(method, url, body, raw) {
      const res = await fetch(base + url, {
        method,
        headers: {
          'x-open-overleaf': '1',
          cookie: c.cookie,
          ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}),
          ...(raw ? { 'content-type': 'application/octet-stream' } : {}),
        },
        body: body === undefined ? undefined : raw ? (body as any) : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie');
      if (set) c.cookie = set.split(';')[0];
      const type = res.headers.get('content-type') ?? '';
      const data = type.includes('json') ? await res.json() : await res.text();
      if (!res.ok) throw Object.assign(new Error(`${method} ${url} -> ${res.status}: ${JSON.stringify(data)}`), { status: res.status, data });
      return data as any;
    },
    fetchRaw(url) {
      return fetch(base + url, { headers: { cookie: c.cookie } });
    },
  };
  return c;
}

export async function signedIn(base: string, username = 'ada', first = true) {
  const c = client(base);
  if (first) await c.call('POST', '/api/setup', { username, name: username.toUpperCase(), email: `${username}@example.com`, password: 'correct horse' });
  else await c.call('POST', '/api/login', { username, password: 'correct horse' });
  return c;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn: () => boolean | Promise<boolean>, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return;
    await sleep(50);
  }
  throw new Error('Timed out waiting');
}
