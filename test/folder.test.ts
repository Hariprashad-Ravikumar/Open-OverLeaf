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

test('what someone types while the folder is merged in stays, with and without a deleted file beside it', async () => {
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=main.tex`);
  const doc = srv.core.docs.get(id, docId)!;
  const f = path.join(folder, 'main.tex');
  for (const [round, gone] of [false, true, false, true].entries()) {
    put(path.join(folder, 'gone.txt'), 'x');
    doc.text.insert(0, `R${round}:\n`);
    await sync();
    doc.text.insert(3, ' here ');
    put(f, `${read(f)}% other editor ${round}\n`);
    if (gone) fs.rmSync(path.join(folder, 'gone.txt'));
    let typed = '';
    let on = true;
    const done = sync().finally(() => (on = false));
    while (on) {
      const letter = 'abcdefghij'[typed.length % 10];
      doc.text.insert(9 + typed.length, letter);
      typed += letter;
      await new Promise((r) => setTimeout(r, 1));
    }
    await done;
    // What was left for later comes with the next rounds.
    await sync();
    await sync();
    assert.ok(typed.length > 2);
    for (const text of [doc.text.toString(), read(f), read(path.join(project, 'main.tex'))]) {
      assert.ok(text.startsWith(`R${round}: here ${typed}\n`), text.slice(0, 200));
      assert.equal(text.split(`% other editor ${round}`).length, 2);
    }
    assert.equal(fs.existsSync(path.join(project, 'gone.txt')), !gone);
  }
  assert.ok(
    !fs
      .readdirSync(folder)
      .some((n) => /main \(from folder/.test(n) && n.includes(new Date().toISOString().slice(0, 13)) && read(path.join(folder, n)).includes('other editor')),
  );
});

test('a file with Windows line ends merges after someone edited it here', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the paper.`);
  put(path.join(folder, 'win.tex'), lines.join('\r\n'));
  await sync();
  const { docId } = await ada.call('GET', `/api/projects/${id}/doc?path=win.tex`);
  const doc = srv.core.docs.get(id, docId)!;
  doc.text.insert(0, 'New: ');
  put(path.join(folder, 'win.tex'), lines.join('\r\n').replace('Paragraph 30 ', 'Paragraph thirty '));
  await sync();
  const want = `New: ${lines.join('\n').replace('Paragraph 30 ', 'Paragraph thirty ')}`;
  assert.equal(doc.text.toString(), want);
  assert.equal(read(path.join(folder, 'win.tex')).replace(/\r/g, ''), want);
  assert.ok(!fs.readdirSync(folder).some((n) => /^win .*from folder/.test(n)));
});
