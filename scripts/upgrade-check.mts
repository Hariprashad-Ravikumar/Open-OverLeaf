// Fills a data volume with one published image, starts another one on the same volume, and checks that
// nothing was lost. Usage: npx tsx scripts/upgrade-check.mts 0.1.0 0.2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';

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
const paths = async () => (await ada.call('GET', `/api/projects/${id}/tree`)).map((e: any) => e.path);
const versions = async () => (await ada.call('GET', `/api/projects/${id}/history`)).map((e: any) => e.sha);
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
assert.equal(found?.index, at);
assert.equal((await bob.call('GET', `/api/projects/${id}`)).role, 'viewer');
assert.equal((await ada.call('GET', `/api/projects/${id}/chat`)).length, 1);
assert.deepEqual(await paths(), before.paths);
assert.deepEqual(await versions(), before.versions);
assert.equal(key(), before.key);
assert.equal((await ada.call('POST', `/api/projects/${id}/compile`, {})).status, 'success');
now.provider.destroy();
console.log(`${from} to ${to}: text, comment and its place, chat, roles, files, ${before.versions.length} versions and the key are all there, and it compiles`);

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
