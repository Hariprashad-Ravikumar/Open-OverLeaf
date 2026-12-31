/** Folder sync on somebody's own computer, with any folder, and what must never happen to their text there. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { client, signedIn, startServer, tempDirSync, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let me: Client;
const home = tempDirSync('ool-home-');
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf8');
let tick = 0;
/** Writes as something that was done with it a while ago. */
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() - 1e7 + ++tick * 1000);
  fs.utimesSync(file, t, t);
};
const files = (dir: string) =>
  Object.fromEntries(
    (fs.readdirSync(dir, { recursive: true }) as string[])
      .map((f) => f.split(path.sep).join('/'))
      .filter((f) => !f.startsWith('.git/') && fs.statSync(path.join(dir, f)).isFile())
      .sort()
      .map((f) => [f, read(dir, f)]),
  );

async function paper(name: string) {
  const { id } = await me.call('POST', '/api/projects', { name, template: 'blank' });
  const at = `/api/projects/${id}`;
  return {
    id: id as string,
    at,
    dir: path.join(srv.config.dataDir, 'projects', id),
    use: (folder: string, sure?: boolean) => me.call('PUT', `${at}/folder-sync`, { on: true, path: folder, sure }),
    sync: () => srv.core.folders.sync(id),
    info: async () => (await me.call('GET', at)).folderSync,
    doc: async (rel = 'main.tex') => srv.core.docs.get(id, (await me.call('GET', `${at}/doc?path=${rel}`)).docId)!,
    history: async () => ((await me.call('GET', `${at}/history`)) as { message: string }[]).map((v) => v.message),
  };
}

before(async () => {
  srv = await startServer({ singleUser: true, localGit: true, dataDir: path.join(home, 'data') });
  srv.core.folders.stop();
  me = client(srv.base);
});
after(() => srv.stop());

test('a folder of one’s own: made when it is not there, and in step from then on', async () => {
  const p = await paper('One');
  assert.deepEqual(await p.info(), { available: true, anywhere: true, shared: false, folder: null });
  const folder = path.join(home, 'papers', 'one');
  const r = await p.use(folder);
  assert.equal(r.folder, folder);
  assert.equal(r.state, 'ok');
  assert.equal(read(folder, 'main.tex'), read(p.dir, 'main.tex'));
  const doc = await p.doc();
  put(path.join(folder, 'main.tex'), `${read(folder, 'main.tex')}% from Vim\n`);
  await p.sync();
  assert.match(doc.text.toString(), /% from Vim\n$/);
  const off = await me.call('PUT', `${p.at}/folder-sync`, { on: false });
  assert.equal(off.folder, null);
  put(path.join(folder, 'main.tex'), 'no more');
  await p.sync();
  assert.match(doc.text.toString(), /% from Vim\n$/);
});

test('folders that cannot be used are refused, with the reason', async () => {
  const [a, b] = [await paper('A'), await paper('B')];
  const mine = path.join(home, 'papers', 'a');
  await a.use(mine);
  put(path.join(home, 'file.txt'), 'x');
  fs.symlinkSync(mine, path.join(home, 'link'));
  for (const [folder, why] of [
    ['papers/a', /whole path/],
    ['', /whole path/],
    [mine, /project .*A.* syncs with/],
    [path.join(mine, 'deeper'), /project .*A.* syncs with/],
    [path.join(home, 'papers'), /project .*A.* syncs with/],
    [path.join(home, 'link', 'new'), /project .*A.* syncs with/],
    [path.join(home, 'data'), /its own files/],
    [path.join(home, 'data', 'projects', b.id), /its own files/],
    [home, /its own files/],
    [path.join(home, 'file.txt'), /That is a file/],
    [path.join(home, 'file.txt', 'x'), /cannot be made|That is a file|cannot be used/],
  ] as const)
    await assert.rejects(b.use(folder), why, folder);
  assert.equal((await b.info()).folder, null);
});

