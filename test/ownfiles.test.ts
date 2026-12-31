/** What stays of a project when git brings in the files of others, and when it can't finish. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { startServer, signedIn, tempDirSync, waitFor, type Client } from './helpers.js';

const run = promisify(execFile);
const root = tempDirSync();
const settings = path.join(root, 'gitconfig');
const was = process.env.GIT_CONFIG_GLOBAL;
/** Runs in the project's folder when git asks for a picture that can't be had. */
const meanwhile = path.join(root, 'meanwhile.sh');
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;

before(async () => {
  // A program that git calls for pictures, and that fails for one of them, as Git LFS does when it can't fetch a file.
  const sh = (f: string) => f.replaceAll('\\', '/');
  const program = path.join(root, 'smudge.sh');
  fs.writeFileSync(meanwhile, '');
  fs.writeFileSync(program, `c=$(cat)\necho "$c"\n[ "$c" != gone ] || { . '${sh(meanwhile)}'; exit 1; }\n`);
  const filter = `[filter "pics"]\n\tclean = cat\n\tsmudge = sh '${sh(program)}'\n\trequired = true\n`;
  fs.writeFileSync(settings, `${filter}[user]\n\tname = Bo\n\temail = bo@example.org\n`);
  process.env.GIT_CONFIG_GLOBAL = settings;
  srv = await startServer({ localGit: true });
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  await srv.stop();
  if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = was;
});

type Files = Record<string, string | null>;
let n = 0;
/** A project that is linked to a repository, and a co-author's clone of it. */
async function shared(files: Files) {
  const [bare, desk] = [path.join(root, `${++n}.git`), path.join(root, `${n}`)];
  const git = (cwd: string, ...args: string[]) => run('git', args, { cwd });
  await git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  await git(root, 'clone', '-q', bare, desk);
  const write = (all: Files) => {
    for (const [f, text] of Object.entries(all)) {
      const abs = path.join(desk, f);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      if (text === null) fs.rmSync(abs);
      else fs.writeFileSync(abs, text);
    }
  };
  const push = async (all: Files) => {
    if (fs.existsSync(path.join(desk, 'main.tex'))) await git(desk, 'pull', '-q', '--no-rebase', 'origin', 'main');
    write(all);
    await git(desk, 'add', '-Af');
    await git(desk, 'commit', '-q', '-m', 'More');
    await git(desk, 'push', '-q', 'origin', 'HEAD:main');
  };
  await push(files);
  const { id } = await ada.call('POST', '/api/projects/import-git', { url: bare });
  const at = (rest: string) => `/api/projects/${id}${rest}`;
  const dir = path.join(srv.dataDir, 'projects', id);
  const read = (f: string) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  return {
    ...{ id, at, dir, desk, push, write, git, read },
    up: (f: string, text: string) => ada.call('PUT', at(`/upload?path=${encodeURIComponent(f)}`), text, true),
    sync: () => ada.call('POST', at('/sync'), { message: 'x' }),
    names: () => (fs.readdirSync(dir, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).filter((f) => !/^\.git(\/|$)/.test(f)),
    /** The messages of the versions that have this text in a file. */
    async versions(f: string, text: string) {
      const out: string[] = [];
      for (const v of await ada.call('GET', at('/history'))) {
        const r = await ada.fetchRaw(at(`/history/file?sha=${v.sha}&path=${encodeURIComponent(f)}`));
        if (r?.ok && (await r.text()) === text) out.push(v.message);
      }
      return out;
    },
    async open(f: string) {
      const { docId } = await ada.call('GET', at(`/doc?path=${f}`));
      return srv.core.docs.get(id, docId)!.text;
    },
  };
}

/** What somebody who has the project open is told. */
async function listener(id: string, who: Client) {
  const heard: string[] = [];
  const ws = new WebSocket(`${srv.base.replace('http', 'ws')}/ws/events/${id}`, { headers: { cookie: who.cookie, origin: srv.base } });
  ws.on('message', (m) => {
    const e = JSON.parse(String(m));
    if (e.type === 'notice') heard.push(e.text);
  });
  await new Promise((r) => ws.on('open', r));
  await waitFor(() => srv.core.events.online(id).length > 0);
  return { heard, close: () => ws.close() };
}

test('a sync brings in the files of others, and History has what was here', async () => {
  const p = await shared({ 'main.tex': 'one\n', '.gitignore': '*.pdf\nnotes.tex\nout/\n' });
  await p.up('plot.pdf', 'my plot');
  await p.up('other.pdf', 'other');
  await p.up('out/a.txt', 'my a');
  await p.up('notes.tex', 'my notes\n');
  const notes = await p.open('notes.tex');
  await p.sync();
  notes.insert(0, 'typed ');
  await p.push({ 'plot.pdf': 'their plot', 'notes.tex': 'their notes\n', out: 'a file\n' });
  const said = await p.sync();
  assert.match(said.message, /brought in 1 commit.*notes\.tex, out\/a\.txt and plot\.pdf.*History has them/i);
  assert.deepEqual([p.read('plot.pdf'), p.read('notes.tex'), p.read('out'), p.read('other.pdf')], ['their plot', 'their notes\n', 'a file\n', 'other']);
  await waitFor(() => notes.toString() === 'their notes\n');
  const kept = 'Before git brought in another notes.tex, out/a.txt and plot.pdf';
  for (const [f, text] of Object.entries({ 'plot.pdf': 'my plot', 'notes.tex': 'typed my notes\n', 'out/a.txt': 'my a' }))
    assert.ok((await p.versions(f, text)).includes(kept), f);
  // From now on the file is one of the project's, and later versions have it.
  await p.up('plot.pdf', 'their plot, changed');
  assert.ok((await p.versions('plot.pdf', 'their plot, changed')).length);
  // Nothing more to say the next time.
  assert.doesNotMatch((await p.sync()).message, /History has/);
});

test('a push does so too, and the next person who opens the project is told', async () => {
  const p = await shared({ 'main.tex': 'one\n', '.gitignore': '*.pdf\n' });
  await p.up('plot.pdf', 'my plot');
  const { token } = await ada.call('POST', '/api/me/tokens', { name: 'g' });
  const url = `${srv.base.replace('://', `://ada:${token}@`)}/git/${p.id}`;
  const clone = path.join(root, 'clone');
  const git = (...args: string[]) => p.git(clone, ...args);
  await p.git(root, 'clone', '-q', url, clone);
  const commit = async (files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(clone, f), text);
    await git('add', '-Af');
    await git('commit', '-qm', 'From a clone');
  };
  // One that is refused changes nothing.
  await commit({ 'plot.pdf': 'their plot' });
  await assert.rejects(git('push', '-q', 'origin', 'HEAD:elsewhere'), /keeps one branch/);
  assert.equal(p.read('plot.pdf'), 'my plot');
  await git('push', '-q');
  await waitFor(() => p.read('plot.pdf') === 'their plot');
  assert.deepEqual(await p.versions('plot.pdf', 'my plot'), ['Before git brought in another plot.pdf']);
  const first = await listener(p.id, ada);
  await waitFor(() => first.heard.length > 0);
  assert.match(first.heard[0], /plot\.pdf.*History has it/);
  // Somebody who is there hears it at once, and a second person who comes later doesn't.
  await p.up('second.pdf', 'my second');
  await git('pull', '-q');
  await commit({ 'second.pdf': 'their second' });
  await git('push', '-q');
  await waitFor(() => first.heard.length === 2);
  first.close();
});

