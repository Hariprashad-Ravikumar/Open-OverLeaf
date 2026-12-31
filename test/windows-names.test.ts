/** Names that Windows can't have. A file under one of them would end up in another place, or nowhere. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { client, startServer } from './helpers.js';
import { forWindows, notOnWindows } from '../server/src/paths.js';

test('which names Windows refuses, and what they become', () => {
  for (const good of ['main.tex', 'auxiliary.tex', 'com10.tex', 'chapters/one two.tex', 'ä.tex', '.latexmkrc', 'a.aux']) {
    assert.equal(notOnWindows(good), null, good);
    assert.equal(forWindows(good), good);
  }
  for (const [name, bad, to] of [
    ['aux.tex', 'aux.tex', '_aux.tex'],
    ['parts/CON', 'CON', 'parts/_CON'],
    ['nul.tar.gz', 'nul.tar.gz', '_nul.tar.gz'],
    ['fig:1.png', 'fig:1.png', 'fig_1.png'],
    ['what?.tex', 'what?.tex', 'what_.tex'],
    ['end./x', 'end.', 'end_/x'],
    ['blank /x', 'blank ', 'blank_/x'],
  ]) {
    assert.equal(notOnWindows(name), bad);
    assert.equal(forWindows(name), to);
    assert.equal(notOnWindows(to), null, to);
  }
});

test('on Windows such a file is refused with a reason, and comes out of a zip under another name', { skip: process.platform !== 'win32' }, async () => {
  const srv = await startServer({ singleUser: true });
  const me = client(srv.base);
  const zip = zipSync({ 'main.tex': strToU8('\\documentclass{article}'), 'fig:1.txt': strToU8('one'), 'aux.txt': strToU8('two') });
  const { id } = await me.call('POST', '/api/projects/import-zip?name=Old', Buffer.from(zip), true);
  const { files } = await me.call('GET', `/api/projects/${id}`);
  const names = (files ?? (await me.call('GET', `/api/projects/${id}/tree`))).map((f: { path: string }) => f.path);
  assert.ok(names.includes('fig_1.txt') && names.includes('_aux.txt'), names.join());
  await assert.rejects(me.call('POST', `/api/projects/${id}/files`, { path: 'con.tex' }), /Windows can't have a file or folder called con\.tex/);
  await srv.stop();
});
