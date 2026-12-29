// Checks an installed package the way a person would use it, before and after a restart.
//   npx tsx packaging/check.mts http://127.0.0.1:3210 "docker restart open-overleaf"
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const [base, restart] = process.argv.slice(2);
let cookie = '';
const call = async (method: string, url: string, body?: unknown) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'x-open-overleaf': '1', 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<any>;
};
const up = async () => {
  for (let i = 0; i < 90; i++) {
    if (
      await fetch(`${base}/api/status`)
        .then((r) => r.ok)
        .catch(() => false)
    )
      return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('The server did not answer');
};

await up();
const status = await call('GET', '/api/status');
assert.equal(status.needsSetup, true, 'a fresh install asks for the first account');
assert.equal(status.sandboxed, true, 'compiles are isolated');
await call('POST', '/api/setup', { username: 'ada', password: 'a long enough password' });
const { id } = await call('POST', '/api/projects', { name: 'Paper', template: 'article' });
const compile = async (compiler: string) => {
  await call('PATCH', `/api/projects/${id}`, { compiler });
  const r = await call('POST', `/api/projects/${id}/compile`, {});
  assert.equal(r.status, 'success', JSON.stringify(r.entries.slice(0, 3)));
  console.log(compiler, `${r.durationMs} ms`);
};
await compile('pdflatex');
await compile('lualatex');

// Live editing needs a websocket that passes the origin check, also behind a store's proxy.
const live = () =>
  new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/events/${id}`, { origin: base, headers: { cookie } });
    ws.on('message', () => (ws.close(), resolve()));
    ws.on('error', reject);
    setTimeout(() => reject(new Error('No message on the websocket')), 10_000).unref();
  });
await live();

// Clone with an access token, change the paper and push it back.
const { token } = await call('POST', '/api/me/tokens', { name: 'check' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-check-'));
const git = (args: string) => execSync(`git -c user.name=Ada -c user.email=ada@example.com ${args}`, { cwd: dir, stdio: 'pipe' }).toString();
git(`clone -q ${base.replace('://', `://ada:${token}@`)}/git/${id} paper`);
fs.appendFileSync(path.join(dir, 'paper/main.tex'), '\n% pushed\n');
git('-C paper commit -qam "Edit outside"');
git('-C paper push -q');

execSync(restart, { stdio: 'inherit' });
await up();
cookie = '';
await call('POST', '/api/login', { username: 'ada', password: 'a long enough password' });
assert.deepEqual(
  (await call('GET', '/api/projects')).map((p: any) => p.name),
  ['Paper'],
);
const text = await fetch(`${base}/api/projects/${id}/raw?path=main.tex`, { headers: { cookie } }).then((r) => r.text());
assert.match(text, /% pushed/);
await compile('pdflatex');
await live();
console.log('The package works, and nothing was lost in the restart');
process.exit(0);
