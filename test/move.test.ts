/** Everything from Overleaf in one drop, against a real server and real TeX. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { fromBytes, listZip, printOf, type Source } from '../shared/zip.js';
import { MoveRun, type MoveItem } from '../client/src/move/run.js';
import { client, startServer, signedIn, waitFor, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer({ maxUpload: 200_000 });
  ada = await signedIn(srv.base);
});
after(() => srv.stop());

const doc = (body: string, pre = '') => strToU8(`\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`);
const all = async (src: Source) => Buffer.from(await src.read(0, src.size));
const run = () =>
  new MoveRun({
    send: async (name, src, progress) => {
      progress(1);
      return ada.call('POST', `/api/projects/import-zip?name=${encodeURIComponent(name)}`, await all(src), true);
    },
    arrived: async (print) => (await ada.call('POST', '/api/projects/arrived', { prints: [print] }))[0] ?? null,
    compile: (id) => ada.call('POST', `/api/projects/${id}/compile`, {}),
  });
const line = (i: MoveItem) => `${i.name}: ${i.state} ${i.verdict?.text ?? i.why ?? ''}`;

test('one drop brings every project, makes the PDFs and says what is wrong with the others', async () => {
  const thesis = zipSync({ 'main.tex': doc('\\input{ch/one}'), 'ch/one.tex': strToU8('One.') });
  const outer = zipSync({
    'My Thesis.zip': [thesis, { level: 0 }],
    'Font paper.zip': zipSync({ 'paper.tex': doc('x', '\\usepackage{fontspec}\\setmainfont{Garamond Nowhere}') }),
    'Style.zip': zipSync({ 'main.tex': doc('x', '\\usepackage{nosuchthing}') }),
    'Code.zip': zipSync({ 'main.tex': doc('x', '\\usepackage{minted}') }),
    'Lua.zip': zipSync({
      'main.tex': strToU8(
        '% !TeX program = xelatex\n\\documentclass{article}\\begin{document}\\ifdefined\\XeTeXversion Yes\\else\\undefined\\fi\\end{document}',
      ),
    }),
    'Bad.zip': strToU8('this is not a zip file at all, only text'),
    'Climb.zip': zipSync({ '../../evil.tex': strToU8('x'), 'main.tex': doc('Safe') }),
  });
  const m = run();
  await m.add([{ name: 'Overleaf Projects (7 items).zip', data: fromBytes(outer) }]);
  assert.equal(m.items.length, 7);
  await waitFor(() => !m.busy, 90_000);
  const by = (n: string) => m.items.find((i) => i.name === n)!;
  const say = m.items.map(line).join('\n');
  assert.equal(by('My Thesis').verdict?.text, 'PDF made, 1 page', say);
  assert.match(by('Font paper').verdict!.text, /The font Garamond Nowhere is missing/, say);
  assert.equal(by('Style').verdict?.text, 'The package nosuchthing is missing', say);
  // minted 3 gets by without running anything that TeX does not allow.
  assert.match(by('Code').verdict!.text, /minted runs other programs|^PDF made, 1 page$/, say);
  assert.equal(by('Lua').verdict?.text, 'PDF made, 1 page', say);
  assert.equal(by('Bad').state, 'failed', say);
  assert.match(by('Bad').why!, /not a zip/);
  assert.equal(by('Climb').verdict?.kind, 'ok', say);
  const list = await ada.call<{ id: string; name: string }[]>('GET', '/api/projects');
  assert.deepEqual(list.map((p) => p.name).sort(), ['Climb', 'Code', 'Font paper', 'Lua', 'My Thesis', 'Style']);
  const info = await ada.call('GET', `/api/projects/${by('Font paper').id}`);
  assert.equal(info.mainFile, 'paper.tex');
  assert.equal(info.compiler, 'xelatex');
  assert.deepEqual(m.sum(), { all: 7, here: 6, made: 3, look: 3, skipped: 0, failed: 1 });

  // The same file again adds nothing, and points to what is already there.
  await m.add([{ name: 'Overleaf Projects (7 items) (1).zip', data: fromBytes(outer) }]);
  await waitFor(() => !m.busy, 30_000);
  const again = m.items.slice(7).find((i) => i.name === 'My Thesis')!;
  assert.equal(again.state, 'skipped');
  assert.equal(again.id, by('My Thesis').id);
  assert.equal((await ada.call<unknown[]>('GET', '/api/projects')).length, 6);

  // Neither does it tomorrow, from another window, though the project has another name by then.
  await ada.call('PATCH', `/api/projects/${by('My Thesis').id}`, { name: 'Thesis' });
  const later = run();
  await later.add([{ name: 'Overleaf Projects (7 items).zip', data: fromBytes(outer) }]);
  await waitFor(() => !later.busy, 30_000);
  const known = later.items.find((i) => i.name === 'My Thesis')!;
  assert.deepEqual([known.state, known.id, known.before], ['skipped', by('My Thesis').id, 'Thesis']);
  assert.equal(later.before.length, 6);
  assert.equal((await ada.call<unknown[]>('GET', '/api/projects')).length, 6);
  // Unless someone wants it twice.
  later.bringAgain([known]);
  await waitFor(() => !later.busy, 60_000);
  assert.equal(known.state, 'done');
  assert.notEqual(known.id, by('My Thesis').id);
  assert.equal((await ada.call<unknown[]>('GET', '/api/projects')).length, 7);

  // Nobody else learns from this what someone has.
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  const bob = client(srv.base);
  await bob.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  const print = printOf('Style', await listZip(fromBytes(unzipSync(outer)['Style.zip'])));
  assert.equal((await ada.call<unknown[]>('POST', '/api/projects/arrived', { prints: [print] })).length, 1);
  assert.deepEqual(await bob.call('POST', '/api/projects/arrived', { prints: [print] }), []);
});

test('a project that is too large for the server says so, and the others still come', async () => {
  const noise = new Uint8Array(300_000).map((_, i) => (i * 7919 * (i >> 3)) % 251);
  const m = run();
  await m.add([
    { name: 'Huge.zip', data: fromBytes(zipSync({ 'main.tex': doc('x'), 'a.bin': [noise, { level: 0 }] })) },
    { name: 'Small.zip', data: fromBytes(zipSync({ 'main.tex': doc('Small') })) },
  ]);
  await waitFor(() => !m.busy, 60_000);
  assert.match(m.items[0].why!, /larger than this server takes.*OPEN_OVERLEAF_MAX_UPLOAD_MB/);
  assert.equal(m.items[1].state, 'done');
});

test('projects go one after another, a failed one can be tried again, and the rest can be called off', async () => {
  let [open, most, fail] = [0, 0, true];
  const m = new MoveRun({
    send: async (name) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      if (name === 'b' && fail) throw new Error('The connection was lost');
      return { id: `id-${name}` };
    },
    compile: async () => ({ status: 'success', pdf: true, pages: 2, entries: [] }),
  });
  const zip = (t: string) => fromBytes(zipSync({ 'main.tex': strToU8(t) }));
  await m.add(['a', 'b', 'c'].map((n) => ({ name: `${n}.zip`, data: zip(n) })));
  await waitFor(() => !m.busy);
  assert.equal(most, 1);
  assert.deepEqual(m.items.map(line), ['a: done PDF made, 2 pages', 'b: failed The connection was lost', 'c: done PDF made, 2 pages']);
  fail = false;
  m.retry(m.items[1]);
  await waitFor(() => !m.busy);
  assert.equal(m.items[1].state, 'done');
  await m.add(['d', 'e', 'f'].map((n) => ({ name: `${n}.zip`, data: zip(n) })));
  m.callOff();
  await waitFor(() => !m.busy);
  assert.deepEqual(
    m.items.map((i) => i.name),
    ['a', 'b', 'c', 'd'],
  );
});

test('the first page appears for each project that has a PDF, and one that cannot be drawn is no harm', async () => {
  const drawn: string[] = [];
  const m = new MoveRun({
    send: async (name) => ({ id: name }),
    compile: async (id) => ({ status: id === 'Lost' ? 'error' : 'success', pdf: id !== 'Lost', pages: 1, entries: [] }),
    picture: async (id) => {
      drawn.push(id);
      if (id === 'Odd') throw new Error('No');
      return `/picture/${id}`;
    },
  });
  await m.add(['Good', 'Lost', 'Odd'].map((name) => ({ name: `${name}.zip`, data: fromBytes(zipSync({ 'main.tex': doc(name) })) })));
  await waitFor(() => !m.busy && drawn.length === 2);
  assert.deepEqual(
    m.items.map((i) => [i.name, i.state, i.picture]),
    [
      ['Good', 'done', '/picture/Good'],
      ['Lost', 'done', undefined],
      ['Odd', 'done', undefined],
    ],
  );
});
