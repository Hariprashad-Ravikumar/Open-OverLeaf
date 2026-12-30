/** A PDF of what changed between two versions, made with latexdiff. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { client, startServer, tempDir, type Client } from './helpers.js';

const opts = {
  skip: spawnSync('latexdiff', ['--version']).status === 0 && spawnSync('pdftotext', ['-v']).status === 0 ? false : 'latexdiff or pdftotext is missing',
};
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let p: string;
let first: string;
const text = async (url: string) => {
  const res = await ada.fetchRaw(url);
  assert.equal(
    res.status,
    200,
    await res
      .clone()
      .text()
      .then((t) => t.slice(0, 300)),
  );
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  const file = path.join(await tempDir(), 'x.pdf');
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
};
const put = (file: string, body: string) => ada.call('PUT', `${p}/upload?path=${encodeURIComponent(file)}`, body, true);

before(async () => {
  srv = await startServer();
  ada = client(srv.base);
  await ada.call('POST', '/api/setup', { username: 'ada', name: 'Ada', password: 'password1' });
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Marked', template: 'blank' })).id}`;
  await put(
    'main.tex',
    '\\documentclass{article}\n\\begin{document}\nThe mass is small.\n\\input{part}\n\\begin{equation} a = b \\end{equation}\n\\end{document}\n',
  );
  await put('part.tex', 'An old remark stays here.\n');
  first = (await ada.call('GET', `${p}/history`))[0].sha;
  await put(
    'main.tex',
    '\\documentclass{article}\n\\begin{document}\nThe mass is large.\n\\input{part}\n\\begin{equation} a = c \\end{equation}\n\\input{more}\n\\end{document}\n',
  );
  await put('part.tex', 'A new remark stays here.\n');
  await put('more.tex', 'Another file.\n');
});
after(() => srv.stop());

test('old and new words both show, in the main document and in the files it brings in', opts, async () => {
  const out = await text(`${p}/history/marked.pdf?from=${first}&to=WORKTREE`);
  for (const word of ['small', 'large', 'old', 'new', 'Another file']) assert.ok(out.includes(word), `${word} in ${out}`);
});

test('the project itself is not touched', opts, async () => {
  const tree = (await ada.call('GET', `${p}/tree`)).map((e: { path: string }) => e.path);
  assert.deepEqual(tree, ['main.tex', 'more.tex', 'part.tex']);
  assert.deepEqual(
    fs.readdirSync(path.join(srv.dataDir, 'builds')).filter((d) => /marked/.test(d)),
    [],
  );
});

test('versions that do not exist, and people without access, get an answer and no PDF', opts, async () => {
  assert.equal((await ada.fetchRaw(`${p}/history/marked.pdf?from=${'0'.repeat(40)}&to=WORKTREE`)).status, 400);
  assert.equal((await ada.fetchRaw(`${p}/history/marked.pdf?from=--help&to=WORKTREE`)).status, 400);
  assert.equal((await client(srv.base).fetchRaw(`${p}/history/marked.pdf?from=${first}&to=WORKTREE`)).status, 401);
});

test('a document that reads files outside the project gets nothing from them', opts, async () => {
  const secret = path.join(await tempDir(), 'secret.tex');
  fs.writeFileSync(secret, 'TOPSECRET');
  await put('part.tex', `\\IfFileExists{${secret}}{\\input{${secret}}}{}\nStill here.\n`);
  const out = await text(`${p}/history/marked.pdf?from=${first}&to=WORKTREE`);
  assert.doesNotMatch(out, /TOPSECRET/);
  assert.match(out, /Still/);
});