test('a folder with files in it asks first, and nothing in it is lost', async () => {
  const p = await paper('Full');
  const folder = path.join(home, 'full');
  put(path.join(folder, 'main.tex'), 'my own main\n');
  put(path.join(folder, 'notes.txt'), 'my notes\n');
  put(path.join(folder, 'main.aux'), 'left behind');
  put(path.join(folder, 'node_modules/x/index.js'), 'x');
  const mine = read(p.dir, 'main.tex');
  const asked = await p.use(folder);
  assert.deepEqual([asked.files, asked.folder], [2, null]);
  assert.equal(read(folder, 'main.tex'), 'my own main\n');
  await p.use(folder, true);
  const now = files(folder);
  const copy = Object.keys(now).find((f) => /^main \(from folder .*\)\.tex$/.test(f))!;
  assert.deepEqual(now, { 'main.tex': mine, [copy]: 'my own main\n', 'notes.txt': 'my notes\n', 'main.aux': 'left behind', 'node_modules/x/index.js': 'x' });
  assert.deepEqual(Object.keys(files(p.dir)), [copy, 'main.tex', 'notes.txt']);
});

test('only on a computer that is one person’s own, and never for others', async () => {
  const other = await startServer();
  try {
    const c = await signedIn(other.base, 'ada');
    const { id } = await c.call('POST', '/api/projects', { name: 'P', template: 'blank' });
    await assert.rejects(c.call('PUT', `/api/projects/${id}/folder-sync`, { on: true, path: path.join(home, 'x') }), /Folder sync is off/);
    assert.ok(!fs.existsSync(path.join(home, 'x')));
  } finally {
    await other.stop();
  }
});

test('an unplugged disk: nothing is deleted, nothing is written in its place, and its old files are not taken for new ones', async () => {
  const p = await paper('Disk');
  const disk = path.join(home, 'disk');
  const folder = path.join(disk, 'paper');
  fs.mkdirSync(disk);
  await p.use(folder);
  const doc = await p.doc();
  fs.renameSync(disk, `${disk}-away`);
  doc.text.insert(0, '% typed without the disk\n');
  await p.sync();
  assert.equal((await p.info()).state, 'gone');
  assert.ok(!fs.existsSync(disk));
  // Someone goes on writing on the disk, at another computer.
  put(path.join(`${disk}-away`, 'paper', 'main.tex'), `${read(`${disk}-away`, 'paper', 'main.tex')}% typed elsewhere\n`);
  fs.renameSync(`${disk}-away`, disk);
  await p.sync();
  assert.equal((await p.info()).state, 'ok');
  for (const text of [doc.text.toString(), read(folder, 'main.tex')]) {
    assert.match(text, /^% typed without the disk\n/);
    assert.match(text, /% typed elsewhere\n$/);
  }

  // The folder alone is gone, so it is written again. Then the old one comes back, with files from before.
  fs.renameSync(folder, `${folder}-away`);
  await p.sync();
  doc.text.insert(0, '% newest\n');
  put(path.join(folder, 'new.tex'), 'made in the meantime\n');
  await p.sync();
  fs.renameSync(folder, `${folder}-second`);
  put(path.join(`${folder}-away`, 'main.tex'), `${read(`${folder}-away`, 'main.tex')}% and elsewhere again\n`);
  fs.renameSync(`${folder}-away`, folder);
  await p.sync();
  await p.sync();
  for (const text of [doc.text.toString(), read(folder, 'main.tex')]) {
    assert.match(text, /^% newest\n% typed without the disk\n/);
    assert.match(text, /% and elsewhere again\n$/);
  }
  assert.equal(read(folder, 'new.tex'), 'made in the meantime\n');
  assert.equal(read(p.dir, 'new.tex'), 'made in the meantime\n');

  // A place where a disk was mounted stays behind as an empty folder.
  for (const f of fs.readdirSync(folder)) fs.rmSync(path.join(folder, f), { recursive: true });
  await p.sync();
  assert.ok(read(p.dir, 'main.tex').length > 10);
  assert.equal(read(folder, 'main.tex'), read(p.dir, 'main.tex'));
});

