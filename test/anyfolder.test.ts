/** Folder sync on somebody's own computer, with any folder, and what must never happen to their text there. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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
    /** Everything that any version holds. */
    versions: () => {
      const git = (...args: string[]) => spawnSync('git', ['-C', path.join(srv.config.dataDir, 'projects', id), ...args], { maxBuffer: 1e9 }).stdout.toString();
      const all = git('rev-list', '--all', '--objects')
        .split('\n')
        .filter((l) => /\.\w+$/.test(l));
      return all.map((l) => git('cat-file', 'blob', l.slice(0, 40))).join('\n');
    },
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

test('text that goes because of the folder is in History first: an older file, an old buffer, an empty file, a file that git ignores', async (t) => {
  const p = await paper('Older');
  const folder = path.join(home, 'older');
  await me.call('PUT', `${p.at}/upload?path=.gitignore`, '*.txt\n', true);
  await me.call('PUT', `${p.at}/upload?path=notes.txt`, 'notes\n', true);
  await p.use(folder);
  const said: string[] = [];
  const { emit, online } = srv.core.events;
  let open = true;
  srv.core.events.online = () => (open ? [{ id: 'x', name: 'x', color: '' }] : []);
  srv.core.events.emit = (id, e) => (e.type === 'notice' && said.push(e.text as string), emit.call(srv.core.events, id, e));
  t.after(() => Object.assign(srv.core.events, { emit, online }));
  let n = 0;
  for (const file of ['main.tex', 'notes.txt']) {
    const doc = await p.doc(file);
    for (const back of [(was: string) => was, (was: string) => `${was}% a line from nano\n`, () => '']) {
      const was = read(folder, file);
      const words = `% PRECIOUS${++n}\n`;
      doc.text.insert(0, words);
      await p.sync();
      assert.ok(read(folder, file).startsWith(words));
      put(path.join(folder, file), back(was));
      await p.sync();
      assert.equal(doc.text.toString(), back(was));
      assert.ok(p.versions().includes(words), `${words} is in a version`);
      assert.match(said.at(-1)!, new RegExp(`The folder replaced text in ${file.replace('.', '\\.')}`));
      assert.equal(said.length, n);
    }
  }
  // Nobody has the project open. They hear of it when they come back.
  open = false;
  put(path.join(folder, 'other.tex'), 'other\n');
  await p.sync();
  fs.rmSync(path.join(folder, 'other.tex'));
  await p.sync();
  assert.equal(said.length, n);
  open = true;
  await p.sync();
  await p.sync();
  assert.deepEqual(said.slice(n), ['other.tex is gone from the folder and so from the project too. History still has it.']);
});

test('other files in the place of the project’s: nothing is deleted, and people are asked', async () => {
  for (const [i, there] of [['holiday.txt'], ['main.tex', 'letter.tex']].entries()) {
    const p = await paper(`Place${i}`);
    const folder = path.join(home, `place${i}`);
    for (const f of ['a.tex', 'ch/b.tex']) await me.call('PUT', `${p.at}/upload?path=${f}`, `${f}\n`, true);
    await p.use(folder);
    const mine = files(p.dir);
    fs.renameSync(folder, `${folder}-away`);
    for (const f of there) put(path.join(folder, f), 'of someone else\n');
    await p.sync();
    await p.sync();
    assert.equal((await p.info()).state, 'empty');
    assert.deepEqual(files(p.dir), mine);
    assert.deepEqual(Object.keys(files(folder)), there.toSorted());
    // The right one is back.
    fs.renameSync(folder, `${folder}-other`);
    fs.renameSync(`${folder}-away`, folder);
    await p.sync();
    assert.equal((await p.info()).state, 'ok');
    // And away again, and this time someone says that it is the right one.
    fs.renameSync(folder, `${folder}-away`);
    fs.renameSync(`${folder}-other`, folder);
    await p.sync();
    (await p.doc()).text.insert(0, '% typed meanwhile\n');
    const now = await me.call('PUT', `${p.at}/folder-sync`, { on: true, again: true });
    assert.equal(now.state, 'ok');
    assert.deepEqual(files(folder), files(p.dir));
    assert.equal(read(folder, 'main.tex'), `% typed meanwhile\n${mine['main.tex']}`);
    assert.ok(Object.values(files(folder)).includes('of someone else\n'));
    // Then the old one comes back after all, with work from elsewhere.
    fs.rmSync(folder, { recursive: true });
    fs.renameSync(`${folder}-away`, folder);
    put(path.join(folder, 'a.tex'), 'a.tex\nelsewhere\n');
    await p.sync();
    await p.sync();
    assert.equal(read(folder, 'main.tex'), `% typed meanwhile\n${mine['main.tex']}`);
    assert.equal(read(p.dir, 'a.tex'), 'a.tex\nelsewhere\n');
    assert.deepEqual(files(folder), files(p.dir));
  }
});

