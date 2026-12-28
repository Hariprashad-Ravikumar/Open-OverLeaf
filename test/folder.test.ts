import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, signedIn, tempDir, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
let folder: string;
let project: string;
const sync = () => srv.core.folders.sync(id);
const read = (p: string) => fs.readFileSync(p, 'utf8');
let tick = 0;
/** Writes with its own timestamp, as a real sync app does. */
const put = (p: string, s: string) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s);
  const t = new Date(Date.now() - 100_000 + ++tick * 1000);
  fs.utimesSync(p, t, t);
};

before(async () => {
  srv = await startServer({ syncDir: await tempDir('ool-sync-') });
  srv.core.folders.stop();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'My: Paper', template: 'blank' }));
  const r = await ada.call('PUT', `/api/projects/${id}/folder-sync`, { on: true });
  folder = path.join(srv.config.syncDir!, r.folder);
  project = path.join(srv.dataDir, 'projects', id);
});
after(() => srv.stop());

test('turning it on writes the project to a folder named after it', () => {
  assert.equal(folder, path.join(srv.config.syncDir!, 'ada', 'My_ Paper'));
  assert.match(read(path.join(folder, 'main.tex')), /documentclass/);
});

test('changes go both ways and reach the open editor', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const doc = srv.core.docs.get(id, docId)!;
  doc.text.insert(0, '% from the browser\n');
  await sync();
  assert.match(read(path.join(folder, 'main.tex')), /from the browser/);
  put(path.join(folder, 'main.tex'), read(path.join(folder, 'main.tex')) + '% from the laptop\n');
  put(path.join(folder, 'fig/data.csv'), '1,2\n');
  put(path.join(folder, 'main.aux'), 'junk');
  await sync();
  assert.match(doc.text.toString(), /from the laptop/);
  assert.equal(read(path.join(project, 'fig/data.csv')), '1,2\n');
  assert.ok(!fs.existsSync(path.join(project, 'main.aux')));
});

test('edits to different lines on both sides merge; the same line keeps both versions', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const doc = srv.core.docs.get(id, docId)!;
  const f = path.join(folder, 'main.tex');
  doc.text.insert(0, '% top\n');
  put(f, read(f) + '% bottom\n');
  await sync();
  assert.match(doc.text.toString(), /^% top[\s\S]*% bottom\n$/);
  assert.equal(read(f), doc.text.toString());
  doc.text.insert(0, 'A');
  put(f, 'B' + read(f));
  const r = await sync();
  assert.equal(r.conflicts.length, 1);
  assert.match(doc.text.toString(), /^A% top/);
  assert.match(read(path.join(project, r.conflicts[0])), /^B% top/);
  assert.deepEqual((await sync()).conflicts, []);
});

test('deletions carry over, but a folder that vanishes does not empty the project', async () => {
  fs.rmSync(path.join(folder, 'fig/data.csv'));
  await sync();
  assert.ok(!fs.existsSync(path.join(project, 'fig/data.csv')));
  fs.rmSync(folder, { recursive: true });
  await sync();
  assert.ok(fs.existsSync(path.join(project, 'main.tex')));
  assert.ok(fs.existsSync(path.join(folder, 'main.tex')));
});