test('what cannot be read or is a link does not count as deleted', { skip: process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const p = await paper('Closed');
  const folder = path.join(home, 'closed');
  await me.call('PUT', `${p.at}/upload?path=parts/one.tex`, 'one\n', true);
  await me.call('PUT', `${p.at}/upload?path=two.tex`, 'two\n', true);
  await p.use(folder);
  fs.chmodSync(path.join(folder, 'parts'), 0o000);
  fs.chmodSync(path.join(folder, 'two.tex'), 0o000);
  try {
    await p.sync();
    await p.sync();
    assert.equal(read(p.dir, 'parts/one.tex'), 'one\n');
    assert.equal(read(p.dir, 'two.tex'), 'two\n');
  } finally {
    fs.chmodSync(path.join(folder, 'parts'), 0o755);
    fs.chmodSync(path.join(folder, 'two.tex'), 0o644);
  }
});

test('a link in the folder is left alone, and so is the file it stands for', async () => {
  const p = await paper('Link');
  const folder = path.join(home, 'linked');
  await me.call('PUT', `${p.at}/upload?path=refs.bib`, '@book{a}\n', true);
  await p.use(folder);
  put(path.join(home, 'secret.bib'), 'elsewhere\n');
  fs.rmSync(path.join(folder, 'refs.bib'));
  fs.symlinkSync(path.join(home, 'secret.bib'), path.join(folder, 'refs.bib'));
  await p.sync();
  (await p.doc('refs.bib')).text.insert(0, '% typed\n');
  await p.sync();
  assert.equal(read(p.dir, 'refs.bib'), '% typed\n@book{a}\n');
  assert.equal(read(home, 'secret.bib'), 'elsewhere\n');
});

test('a file that an editor has just emptied waits, so nobody’s text and comments go for a moment', async () => {
  const p = await paper('Moment');
  const folder = path.join(home, 'moment');
  await p.use(folder);
  const doc = await p.doc();
  const text = doc.text.toString();
  fs.writeFileSync(path.join(folder, 'main.tex'), '');
  await p.sync();
  assert.equal(doc.text.toString(), text);
  fs.writeFileSync(path.join(folder, 'main.tex'), `${text}% saved\n`);
  await p.sync();
  await p.sync();
  assert.equal(doc.text.toString(), `${text}% saved\n`);
  // A clock that runs ahead only costs a round.
  put(path.join(folder, 'main.tex'), `${text}% from tomorrow\n`);
  const t = new Date(Date.now() + 9e7);
  fs.utimesSync(path.join(folder, 'main.tex'), t, t);
  await p.sync();
  await p.sync();
  assert.equal(doc.text.toString(), `${text}% from tomorrow\n`);
});

test('a renamed folder keeps the comments, the open file and the main document', async () => {
  const p = await paper('Rename');
  const folder = path.join(home, 'rename');
  for (let i = 0; i < 300; i++) put(path.join(p.dir, 'parts', `p${i}.tex`), `Part ${i} of it.\n`);
  await p.use(folder);
  await me.call('PATCH', p.at, { mainFile: 'parts/p7.tex' });
  const doc = await p.doc('parts/p7.tex');
  await me.call('POST', `${p.at}/comments`, { file: 'parts/p7.tex', body: 'Really?', quote: 'Part 7', anchor: '{}' });
  fs.renameSync(path.join(folder, 'parts'), path.join(folder, 'chapters'));
  await p.sync();
  assert.equal(fs.readdirSync(path.join(p.dir, 'chapters')).length, 300);
  assert.ok(!fs.existsSync(path.join(p.dir, 'parts')));
  assert.equal(doc.relPath, 'chapters/p7.tex');
  const info = await me.call('GET', p.at);
  assert.equal(info.mainFile, 'chapters/p7.tex');
  const row = srv.db.prepare('SELECT file FROM comments WHERE project_id = ?').get(p.id) as { file: string };
  assert.equal(row.file, 'chapters/p7.tex');
  assert.deepEqual((await p.sync()).in, []);
});

test('a file deleted in the folder is in History, with what was typed last', async () => {
  const p = await paper('Deleted');
  const folder = path.join(home, 'deleted');
  await me.call('PUT', `${p.at}/upload?path=gone.tex`, 'words\n', true);
  await p.use(folder);
  fs.rmSync(path.join(folder, 'gone.tex'));
  await p.sync();
  assert.ok(!fs.existsSync(path.join(p.dir, 'gone.tex')));
  assert.ok((await p.history()).includes('Before changes from the synced folder'));
});

