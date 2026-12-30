import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { git, commitAll, initRepo, listTree, snapshot, writeWorktreeTree } from '../server/src/git.js';
import { tempDir } from './helpers.js';

const me = { name: 'Ada', email: 'ada@example.org' };

/** Saves files over and over from another process, the way `writeFileAtomic` does, and now and then has one come and go. */
const SAVER = `
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const dir = process.argv[1];
for (let n = 0; ; n++) {
  const tmp = path.join(dir, '.' + crypto.randomBytes(8).toString('hex') + '.tmp');
  fs.writeFileSync(tmp, 'text ' + n + '\\n');
  fs.renameSync(tmp, path.join(dir, 'f' + (n % 20) + '.tex'));
  if (process.argv[2] === 'gone' && n % 50 === 0) { fs.writeFileSync(path.join(dir, 'z' + n + '.tex'), 'x'); fs.rmSync(path.join(dir, 'z' + n + '.tex')); }
}`;

for (const kind of ['saved', 'gone'])
  test(`a version is kept while files are ${kind === 'saved' ? 'being saved' : 'being saved and deleted'}`, async () => {
    const dir = await tempDir('ool-add-');
    await initRepo(dir);
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir, `f${i}.tex`), 'text\n');
    const saver = spawn(process.execPath, ['-e', SAVER, dir, kind], { stdio: 'inherit' });
    try {
      for (let i = 0; i < 40; i++) {
        const sha = i % 2 ? await commitAll(dir, `v${i}`, me) : await snapshot(dir, `v${i}`, me);
        if (!sha) continue;
        const files = await listTree(dir, sha);
        assert.deepEqual(
          files.filter((f) => f.endsWith('.tmp')),
          [],
        );
        assert.equal(files.filter((f) => f.startsWith('f')).length, 20);
      }
    } finally {
      saver.kill('SIGKILL');
    }
  });

test('two looks at the files at the same moment do not get in each other’s way', async () => {
  const dir = await tempDir('ool-add-');
  await initRepo(dir);
  for (let i = 0; i < 50; i++) fs.writeFileSync(path.join(dir, `f${i}.tex`), `text ${i}\n`);
  const trees = await Promise.all(Array.from({ length: 6 }, () => writeWorktreeTree(dir)));
  assert.equal(new Set(trees).size, 1);
});

test('the half of a save that got into an older version is gone from the next one', async () => {
  const dir = await tempDir('ool-add-');
  await initRepo(dir);
  const half = '.0123456789abcdef.tmp';
  fs.writeFileSync(path.join(dir, half), 'half');
  fs.writeFileSync(path.join(dir, '.notes.tmp'), 'a file of the author');
  await git(dir, ['add', '-A', '-f', '.']);
  fs.rmSync(path.join(dir, half));
  const sha = await commitAll(dir, 'next', me);
  assert.deepEqual(await listTree(dir, sha!), ['.notes.tmp']);
});
