/** Files that come from a web address or from another project, and can be fetched again. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { directAddress, nameFrom } from '../shared/linked.js';
import { client, signedIn, sleep, startServer, waitFor, type Client } from './helpers.js';

let table = 'a,b\n1,2\n';
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 254, 13, 10]);
const web = http.createServer((req, res) => {
  const p = new URL(req.url!, 'http://x').pathname;
  if (p === '/data/table.csv') return res.end(table);
  if (p === '/plot.png') return (res.setHeader('content-type', 'image/png'), res.end(PICTURE));
  if (p === '/page.csv') return (res.setHeader('content-type', 'text/html; charset=utf-8'), res.end('<!doctype html><title>Sign in</title>'));
  if (p === '/private.csv') return (res.writeHead(403), res.end());
  if (p === '/huge.csv') return res.end(Buffer.alloc(400_000, 'x'));
  if (p === '/empty.csv') return res.end();
  res.writeHead(404);
  res.end('no');
});

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let eve: Client;
let base: string;
let paper: string;
let data: string;
const raw = async (c: Client, p: string, file: string) => Buffer.from(await (await c.fetchRaw(`${p}/raw?path=${encodeURIComponent(file)}`)).arrayBuffer());

before(async () => {
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(web.address() as { port: number }).port}`;
  srv = await startServer({ privateUrls: true, maxUpload: 300_000 });
  ada = await signedIn(srv.base, 'ada');
  const join = async (username: string) => {
    await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
    const c = client(srv.base);
    await c.call('POST', '/api/login', { username, password: 'correct horse' });
    return c;
  };
  bob = await join('bob');
  eve = await join('eve');
  paper = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Paper' })).id}`;
  data = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Shared data' })).id}`;
  await ada.call('PUT', `${data}/upload?path=refs/all.bib`, Buffer.from('@book{one}\n'), true);
  await ada.call('POST', `${paper}/members`, { username: 'bob', role: 'editor' });
  await ada.call('POST', `${paper}/members`, { username: 'eve', role: 'viewer' });
});
after(async () => {
  await srv.stop();
  web.closeAllConnections();
  web.close();
});

test('a web address gives a name, and a page about a file becomes the file', () => {
  assert.equal(nameFrom('https://example.org/data/my%20table.csv?raw=1'), 'my table.csv');
  assert.equal(nameFrom('https://example.org/'), '');
  assert.equal(nameFrom('https://example.org/a%2Fb/%2e%2e'), '');
  assert.equal(nameFrom('not an address'), '');
  assert.equal(directAddress('https://github.com/ada/repo/blob/main/figs/a.pdf'), 'https://raw.githubusercontent.com/ada/repo/main/figs/a.pdf');
  assert.equal(directAddress('https://gitlab.com/ada/repo/-/blob/main/a.bib'), 'https://gitlab.com/ada/repo/-/raw/main/a.bib');
  assert.equal(directAddress('https://www.dropbox.com/s/xyz/a.csv?dl=0'), 'https://www.dropbox.com/s/xyz/a.csv?dl=1');
  assert.equal(directAddress(' https://example.org/a.csv '), 'https://example.org/a.csv');
});

test('a file from the web lands in the project byte for byte and comes again on request', async () => {
  const [link] = await ada.call('POST', `${paper}/links`, { kind: 'url', url: `${base}/data/table.csv`, path: 'data/table.csv' });
  assert.equal(link.path, 'data/table.csv');
  assert.match(link.label, /^127\.0\.0\.1.*table\.csv$/);
  assert.equal((await raw(ada, paper, 'data/table.csv')).toString(), 'a,b\n1,2\n');
  await ada.call('POST', `${paper}/links`, { kind: 'url', url: `${base}/plot.png`, path: 'plot.png' });
  assert.deepEqual(await raw(ada, paper, 'plot.png'), PICTURE);
  table = 'a,b\n3,4\n';
  await bob.call('POST', `${paper}/links/${link.id}/refresh`);
  assert.equal((await raw(ada, paper, 'data/table.csv')).toString(), 'a,b\n3,4\n');
  // The version before is still in the history.
  const versions = await ada.call('GET', `${paper}/history`);
  assert.ok(versions.some((v: { message: string }) => /Before fetching data\/table\.csv again/.test(v.message)));
});

test('what is wrong with an address is said in plain words, and nothing is left behind', async () => {
  const add = (url: string, path = 'x.csv') => ada.call('POST', `${paper}/links`, { kind: 'url', url, path });
  await assert.rejects(add(`${base}/gone.csv`), /nothing at that address/i);
  await assert.rejects(add(`${base}/private.csv`), /needs a sign-in/);
  await assert.rejects(add(`${base}/page.csv`), /web page/);
  await assert.rejects(add(`${base}/huge.csv`), /too large/);
  await assert.rejects(add(`${base}/empty.csv`), /empty/);
  await assert.rejects(add('ftp://example.org/x'), /https?:/);
  await assert.rejects(add(`${base}/data/table.csv`, '../x.csv'), /400/);
  await assert.rejects(add(`${base}/data/table.csv`, '.git/config'), /400/);
  await assert.rejects(add(`${base}/data/table.csv`, 'main.tex'), /already/);
  const files = (await ada.call('GET', `${paper}/tree`)).map((e: { path: string }) => e.path);
  assert.ok(!files.includes('x.csv'));
});

test('without permission for private networks the server does not look inside its own', async () => {
  const other = await startServer();
  try {
    const c = await signedIn(other.base);
    const p = `/api/projects/${(await c.call('POST', '/api/projects', { name: 'P' })).id}`;
    await assert.rejects(c.call('POST', `${p}/links`, { kind: 'url', url: `${base}/data/table.csv`, path: 't.csv' }), /private network/);
  } finally {
    await other.stop();
  }
});

test('a file from another project follows it, for people who can read both', async () => {
  const from = data.split('/').pop();
  const list = await ada.call('POST', `${paper}/links`, { kind: 'project', project: from, file: 'refs/all.bib', path: 'all.bib' });
  const link = list.find((l: { path: string }) => l.path === 'all.bib');
  assert.equal(link.label, 'Shared data, refs/all.bib');
  assert.equal(link.newer, false);
  assert.equal((await raw(ada, paper, 'all.bib')).toString(), '@book{one}\n');
  await sleep(20);
  await ada.call('PUT', `${data}/upload?path=refs/all.bib`, Buffer.from('@book{two}\n'), true);
  const now = (await ada.call('GET', `${paper}/links`)).find((l: { id: string }) => l.id === link.id);
  assert.equal(now.newer, true);

  // Bob works on the paper and has no access to the data project: he sees that, and no names from it.
  const seen = (await bob.call('GET', `${paper}/links`)).find((l: { id: string }) => l.id === link.id);
  assert.doesNotMatch(JSON.stringify(seen), /Shared data|refs\/all/);
  assert.equal(seen.mine, false);
  await assert.rejects(bob.call('POST', `${paper}/links/${link.id}/refresh`), /cannot open the project/i);
  await assert.rejects(bob.call('POST', `${paper}/links`, { kind: 'project', project: from, file: 'refs/all.bib', path: 'b.bib' }), /404/);
  assert.equal((await raw(ada, paper, 'all.bib')).toString(), '@book{one}\n');

  await ada.call('POST', `${paper}/links/${link.id}/refresh`);
  assert.equal((await raw(ada, paper, 'all.bib')).toString(), '@book{two}\n');

  await ada.call('DELETE', `${data}/files?path=refs/all.bib`);
  await assert.rejects(ada.call('POST', `${paper}/links/${link.id}/refresh`), /no longer/);
  assert.equal((await raw(ada, paper, 'all.bib')).toString(), '@book{two}\n');
});

test('people who only read can neither add nor refresh', async () => {
  const [link] = await eve.call('GET', `${paper}/links`);
  await assert.rejects(eve.call('POST', `${paper}/links`, { kind: 'url', url: `${base}/data/table.csv`, path: 'e.csv' }), /403/);
  await assert.rejects(eve.call('POST', `${paper}/links/${link.id}/refresh`), /403/);
  await assert.rejects(eve.call('DELETE', `${paper}/links/${link.id}`), /403/);
  await assert.rejects(eve.call('GET', `${data}/links`), /404/);
});

test('a copy cannot be edited by accident, until it is made a normal file', async () => {
  const link = (await ada.call('GET', `${paper}/links`)).find((l: { path: string }) => l.path === 'data/table.csv');
  await assert.rejects(ada.call('PUT', `${paper}/upload?path=data/table.csv`, Buffer.from('mine'), true), /copy/);
  const done = await ada.call('POST', `${paper}/replace`, { query: '3', replacement: '9' });
  assert.equal(done.replaced, 0);

  const { docId } = await ada.call('GET', `${paper}/doc?path=data/table.csv`);
  class WithCookie extends WebSocket {
    constructor(url: string, protocols: string[]) {
      super(url, protocols, { headers: { cookie: ada.cookie } });
    }
  }
  const open = () => {
    const doc = new Y.Doc();
    const link = new WebsocketProvider(`${srv.base.replace('http', 'ws')}/ws/doc`, `${paper.split('/').pop()}/${docId}`, doc, {
      WebSocketPolyfill: WithCookie as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });
    return { doc, link, text: doc.getText('content') };
  };
  const a = open();
  await waitFor(() => a.link.synced);
  a.text.insert(0, 'typed ');
  await sleep(700);
  assert.equal((await raw(ada, paper, 'data/table.csv')).toString(), 'a,b\n3,4\n');
  a.link.destroy();
  a.doc.destroy();

  await ada.call('DELETE', `${paper}/links/${link.id}`);
  const b = open();
  await waitFor(() => b.link.synced);
  b.text.insert(0, 'typed ');
  await waitFor(async () => (await raw(ada, paper, 'data/table.csv')).toString() === 'typed a,b\n3,4\n');
  b.link.destroy();
  b.doc.destroy();
});

test('a link goes along when its file is moved, and goes when the file does', async () => {
  const at = async (id: string) => (await ada.call('GET', `${paper}/links`)).find((l: { id: string }) => l.id === id)?.path;
  const link = (await ada.call('GET', `${paper}/links`)).find((l: { path: string }) => l.path === 'plot.png');
  await ada.call('POST', `${paper}/rename`, { from: 'plot.png', to: 'figures/plot.png' });
  assert.equal(await at(link.id), 'figures/plot.png');
  await ada.call('POST', `${paper}/rename`, { from: 'figures', to: 'figs' });
  assert.equal(await at(link.id), 'figs/plot.png');
  await ada.call('DELETE', `${paper}/files?path=figs`);
  assert.equal(await at(link.id), undefined);
});
