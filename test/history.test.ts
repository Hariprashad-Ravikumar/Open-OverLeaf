/** What History asks the server for: any two versions compared, and one version as files. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { client, signedIn, startServer, type Client } from './helpers.js';
import type { HistoryEntry } from '../server/src/git.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let p: string;
let first: HistoryEntry;
let second: HistoryEntry;
const put = (file: string, body: string | Buffer) => ada.call('PUT', `${p}/upload?path=${encodeURIComponent(file)}`, body, true);
const newest = async () => (await ada.call<HistoryEntry[]>('GET', `${p}/history`))[0];

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Päper', template: 'blank' })).id}`;
  await put('main.tex', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
  await put('gone.tex', 'going\n');
  first = await newest();
  await put('new.tex', 'new\n');
  await ada.call('DELETE', `${p}/files?path=gone.tex`);
  second = await newest();
  await put('main.tex', Array.from({ length: 40 }, (_, i) => `line ${i === 20 ? 'x' : i}`).join('\n'));
  await newest();
});
after(() => srv.stop());

test('the files that differ between two versions, and between one and now', async () => {
  assert.deepEqual(await ada.call('GET', `${p}/history/changed?from=${first.sha}&to=${second.sha}`), [
    { status: 'D', path: 'gone.tex' },
    { status: 'A', path: 'new.tex' },
  ]);
  assert.equal((await ada.call('GET', `${p}/history/changed?from=${first.sha}`)).length, 3);
  for (const bad of ['--help', 'HEAD', '0'.repeat(40)])
    await assert.rejects(ada.call('GET', `${p}/history/changed?from=${first.sha}&to=${bad}`), (e: any) => e.status === 400, bad);
});

test('the comparison can come with the whole text around it', async () => {
  const url = `${p}/history/diff?from=${second.sha}&to=WORKTREE&path=main.tex`;
  assert.doesNotMatch(await ada.call('GET', url), /line 5\n/);
  assert.match(await ada.call('GET', `${url}&whole=1`), /^ line 5$[\s\S]*^-line 20$/m);
});

test('a version comes as a .zip and a file of it as it was', async () => {
  const zip = await ada.fetchRaw(`${p}/history/version.zip?sha=${first.sha}`);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  assert.match(zip.headers.get('content-disposition')!, /filename\*=UTF-8''.+\.zip$/);
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.equal(strFromU8(files['gone.tex']), 'going\n');
  assert.ok(!files['new.tex']);
  const one = await ada.fetchRaw(`${p}/history/file?sha=${first.sha}&path=gone.tex&download=1`);
  assert.equal(await one.text(), 'going\n');
  assert.match(one.headers.get('content-disposition')!, /^attachment; filename\*=UTF-8''gone\.tex$/);
  assert.equal((await ada.fetchRaw(`${p}/history/version.zip?sha=${'0'.repeat(40)}`)).status, 400);
  assert.equal((await ada.fetchRaw(`${p}/history/version.zip?sha=--all`)).status, 400);
});

test('someone who is not in the project gets none of it', async () => {
  const other = client(srv.base);
  for (const at of [`version.zip?sha=${first.sha}`, `changed?from=${first.sha}&to=${second.sha}`, `file?sha=${first.sha}&path=gone.tex`])
    assert.equal((await other.fetchRaw(`${p}/history/${at}`)).status, 401);
});