test('a file named like a folder stops nobody else’s, and the dialog says which', async () => {
  const p = await paper('Clash');
  const folder = path.join(home, 'clash');
  await p.use(folder);
  await me.call('PUT', `${p.at}/upload?path=x`, 'a file\n', true);
  put(path.join(folder, 'x', 'y.tex'), 'in a folder\n');
  put(path.join(folder, 'z.tex'), 'and another\n');
  await p.sync();
  assert.equal(read(p.dir, 'z.tex'), 'and another\n');
  assert.equal(read(p.dir, 'x'), 'a file\n');
  assert.equal(read(folder, 'x', 'y.tex'), 'in a folder\n');
  const info = await p.info();
  assert.equal(info.state, 'refused');
  assert.match(info.why, /^x.*A file and a folder have the same name/);
});

test('two weeks in ten seconds: whatever both sides do, no word is lost', async () => {
  let seed = Number(process.env.SEED ?? 5);
  const below = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const p = await paper('Soak');
  const folder = path.join(home, 'soak');
  for (const f of ['one.tex', 'two.tex', 'sub/three.tex'])
    await me.call('PUT', `${p.at}/upload?path=${f}`, Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(''), true);
  await p.use(folder);
  const words = new Set<string>();
  const drop = (text: string) => [...text.matchAll(/word\d+/g)].forEach((m) => words.delete(m[0]));
  const texOf = (dir: string) => Object.keys(files(dir)).filter((f) => f.endsWith('.tex'));
  const some = (list: string[]) => list[below(list.length)];
  for (let round = 0; round < 150; round++) {
    let running: Promise<unknown> | null = null;
    for (let k = below(4); k >= 0; k--) {
      const word = `word${round}x${k}`.replace('x', '000');
      const what = below(12);
      if (what < 5) {
        const doc = await p.doc(encodeURIComponent(some(texOf(p.dir))));
        const starts = [0, ...[...doc.text.toString().matchAll(/\n/g)].map((m) => m.index + 1)];
        doc.text.insert(starts[below(starts.length)], `${word}\n`);
        words.add(word);
      } else if (what < 10 && fs.existsSync(folder)) {
        const list = texOf(folder);
        if (!list.length) continue;
        const f = path.join(folder, some(list));
        const lines = read(f).split('\n');
        lines.splice(below(lines.length), 0, word);
        put(f, lines.join('\n'));
        words.add(word);
      } else if (what === 10 && fs.existsSync(folder)) {
        const list = texOf(folder);
        if (list.length > 2) {
          const f = some(list);
          if (below(4)) fs.renameSync(path.join(folder, f), path.join(folder, `moved ${round} ${k}.tex`));
          else {
            drop(read(folder, f));
            fs.rmSync(path.join(folder, f));
          }
        }
      } else if (what === 11 && below(3) === 0) {
        const list = texOf(p.dir);
        if (list.length > 2) {
          const f = some(list);
          srv.core.docs.flushProject(p.id);
          drop(read(p.dir, f));
          srv.core.remove(p.id, srv.core.user(srv.core.project(p.id).owner_id)!, f);
        }
      }
      if (below(3) === 0) running ??= p.sync();
      if (below(4) === 0) await new Promise((r) => setTimeout(r, below(4)));
    }
    await running;
    if (round % 40 === 39) {
      fs.renameSync(folder, `${folder}-away`);
      await p.sync();
      fs.rmSync(folder, { recursive: true });
      fs.renameSync(`${folder}-away`, folder);
    }
  }
  for (let i = 0; i < 4; i++) await p.sync();
  const [a, b] = [files(p.dir), files(folder)];
  assert.deepEqual(a, b);
  const all = Object.values(a).join('\n');
  assert.deepEqual(
    [...words].filter((w) => !all.includes(w)),
    [],
  );
  assert.ok(words.size > 25, `${words.size} words`);
});
