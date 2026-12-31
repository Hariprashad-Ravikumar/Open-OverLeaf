/** Folder sync in the edition without a server, with a real folder behind stand-ins for the browser's handles. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type * as Y from 'yjs';
import { Backend, FileAnswer, type Compiler, type TemplateSource } from '../client/src/local/backend';
import { memoryStore, type Store } from '../client/src/local/store';
import { listChanges } from '../shared/tracking';
import { FolderHandle, type Disk } from './folderhandle.js';
import { tempDirSync } from './helpers.js';

const templates: TemplateSource[] = [
  { id: 'blank', name: 'Blank', description: '', group: 'Papers', main: 'main.tex', files: { 'main.tex': 'one\ntwo\nthree\nfour\n' } },
];
const tex: Compiler = { compile: () => Promise.reject(new Error('Not here')), stop() {} };
const home = tempDirSync('ool-local-');
let n = 0;
let tick = 0;
/** Writes as something that was done with it a while ago. */
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() - 1e7 + ++tick * 1000);
  fs.utimesSync(file, t, t);
};
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf8');
const files = (dir: string) =>
  Object.fromEntries(
    (fs.readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => fs.statSync(path.join(dir, f)).isFile())
      .sort()
      .map((f) => [f.split(path.sep).join('/'), read(dir, f)]),
  );

/** The browser's database, which keeps handles as they are. */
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

