/** A shared project of the browser edition that is also in step with a folder. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { memoryStore, type Store } from '../client/src/local/store';
import { browser, pair, same, server, type Browser } from './browsers';
import { FolderHandle } from './folderhandle.js';
import { tempDirSync, waitFor } from './helpers';

const home = tempDirSync('ool-both-');
let n = 0;
/** Writes as something that was done with it a while ago. */
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() - 1e7 + ++n * 1000);
  fs.utimesSync(file, t, t);
};

/** The browser's database keeps handles as they are, which the stand-in in memory can't. */
function database(): Store {
  const store = memoryStore();
  const handles = new Map<string, unknown>();
  const of = (k: string) => k.startsWith('folder/');
  return {
    get: async <T>(k: string) => (of(k) ? (handles.get(k) as T) : store.get<T>(k)),
    keys: (prefix) => store.keys(prefix),
    list: async <T>(prefix: string) => (of(prefix) ? ([...handles] as [string, T][]) : store.list<T>(prefix)),
    save: async (changes) => {
      for (const [k, v] of Object.entries(changes)) if (of(k)) (v === undefined ? handles.delete(k) : handles.set(k, v), delete changes[k]);
      await store.save(changes);
    },
  };
}

/** Puts a project in step with a folder of its own on this disk. */
async function folder(who: Browser) {
  const dir = path.join(home, `f${++n}`);
  fs.mkdirSync(dir);
  who.b.folders.can = true;
  who.b.folders.patience = 5;
  (who.b as unknown as { held: Set<string> }).held.add(who.id);
  who.b.folders.picked = new FolderHandle(dir) as unknown as FileSystemDirectoryHandle;
  await who.call('PUT', who.at('/folder-sync'), { on: true, sure: true });
  return {
    dir,
    file: (f: string) => path.join(dir, f),
    read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8'),
    has: (f: string) => fs.existsSync(path.join(dir, f)),
    sync: () => who.b.folders.sync(who.id),
    state: async () => (await who.call('GET', who.at())).folderSync.state,
  };
}

/** Two people in one shared project, both with a database that can keep a folder. */
async function two() {
  const srv = await server();
  const [ada, bob] = [await browser('Ada', database()), await browser('Bob', database())];
  await ada.open(await ada.make());
  const { edit, read } = await ada.share(srv.address);
  await bob.join(edit!);
  await same(ada, bob);
  return { srv, ada, bob, edit: edit!, read };
}

test('what a program on one computer writes reaches the others, and what they type reaches the folder', async () => {
  const { ada, bob } = await two();
  const f = await folder(ada);
  assert.equal(f.read('ch/one.tex'), 'One two three\n');
  // At the same time, in other lines.
  await bob.type('ch/one.tex', 0, 'From Bob\n');
  await bob.call('PUT', bob.at('/upload?path=fig.png'), new Uint8Array([1, 2, 3]));
  await same(ada, bob);
  put(f.file('ch/one.tex'), 'One two three\nFrom the folder\n');
  put(f.file('new.tex'), 'New\r\nin the folder\n');
  await f.sync();
  await same(ada, bob);
  await f.sync();
  assert.equal(await bob.text('ch/one.tex'), 'From Bob\nOne two three\nFrom the folder\n');
  assert.equal(f.read('ch/one.tex'), 'From Bob\nOne two three\nFrom the folder\n');
  assert.equal(await bob.text('new.tex'), 'New\nin the folder\n');
  assert.deepEqual([...fs.readFileSync(f.file('fig.png'))], [1, 2, 3]);
  await bob.call('POST', bob.at('/rename'), { from: 'new.tex', to: 'ch/two.tex' });
  await bob.call('DELETE', bob.at('/files?path=fig.png'));
  await same(ada, bob);
  await f.sync();
  assert.deepEqual([f.has('new.tex'), f.has('ch/two.tex'), f.has('fig.png')], [false, true, false]);
  fs.rmSync(f.file('ch/two.tex'));
  await f.sync();
  await same(ada, bob);
  assert.ok(!(await bob.call('GET', bob.at('/tree'))).some((e: any) => e.path === 'ch/two.tex'));
  assert.equal(await f.state(), 'ok');
});

