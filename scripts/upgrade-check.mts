// Fills a data volume with one published image, starts another one on the same volume, and checks that
// nothing was lost. Usage: npx tsx scripts/upgrade-check.mts 0.2.1 0.3.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { applyTracked, listChanges } from '../shared/tracking.js';

const [from, to] = process.argv.slice(2);
const port = 3210;
const base = `http://127.0.0.1:${port}`;
const name = 'ool-upgrade-check';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

async function start(tag: string) {
  const image = `ghcr.io/hariprashad-ravikumar/open-overleaf:${tag}`;
  docker('run', '-d', '--name', name, '-p', `127.0.0.1:${port}:3210`, '-v', `${name}:/data`, '-e', 'OPEN_OVERLEAF_ALLOW_SIGNUP=true', image);
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch(`${base}/api/status`);
      if (r.ok) return ((await r.json()) as { version: string }).version;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${tag} did not start`);
}
const stop = () => (docker('stop', name), docker('rm', name));
const key = () => docker('exec', name, 'sha256sum', '/data/secret.key');

function client() {
  const c = {
    cookie: '',
    async call(method: string, url: string, body?: any, raw = false): Promise<any> {
      const r = await fetch(base + url, {
        method,
        headers: { 'x-open-overleaf': '1', cookie: c.cookie, ...(raw ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
      const set = r.headers.get('set-cookie');
      if (set) c.cookie = set.split(';')[0];
      const text = await r.text();
      if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`);
      return r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
    },
  };
  return c;
}
type Client = ReturnType<typeof client>;

async function open(c: Client, id: string, file: string) {
  const { docId } = await c.call('GET', `/api/projects/${id}/doc?path=${file}`);
  class WithCookie extends WebSocket {
    constructor(url: string, protocols: string[]) {
      super(url, protocols, { headers: { cookie: c.cookie } });
    }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`${base.replace('http', 'ws')}/ws/doc`, `${id}/${docId}`, doc, {
    WebSocketPolyfill: WithCookie as any,
    disableBc: true,
  });
  await new Promise<void>((resolve) => provider.once('sync', () => resolve()));
  return { doc, provider, docId, text: doc.getText('content') };
}

const ada = client();
const bob = client();
assert.equal(await start(from), from);
await ada.call('POST', '/api/setup', { username: 'ada', name: 'Ada', email: '', password: 'correct horse' });
await bob.call('POST', '/api/signup', { username: 'bob', name: 'Bob', email: '', password: 'correct horse' });
const { id } = await ada.call('POST', '/api/projects', { name: 'Old', template: 'thesis' });
await ada.call('POST', `/api/projects/${id}/members`, { username: 'bob', role: 'viewer' });
const old = await open(ada, id, 'main.tex');
old.text.insert(0, '% kept é ∑\n');
const at = old.text.toString().indexOf('chapter');
const place = (index: number, assoc = 0) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(old.text, index, assoc));
const anchor = JSON.stringify({ from: place(at), to: place(at + 7, -1) });
await ada.call('POST', `/api/projects/${id}/comments`, { body: 'look', file: 'main.tex', anchor, quote: 'chapter' });
await bob.call('POST', `/api/projects/${id}/chat`, { body: 'hi' });
await ada.call('POST', `/api/projects/${id}/compile`, {});
// Tracked changes and named versions came with 0.2.0. Its compiles did not look next to a main document in a subfolder.
const newer = from !== '0.1.0';
let paper = '';
if (newer) {
  applyTracked(old.doc, [{ from: 0, to: 0, insert: '% suggested\n' }], { id: 'x', name: 'Ada' });
  const [first] = (await ada.call('GET', `/api/projects/${id}/history`)).slice(-1);
  await ada.call('PUT', `/api/projects/${id}/history/name`, { sha: first.sha, name: 'First draft' });
  ({ id: paper } = await ada.call('POST', '/api/projects', { name: 'Subfolder', template: 'blank' }));
  const put = (file: string, tex: string) => ada.call('PUT', `/api/projects/${paper}/upload?path=${file}`, tex, true);
  await put('paper/part.tex', 'Next to the main document.');
  await put('paper/paper.tex', String.raw`\documentclass{article}\begin{document}\input{part}\end{document}`);
  await ada.call('PATCH', `/api/projects/${paper}`, { mainFile: 'paper/paper.tex' });
  if (from === '0.2.0') assert.equal((await ada.call('POST', `/api/projects/${paper}/compile`, {})).status, 'error');
}
// GitHub knows no token that a test makes up, so this one goes into the database as the server would write it.
const sealed = `
  const c = require('node:crypto'), fs = require('node:fs'), { DatabaseSync } = require('node:sqlite');
  const iv = c.randomBytes(12), k = c.createCipheriv('aes-256-gcm', Buffer.from(fs.readFileSync('/data/secret.key', 'utf8').trim(), 'base64'), iv);
  const enc = Buffer.concat([k.update('made-up', 'utf8'), k.final()]);
  const token = ['v1', iv.toString('base64'), k.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
  const db = new DatabaseSync('/data/ool.db');
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare("UPDATE users SET github_token = ?, github_login = 'ada-l' WHERE username = 'ada'").run(token);`;
docker('exec', name, 'node', '-e', sealed);
assert.equal((await ada.call('GET', '/api/me')).user.hasGithubToken, true);
const paths = async () => (await ada.call('GET', `/api/projects/${id}/tree`)).map((e: any) => e.path);
const versions = async () => (await ada.call('GET', `/api/projects/${id}/history`)).map((e: any) => [e.sha, e.name ?? null]);
const before = { text: old.text.toString(), paths: await paths(), versions: await versions(), key: key() };
await new Promise((r) => setTimeout(r, 2500));
old.provider.destroy();
stop();