test('a merge that is given up brings the files of the project back', async () => {
  const p = await shared({ 'main.tex': 'one\n', '.gitignore': '*.pdf\nnotes.tex\nout\n' });
  await p.up('plot.pdf', 'my plot');
  await p.up('out/a.txt', 'my a');
  await p.up('notes.tex', 'first\n\nmine\n\nlast\n');
  await p.sync();
  const here = await listener(p.id, ada);
  await p.push({ 'main.tex': 'two\n', 'plot.pdf': 'their plot', 'notes.tex': 'first\n\ntheirs\n\nlast\n', out: 'a file\n' });
  await p.up('main.tex', 'three\n');
  assert.equal((await p.sync()).state, 'conflict');
  await waitFor(() => here.heard.length > 0);
  assert.equal(p.read('plot.pdf'), 'their plot');
  // Words that somebody writes meanwhile go along where they fit.
  await p.up('notes.tex', 'first\n\ntheirs\n\nlast, and more\n');
  await ada.call('POST', p.at('/sync/abort'));
  assert.deepEqual(['main.tex', 'plot.pdf', 'out/a.txt', 'notes.tex'].map(p.read), ['three\n', 'my plot', 'my a', 'first\n\nmine\n\nlast, and more\n']);
  // The same again, to the end this time.
  assert.equal((await p.sync()).state, 'conflict');
  await ada.call('POST', p.at('/sync/resolve'), { path: 'main.tex', choice: 'ours' });
  assert.equal((await ada.call('POST', p.at('/sync/finish'))).pushed, true);
  assert.equal(p.read('plot.pdf'), 'their plot');
  assert.ok((await p.versions('plot.pdf', 'my plot')).length);
  here.close();
});

test('an older version comes back, and everything from before it is still to be had', async () => {
  const p = await shared({ 'main.tex': 'one\n', '.gitignore': '*.pdf\n' });
  await p.up('plot.pdf', 'my plot');
  await p.up('late.tex', 'late\n');
  const old = (await ada.call('GET', p.at('/history'))).at(-1).sha;
  await ada.call('POST', p.at('/history/restore'), { sha: old });
  assert.deepEqual([p.read('plot.pdf'), p.read('late.tex')], ['my plot', null]);
  // One that has such a file puts it in the place of the one here, and that is in the version before.
  await p.push({ 'plot.pdf': 'their plot' });
  await p.sync();
  const theirs = (await ada.call('GET', p.at('/history'))).find((v: any) => v.message === 'More').sha;
  await p.up('plot.pdf', 'my new plot');
  await ada.call('POST', p.at('/history/restore'), { sha: theirs });
  assert.equal(p.read('plot.pdf'), 'their plot');
  assert.ok((await p.versions('plot.pdf', 'my new plot')).length);
});