async function paper(store = database(), known?: { id: string; dir: string; handle: FolderHandle }) {
  const b = await Backend.start(store, tex, templates, '1');
  b.folders.can = true;
  b.folders.patience = 5;
  const id = known?.id ?? ((await b.handle('POST', '/api/projects', { name: 'Paper', template: 'blank' })) as { id: string }).id;
  const at = `/api/projects/${id}`;
  const dir = known?.dir ?? path.join(home, `f${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const handle = known?.handle ?? new FolderHandle(dir);
  const events: any[] = [];
  b.listen(id, (e) => events.push(e));
  const call = <T = any>(method: string, rest: string, body?: unknown) => b.handle(method, at + rest, body) as Promise<T>;
  // What `hold` does, without its clock.
  (b as unknown as { held: Set<string> }).held.add(id);
  const use = (sure?: boolean, h = handle) => {
    b.folders.picked = h as unknown as FileSystemDirectoryHandle;
    return call('PUT', '/folder-sync', { on: true, sure });
  };
  return {
    b,
    id,
    dir,
    handle,
    disk: handle.disk as Disk,
    events,
    call,
    use,
    store,
    sync: () => b.folders.sync(id),
    info: async () => (await call('GET', '')).folderSync,
    text: async (f: string) => {
      const d = (await call<FileAnswer>('GET', `/raw?path=${encodeURIComponent(f)}`)).data;
      return typeof d === 'string' ? d : new TextDecoder().decode(d);
    },
    names: async () => ((await call('GET', '/tree')) as { path: string; type: string }[]).filter((e) => e.type === 'file').map((e) => e.path),
    doc: (f = 'main.tex') => b.doc(id, f),
  };
}
const typed = (d: Y.Doc) => d.getText('content');
const COPY = /^main \(from folder \d{4}-\d\d-\d\d \d\d\.\d\d\)\.tex$/;

test('each line of the table, with the open text in it', async () => {
  const old = 'one\ntwo\nthree\nfour\n';
  const rows: [string, string | null, string | null, Record<string, string>][] = [
    ['nothing changed', old, old, { 'main.tex': old }],
    ['the same on both sides', 'same\n', 'same\n', { 'main.tex': 'same\n' }],
    ['changed here', 'new\n', old, { 'main.tex': 'new\n' }],
    ['deleted here', null, old, {}],
    ['changed there', old, 'new\n', { 'main.tex': 'new\n' }],
    ['deleted there', old, null, {}],
    ['other lines changed on both sides', 'ONE\ntwo\nthree\nfour\n', 'one\ntwo\nthree\nFOUR\n', { 'main.tex': 'ONE\ntwo\nthree\nFOUR\n' }],
    [
      'the same line changed on both sides',
      'ONE\ntwo\nthree\nfour\n',
      'EIN\ntwo\nthree\nfour\n',
      { 'main.tex': 'ONE\ntwo\nthree\nfour\n', copy: 'EIN\ntwo\nthree\nfour\n' },
    ],
    ['changed here and deleted there', 'new\n', null, { 'main.tex': 'new\n' }],
    ['deleted here and changed there', null, 'new\n', { 'main.tex': 'new\n' }],
  ];
  for (const [what, mine, other, want] of rows) {
    const p = await paper();
    put(path.join(p.dir, 'b.tex'), 'another\n');
    await p.use(true);
    const doc = await p.doc();
    if (mine === null) await p.call('DELETE', '/files?path=main.tex');
    else if (mine !== old) doc.transact(() => (typed(doc).delete(0, typed(doc).length), typed(doc).insert(0, mine)), 'typing');
    if (other === null) fs.rmSync(path.join(p.dir, 'main.tex'));
    else if (other !== old) put(path.join(p.dir, 'main.tex'), other);
    await p.sync();
    const there = files(p.dir);
    const here = Object.fromEntries(await Promise.all((await p.names()).map(async (f) => [f, await p.text(f)])));
    assert.deepEqual(here, there, what);
    delete there['b.tex'];
    assert.deepEqual(Object.fromEntries(Object.entries(there).map(([f, t]) => [COPY.test(f) ? 'copy' : f, t])), want, what);
    if (mine !== null && want['main.tex']) assert.equal(typed(await p.doc()).toString(), want['main.tex'], what);
    if (what === 'deleted there')
      assert.ok(((await p.call('GET', '/history')) as { message: string }[]).some((v) => v.message === 'Before changes from the synced folder'));
    assert.equal((await p.info()).state, 'ok', what);
  }
});

test('all files gone at once: nothing happens here until someone says that it is the right folder', async () => {
  const p = await paper();
  await p.use();
  fs.rmSync(path.join(p.dir, 'main.tex'));
  await p.sync();
  assert.deepEqual(await p.names(), ['main.tex']);
  assert.equal((await p.info()).state, 'empty');
  await p.call('PUT', '/folder-sync', { on: true, again: true });
  assert.equal(read(p.dir, 'main.tex'), 'one\ntwo\nthree\nfour\n');
  assert.equal((await p.info()).state, 'ok');
});

test('an unplugged disk, also in the middle of a round, and work on it elsewhere', async () => {
  const p = await paper();
  put(path.join(p.dir, 'a.tex'), 'a\n');
  put(path.join(p.dir, 'b.tex'), 'b\n');
  await p.use(true);
  const away = `${p.dir}-away`;
  // It goes while the files are being read.
  put(path.join(p.dir, 'a.tex'), 'a\nmore\n');
  p.disk.reading = () => fs.existsSync(p.dir) && fs.renameSync(p.dir, away);
  await p.sync();
  p.disk.reading = () => {};
  await p.sync();
  assert.equal((await p.info()).state, 'gone');
  assert.deepEqual(await p.names(), ['a.tex', 'b.tex', 'main.tex']);
  typed(await p.doc()).insert(0, 'here\n');
  put(path.join(away, 'main.tex'), `${read(away, 'main.tex')}elsewhere\n`);
  fs.renameSync(away, p.dir);
  await p.sync();
  assert.equal((await p.info()).state, 'ok');
  assert.equal(read(p.dir, 'main.tex'), 'here\none\ntwo\nthree\nfour\nelsewhere\n');
  assert.equal(typed(await p.doc()).toString(), read(p.dir, 'main.tex'));
  assert.equal(await p.text('a.tex'), 'a\nmore\n');
});

test('without the permission nothing is read as deleted, and one press goes on', async () => {
  const p = await paper();
  for (const f of ['a', 'b', 'c']) put(path.join(p.dir, `${f}.tex`), `${f}\n`);
  await p.use(true);
  put(path.join(p.dir, 'c.tex'), 'c2\n');
  // Taken away while the round is at work.
  p.disk.reading = () => (p.disk.allowed = 'prompt');
  await p.sync();
  assert.equal((await p.info()).state, 'asks');
  p.disk.reading = () => {};
  await p.sync();
  assert.deepEqual(await p.names(), ['a.tex', 'b.tex', 'c.tex', 'main.tex']);
  assert.equal(await p.b.folders.allow(p.id), true);
  assert.equal((await p.info()).state, 'ok');
  assert.equal(await p.text('c.tex'), 'c2\n');
});

test('a full disk leaves the old file whole, and the rest comes when there is room', async () => {
  const p = await paper();
  await p.use();
  typed(await p.doc()).insert(0, 'new\n');
  await p.call('PUT', '/upload?path=extra.tex', new TextEncoder().encode('extra\n'));
  p.disk.full = true;
  await p.sync();
  assert.deepEqual(files(p.dir), { 'main.tex': 'one\ntwo\nthree\nfour\n' });
  const info = await p.info();
  assert.equal(info.state, 'refused');
  assert.match(info.why, /The disk is full/);
  p.disk.full = false;
  await p.sync();
  assert.deepEqual(files(p.dir), { 'extra.tex': 'extra\n', 'main.tex': 'new\none\ntwo\nthree\nfour\n' });
});

test('a file that changes while it is read, or right before it is written, keeps what was put in', async () => {
  const p = await paper();
  await p.use();
  put(path.join(p.dir, 'main.tex'), 'one\ntwo\nthree\nfour\nfirst\n');
  let once = true;
  p.disk.reading = () => {
    if (once) put(path.join(p.dir, 'main.tex'), 'one\ntwo\nthree\nfour\nfirst\nsecond\n');
    once = false;
  };
  await p.sync();
  assert.deepEqual(await p.names(), ['main.tex']);
  await p.sync();
  assert.equal(await p.text('main.tex'), 'one\ntwo\nthree\nfour\nfirst\nsecond\n');
  // Another program saves between our look and our writing.
  typed(await p.doc()).insert(0, 'here\n');
  let reads = 0;
  p.disk.reading = () => {
    if (++reads === 1) put(path.join(p.dir, 'main.tex'), 'one\ntwo\nthree\nfour\nfirst\nsecond\nthird\n');
  };
  await p.sync();
  p.disk.reading = () => {};
  await p.sync();
  await p.sync();
  assert.equal(await p.text('main.tex'), 'here\none\ntwo\nthree\nfour\nfirst\nsecond\nthird\n');
  assert.deepEqual(files(p.dir), { 'main.tex': 'here\none\ntwo\nthree\nfour\nfirst\nsecond\nthird\n' });
});

test('what is typed during a round stays, and suggestions stay suggestions', async () => {
  const p = await paper();
  await p.use();
  const doc = await p.doc();
  await p.call('PATCH', '', { trackAll: true });
  await p.call('POST', '/replace', { query: 'three', replacement: 'drei', suggest: true });
  put(path.join(p.dir, 'main.tex'), 'one\ntwo\nthree\nfour\nfrom the folder\n');
  let letters = '';
  for (let round = 0; round < 5; round++) {
    let on = true;
    const run = p.sync().finally(() => (on = false));
    while (on) {
      typed(doc).insert(letters.length, 'x');
      letters += 'x';
      await new Promise((r) => setTimeout(r, 1));
    }
    await run;
  }
  await p.sync();
  await p.sync();
  const text = typed(doc).toString();
  assert.ok(text.startsWith(letters) && text.endsWith('from the folder\n'), text);
  assert.equal(read(p.dir, 'main.tex'), text);
  assert.ok(listChanges(doc).length > 0);
  assert.deepEqual(Object.keys(files(p.dir)), ['main.tex']);
});

test('closing the page at any moment, and opening it again, loses nothing', async () => {
  const p = await paper();
  await p.use();
  typed(await p.doc()).insert(0, 'typed\n');
  // The folder has it, and the page closes before its own database does.
  const { save } = p.store;
  let closed = false;
  p.store.save = async (changes) => {
    if (!closed) await save.call(p.store, changes);
  };
  p.disk.closing = () => void (closed = true);
  await p.sync();
  assert.match(read(p.dir, 'main.tex'), /^typed\n/);
  const again = await paper({ ...p.store, save: save.bind(p.store) }, p);
  await again.sync();
  await again.sync();
  assert.match(await again.text('main.tex'), /^typed\n/);
  assert.match(read(p.dir, 'main.tex'), /^typed\n/);
  assert.deepEqual(Object.keys(files(p.dir)), ['main.tex']);
});

test('a tab that does not hold the project leaves the folder alone', async () => {
  const p = await paper();
  await p.use();
  (p.b as unknown as { held: Set<string> }).held.clear();
  put(path.join(p.dir, 'main.tex'), 'changed\n');
  await p.sync();
  assert.equal(await p.text('main.tex'), 'one\ntwo\nthree\nfour\n');
});

test('a folder with files asks first; one of another project is refused; names the browser refuses are said', async () => {
  const p = await paper();
  put(path.join(p.dir, 'main.tex'), 'my own\n');
  put(path.join(p.dir, 'main.log'), 'x');
  put(path.join(p.dir, '.git/config'), 'x');
  assert.equal((await p.use()).files, 1);
  assert.equal((await p.info()).folder, null);
  assert.equal(read(p.dir, 'main.tex'), 'my own\n');
  await p.use(true);
  const copy = Object.keys(files(p.dir)).find((f) => COPY.test(f))!;
  assert.equal(read(p.dir, copy), 'my own\n');
  assert.deepEqual(
    await p.names(),
    [copy, 'main.tex'].sort((a, b) => a.localeCompare(b)),
  );

  const q = await paper(p.store);
  for (const h of [p.handle, new FolderHandle(path.join(p.dir, 'deeper')), new FolderHandle(home)])
    await assert.rejects(q.use(true, h), /Another project syncs/);

  await p.call('POST', '/files', { path: 'what?.tex', content: 'x\n' });
  await p.call('POST', '/files', { path: 'fine.tex', content: 'x\n' });
  await p.sync();
  await p.sync();
  assert.ok(fs.existsSync(path.join(p.dir, 'fine.tex')));
  assert.ok((await p.names()).includes('what?.tex'));
  assert.match((await p.info()).why, /^what\?\.tex is not in step.*does not allow this file name/);
});

test('a renamed folder of 300 files keeps the open text and its comments', async () => {
  const p = await paper();
  for (let i = 0; i < 300; i++) put(path.join(p.dir, 'parts', `p${i}.tex`), `Part ${i}\n`);
  await p.use(true);
  const doc = await p.doc('parts/p7.tex');
  await p.call('POST', '/comments', { file: 'parts/p7.tex', body: 'Really?', quote: 'Part', anchor: '{}' });
  fs.renameSync(path.join(p.dir, 'parts'), path.join(p.dir, 'chapters'));
  await p.sync();
  assert.equal((await p.names()).filter((f) => f.startsWith('chapters/')).length, 300);
  assert.equal((await p.names()).length, 301);
  assert.equal(await p.doc('chapters/p7.tex'), doc);
  assert.equal((await p.call('GET', '/comments'))[0].file, 'chapters/p7.tex');
});

test('a picture and a file over 50 MB', async () => {
  const p = await paper();
  await p.use();
  fs.writeFileSync(path.join(p.dir, 'a.png'), Buffer.from([0xff, 0, 1, 2]));
  fs.writeFileSync(path.join(p.dir, 'big.bin'), '');
  fs.truncateSync(path.join(p.dir, 'big.bin'), 51 * 1024 * 1024);
  await p.sync();
  await p.sync();
  assert.deepEqual(await p.names(), ['a.png', 'main.tex']);
  assert.deepEqual([...((await p.call<FileAnswer>('GET', '/raw?path=a.png')).data as Uint8Array)], [0xff, 0, 1, 2]);
  assert.match((await p.info()).why, /^big\.bin is not in step\. This file is too large/);
});

test('stopping, and deleting the project, leave the folder as it is and nothing in the database', async () => {
  const p = await paper();
  await p.use();
  assert.ok((await p.store.keys('folderbase/')).length);
  await p.call('PUT', '/folder-sync', { on: false });
  assert.deepEqual([await p.store.keys('folderbase/'), await p.store.get(`folder/${p.id}`)], [[], undefined]);
  await p.use(true);
  await p.call('DELETE', '');
  assert.deepEqual([await p.store.keys('folderbase/'), await p.store.get(`folder/${p.id}`)], [[], undefined]);
  assert.deepEqual(files(p.dir), { 'main.tex': 'one\ntwo\nthree\nfour\n' });
});

/** Whether any version in the browser's database holds these words. */
const inHistory = async (p: Awaited<ReturnType<typeof paper>>, words: string) => {
  for (const { sha } of (await p.call('GET', '/history')) as { sha: string }[]) {
    const v = (await p.store.get<{ files: Record<string, string> }>(`version/${p.id}/${sha}`))!;
    for (const name of Object.values(v.files)) {
      const d = await p.store.get<string | Uint8Array>(`blob/${p.id}/${name}`);
      if ((typeof d === 'string' ? d : new TextDecoder().decode(d ?? new Uint8Array())).includes(words)) return true;
    }
  }
  return false;
};

test('text that goes because of the folder is in History first, and people hear of it', async () => {
  const p = await paper();
  put(path.join(p.dir, 'b.tex'), 'b\n');
  await p.use(true);
  const doc = await p.doc();
  let n = 0;
  for (const back of [(was: string) => was, (was: string) => `${was}from nano\n`, () => '']) {
    const was = read(p.dir, 'main.tex');
    const words = `PRECIOUS${++n}\n`;
    typed(doc).insert(0, words);
    await p.sync();
    assert.ok(read(p.dir, 'main.tex').startsWith(words));
    put(path.join(p.dir, 'main.tex'), back(was));
    await p.sync();
    assert.equal(typed(doc).toString(), back(was));
    // Looked for before the answer of History, which would save a version itself.
    const kept = (await p.store.list<{ message: string }>(`version/${p.id}/`)).map(([, v]) => v.message);
    assert.equal(kept.filter((m) => m === 'Before changes from the synced folder').length, n);
    assert.ok(await inHistory(p, words), words);
    const said = p.events.filter((e) => e.type === 'notice').map((e) => e.text);
    assert.equal(said.length, n);
    assert.match(said.at(-1), /The folder replaced text in main\.tex/);
  }
});

test('emptied and written again, and then the old disk comes back: what was written since stays', async () => {
  const p = await paper();
  for (const f of ['a', 'b', 'c']) put(path.join(p.dir, `${f}.tex`), `${f}\n`);
  await p.use(true);
  const away = `${p.dir}-away`;
  fs.renameSync(p.dir, away);
  fs.mkdirSync(p.dir);
  await p.sync();
  assert.equal((await p.info()).state, 'empty');
  await p.call('PUT', '/folder-sync', { on: true, again: true });
  typed(await p.doc()).insert(0, 'PRECIOUS\n');
  await p.call('POST', '/files', { path: 'new.tex', content: 'new\n' });
  await p.sync();
  fs.rmSync(p.dir, { recursive: true });
  put(path.join(away, 'main.tex'), `${read(away, 'main.tex')}elsewhere\n`);
  fs.renameSync(away, p.dir);
  // The page was closed in the meantime.
  const again = await paper(p.store, p);
  await again.sync();
  await again.sync();
  assert.equal(await again.text('main.tex'), 'PRECIOUS\none\ntwo\nthree\nfour\nelsewhere\n');
  assert.equal(read(p.dir, 'main.tex'), 'PRECIOUS\none\ntwo\nthree\nfour\nelsewhere\n');
  assert.deepEqual(Object.keys(files(p.dir)), ['a.tex', 'b.tex', 'c.tex', 'main.tex', 'new.tex']);
  assert.deepEqual(await p.store.keys('folderbefore/'), []);
  assert.equal(await p.store.get(`folderleft/${p.id}`), undefined);
});

test('another folder in the place of this one: nothing is deleted, and people are asked', async () => {
  for (const there of [{ 'holiday.txt': 'x' }, { '.fseventsd/1': 'x' }, { '.stignore': 'x' }, { 'main.tex': 'of someone else\n', 'x.tex': 'x' }]) {
    const p = await paper();
    for (const f of ['a', 'b']) put(path.join(p.dir, `${f}.tex`), `${f}\n`);
    await p.use(true);
    fs.renameSync(p.dir, `${p.dir}-away`);
    for (const [f, t] of Object.entries(there)) put(path.join(p.dir, f), t);
    await p.sync();
    await p.sync();
    const what = JSON.stringify(there);
    assert.equal((await p.info()).state, 'empty', what);
    assert.deepEqual(await p.names(), ['a.tex', 'b.tex', 'main.tex'], what);
    assert.equal(await p.text('main.tex'), 'one\ntwo\nthree\nfour\n', what);
    assert.deepEqual(files(p.dir), there, what);
    fs.renameSync(p.dir, `${p.dir}-other`);
    fs.renameSync(`${p.dir}-away`, p.dir);
    await p.sync();
    assert.equal((await p.info()).state, 'ok', what);
  }
});

test('leftovers stay out, and a name that a project cannot have is said', async () => {
  const p = await paper();
  await p.use();
  for (const f of ['main.dvi', 'main.ps', '_minted-main/a.pygtex', '#main.tex#', '.main.tex.kate-swp', '.~lock.x.odt#', 'main.synctex.gz(busy)'])
    put(path.join(p.dir, f), 'x');
  // Windows reads a backslash as a folder, so such a name can't be had there.
  const odd = process.platform !== 'win32';
  if (odd) put(path.join(p.dir, 'back\\slash.tex'), 'x');
  await p.sync();
  assert.deepEqual(await p.names(), ['main.tex']);
  if (odd) assert.match((await p.info()).why, /^back\\slash\.tex is not in step\. A project cannot have a file with this name/);
});

test('old files, old buffers and other disks at random: every word is in the project or in a version', async () => {
  let seed = Number(process.env.SEED ?? 3);
  const below = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const p = await paper();
  p.b.folders.patience = 1;
  for (const f of ['two', 'sub/three']) put(path.join(p.dir, `${f}.tex`), Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join(''));
  await p.use(true);
  const words = new Set<string>();
  const olds: [string, string][] = [];
  const texts = async () => Promise.all((await p.names()).filter((f) => f.endsWith('.tex')).map(async (f) => [f, await p.text(f)]));
  for (let round = 0; round < Number(process.env.ROUNDS ?? 80); round++) {
    let running: Promise<unknown> | null = null;
    for (let k = below(4); k >= 0; k--) {
      const word = `word${round}q${k}q`;
      const what = below(10);
      const there = Object.entries(files(p.dir)).filter(([f]) => f.endsWith('.tex'));
      const [f, text] = there[below(there.length)] ?? ['main.tex', ''];
      if (what < 4) {
        const all = await texts();
        if (!all.length) continue;
        const doc = await p.doc(all[below(all.length)][0]);
        const starts = [0, ...[...typed(doc).toString().matchAll(/\n/g)].map((m) => m.index + 1)];
        typed(doc).insert(starts[below(starts.length)], `${word}\n`);
        words.add(word);
      } else if (what < 6) olds.push([f, text]);
      else if (what < 8 && olds.length) {
        const [name, old] = olds[below(olds.length)];
        put(path.join(p.dir, name), below(2) ? old : `${old}${word}\n`);
      } else if (what === 8) fs.rmSync(path.join(p.dir, f), { force: true });
      else if (below(3)) put(path.join(p.dir, f), below(3) ? text.slice(0, below(text.length + 1)) : '');
      else {
        const all = fs.readdirSync(p.dir);
        for (const g of all) if (below(all.length)) fs.rmSync(path.join(p.dir, g), { recursive: true });
        put(path.join(p.dir, 'holiday.txt'), 'x');
      }
      if (below(3) === 0) running ??= p.sync();
      if (below(4) === 0) await new Promise((r) => setTimeout(r, below(3)));
    }
    await running;
    for (const [, t] of await texts()) for (const m of t.matchAll(/word\w+/g)) words.add(m[0]);
    if (below(5) === 0 && (await p.info()).state === 'empty') await p.call('PUT', '/folder-sync', { on: true, again: true });
  }
  await p.sync();
  let all = (await texts()).map(([, t]) => t).join('\n');
  const versions = await p.store.list<{ files: Record<string, string> }>(`version/${p.id}/`);
  for (const name of new Set(versions.flatMap(([, v]) => Object.values(v.files)))) all += await p.store.get<string | Uint8Array>(`blob/${p.id}/${name}`);
  assert.deepEqual(
    [...words].filter((w) => !all.includes(w)),
    [],
  );
  assert.ok(words.size > 25, `${words.size} words`);
});
