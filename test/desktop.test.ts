/** The server as a part of the desktop app: only the app's own window gets in, and the app finds the programs that LaTeX needs. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { start } from '../server/src/index.js';
import { client, startServer, tempDirSync } from './helpers.js';
import { cleaned, newer, texFolders } from '../desktop/src/find.js';

const run = promisify(execFile);
const KEY = 'a'.repeat(43);
let srv: Awaited<ReturnType<typeof startServer>>;
const withKey = `ool_desktop=${KEY}`;

before(async () => {
  srv = await startServer({ singleUser: true, localGit: true, key: KEY, newer: () => '9.9.9' });
});
after(() => srv.stop());

const status = async (url: string, cookie?: string, init: RequestInit = {}) =>
  (await fetch(srv.base + url, { ...init, headers: { ...(cookie && { cookie }), ...init.headers } })).status;

test('without the key nothing answers, whatever the address', async () => {
  for (const url of [
    '/',
    '/index.html',
    '/api/status',
    '/api/projects',
    '/project/x',
    '/assets/none.js',
    '/nothing',
    '/API/status',
    '//api/status',
    '/ws/events/x',
    '/gitx',
    '/mcpx',
  ])
    assert.equal(await status(url), 403, url);
  const post = { method: 'POST', headers: { 'x-open-overleaf': '1', 'content-type': 'application/json' }, body: '{"name":"x"}' };
  assert.equal(await status('/api/projects', undefined, post), 403);
  assert.equal(await status('/api/projects', undefined, { method: 'OPTIONS' }), 403);
});

test('a wrong key is no better than none', async () => {
  for (const wrong of ['', 'a', 'a'.repeat(42), 'a'.repeat(44), 'b'.repeat(43), 'ä'.repeat(43), '%', encodeURIComponent('\0')])
    assert.equal(await status('/api/status', `ool_desktop=${encodeURIComponent(wrong)}`), 403, wrong);
  assert.equal(await status('/api/status', `ool_session=${KEY}`), 403);
  assert.equal(await status(`/api/status?ool_desktop=${KEY}`), 403);
});

test('the app itself gets in, and learns that it is the app', async () => {
  const me = client(srv.base, withKey);
  const s = await me.call('GET', '/api/status');
  assert.equal(s.desktop, true);
  assert.equal(s.newer, '9.9.9');
  const { id } = await me.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  assert.equal((await me.call('GET', '/api/projects')).length, 1);
  assert.ok(id);
});

/** How a websocket ends: with the status of the refusal, or open. */
const socket = (url: string, headers: Record<string, string> = {}) =>
  new Promise<number | 'open'>((resolve, reject) => {
    const ws = new WebSocket(srv.base.replace('http', 'ws') + url, { headers });
    ws.on('open', () => (ws.close(), resolve('open')));
    ws.on('unexpected-response', (_req, res) => (res.resume(), resolve(res.statusCode!)));
    ws.on('error', reject);
  });

test('a websocket needs the key too', async () => {
  const me = client(srv.base, withKey);
  const [{ id }] = await me.call('GET', '/api/projects');
  assert.equal(await socket(`/ws/events/${id}`), 403);
  assert.equal(await socket(`/ws/events/${id}`, { cookie: 'ool_desktop=wrong' }), 403);
  assert.equal(await socket(`/ws/events/${id}`, { cookie: withKey }), 'open');
});

test('git and assistants come in with an access token, though nobody signs in', async () => {
  const me = client(srv.base, withKey);
  const [{ id }] = await me.call('GET', '/api/projects');
  const refs = `/git/${id}/info/refs?service=git-upload-pack`;
  assert.equal(await status(refs), 401);
  assert.equal(await status(refs, withKey), 401);
  const ask = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) };
  assert.equal(await status('/mcp', undefined, ask), 401);

  const { token } = await me.call('POST', '/api/me/tokens', { name: 'Laptop' });
  assert.equal(await status('/mcp', undefined, { ...ask, headers: { ...ask.headers, authorization: `Bearer ${token}` } }), 200);
  const at = path.join(tempDirSync(), 'copy');
  await run('git', ['clone', '-q', srv.base.replace('://', `://me:${token}@`) + `/git/${id}`, at]);
  assert.ok(fs.existsSync(path.join(at, 'main.tex')));
});

test('without a key the server answers as it always did', async () => {
  const plain = await startServer({ singleUser: true });
  const s = await client(plain.base).call('GET', '/api/status');
  assert.equal(s.desktop, undefined);
  assert.equal(s.newer, undefined);
  await plain.stop();
});