test('a folder that was put in place of the other one, with some of the files: what it lacks is written there', async () => {
  const p = await paper('Copy');
  const folder = path.join(home, 'copy');
  await me.call('PUT', `${p.at}/upload?path=a.tex`, 'a\n', true);
  await p.use(folder);
  fs.mkdirSync(`${folder}-new`);
  fs.copyFileSync(path.join(folder, 'main.tex'), path.join(`${folder}-new`, 'main.tex'));
  fs.renameSync(folder, `${folder}-old`);
  fs.renameSync(`${folder}-new`, folder);
  await p.sync();
  assert.deepEqual(files(folder), files(p.dir));
  assert.ok(fs.existsSync(path.join(p.dir, 'a.tex')));
  // From now on it is this one, and what is deleted there is deleted.
  fs.rmSync(path.join(folder, 'a.tex'));
  await p.sync();
  assert.ok(!fs.existsSync(path.join(p.dir, 'a.tex')));
});

/** A request as a program in front of the server would pass it on, or a browser at this computer sends it. */
const ask = (to: { port: number }, method: string, url: string, headers: Record<string, string>, body: unknown) =>
  new Promise<{ status: number; text: string }>((done, no) => {
    const r = http.request({
      host: '127.0.0.1',
      port: to.port,
      method,
      path: url,
      headers: { 'x-open-overleaf': '1', 'content-type': 'application/json', ...headers },
    });
    r.on('response', (a) => {
      let text = '';
      a.on('data', (d) => (text += d)).on('end', () => done({ status: a.statusCode!, text }));
    });
    r.on('error', no).end(JSON.stringify(body));
  });

test('only someone at this computer chooses a folder of it, or a git folder', async () => {
  const p = await paper('Outside');
  const folder = path.join(home, 'private');
  put(path.join(folder, 'letter.txt'), 'private\n');
  spawnSync('git', ['init', '-q', path.join(home, 'repo')]);
  const own = `localhost:${srv.port}`;
  const outside: Record<string, string>[] = [
    { host: '203.0.113.7' },
    { host: '192.168.1.20:3210' },
    { host: own, 'x-forwarded-for': '203.0.113.9' },
    { host: own, forwarded: 'for=203.0.113.9' },
    { host: own, via: '1.1 proxy' },
    { host: own, 'x-real-ip': '203.0.113.9' },
    { host: own, 'cf-connecting-ip': '203.0.113.9' },
    { host: own, origin: 'https://paper.example.org' },
    { host: own, origin: 'null' },
  ];
  for (const headers of outside) {
    const what = JSON.stringify(headers);
    const to = (method: string, url: string, body: unknown) => ask(srv, method, url, headers, body);
    const r = await to('PUT', `${p.at}/folder-sync`, { on: true, sure: true, path: folder });
    assert.deepEqual([r.status, /at the computer where/.test(r.text)], [403, true], what);
    for (const url of [path.join(home, 'repo'), ` ${path.join(home, 'repo')}`, `file://${home}/repo`]) {
      assert.equal((await to('POST', '/api/projects/import-git', { url })).status, 403, what);
      assert.equal((await to('POST', `${p.at}/sync/link`, { remote: url })).status, 403, what);
    }
  }
  assert.equal((await p.info()).folder, null);
  for (const host of [own, `127.0.0.1:${srv.port}`, '[::1]:3210', '127.9.9.9'])
    assert.equal((await ask(srv, 'PUT', `${p.at}/folder-sync`, { host, origin: `http://${host}` }, { on: true, path: folder })).status, 200, host);
  assert.equal((await ask(srv, 'POST', '/api/projects/import-git', { host: own }, { url: path.join(home, 'repo') })).status, 200);
});

test('a server that others reach never lets a project have any folder', async () => {
  for (const extra of [
    { hosts: ['paper.example.org'] },
    { host: '0.0.0.0', localGit: true, localGitForAll: true },
    { singleUser: false, localGit: true },
    { anyFolder: false },
  ]) {
    const other = await startServer({ singleUser: true, ...extra });
    try {
      const c = other.config.singleUser ? client(other.base) : await signedIn(other.base);
      const { id } = await c.call('POST', '/api/projects', { name: 'P', template: 'blank' });
      await assert.rejects(c.call('PUT', `/api/projects/${id}/folder-sync`, { on: true, sure: true, path: path.join(home, 'x') }), /Folder sync is off/);
      assert.equal((await c.call('GET', `/api/projects/${id}`)).folderSync.anywhere, false);
    } finally {
      await other.stop();
    }
  }
});

