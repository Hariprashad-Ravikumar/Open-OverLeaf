import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { start } from '../server/src/index.js';

const made: string[] = [];
// Each test file has a process of its own, so this takes away what that file made, whether it passed or not.
process.on('exit', () => {
  for (const dir of made)
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch (e) {
      // Windows keeps a folder for as long as some program that is just ending has a file of it open.
      if (process.platform !== 'win32') throw e;
    }
});

/** A folder that is gone when the tests of this file have ended. */
export function tempDirSync(prefix = 'ool-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
export const tempDir = async (prefix?: string) => tempDirSync(prefix);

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

/** What runs on this computer, each with its number and its arguments. */
export const processes = () => {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }']]
      : ['ps', ['-eo', 'pid,args']];
  return execFileSync(cmd as string, args as string[], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n');
};

/** A port that nobody uses right now. */
export const freePort = () =>
  new Promise<number>((r) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => r(port));
    });
  });

/** The server as people run it, in a process of its own, so that a test can see it end. */
export async function startProcess(extra: Record<string, string> = {}) {
  const dataDir = extra.OPEN_OVERLEAF_DATA_DIR ?? tempDirSync();
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    OPEN_OVERLEAF_DATA_DIR: dataDir,
    OPEN_OVERLEAF_PORT: String(await freePort()),
    ...extra,
  };
  // Windows has no signal that asks a program to end. There a message does it.
  const windows = process.platform === 'win32';
  const asks = 'data:text/javascript,process.on("message",()=>process.emit("SIGTERM"));process.channel.unref()';
  const child = spawn(process.execPath, [...(windows ? ['--import', asks] : []), '--import', 'tsx', 'server/src/index.ts'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe', ...(windows ? (['ipc'] as const) : [])],
  });
  const out = { log: '', ended: false };
  for (const s of [child.stdout!, child.stderr!]) s.on('data', (d) => (out.log += d));
  const end = new Promise<number | null>((r) => child.on('close', (code) => ((out.ended = true), r(code))));
  process.on('exit', () => child.kill('SIGKILL'));
  await waitFor(() => out.ended || /is running at/.test(out.log), 20_000);
  return {
    base: `http://127.0.0.1:${env.OPEN_OVERLEAF_PORT}`,
    port: Number(env.OPEN_OVERLEAF_PORT),
    dataDir,
    out,
    child,
    stop: () => (windows ? child.send('stop') : child.kill('SIGTERM'), end),
  };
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
