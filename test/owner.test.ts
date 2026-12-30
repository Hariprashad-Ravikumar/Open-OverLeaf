/** While git or a restore owns the folder of a project, nobody else writes into it, and what is typed meanwhile is kept. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, signedIn, sleep, tempDirSync, waitFor, type Client } from './helpers.js';
import { disk, join, leaveAll } from './live.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Emmy', '-c', 'user.email=emmy@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

before(async () => {
  srv = await startServer({ localGit: true });
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  leaveAll();
  await srv.stop();
});

const BODY = '\\documentclass{article}\n\\begin{document}\nFirst paragraph.\n\nLine two.\n\nLine three.\n\nThe result is 5.\n\\end{document}\n';

/** A sync that brings in a co-author's correction and takes a while to push, with someone typing after the merge. */
async function duringSync(meanwhile: (id: string) => Promise<unknown>) {
  const root = tempDirSync();
  const remote = path.join(root, 'p.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const { id } = await ada.call('POST', '/api/projects', { name: 'Shared' });
  await ada.call('PUT', P(id, '/upload?path=main.tex'), BODY, true);
  await ada.call('POST', P(id, '/sync/link'), { remote, branch: 'main' });
  await ada.call('POST', P(id, '/sync'), { message: 'one' });
  const clone = path.join(root, 'clone');
  git(root, 'clone', '-q', remote, clone);
  fs.writeFileSync(path.join(clone, 'main.tex'), BODY.replace('is 5.', 'is 7.'));
  git(clone, 'commit', '-qam', 'Correct the result');
  git(clone, 'push', '-q');
  fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\ntouch "$PWD/pushing"\nsleep 1.5\n', { mode: 0o755 });
  const { text, provider } = await join(ada, id, 'main.tex');
  text.insert(text.toString().indexOf('First'), 'My ');
  await sleep(600);
  const sync = ada.call('POST', P(id, '/sync'), { message: 'two' });
  await waitFor(() => fs.existsSync(path.join(remote, 'pushing')));
  text.insert(text.toString().indexOf('paragraph'), 'long ');
  await sleep(50);
  await meanwhile(id);
  await sync;
  const want = BODY.replace('First', 'My First long').replace('is 5.', 'is 7.');
  await waitFor(() => text.toString() === want).catch(() => assert.equal(text.toString(), want));
  await waitFor(() => disk(srv.dataDir, id).read('main.tex') === want);
  await ada.call('POST', P(id, '/sync'), { message: 'three' });
  assert.equal(git(remote, 'show', 'main:main.tex'), want);
  provider.destroy();
}

test('a compile during a sync leaves the correction of a co-author alone', () => duringSync((id) => ada.call('POST', P(id, '/compile'), {})));

test('so do History, a download and a new file', () =>
  duringSync((id) =>
    Promise.all([
      ada.call('GET', P(id, '/history')),
      ada.fetchRaw(P(id, '/download.zip')),
      ada.call('POST', P(id, '/files'), { path: 'new.tex', content: 'x' }),
      ada.call('GET', P(id, '/sync')),
    ]),
  ));

test('someone who types and compiles while an older version comes back does not undo it', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Many' });
  const file = (i: number) => `s/f${i}.tex`;
  const fill = async (v: string) => {
    for (let i = 0; i < 60; i++) await ada.call('PUT', P(id, `/upload?path=${file(i)}`), `Version ${v} of part ${i}.\n\nMore text.\n`, true);
    return (await ada.call('GET', P(id, '/history')))[0].sha;
  };
  const sha = await fill('one');
  await fill('two');
  const { text } = await join(ada, id, file(5));
  let done = false;
  const restore = ada.call('POST', P(id, '/history/restore'), { sha }).finally(() => (done = true));
  const compiles: Promise<unknown>[] = [];
  let typed = 0;
  while (!done) {
    text.insert(text.length, 'x');
    typed++;
    if (typed % 4 === 0) compiles.push(ada.call('POST', P(id, '/compile'), { draft: typed % 8 === 0 }));
    await sleep(25);
  }
  await restore;
  await Promise.all(compiles);
  const d = disk(srv.dataDir, id);
  // What was typed before the restore began is in the version before it. The rest is still here.
  await waitFor(() => d.read(file(5)) === text.toString() && !text.toString().includes('two'));
  assert.match(text.toString(), /^Version one of part 5\.\n\nMore text\.\nx+$/);
  for (let i = 0; i < 60; i++) assert.match(d.read(file(i)), /^Version one/, file(i));
});

test('a version never holds a file that is only half written', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Half' });
  const folder = path.join(srv.dataDir, 'projects', id);
  let n = 0;
  // Like every save: a file beside the real one that is there for a moment.
  const writing = setInterval(() => {
    const half = path.join(folder, `.${(++n).toString(16).padStart(16, '0')}.tmp`);
    fs.writeFileSync(half, 'half');
    setTimeout(() => fs.rmSync(half), 1);
  }, 1);
  try {
    for (let i = 0; i < 12; i++) {
      await ada.call('PUT', P(id, '/upload?path=notes.tex'), `Round ${i}`, true);
      await ada.call('GET', P(id, '/history'));
    }
  } finally {
    clearInterval(writing);
  }
  assert.ok(n > 20);
  assert.doesNotMatch(git(folder, 'log', '--all', '--name-only', '--format='), /\.tmp/);
});