test('a folder from a time with other settings: the app says that nothing syncs, and leads on', async () => {
  const [dataDir, syncDir] = [tempDirSync(), tempDirSync()];
  const mine = path.join(tempDirSync(), 'mine');
  const run = async <T>(extra: object, work: (c: Client, s: Awaited<ReturnType<typeof startServer>>) => Promise<T>) => {
    const s = await startServer({ singleUser: true, dataDir, ...extra });
    s.core.folders.stop();
    return work(client(s.base), s).finally(() => s.stop());
  };
  const id = await run({ syncDir }, async (c) => {
    const { id } = await c.call('POST', '/api/projects', { name: 'Old', template: 'blank' });
    assert.equal((await c.call('PUT', `/api/projects/${id}/folder-sync`, { on: true })).state, 'ok');
    return id as string;
  });
  const at = `/api/projects/${id}`;
  await run({ syncDir: null }, async (c) => {
    const info = (await c.call('GET', at)).folderSync;
    assert.equal(info.state, 'off');
    assert.match(info.why, /Nothing goes to this folder or comes from it now/);
    // Another one can be chosen at once.
    assert.equal((await c.call('PUT', `${at}/folder-sync`, { on: true, path: mine })).state, 'ok');
  });
  // Now a server that others reach, with a sync folder and without.
  await run({ syncDir, hosts: ['paper.example.org'] }, async (c) => {
    const info = (await c.call('GET', at)).folderSync;
    assert.deepEqual([info.state, info.folder], ['off', mine]);
    assert.notEqual((await c.call('PUT', `${at}/folder-sync`, { on: true })).folder, mine);
    await c.call('PUT', `${at}/folder-sync`, { on: false });
  });
  await run({}, (c) => c.call('PUT', `${at}/folder-sync`, { on: true, sure: true, path: mine }));
  await run({ syncDir: null, hosts: ['paper.example.org'] }, async (c) => {
    assert.equal((await c.call('GET', at)).folderSync.state, 'off');
    assert.equal((await c.call('PUT', `${at}/folder-sync`, { on: false })).folder, null);
  });
  assert.ok(fs.existsSync(path.join(mine, 'main.tex')) && fs.existsSync(path.join(syncDir, 'Old', 'main.tex')));
});

test('old files, old buffers and other disks at random: every word is in the project or in a version', async () => {
  let seed = Number(process.env.SEED ?? 7);
  const below = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const p = await paper(`Back${seed}`);
  const folder = path.join(home, `back${seed}`);
  for (const f of ['one.tex', 'two.tex', 'sub/three.tex'])
    await me.call('PUT', `${p.at}/upload?path=${f}`, Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join(''), true);
  await p.use(folder);
  const words = new Set<string>();
  const texts = (dir: string) => Object.entries(files(dir)).filter(([f]) => f.endsWith('.tex'));
  /** What editors have open, and what a stick held when it was pulled out. */
  const olds: [string, string][] = [];
  const rounds = Number(process.env.ROUNDS ?? 60);
  for (let round = 0; round < rounds; round++) {
    let running: Promise<unknown> | null = null;
    for (let k = below(4); k >= 0; k--) {
      const word = `word${round}q${k}q`;
      const what = below(10);
      const there = texts(folder);
      const [f, text] = there[below(there.length)] ?? ['one.tex', ''];
      if (what < 4) {
        const all = texts(p.dir);
        if (!all.length) continue;
        const doc = await p.doc(encodeURIComponent(all[below(all.length)][0]));
        const starts = [0, ...[...doc.text.toString().matchAll(/\n/g)].map((m) => m.index + 1)];
        doc.text.insert(starts[below(starts.length)], `${word}\n`);
        words.add(word);
      } else if (what < 6) olds.push([f, text]);
      else if (what < 8 && olds.length) {
        const [name, old] = olds[below(olds.length)];
        put(path.join(folder, name), below(2) ? old : `${old}${word}\n`);
      } else if (what === 8) fs.rmSync(path.join(folder, f), { force: true });
      else if (below(3)) put(path.join(folder, f), below(3) ? text.slice(0, below(text.length + 1)) : '');
      else {
        const files = fs.readdirSync(folder);
        for (const g of files) if (below(files.length)) fs.rmSync(path.join(folder, g), { recursive: true });
        put(path.join(folder, 'holiday.txt'), 'x');
      }
      if (below(3) === 0) running ??= p.sync();
      if (below(4) === 0) await new Promise((r) => setTimeout(r, below(4)));
    }
    await running;
    // Words from the folder count from when the project has them.
    for (const [, t] of texts(p.dir)) for (const m of t.matchAll(/word\w+/g)) words.add(m[0]);
    if (below(8) === 0 && (await p.info()).state === 'empty') await me.call('PUT', `${p.at}/folder-sync`, { on: true, again: true });
  }
  await p.sync();
  srv.core.docs.flushProject(p.id);
  const all = `${texts(p.dir)
    .map(([, t]) => t)
    .join('\n')}\n${p.versions()}`;
  assert.deepEqual(
    [...words].filter((w) => !all.includes(w)),
    [],
  );
  assert.ok(words.size > 25, `${words.size} words`);
});