test('two folders at both ends come to the same, and nothing goes round and round', async () => {
  const { ada, bob } = await two();
  const [a, b] = [await folder(ada), await folder(bob)];
  put(a.file('ch/one.tex'), 'A\nOne two three\n');
  put(b.file('ch/one.tex'), 'One two three\nB\n');
  await Promise.all([a.sync(), b.sync()]);
  for (let i = 0; i < 3; i++) {
    await same(ada, bob);
    await Promise.all([a.sync(), b.sync()]);
  }
  assert.equal(a.read('ch/one.tex'), 'A\nOne two three\nB\n');
  assert.equal(b.read('ch/one.tex'), a.read('ch/one.tex'));
  assert.deepEqual(fs.readdirSync(a.dir, { recursive: true }).sort(), fs.readdirSync(b.dir, { recursive: true }).sort());
  const before = await same(ada, bob);
  const written = fs.statSync(a.file('ch/one.tex')).mtimeMs;
  await Promise.all([a.sync(), b.sync()]);
  assert.deepEqual(await same(ada, bob), before);
  assert.equal(fs.statSync(a.file('ch/one.tex')).mtimeMs, written);
});

test('somebody with the link cannot leave settings in the folder that programs on this computer would run', async () => {
  const { ada, bob } = await two();
  const f = await folder(ada);
  const bad = ['latexmkrc', '.latexmkrc', 'ch/.LatexmkRC', '.vscode/tasks.json', 'ch/.vscode/settings.json', '.envrc', '.github/workflows/x.yml'];
  for (const path of bad) await bob.call('POST', bob.at('/files'), { path, content: 'x' });
  await bob.call('POST', bob.at('/files'), { path: 'latexmkrc-notes.tex', content: 'fine' });
  await same(ada, bob);
  await f.sync();
  assert.deepEqual(
    bad.filter((p) => f.has(p)),
    [],
  );
  assert.ok(f.has('latexmkrc-notes.tex'));
  // One of Ada's own stays hers.
  put(f.file('.vscode/tasks.json'), 'mine');
  await f.sync();
  await same(ada, bob);
  assert.equal(f.read('.vscode/tasks.json'), 'mine');
  assert.equal(await bob.text('.vscode/tasks.json'), 'x');
  assert.equal(await f.state(), 'ok');
});

test('settings that were in the folder before sharing stay there, and go along again afterwards', async () => {
  const srv = await server();
  const ada = await browser('Ada', database());
  await ada.open(await ada.make());
  await ada.call('POST', ada.at('/files'), { path: 'latexmkrc', content: '$pdf_mode = 1;\n' });
  const f = await folder(ada);
  assert.ok(f.has('latexmkrc'));
  await ada.share(srv.address);
  await f.sync();
  await f.sync();
  assert.equal(f.read('latexmkrc'), '$pdf_mode = 1;\n');
  assert.equal(await ada.text('latexmkrc'), '$pdf_mode = 1;\n');
  await ada.call('DELETE', ada.at('/share'));
  await f.sync();
  put(f.file('latexmkrc'), '$pdf_mode = 4;\n');
  await f.sync();
  assert.equal(await ada.text('latexmkrc'), '$pdf_mode = 4;\n');
});

test('someone who can only read cannot change the project through a folder', async () => {
  const { srv, ada, read } = await two();
  const eve = await browser('Eve', database());
  await eve.join(read!);
  await assert.rejects(folder(eve), /only view/);
  await eve.call('PUT', eve.at('/folder-sync'), { on: false });
  assert.equal((await eve.call('GET', eve.at())).folderSync.folder, null);
  assert.ok(srv && ada);
});

test('each has their own papers and model for the numbers in a shared project', async () => {
  const { ada, bob } = await pair(await server());
  await bob.call('PUT', bob.at('/claims/paper?key=one'), { pages: ['The mass is 1.25(3) GeV. '.repeat(20)] });
  await waitFor(async () => (await bob.call('GET', bob.at('/claims'))) !== null);
  await bob.b.handle('PUT', '/api/admin/ai', { url: 'http://localhost:11434/v1', model: 'm', key: 'secret-key' });
  await same(ada, bob);
  assert.equal((await bob.call('GET', bob.at())).ai, true);
  assert.equal((await ada.call('GET', ada.at())).ai, false);
  assert.equal((await ada.call('GET', ada.at('/claims'))).model, null);
  assert.deepEqual(await ada.store.keys(`cited/${ada.id}/`), []);
  assert.equal((await bob.store.keys(`cited/${bob.id}/`)).length, 1);
});
