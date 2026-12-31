/** While a git merge waits for somebody to choose, people go on writing, here and in the synced folder. None of it may get lost. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { join, leaveAll } from './live.js';
import { client, signedIn, startServer, tempDirSync, waitFor } from './helpers.js';

const home = tempDirSync('ool-merge-');
const root = path.join(home, 'sync');
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: ReturnType<typeof client>;
before(async () => {
  srv = await startServer({ localGit: true, syncDir: root });
  srv.core.folders.stop();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  leaveAll();
  await srv.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Cy', '-c', 'user.email=cy@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf8');
let n = 0;
const put = (file: string, text: string) => {
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() - 1e7 + ++n * 1000);
  fs.utimesSync(file, t, t);
};

/** A project with a folder and a co-author on git, whose change to the same line has just come in. */
async function conflict(name: string) {
  const { id } = await ada.call('POST', '/api/projects', { name, template: 'blank' });
  const at = `/api/projects/${id}`;
  await ada.call('POST', `${at}/files`, { path: 'other.tex', content: 'one\ntwo\nthree\n' });
  await ada.call('POST', `${at}/files`, { path: 'old.tex', content: 'old\n' });
  // Git has the file, and leaves it out of what it looks for by itself.
  if (name.startsWith('Type')) await ada.call('POST', `${at}/files`, { path: '.gitignore', content: 'mai?.tex\n' });
  const dir = path.join(srv.config.dataDir, 'projects', id);
  const bare = path.join(home, `${name}.git`);
  git(home, 'init', '-q', '--bare', '-b', 'main', bare);
  await ada.call('POST', `${at}/sync/link`, { remote: bare, branch: 'main' });
  await ada.call('POST', `${at}/sync`, { message: 'first' });
  const clone = path.join(home, `${name}-clone`);
  git(home, 'clone', '-q', bare, clone);
  await ada.call('PUT', `${at}/folder-sync`, { on: true });
  const info = async () => (await ada.call('GET', at)).folderSync;
  const folder = path.join(root, (await info()).folder);
  const sync = () => srv.core.folders.sync(id);
  put(path.join(clone, 'main.tex'), read(clone, 'main.tex').replace('Start writing here.', 'Theirs.'));
  put(path.join(clone, 'other.tex'), 'one\ntwo\nthree\nfrom Cy\n');
  fs.rmSync(path.join(clone, 'old.tex'));
  git(clone, 'commit', '-qam', 'theirs');
  git(clone, 'push', '-q');
  put(path.join(folder, 'main.tex'), read(folder, 'main.tex').replace('Start writing here.', 'Ours.'));
  await sync();
  const r = await ada.call('POST', `${at}/sync`, { message: 'x' });
  assert.deepEqual(r.conflicts, ['main.tex']);
  const versions = async () => (await ada.call('GET', `${at}/history`)) as { sha: string; message: string }[];
  /** Whether a word is in the project or in a version that History shows. */
  const kept = async (word: string) => {
    for (const f of ['main.tex', 'other.tex', 'old.tex']) if (fs.existsSync(path.join(dir, f)) && read(dir, f).includes(word)) return true;
    for (const v of await versions()) if (spawnGrep(dir, word, v.sha)) return true;
    return false;
  };
  return { id, at, dir, folder, info, sync, versions, kept };
}
function spawnGrep(dir: string, word: string, sha: string) {
  try {
    return !!git(dir, 'grep', '-l', word, sha);
  } catch {
    return false;
  }
}

