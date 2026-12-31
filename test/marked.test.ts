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

test('a chapter of 3000 words, as people really write them', opts, async () => {
  const words = 'tea cools slowly while milk waits beside a warm window and nobody counts minutes until evening'.split(' ');
  const chapter = (changed: string) =>
    Array.from({ length: 50 }, (_, p) => Array.from({ length: 60 }, (_, i) => (i === 30 ? changed : words[(i * 7 + p) % words.length])).join(' ')).join('\n\n');
  await put('part.tex', chapter('before'));
  const from = (await ada.call('GET', `${p}/history`))[0].sha;
  await put('part.tex', chapter('afterwards'));
  const out = await text(`${p}/history/marked.pdf?from=${from}&to=WORKTREE`);
  assert.ok(out.includes('before') && out.includes('afterwards'));
});

test('the answers to the reviewers lie beside the paper, and a chapter that got a new name shows only what changed in it', opts, async () => {
  const lines = (from: string) => Array.from({ length: 30 }, (_, i) => `Line ${i} is about tea${i === 9 ? ` and ${from}` : ''}.`).join('\n\n');
  await put('part.tex', lines('milk'));
  const from = (await ada.call('GET', `${p}/history`))[0].sha;
  await ada.call('POST', `${p}/reply`, { points: [{ reviewer: 'Reviewer 1', text: 'Too short.' }] });
  await ada.call('POST', `${p}/reply/export`, { file: 'response-to-reviewers.tex' });
  await ada.call('DELETE', `${p}/files?path=part.tex`);
  await put('chapter.tex', lines('lemon'));
  const main = await (await ada.fetchRaw(`${p}/raw?path=main.tex`)).text();
  await put('main.tex', main.replace('\\input{part}', '\\input{chapter}'));
  const out = await text(`${p}/history/marked.pdf?from=${from}&to=WORKTREE`);
  assert.ok(out.includes('milk') && out.includes('lemon'), out);
  assert.equal(out.match(/Line 20 is about tea/g)?.length, 1, 'what did not change is there once');
  await put('main.tex', main);
});

test('when latexdiff gives up, its own words are in the error', process.platform === 'win32' ? { skip: 'the stand-in is a script' } : opts, async () => {
  await put('part.tex', 'Fine.\n');
  const from = (await ada.call('GET', `${p}/history`))[0].sha;
  await put('part.tex', '\\begin{document}\nTwo of them.\n');
  const bin = await tempDir();
  fs.writeFileSync(path.join(bin, 'latexdiff'), '#!/bin/sh\necho "Cannot read the moon" >&2\nexit 3\n', { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  const other = await startServer({ sandbox: 'off', dataDir: srv.dataDir });
  try {
    const c = client(other.base, ada.cookie);
    const res = await c.fetchRaw(`${p}/history/marked.pdf?from=${from}&to=WORKTREE`);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /^latexdiff could not compare main\.tex\. Cannot read the moon$/);
  } finally {
    process.env.PATH = PATH;
    await other.stop();
  }
});