test('two servers never work on the same folder when one is the app', async () => {
  const dataDir = tempDirSync();
  const first = await start({ port: 0, host: '127.0.0.1', dataDir });
  await assert.rejects(start({ port: 0, host: '127.0.0.1', dataDir, singleUser: true, key: KEY }), /already open/);
  await first.stop();
  const second = await start({ port: 0, host: '127.0.0.1', dataDir, singleUser: true, key: KEY });
  await assert.rejects(start({ port: 0, host: '127.0.0.1', dataDir }), /already open/);
  await second.stop();
  // Servers without the app are left alone.
  const many = [];
  for (let i = 0; i < 3; i++) many.push(await start({ port: 0, host: '127.0.0.1', dataDir }));
  for (const s of many) await s.stop();
});

test('the app can try another port when one is taken', async () => {
  const dataDir = tempDirSync();
  const app = { host: '127.0.0.1', dataDir, singleUser: true, key: KEY };
  await assert.rejects(start({ ...app, port: srv.port }), { code: 'EADDRINUSE' });
  const s = await start({ ...app, port: 0 });
  assert.equal((await fetch(`http://127.0.0.1:${s.port}/api/status`, { headers: { cookie: withKey } })).status, 200);
  await s.stop();
});

test('the app looks for LaTeX where installers put it', () => {
  const there = new Map<string, string[]>([
    ['/usr/local/texlive', ['2023', '2025', 'texmf-local']],
    ['/usr/local/texlive/2025/bin', ['universal-darwin']],
    ['/usr/local/texlive/2023/bin', ['universal-darwin']],
    ['/Library/TeX/texbin', []],
    ['/opt/homebrew/bin', []],
    ['/Users/a/Library/TinyTeX/bin', ['universal-darwin']],
    ['/Users/a/Library/TinyTeX/bin/universal-darwin', []],
    ['C:\\texlive', ['2024']],
    ['C:\\texlive\\2024\\bin', ['windows']],
    ['C:\\texlive\\2024\\bin\\windows', []],
    ['/usr/local/texlive/2025/bin/universal-darwin', []],
    ['/usr/local/texlive/2023/bin/universal-darwin', []],
    ['C:\\Users\\a\\AppData\\Local\\Programs\\MiKTeX\\miktex\\bin\\x64', []],
  ]);
  const list = (dir: string) => there.get(dir) ?? null;
  assert.deepEqual(texFolders('darwin', { HOME: '/Users/a' }, list), [
    '/Library/TeX/texbin',
    '/opt/homebrew/bin',
    // The newest first.
    '/usr/local/texlive/2025/bin/universal-darwin',
    '/usr/local/texlive/2023/bin/universal-darwin',
    '/Users/a/Library/TinyTeX/bin/universal-darwin',
  ]);
  assert.deepEqual(texFolders('win32', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', SystemDrive: 'C:' }, list), [
    'C:\\Users\\a\\AppData\\Local\\Programs\\MiKTeX\\miktex\\bin\\x64',
    'C:\\texlive\\2024\\bin\\windows',
  ]);
});

test('LaTeX does not get what an AppImage sets for itself', () => {
  const env = {
    APPDIR: '/tmp/.mount_a',
    APPIMAGE: '/a.AppImage',
    PATH: '/tmp/.mount_a/usr/bin:/usr/bin',
    LD_LIBRARY_PATH: '/tmp/.mount_a/usr/lib:',
    HOME: '/home/a',
  };
  assert.deepEqual(cleaned(env), { PATH: '/usr/bin', HOME: '/home/a' });
  const own = { PATH: '/usr/bin', LD_LIBRARY_PATH: '/opt/lib' };
  assert.deepEqual(cleaned(own), own);
});

test('a version is newer when a number is higher', () => {
  assert.equal(newer('v0.3.1', '0.3.0'), '0.3.1');
  assert.equal(newer('v0.10.0', '0.9.9'), '0.10.0');
  assert.equal(newer('v1.0.0', '0.9.9'), '1.0.0');
  assert.equal(newer('v0.3.0', '0.3.0'), null);
  assert.equal(newer('v0.2.9', '0.3.0'), null);
  for (const odd of ['', 'v0.4.0-beta', 'nightly', '<b>1.0.0</b>', undefined]) assert.equal(newer(odd, '0.3.0'), null);
});