test('the folder waits while a merge is open, says so, and what was written there comes in afterwards', async () => {
  for (const end of ['cancel', 'ours', 'theirs']) {
    const p = await conflict(`Wait ${end}`);
    await p.sync();
    assert.equal((await p.info()).state, 'merge');
    assert.ok(!read(p.folder, 'main.tex').includes('<<<<<<<'));
    put(path.join(p.folder, 'main.tex'), `${read(p.folder, 'main.tex')}\n% FOLDERWORD\n`);
    put(path.join(p.folder, 'notes.txt'), 'NEWFILE\n');
    await p.sync();
    assert.ok(!read(p.dir, 'main.tex').includes('FOLDERWORD'));
    if (end === 'cancel') await ada.call('POST', `${p.at}/sync/abort`);
    else {
      await ada.call('POST', `${p.at}/sync/resolve`, { path: 'main.tex', choice: end });
      await p.sync();
      assert.equal((await p.info()).state, 'merge', 'until it is finished');
      await ada.call('POST', `${p.at}/sync/finish`);
    }
    await p.sync();
    await p.sync();
    assert.equal((await p.info()).state, 'ok');
    for (const side of [p.dir, p.folder]) {
      assert.match(read(side, 'main.tex'), /% FOLDERWORD/, end);
      assert.match(read(side, 'main.tex'), end === 'theirs' ? /Theirs\./ : /Ours\./, end);
      assert.equal(read(side, 'notes.txt'), 'NEWFILE\n');
    }
  }
});

test('what people type while a merge is open is in the project or in History when it ends', async () => {
  for (const end of ['cancel', 'ours', 'theirs']) {
    const p = await conflict(`Type ${end}`);
    const [main, other] = [await join(ada, p.id, 'main.tex'), await join(ada, p.id, 'other.tex')];
    await waitFor(() => main.text.toString().includes('<<<<<<<') && other.text.toString().includes('from Cy'));
    main.text.insert(0, '% MAINWORD\n');
    // Git brought something new to this file too, and it has no conflict.
    other.text.insert(0, 'OTHERWORD\n');
    await waitFor(() => read(p.dir, 'main.tex').includes('MAINWORD') && read(p.dir, 'other.tex').includes('OTHERWORD'));
    main.text.insert(0, '% LASTWORD\n');
    await waitFor(async () => (await srv.core.docs.readText(p.id, 'main.tex'))!.includes('LASTWORD'));
    await ada.call('POST', `${p.at}/files`, { path: 'old.tex', content: 'AGAINWORD\n' });
    if (end === 'cancel') {
      await ada.call('POST', `${p.at}/sync/abort`);
      assert.equal(read(p.dir, 'other.tex'), 'OTHERWORD\none\ntwo\nthree\n');
      assert.equal(read(p.dir, 'old.tex'), 'old\n');
      await waitFor(() => other.text.toString() === 'OTHERWORD\none\ntwo\nthree\n');
    } else {
      await ada.call('POST', `${p.at}/sync/resolve`, { path: 'main.tex', choice: end });
      await waitFor(() => !main.text.toString().includes('MAINWORD'));
      main.text.insert(0, '% AFTERWORD\n');
      await waitFor(async () => (await srv.core.docs.readText(p.id, 'main.tex'))!.includes('AFTERWORD'));
      await ada.call('POST', `${p.at}/sync/finish`);
      assert.ok(await p.kept('AFTERWORD'), end);
    }
    assert.ok(!read(p.dir, 'main.tex').includes('<<<<<<<'));
    assert.equal(fs.existsSync(path.join(p.dir, '.git', 'MERGE_HEAD')), false, end);
    for (const word of ['MAINWORD', 'OTHERWORD', 'LASTWORD', 'AGAINWORD']) assert.ok(await p.kept(word), `${word}, ${end}`);
    const said = (await p.versions()).map((v) => v.message);
    assert.ok(said.includes(end === 'cancel' ? 'Before cancelling the merge' : 'Before choosing a version of main.tex'), said.join());
    // What git keeps for itself holds none of it.
    assert.equal((await ada.call('GET', `${p.at}/sync`)).merging, false);
  }
});

test('two people who choose a version at the same moment do not delete the file', async () => {
  const p = await conflict('Twice');
  const choose = (choice: string) => ada.call('POST', `${p.at}/sync/resolve`, { path: 'main.tex', choice });
  const [first, second] = await Promise.allSettled([choose('ours'), choose('theirs')]);
  assert.equal(first.status, 'fulfilled');
  assert.match(String((second as PromiseRejectedResult).reason?.message), /409.*already chosen a version of main\.tex/);
  assert.match(read(p.dir, 'main.tex'), /Ours\./);
  await ada.call('POST', `${p.at}/sync/finish`);
  await assert.rejects(choose('theirs'), /already chosen/);
  assert.match(read(p.dir, 'main.tex'), /Ours\./);
});