test("a sync that git can't finish leaves nothing of the others behind and takes nothing of yours", async () => {
  const moved = 'a longer text that gets another name\nwith more than one line\nand a third one\n';
  const p = await shared({
    'main.tex': 'one\n',
    '.gitattributes': '*.png filter=pics -text\n',
    '.gitignore': '*.pdf\n',
    'moved.tex': moved,
    'gone.tex': 'gone\n',
  });
  await p.up('fig.png', 'my picture\n');
  await p.up('a.pdf', 'my pdf');
  await p.up('moved.tex', moved.replace('third', '3rd'));
  fs.mkdirSync(path.join(p.dir, 'empty'));
  await p.sync();
  await p.push({ 'fig.png': 'gone\n', 'a.tex': 'a\n', 'a.pdf': 'their pdf', 'b/c/d.tex': 'd\n', 'e.tex': 'theirs\n', 'empty/f.tex': 'f\n', 'gone.tex': null });
  await p.git(p.desk, 'mv', 'moved.tex', 'a-moved.tex');
  await p.push({ 'z.tex': 'z\n' });
  const files = p.names().sort();
  // Another program writes into the folder at that very moment.
  fs.writeFileSync(meanwhile, 'printf mine > e.tex; printf mine > other.tex\n');
  await assert.rejects(p.sync(), /Merge failed/);
  fs.writeFileSync(meanwhile, '');
  assert.deepEqual(p.names().sort(), [...files, 'e.tex', 'other.tex'].sort());
  assert.deepEqual(['fig.png', 'a.pdf', 'e.tex', 'other.tex'].map(p.read), ['my picture\n', 'my pdf', 'mine', 'mine']);
  for (const f of ['e.tex', 'other.tex']) fs.rmSync(path.join(p.dir, f));
  await assert.rejects(p.sync(), /Merge failed/);
  assert.deepEqual(p.names().sort(), files);
  // The co-author changes their mind, and nothing of the first try comes back.
  await p.push({ 'a.tex': null, 'a-moved.tex': null, 'fig.png': 'their picture\n' });
  await p.up('main.tex', 'two\n');
  const done = await p.sync().catch((e) => e);
  assert.equal(done.state === 'ok' || done.state === 'conflict', true, done.message);
  assert.equal(p.read('a.tex'), null);
  assert.equal(p.read('fig.png'), 'their picture\n');
});

test("a push that git can't finish changes nothing either", async () => {
  const p = await shared({ 'main.tex': 'one\n', '.gitattributes': '*.png filter=pics -text\n', '.gitignore': '*.pdf\n' });
  await p.up('a.pdf', 'my pdf');
  await p.up('main.tex', 'mine\n');
  const { token } = await ada.call('POST', '/api/me/tokens', { name: 'g' });
  const clone = path.join(root, 'clone2');
  await p.git(root, 'clone', '-q', `${srv.base.replace('://', `://ada:${token}@`)}/git/${p.id}`, clone);
  for (const [f, text] of Object.entries({ 'a.tex': 'a\n', 'a.pdf': 'their pdf', 'fig.png': 'gone\n', 'main.tex': 'theirs\n' }))
    fs.writeFileSync(path.join(clone, f), text);
  await p.git(clone, 'add', '-Af');
  await p.git(clone, 'commit', '-qm', 'From a clone');
  await assert.rejects(p.git(clone, 'push', '-q'), /rejected/);
  assert.deepEqual([p.read('main.tex'), p.read('a.pdf'), p.read('fig.png'), p.read('a.tex')], ['mine\n', 'my pdf', null, null]);
  const st = await ada.call('GET', p.at('/sync'));
  assert.deepEqual(st.changes, []);
});

test("choosing a picture that can't be fetched says what to do, and the file stays", async () => {
  const p = await shared({ 'main.tex': 'one\n', '.gitattributes': '*.png filter=pics -text\n', 'fig.png': 'first\n' });
  await p.push({ 'fig.png': 'gone\n' });
  await p.up('fig.png', 'my picture\n');
  assert.equal((await p.sync()).state, 'conflict');
  const during = p.read('fig.png');
  await assert.rejects(ada.call('POST', p.at('/sync/resolve'), { path: 'fig.png', choice: 'theirs' }), (e: any) => {
    assert.equal(e.status, 409);
    assert.match(e.data.error, /^This version of fig\.png can't be fetched right now\. Keep yours, or cancel the merge/);
    return true;
  });
  assert.equal(p.read('fig.png'), during);
  await ada.call('POST', p.at('/sync/resolve'), { path: 'fig.png', choice: 'ours' });
  assert.equal(p.read('fig.png'), 'my picture\n');
});
