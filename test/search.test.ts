import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, signedIn, client, waitFor, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let rev: Client;
let viewer: Client;
let id: string;

const files: Record<string, string> = {
  'main.tex': '\\documentclass{article}\n\\begin{document}\nThe colour of the sky.\nColour, colourful and colour.\n\\input{parts/one}\n\\end{document}\n',
  'parts/one.tex': 'A colour here: $a+b$.\nCosts (a+b) dollars.\n',
  'refs.bib': '@article{key1, title={Colour}}\n',
};
const search = (c: Client, query: string, opts = {}) => c.call('POST', `/api/projects/${id}/search`, { query, ...opts });
const disk = (f: string) => fs.readFileSync(path.join(srv.dataDir, 'projects', id, f), 'utf8');

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper' }));
  for (const [f, text] of Object.entries(files)) await ada.call('PUT', `/api/projects/${id}/upload?path=${f}`, Buffer.from(text), true);
  const join = async (username: string, role: string) => {
    await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
    const c = client(srv.base);
    await c.call('POST', '/api/login', { username, password: 'correct horse' });
    await ada.call('POST', `/api/projects/${id}/members`, { username, role });
    return c;
  };
  rev = await join('rev', 'reviewer');
  viewer = await join('vic', 'viewer');
});
after(() => srv.stop());

test('finds a word in every text file, with its place in the line', async () => {
  const r = await search(viewer, 'colour');
  assert.equal(r.total, 6);
  assert.equal(r.files, 3);
  assert.deepEqual(r.hits[0], { file: 'main.tex', line: 3, column: 4, length: 6, text: 'The colour of the sky.', at: 4 });
  assert.deepEqual(
    r.hits.map((h: any) => h.file),
    ['main.tex', 'main.tex', 'main.tex', 'main.tex', 'parts/one.tex', 'refs.bib'],
  );
});

test('a match far along a long line still says where it is', async () => {
  await ada.call('PUT', `/api/projects/${id}/upload?path=long.txt`, Buffer.from(`${'word '.repeat(300)}needle`), true);
  const [hit] = (await search(ada, 'needle')).hits;
  assert.equal(hit.column, 1500);
  assert.equal(hit.text.slice(hit.at, hit.at + hit.length), 'needle');
  assert.ok(hit.text.length <= 400);
  await ada.call('DELETE', `/api/projects/${id}/files?path=long.txt`);
});

test('capitals, whole words and regular expressions', async () => {
  assert.equal((await search(ada, 'Colour', { matchCase: true })).total, 2);
  assert.equal((await search(ada, 'colour', { word: true })).total, 5);
  assert.equal((await search(ada, '(a+b)')).total, 1, 'punctuation is plain text');
  assert.equal((await search(ada, 'colour\\w+', { regex: true })).total, 1);
  assert.equal((await search(ada, '^\\\\(begin|end)', { regex: true })).total, 2, '^ is the start of a line');
  await assert.rejects(search(ada, '(', { regex: true }), /400.*regular expression/i);
  assert.equal((await search(ada, '')).total, 0);
  assert.equal((await search(ada, 'x*', { regex: true })).total, 0, 'a pattern that matches nothing at all is not a hit');
});

test('a regular expression that never ends is stopped, and the server lives on', async () => {
  await ada.call('PUT', `/api/projects/${id}/upload?path=slow.txt`, Buffer.from('a'.repeat(40) + '!'), true);
  const t = Date.now();
  await assert.rejects(search(ada, '(a+)+$', { regex: true }), /400.*too long/i);
  assert.ok(Date.now() - t < 5000);
  await ada.call('DELETE', `/api/projects/${id}/files?path=slow.txt`);
});

test('viewers cannot replace, and reviewers only suggest', async () => {
  const body = { query: 'sky', replacement: 'sea' };
  await assert.rejects(viewer.call('POST', `/api/projects/${id}/replace`, body), /403/);
  const r = await rev.call('POST', `/api/projects/${id}/replace`, body);
  assert.deepEqual(r, { replaced: 1, files: 1 });
  const waiting = await ada.call('GET', `/api/projects/${id}/changes`);
  assert.deepEqual(waiting, [{ path: 'main.tex', count: 1 }]);
});

test('an editor replaces everywhere at once, and groups work in regular expressions', async () => {
  const r = await ada.call('POST', `/api/projects/${id}/replace`, { query: 'colour', word: true, replacement: 'color$1' });
  assert.deepEqual(r, { replaced: 5, files: 3 });
  await waitFor(() => disk('refs.bib').includes('color$1'));
  await waitFor(() => /A color\$1 here/.test(disk('parts/one.tex')));
  assert.match(disk('main.tex'), /colourful/);
  await ada.call('POST', `/api/projects/${id}/replace`, { query: 'color\\$1', regex: true, replacement: 'color' });
  await ada.call('POST', `/api/projects/${id}/replace`, { query: '\\((\\w)\\+(\\w)\\)', regex: true, replacement: '($2+$1)' });
  await waitFor(() => /Costs \(b\+a\) dollars/.test(disk('parts/one.tex')));
});

test('in a project where every edit is tracked, an editor suggests too', async () => {
  await ada.call('PATCH', `/api/projects/${id}`, { trackAll: true });
  await ada.call('POST', `/api/projects/${id}/replace`, { query: 'dollars', replacement: 'euros' });
  const waiting = await ada.call('GET', `/api/projects/${id}/changes`);
  assert.ok(waiting.some((w: any) => w.path === 'parts/one.tex' && w.count === 1));
});
