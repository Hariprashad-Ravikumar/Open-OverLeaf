/** The server as a part of the desktop app: only the app's own window gets in, and the app finds the programs that LaTeX needs. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer, json, text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { start } from '../server/src/index.js';
import { friendlyGitError } from '../server/src/service.js';
import { client, startServer, tempDirSync } from './helpers.js';
import { cleaned, newer, texFolders } from '../desktop/src/find.js';
import { ask, socket as appSocket } from '../desktop/src/line.js';
import { isDotNet, leftOut } from '../desktop/git-files.mjs';
import { certificate, standIn } from './githost.js';
import { lineTo } from './line-to.js';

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
  assert.equal(s.address, srv.base);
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

// ------------------------------------------------------------ the line between the app's window and its server

test('the window reaches the server over a line that is no place on the network', async () => {
  const app = lineTo(srv.server, KEY);
  // Whoever has the port gets nothing: here it is one where nobody listens.
  assert.equal(app.port, 1);
  const s = (await json(await ask(app, { method: 'GET', path: '/api/status' }))) as { desktop: boolean };
  assert.equal(s.desktop, true);
  const made = await ask(app, {
    method: 'POST',
    path: '/api/projects',
    headers: { 'x-open-overleaf': '1', 'content-type': 'application/json' },
    body: Readable.from(['{"name":"Over ', 'the line","template":"blank"}']),
  });
  assert.equal(made.statusCode, 200);
  const { id } = (await json(made)) as { id: string };

  // The key is asked for here too.
  assert.equal((await ask({ ...app, key: 'x'.repeat(43) }, { method: 'GET', path: '/api/status' })).statusCode, 403);

  const ws = appSocket(app, `/ws/events/${id}`);
  await new Promise((r, no) => ws.on('open', r).on('error', no));
  const news = new Promise<string>((r) => ws.on('message', (m) => String(m).includes('"tree"') && r(String(m))));
  await client(srv.base, withKey).call('POST', `/api/projects/${id}/files`, { path: 'notes.tex', content: 'x' });
  assert.ok(await news);
  const end = new Promise((r) => ws.on('close', r));
  ws.close();
  await end;
});

test('large files go over the line in both directions, and never pile up', async () => {
  const app = lineTo(srv.server, KEY);
  const [{ id }] = await client(srv.base, withKey).call('GET', '/api/projects');
  const whole = Buffer.alloc(20_000_000, Buffer.from(Array.from({ length: 997 }, (_, i) => i % 251)));
  const pieces = Array.from({ length: 200 }, (_, i) => whole.subarray(i * 100_000, (i + 1) * 100_000));
  const up = await ask(app, { method: 'PUT', path: `/api/projects/${id}/upload?path=l.bin`, headers: { 'x-open-overleaf': '1' }, body: Readable.from(pieces) });
  assert.equal(up.statusCode, 200, await text(up));

  const down = await ask(app, { method: 'GET', path: `/api/projects/${id}/raw?path=l.bin` });
  // Nobody reads yet, so only a little of it may be on its way.
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(app.sent() < 2_000_000, `${app.sent()} bytes went out with nobody reading`);
  assert.ok(whole.equals(await buffer(down)));
});

test('when the server goes in the middle of an answer, that is an error and no short file', async () => {
  const app = lineTo(srv.server, KEY);
  const [{ id }] = await client(srv.base, withKey).call('GET', '/api/projects');
  const down = await ask(app, { method: 'GET', path: `/api/projects/${id}/raw?path=l.bin` });
  app.cut();
  await assert.rejects(buffer(down));
  await assert.rejects(ask({ ...app, line: () => assert.fail('The server is not running') }, { method: 'GET', path: '/' }), /not running/);
});

test('nothing of the helpers for signing in and for large files comes along with git', () => {
  const mac =
    'git-credential-manager git-credential-manager.deps.json git-lfs libcoreclr.dylib libSystem.Native.dylib Avalonia.Base.dll System.Text.Json.dll createdump NOTICE';
  for (const f of mac.split(' ')) assert.equal(leftOut(`libexec/git-core/${f}`, false), true, f);
  const windows =
    'git-credential-manager.exe git-credential-manager.exe.config git-lfs.exe Atlassian.Bitbucket.dll Avalonia.dll Avalonia.Base.dll GitHub.dll GitLab.dll gcmcore.dll HarfBuzzSharp.dll libSkiaSharp.dll MicroCom.Runtime.dll Microsoft.Identity.Client.dll System.Buffers.dll msalruntime.dll av_libglesv2.dll';
  for (const f of windows.split(' ')) assert.equal(leftOut(`ucrt64/bin/${f}`, true), true, f);
  for (const f of ['git.exe', 'libcurl-4.dll', 'libcrypto-3-x64.dll', 'zlib1.dll', 'git-credential-wincred.exe', 'msys-2.0.dll', 'NOTICE'])
    assert.equal(leftOut(`ucrt64/bin/${f}`, true), false, f);
  for (const f of ['git', 'git-remote-https', 'git-credential-store', 'git-submodule']) assert.equal(leftOut(`libexec/git-core/${f}`, false), false, f);
  assert.equal(isDotNet(process.execPath), false);
});

test('a certificate that this computer does not trust is for the reader to add, and nobody else', async () => {
  const host = await standIn('gitlab', certificate());
  const app = await startServer({ singleUser: true, localGit: true, privateUrls: true, key: KEY });
  const me = client(app.base, withKey);
  const words = /This computer does not trust .*Add it to the trusted certificates of your system and start the app again/;
  await assert.rejects(me.call('PUT', '/api/me/hosts', { kind: 'gitlab', origin: host.origin, token: 'good-token' }), (e: any) => words.test(e.data.error));
  host.add('group/paper');
  await assert.rejects(me.call('POST', '/api/projects/import-git', { url: `${host.origin}/group/paper`, name: 'x' }), (e: any) => words.test(e.data.error));
  await app.stop();
  host.close();
  const windows =
    'fatal: unable to access: schannel: SEC_E_UNTRUSTED_ROOT (0x80090325) - The certificate chain was issued by an authority that is not trusted.';
  assert.match(friendlyGitError(windows, host.origin, null, false, true), words);
  // On a server the reader is often somebody else.
  assert.match(friendlyGitError(windows, host.origin, null, false), /Whoever runs Open-OverLeaf can add it with NODE_EXTRA_CA_CERTS/);
});

test('over the line somebody sits at this computer: any folder can be chosen, and a git folder', async () => {
  const app = lineTo(srv.server, KEY);
  const say = async (method: string, path: string, body: object, headers: Record<string, string> = {}) => {
    const r = await ask(app, {
      method,
      path,
      headers: { 'x-open-overleaf': '1', 'content-type': 'application/json', ...headers },
      body: Readable.from([JSON.stringify(body)]),
    });
    return { status: r.statusCode, body: (await json(r)) as any };
  };
  const { id } = (await say('POST', '/api/projects', { name: 'With a folder', template: 'blank' })).body;
  const folder = tempDirSync('ool-app-folder-');
  const at = `/api/projects/${id}`;
  const got = await say('PUT', `${at}/folder-sync`, { on: true, path: folder });
  assert.deepEqual([got.status, got.body.state, got.body.folder], [200, 'ok', folder]);
  assert.ok(fs.existsSync(path.join(folder, 'main.tex')));
  const info = (await json(await ask(app, { method: 'GET', path: at }))) as any;
  assert.equal(info.folderSync.anywhere, true);
  // The page's own address must not reach the server, or it takes the app for a page from somewhere else.
  assert.equal((await say('PUT', `${at}/folder-sync`, { on: true, path: folder }, { origin: 'open-overleaf://app' })).status, 403);
  assert.equal((await say('PUT', `${at}/folder-sync`, { on: false })).status, 200);

  const bare = path.join(tempDirSync('ool-app-git-'), 'paper.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  assert.equal((await say('POST', `${at}/sync/link`, { remote: bare, branch: 'main' })).status, 200);
  assert.equal((await say('POST', `${at}/sync`, { message: 'first' })).status, 200);
  assert.match(execFileSync('git', ['--git-dir', bare, 'ls-tree', '--name-only', 'main'], { encoding: 'utf8' }), /main\.tex/);
});

test('the page of the app may open no connection of its own, and a page in a browser may', async () => {
  const policy = async (base: string, cookie?: string) =>
    (await fetch(`${base}/`, { headers: cookie ? { cookie } : {} })).headers.get('content-security-policy');
  const inApp = await policy(srv.base, withKey);
  if (inApp === null) return;
  assert.match(inApp, /connect-src 'self' data: blob:;/);
  const server = await startServer({ singleUser: true });
  assert.match((await policy(server.base))!, /connect-src 'self' ws: wss: data: blob:;/);
  await server.stop();
});