assert.equal(await start(to), to);
const now = await open(ada, id, 'main.tex');
assert.equal(now.docId, old.docId);
assert.equal(now.text.toString(), before.text);
const [comment] = await ada.call('GET', `/api/projects/${id}/comments`);
const found = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(JSON.parse(comment.anchor).from), now.doc);
assert.equal(found?.index, at + (newer ? '% suggested\n'.length : 0));
assert.equal((await bob.call('GET', `/api/projects/${id}`)).role, 'viewer');
assert.equal((await ada.call('GET', `/api/projects/${id}/chat`)).length, 1);
assert.deepEqual(await paths(), before.paths);
assert.deepEqual(await versions(), before.versions);
assert.equal(key(), before.key);
const me = (await ada.call('GET', '/api/me')).user;
assert.deepEqual([me.hasGithubToken, me.githubLogin], [true, 'ada-l']);
// A host is on this list when its token can be opened.
if (!['0.1.0', '0.2.0', '0.2.1'].includes(to))
  assert.deepEqual(await ada.call('GET', '/api/me/hosts'), [{ kind: 'github', origin: 'https://github.com', name: 'GitHub', login: 'ada-l' }]);
assert.equal((await ada.call('POST', `/api/projects/${id}/compile`, {})).status, 'success');
if (newer) {
  assert.deepEqual(
    listChanges(now.doc).map((c) => c.inserted),
    ['% suggested\n'],
  );
  assert.ok(before.versions.some(([, name]: any) => name === 'First draft'));
  assert.equal((await ada.call('POST', `/api/projects/${paper}/compile`, {})).status, 'success');
  console.log(`${to}: the suggestion and the named version are still there, and a paper in a subfolder compiles`);
}
now.provider.destroy();
console.log(
  `${from} to ${to}: text, comment and its place, chat, roles, files, ${before.versions.length} versions, the GitHub token and the key are all there, and it compiles`,
);

// A LuaLaTeX document must not be able to open the server's key.
const lua = await ada.call('POST', '/api/projects', { name: 'Lua', template: 'blank' });
await ada.call('PATCH', `/api/projects/${lua.id}`, { compiler: 'lualatex' });
const tex = String.raw`\documentclass{article}\begin{document}x\directlua{local f = io.open("/data/secret.key") texio.write_nl("KEY=" .. (f and "opened" or "refused"))}\end{document}`;
await ada.call('PUT', `/api/projects/${lua.id}/upload?path=main.tex`, tex, true);
assert.equal((await ada.call('POST', `/api/projects/${lua.id}/compile`, {})).status, 'success');
assert.match(await ada.call('GET', `/api/projects/${lua.id}/output.log`), /KEY=refused/);
console.log(`${to}: a LuaLaTeX document is refused the server's key`);
stop();
docker('volume', 'rm', name);
process.exit(0);
