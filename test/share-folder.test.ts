/** A shared project of the browser edition that is also in step with a folder. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { memoryStore, type Store } from '../client/src/local/store';
import { browser, pair, same, server, type Browser } from './browsers';
import { isTextPath } from '../shared/paths';
import { MARK } from '../shared/foldersync';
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
async function folder(who: Browser, dir = path.join(home, `f${++n}`), more = {}) {
  fs.mkdirSync(dir, { recursive: true });
  who.b.folders.can = true;
  who.b.folders.patience = 5;
  (who.b as unknown as { held: Set<string> }).held.add(who.id);
  who.b.folders.picked = new FolderHandle(dir) as unknown as FileSystemDirectoryHandle;
  const answer = await who.call('PUT', who.at('/folder-sync'), { on: true, sure: true, ...more });
  return {
    dir,
    answer,
    all: () =>
      (fs.readdirSync(dir, { recursive: true }) as string[])
        .filter((f) => fs.statSync(path.join(dir, f)).isFile() && path.basename(f) !== MARK)
        .map((f) => f.replaceAll('\\', '/'))
        .sort(),
    info: async () => (await who.call('GET', who.at())).folderSync,
    file: (f: string) => path.join(dir, f),
    read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8'),
    has: (f: string) => fs.existsSync(path.join(dir, f)),
    sync: () => who.b.folders.sync(who.id),
    state: async () => (await who.call('GET', who.at())).folderSync.state,
  };
}

/** What a browser does whose owner has changed the app: it writes a file without asking whether it may. */
async function slip(who: Browser, file: string, text: string) {
  const b = who.b as unknown as { project(id: string): Promise<unknown>; put(p: unknown, file: string, data: string | Uint8Array): Promise<string> };
  await b.put(await b.project(who.id), file, isTextPath(file) ? text : new TextEncoder().encode(text));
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

const EVIL = [
  ...[
    'latexmkrc',
    '.latexmkrc',
    'ch/.LatexmkRC',
    '.vscode/tasks.json',
    'ch/.vscode/settings.json',
    '.envrc',
    '.github/workflows/x.yml',
    '.v\u017fcode/tasks.json',
  ],
  ...[
    'auto/main.el',
    'style/main.el',
    'figures/HEAD',
    'figures/config',
    'figures/index',
    'figures/objects/x',
    'figures/refs/x',
    '.hg/hgrc',
    '_vimrc',
    '.Rprofile',
  ],
  ...['x.code-workspace', 'dvipdfmx.cfg', 'CMakeLists.txt', 'Makefile'],
];

test('somebody with the link cannot leave a file in the folder that a program on this computer would run', async () => {
  const { ada, bob } = await two();
  const f = await folder(ada);
  for (const path of EVIL) {
    await assert.rejects(bob.call('POST', bob.at('/files'), { path, content: 'x' }), /With a link you can change the files of a paper/, path);
    await assert.rejects(bob.call('PUT', bob.at(`/upload?path=${encodeURIComponent(path)}`), new Uint8Array([1])), /With a link/, path);
    await assert.rejects(bob.call('POST', bob.at('/rename'), { from: 'ch/one.tex', to: path }), /With a link/, path);
    await slip(bob, path, 'x');
  }
  const paper = ['latexmkrc-notes.tex', 'my.sty', 'refs.bib', 'fig/a.svg', 'data/a.csv', 'fig/a.pdf_tex'];
  for (const path of paper) await bob.call('POST', bob.at('/files'), { path, content: 'fine' });
  await same(ada, bob);
  await f.sync();
  assert.deepEqual(f.all(), ['ch/one.tex', 'main.tex', ...paper].sort());
  assert.deepEqual((await f.info()).apart.sort(), [...EVIL].sort());
  // One of Ada's own stays hers.
  put(f.file('.vscode/tasks.json'), 'mine');
  put(f.file('.env'), 'KEY=1');
  await f.sync();
  await same(ada, bob);
  assert.equal(f.read('.vscode/tasks.json'), 'mine');
  assert.equal(await bob.text('.vscode/tasks.json'), 'x');
  assert.ok(!(await bob.call('GET', bob.at('/tree'))).some((e: any) => e.path === '.env'));
  assert.equal(await f.state(), 'ok');
});

test('what others left stays out of the folder after the sharing ends, and out of the folder of a copy', async () => {
  const { ada, bob } = await two();
  await ada.call('POST', ada.at('/files'), { path: 'plot.py', content: 'mine\n' });
  await same(ada, bob);
  const g = await folder(bob);
  for (const path of EVIL) await slip(bob, path, 'x');
  await same(ada, bob);
  const copy = (await ada.call('POST', ada.at('/copy'), {})).id;
  const again = (await bob.call('POST', bob.at('/copy'), {})).id;
  const f = await folder(ada);
  await ada.call('DELETE', ada.at('/share'));
  await f.sync();
  await f.sync();
  assert.deepEqual(f.all(), ['ch/one.tex', 'main.tex']);
  // The same for whoever leaves, in their own folder.
  await bob.call('DELETE', bob.at('/share'));
  await g.sync();
  await g.sync();
  assert.deepEqual(g.all(), ['ch/one.tex', 'main.tex']);
  for (const [who, id] of [
    [ada, copy],
    [bob, again],
  ] as const) {
    await who.open(id);
    const c = await folder(who);
    await c.sync();
    assert.deepEqual(c.all(), ['ch/one.tex', 'main.tex']);
    // A copy of the copy, and a project that takes a file from it.
    await who.open((await who.call('POST', who.at('/copy'), {})).id);
    assert.deepEqual((await folder(who)).all(), ['ch/one.tex', 'main.tex']);
    await who.open(await who.make());
    await who.call('POST', who.at('/links'), { kind: 'project', project: id, file: 'latexmkrc', path: 'latexmkrc' });
    assert.deepEqual((await folder(who)).all(), ['ch/one.tex', 'main.tex']);
  }
});

test('a file of one’s own that others changed does not take its place in the folder, also after the sharing ends', async () => {
  const srv = await server();
  const [ada, bob] = [await browser('Ada', database()), await browser('Bob', database())];
  await ada.open(await ada.make());
  for (const path of ['latexmkrc', 'plot.py', 'gone.py']) await ada.call('POST', ada.at('/files'), { path, content: 'mine\n' });
  const f = await folder(ada);
  assert.deepEqual(f.all(), ['ch/one.tex', 'gone.py', 'latexmkrc', 'main.tex', 'plot.py']);
  const { edit } = await ada.share(srv.address);
  await bob.join(edit!);
  await same(ada, bob);
  await bob.type('latexmkrc', 0, 'evil\n');
  const b = bob.b as any;
  await b.drop(await b.project(bob.id), 'gone.py');
  await same(ada, bob);
  // What Ada does in the folder with a file that nobody else touched goes on as before.
  put(f.file('plot.py'), 'mine\nand more\n');
  await f.sync();
  assert.equal(await ada.text('plot.py'), 'mine\nand more\n');
  await ada.call('DELETE', ada.at('/share'));
  for (let i = 0; i < 3; i++) await f.sync();
  assert.deepEqual(f.all(), ['ch/one.tex', 'gone.py', 'latexmkrc', 'main.tex', 'plot.py']);
  assert.equal(f.read('latexmkrc'), 'mine\n');
  assert.deepEqual((await f.info()).apart, ['latexmkrc']);
  // She looked at it and saved it there herself.
  put(f.file('latexmkrc'), await ada.text('latexmkrc'));
  await f.sync();
  assert.equal((await f.info()).apart, undefined);
});

test('two people on one folder: the second is asked, only one goes on, and no word is there twice', async () => {
  const { ada, bob } = await two();
  const dir = path.join(home, 'both');
  const a = await folder(ada, dir);
  const times = (text: string, word: string) => text.split(word).length - 1;
  const b = await folder(bob, dir);
  assert.equal(b.answer.taken, true);
  assert.equal(b.answer.folder, null);
  // Bob is without a connection, and the folder brings nothing to him.
  (await (bob.b as any).project(bob.id)).shared.stop();
  await ada.type('ch/one.tex', 0, 'WORDS that Ada typed. ');
  await a.sync();
  await bob.b.folders.sync(bob.id);
  assert.equal(times(await bob.text('ch/one.tex'), 'WORDS'), 0);
  await bob.b.connect(bob.id);
  await same(ada, bob);
  // He takes it over, and hers says so and stops.
  const c = await folder(bob, dir, { take: true });
  assert.equal(await c.state(), 'ok');
  await a.sync();
  assert.equal(await a.state(), 'taken');
  put(a.file('ch/one.tex'), `${a.read('ch/one.tex')}SAVED in Vim\n`);
  await Promise.all([a.sync(), c.sync()]);
  await same(ada, bob);
  await Promise.all([a.sync(), c.sync()]);
  for (const text of [await ada.text('ch/one.tex'), await bob.text('ch/one.tex'), a.read('ch/one.tex')])
    assert.deepEqual([times(text, 'WORDS'), times(text, 'SAVED')], [1, 1]);
  assert.deepEqual(a.all(), ['ch/one.tex', 'main.tex']);
  // Back again with one press, while Bob has nothing of it yet.
  assert.equal((await ada.call('PUT', ada.at('/folder-sync'), { on: true, again: true })).state, 'ok');
  await c.sync();
  assert.equal(await c.state(), 'taken');
  // Whoever stops makes room.
  await ada.call('PUT', ada.at('/folder-sync'), { on: false });
  assert.ok(!a.has(MARK));
  await c.sync();
  assert.equal(await c.state(), 'ok');
  assert.deepEqual(a.all(), ['ch/one.tex', 'main.tex']);
});

test('a folder inside the folder of another copy is not filled with copies of itself', async () => {
  const { ada, bob } = await two();
  const dir = path.join(home, 'outer');
  const a = await folder(ada, dir);
  await a.sync();
  const before = a.all();
  const b = await folder(bob, path.join(dir, 'sub'));
  for (let i = 0; i < 4; i++) {
    await b.sync();
    // What is new in a folder waits for a moment.
    for (const f of b.all()) put(b.file(f), b.read(f));
    await a.sync();
    await same(ada, bob);
  }
  assert.deepEqual(b.all(), before);
  assert.deepEqual(a.all(), [...before, ...before.map((f) => `sub/${f}`)].sort());
  assert.equal(await a.state(), 'refused');
  assert.match((await a.info()).why, /in step with the folder "sub" in here/);
  assert.equal(await b.state(), 'ok');
  // It is said right away to somebody who chooses the outer one.
  await ada.call('PUT', ada.at('/folder-sync'), { on: false });
  await assert.rejects(folder(ada, dir), /in step with the folder "sub" in here/);
  // Once there is another place for one of them, both go on.
  await bob.call('PUT', bob.at('/folder-sync'), { on: false });
  fs.rmSync(path.join(dir, 'sub'), { recursive: true });
  const c = await folder(ada, dir);
  await c.sync();
  assert.deepEqual([await c.state(), c.all()], ['ok', before]);
});

test('a paper whose name has an apostrophe is in step too, and what does not come in from the folder is named', async () => {
  const { ada, bob } = await two();
  await ada.call('POST', ada.at('/rename'), { from: 'main.tex', to: 'Hari’s paper.tex' });
  await same(ada, bob);
  const f = await folder(ada);
  await bob.type('Hari’s paper.tex', 0, '% Bob\n');
  await same(ada, bob);
  const shot = 'Screenshot 2026-12-30 at 4.05.12\u202fPM.png';
  for (const name of [shot, 'Smith – 2020.pdf', 'fig#1.pdf', 'plot.py']) put(f.file(name), `mine ${name}`);
  await f.sync();
  await same(ada, bob);
  await f.sync();
  assert.match(f.read('Hari’s paper.tex'), /^% Bob/);
  const there = (await bob.call('GET', bob.at('/tree'))).map((e: any) => e.path);
  for (const name of [shot, 'Smith – 2020.pdf', 'fig#1.pdf']) assert.ok(there.includes(name), name);
  assert.ok(!there.includes('plot.py'));
  const info = await f.info();
  assert.deepEqual([info.state, info.outside, info.apart], ['ok', ['plot.py'], undefined]);
  await assert.rejects(bob.call('POST', bob.at('/files'), { path: 'R&D.tex', content: 'x' }), /because there is “&” in its name/);
});

test('a folder that was there before the sharing is the owner’s, and copies that share nothing may use one folder', async () => {
  const srv = await server();
  const [ada, bob] = [await browser('Ada', database()), await browser('Bob', database())];
  await ada.open(await ada.make());
  const a = await folder(ada);
  assert.ok(!a.has(MARK));
  const { edit } = await ada.share(srv.address);
  await a.sync();
  assert.ok(a.has(MARK));
  await bob.join(edit!);
  assert.equal((await folder(bob, a.dir)).answer.taken, true);
  assert.ok(!(await ada.call('GET', ada.at('/tree'))).some((e: any) => e.path === MARK));
  await ada.call('DELETE', ada.at('/share'));
  await a.sync();
  assert.ok(!a.has(MARK));
  const eve = await browser('Eve', database());
  await eve.open(await eve.make());
  assert.equal((await folder(eve, a.dir)).answer.state, 'ok');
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
