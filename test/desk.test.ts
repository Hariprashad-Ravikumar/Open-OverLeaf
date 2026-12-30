/** What the projects page knows about each project, and downloading several at once. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import WebSocket from 'ws';
import type { DeskPaper } from '../shared/desk.js';
import { fromBytes, unpackDrop } from '../shared/zip.js';
import { applyTracked } from '../shared/tracking.js';
import { startServer, signedIn, client, sleep, waitFor, tempDir, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let bob: Client;
let id: string;
const status = (n: number) => (e: any) => (assert.equal(e.status, n, e.message), true);
const row = async (c: Client, which = id) => (await c.call<DeskPaper[]>('GET', '/api/projects')).find((p) => p.id === which)!;
const write = (text: string, file = 'main.tex') => ada.call('PUT', `/api/projects/${id}/upload?path=${file}`, Buffer.from(text), true);
const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  bob = await signedIn(srv.base, 'bob', false);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
});
after(() => srv.stop());

test('a new project has nothing to say about pages and compiles', async () => {
  const p = await row(ada);
  assert.deepEqual([p.pages, p.compile, p.suggestions, p.remarks, p.visitedAt, p.others], [null, null, 0, 0, null, 0]);
  assert.deepEqual([p.people, p.here, p.wordGoal], [[], [], null]);
});

test('words follow what is written, with no compile', async () => {
  await write(doc('One two three four five.'));
  assert.equal((await row(ada)).words, 5);
  await write(doc('One two.'));
  assert.equal((await row(ada)).words, 2);
  await ada.call('PATCH', `/api/projects/${id}`, { wordGoal: { words: 400, kind: 'limit' } });
  assert.deepEqual((await row(ada)).wordGoal, { words: 400, kind: 'limit' });
});

test('a compile leaves its pages and how it went', async () => {
  await write(doc('One\\newpage Two'));
  await ada.call('POST', `/api/projects/${id}/compile`, {});
  let p = await row(ada);
  assert.equal(p.pages, 2);
  assert.equal(p.compile?.state, 'success');
  assert.ok(Date.now() - p.compile!.at < 20_000);
  await write(doc('One \\nosuchthing\\newpage Two\\newpage Three'));
  await ada.call('POST', `/api/projects/${id}/compile`, {});
  p = await row(ada);
  assert.deepEqual([p.compile?.state, p.compile?.errors, p.pages], ['failure', 1, 3]);
  await write('\\documentclass{nosuchclass}\\begin{document}x\\end{document}');
  await ada.call('POST', `/api/projects/${id}/compile`, {});
  p = await row(ada);
  assert.match(p.compile!.state, /^(error|failure)$/);
  assert.ok(p.compile!.errors > 0);
  assert.equal(p.pages, 3, 'the pages of the last PDF stay');
});

test('typing moves the date of the last edit', async () => {
  await write(doc('One two three.'));
  srv.db.prepare('UPDATE projects SET updated_at = 1000 WHERE id = ?').run(id);
  srv.core.noteEdit(id, (await ada.call('GET', '/api/me')).user.id);
  await waitFor(async () => Date.now() - (await row(ada)).updatedAt < 20_000);
});

test('suggestions and open remarks are counted for everyone in the project', async () => {
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'bob', role: 'viewer' });
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const live = srv.core.docs.get(id, docId)!;
  live.ydoc.transact(() => applyTracked(live.ydoc, [{ from: 0, to: 0, insert: '% x\n' }], { id: 'someone', name: 'Someone' }));
  await waitFor(async () => (await row(ada)).suggestions === 1);
  assert.equal((await row(bob)).suggestions, 1);
  const say = (body: string, threadId?: string) =>
    bob.call('POST', `/api/projects/${id}/comments`, { body, ...(threadId ? { threadId } : { file: 'main.tex', anchor: '{}', quote: 'x' }) });
  const { threadId } = await say('Why?');
  await say('And how?', threadId);
  await say('Another');
  assert.equal((await row(ada)).remarks, 2, 'an answer is not one more');
  await ada.call('POST', `/api/projects/${id}/comments/${threadId}/resolve`, {});
  assert.equal((await row(ada)).remarks, 1);
  // The count goes along with a file, and away with it.
  await ada.call('POST', `/api/projects/${id}/rename`, { from: 'main.tex', to: 'paper.tex' });
  assert.equal((await row(ada)).suggestions, 1);
  const { id: copy } = await ada.call('POST', `/api/projects/${id}/copy`, { name: 'Copy' });
  assert.equal((await row(ada, copy)).suggestions, 1);
  await ada.call('DELETE', `/api/projects/${copy}`);
  await ada.call('DELETE', `/api/projects/${id}/files?path=paper.tex`);
  assert.equal((await row(ada)).suggestions, 0);
  await ada.call('POST', `/api/projects/${id}/files`, { path: 'main.tex', content: doc('Back again.') });
  await ada.call('PATCH', `/api/projects/${id}`, { mainFile: 'main.tex' });
});

test('the last visit is each person\'s own, and "here" leaves out the person who asks', async () => {
  await bob.call('GET', `/api/projects/${id}`);
  assert.ok(Date.now() - (await row(bob)).visitedAt! < 5000);
  assert.equal((await row(ada)).visitedAt, null);
  assert.deepEqual(
    (await row(ada)).people.map((p) => p.name),
    ['Bob'],
  );
  assert.deepEqual(
    (await row(bob)).people.map((p) => p.name),
    ['ADA'],
  );
  assert.equal((await row(ada)).others, 1);
  const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/ws/events/${id}`, { headers: { cookie: bob.cookie } });
  await new Promise((r) => ws.once('message', r));
  assert.deepEqual(
    (await row(ada)).here.map((p) => p.name),
    ['Bob'],
  );
  assert.deepEqual([(await row(bob)).here, (await row(bob)).online], [[], 1]);
  // Whoever has it open right now has it open now, however long ago they came.
  srv.db.prepare('UPDATE visits SET at = 5').run();
  assert.ok(Date.now() - (await row(bob)).visitedAt! < 5000);
  ws.close();
  await waitFor(async () => (await row(ada)).here.length === 0);
  await sleep(30);
  assert.ok(Date.now() - (await row(bob)).visitedAt! < 5000, 'leaving counts as a visit too');
});

test('several projects come as one zip that moving in reads back, and only from people who may read them', async () => {
  const { id: two } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  const { id: secret } = await bob.call('POST', '/api/projects', { name: 'Secret', template: 'blank' });
  const res = await ada.fetchRaw(`/api/projects.zip?ids=${id},${two}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition')!, /attachment/);
  const data = new Uint8Array(await res.arrayBuffer());
  const out = unzipSync(data);
  assert.deepEqual(Object.keys(out), ['Paper.zip', 'Paper 2.zip']);
  assert.match(strFromU8(unzipSync(out['Paper.zip'])['main.tex']), /Back again/);
  const { parcels, refused } = await unpackDrop([{ name: 'x.zip', data: fromBytes(data) }]);
  assert.deepEqual([parcels.map((p) => p.name), refused], [['Paper', 'Paper 2'], []]);
  assert.ok((await parcels[1].open()).size > 100);
  assert.equal((await ada.fetchRaw(`/api/projects.zip?ids=${id},${secret}`)).status, 404, 'one that is not hers spoils it all');
  assert.equal((await ada.fetchRaw('/api/projects.zip?ids=')).status, 400);
  assert.equal((await ada.fetchRaw(`/api/projects.zip?ids=${'x,'.repeat(5000)}`)).status, 400);
  assert.equal((await client(srv.base).fetchRaw(`/api/projects.zip?ids=${id}`)).status, 401);
});

test('a data folder from 0.2.1 works, and its numbers fill in when a project is opened', async () => {
  const dir = await tempDir();
  const first = await startServer({ dataDir: dir });
  const c = await signedIn(first.base);
  const { id: old } = await c.call('POST', '/api/projects', { name: 'Old', template: 'article' });
  const { docId } = await c.call('GET', `/api/projects/${old}/doc?path=main.tex`);
  const live = first.core.docs.get(old, docId)!;
  live.ydoc.transact(() => applyTracked(live.ydoc, [{ from: 0, to: 0, insert: '% x\n' }], { id: 'someone', name: 'Someone' }));
  await first.stop();
  const db = new DatabaseSync(path.join(dir, 'ool.db'));
  db.exec('DROP TABLE project_facts; DROP TABLE open_suggestions; DROP TABLE visits;');
  db.close();
  const again = await startServer({ dataDir: dir });
  try {
    const d = await signedIn(again.base, 'ada', false);
    let p = await row(d, old);
    assert.deepEqual([p.words, p.suggestions], [null, 0]);
    await d.call('GET', `/api/projects/${old}`);
    p = await row(d, old);
    assert.ok(p.words! > 20);
    assert.equal(p.suggestions, 1);
  } finally {
    await again.stop();
  }
});

test('the list stays quick with many projects', async () => {
  const me = (await ada.call('GET', '/api/me')).user.id;
  const add = srv.db.prepare('INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, 1, 1)');
  const join = srv.db.prepare("INSERT INTO members (project_id, user_id, role) VALUES (?, ?, 'owner')");
  srv.db.exec('BEGIN');
  for (let i = 0; i < 1000; i++) (add.run(`many${i}`, `Paper ${i}`, me), join.run(`many${i}`, me));
  srv.db.exec('COMMIT');
  await row(ada);
  const t = Date.now();
  assert.ok(await row(ada));
  assert.ok(Date.now() - t < 400, `${Date.now() - t} ms`);
});
