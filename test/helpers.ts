import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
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

/** A picture of plain noise, so many pixels wide and high. */
export function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...Array.from({ length: width }, (_, x) => (x * y) % 251)])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
