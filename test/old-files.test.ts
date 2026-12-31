/** Files from Windows and from before UTF-8: what someone types lands where they see it, and no letter is lost. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { zipSync } from 'fflate';
import { decodeText, inUtf8, mixedText, namedEncoding, sayUtf8 } from '../shared/encoding.js';
import { startServer, signedIn, sleep, waitFor, type Client } from './helpers.js';
import { disk, join, leaveAll, listen } from './live.js';
import { openApp } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const P = (id: string, rest: string) => `/api/projects/${id}${rest}`;
const project = async (files: Record<string, string | Uint8Array>) => {
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([f, d]) => [f, typeof d === 'string' ? new TextEncoder().encode(d) : d])));
  return (await ada.call('POST', '/api/projects/import-zip?name=old', zip, true)).id as string;
};

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  leaveAll();
  await srv.stop();
});

test('typing in a file with Windows line ends changes the words that are on the screen', async () => {
  const lines = ['\\documentclass{article}', '\\begin{document}', 'First line.', 'Second line.', 'Third line.', '\\end{document}', ''];
  const id = await project({ 'main.tex': lines.join('\r\n'), 'other.tex': 'a\r\nb\r\n' });
  const d = disk(srv.dataDir, id);
  const page = await openApp(srv.base, ada.cookie, `/project/${id}?mode=write`);
  try {
    const view = await page.until(() => page.w.__oolView, 'the editor');
    assert.equal(d.read('main.tex'), lines.join('\r\n'), 'opening changes nothing');
    const at = view.state.doc.toString().indexOf('Third');
    view.dispatch({ changes: { from: at, to: at + 5, insert: 'Last' }, userEvent: 'input.type' });
    await waitFor(() => d.read('main.tex').includes('Last'));
    assert.equal(d.read('main.tex'), lines.join('\n').replace('Third', 'Last'));
    assert.equal(d.read('other.tex'), 'a\r\nb\r\n');
    // What went back into History shows the line that changed and not every line.
    const [v] = await ada.call('GET', P(id, '/history'));
    const diff = await ada.call('GET', P(id, `/history/diff?from=${v.parent}&to=${v.sha}&path=main.tex`));
    assert.deepEqual(diff.match(/^[-+].*$/gm).slice(2), ['-Third line.', '+Last line.']);
  } finally {
    page.close();
  }
});

test('a document that an older version kept with Windows line ends is put right when it is opened', async () => {
  const id = await project({ 'main.tex': 'One.\r\nTwo three.\r\n' });
  const first = await join(ada, id, 'main.tex');
  first.provider.destroy();
  const live = srv.core.docs.loadedDocs(id)[0];
  // As 0.2.1 left it, with a struck passage across a line end.
  live.ydoc.transact(() => {
    live.text.delete(0, live.text.length);
    live.text.insert(0, 'One.\r\nTwo\r\n');
    live.ydoc.getMap('deletions').set('d1', { id: 'd1', u: 'x', n: 'X', t: 1, pos: null, runs: [{ s: ' three\r' }, { s: '\n.' }], inner: [['d2', 7]] });
  }, 'disk');
  live.diskText = live.text.toString();
  fs.writeFileSync(disk(srv.dataDir, id).at('main.tex'), 'One.\r\nTwo\r\n');
  await waitFor(() => !live.conns.size);
  srv.core.docs.sweep();
  assert.equal(srv.core.docs.loadedDocs(id).length, 0);
  const { doc, text } = await join(ada, id, 'main.tex');
  assert.equal(text.toString(), 'One.\nTwo\n');
  const del: any = doc.getMap('deletions').get('d1');
  assert.deepEqual(
    del.runs.map((r: any) => [r.s, r.at.length]),
    [
      [' three', 1],
      ['\n.', 1],
    ],
    'and each struck word knows its letters',
  );
});

const MAIN = '\\documentclass{article}\n\\usepackage[latin1]{inputenc}\n\\begin{document}\nSchrödinger in Zürich.\n\\input{two}\nEnd.\n\\end{document}\n';

test('the first edit in a file from before UTF-8 keeps every letter, and the paper compiles before and after', async () => {
  const id = await project({ 'main.tex': latin1(MAIN), 'two.tex': latin1('Poincaré.\r\n'), 'refs.bib': '@book{a}\n', 'plot.dat': latin1('\0é') });
  const d = disk(srv.dataDir, id);
  const compiled = async () => {
    const r = await ada.call('POST', P(id, '/compile'), {});
    assert.equal(r.status, 'success', JSON.stringify(r.entries));
  };
  await compiled();
  const { text } = await join(ada, id, 'main.tex');
  const { said, close } = await listen(ada, id);
  assert.match(text.toString(), /Schrödinger in Zürich/);
  await sleep(700);
  assert.deepEqual(new Uint8Array(d.bytes('main.tex')), latin1(MAIN), 'opening changes nothing');
  text.insert(text.toString().indexOf('End.'), 'New. ');
  await sleep(50);
  // Whoever compiles at once gets what they see.
  await compiled();
  const now = MAIN.replace('End.', 'New. End.').replace('latin1', 'utf8');
  assert.equal(d.read('main.tex'), now);
  await waitFor(() => text.toString() === now);
  assert.equal(d.read('two.tex'), 'Poincaré.\n');
  assert.deepEqual(new Uint8Array(d.bytes('plot.dat')), latin1('\0é'));
  await waitFor(() => said(/saved as UTF-8 now.*main\.tex.*History/));
  close();
  const history = await ada.call('GET', P(id, '/history'));
  const last = history.at(-1).sha;
  const old = Buffer.from(await (await ada.fetchRaw(P(id, `/history/file?sha=${last}&path=main.tex&download=1`))).arrayBuffer());
  assert.deepEqual(new Uint8Array(old), latin1(MAIN), 'the old file is in History');
  assert.match(
    await ada.call('GET', P(id, `/history/diff?from=${last}&to=WORKTREE&path=main.tex&whole=1`)),
    /^ Schrödinger in Zürich\.$|^-Schrödinger[^]*^\+Schrödinger/m,
  );
  // One file from back then fits the others as they are now.
  await ada.call('POST', P(id, '/history/restore'), { sha: last, path: 'main.tex' });
  assert.equal(d.read('main.tex'), MAIN.replace('latin1', 'utf8'));
  await compiled();
});

test('an accent typed in a document that says latin1 is no mess in the PDF', async () => {
  const id = await project({ 'main.tex': MAIN.replace(/[öü]/g, 'o').replace('\\input{two}\n', ''), 'notes.txt': 'x' });
  const { text } = await join(ada, id, 'main.tex');
  text.insert(text.toString().indexOf('End.'), 'x');
  const d = disk(srv.dataDir, id);
  await waitFor(() => d.read('main.tex').includes('xEnd.'));
  assert.match(d.read('main.tex'), /latin1/);
  text.insert(text.toString().indexOf('End.'), 'ü');
  await waitFor(() => d.read('main.tex').includes('xüEnd.'));
  assert.match(d.read('main.tex'), /\[utf8\]\{inputenc\}/);
});

test('reads old encodings, and finds where a document names its own', () => {
  assert.deepEqual(decodeText(latin1('a\r\nb\rc\x80')), { text: 'a\nb\nc€', old: true });
  assert.deepEqual(
    decodeText(Uint8Array.from([0x8a]), () => 'applemac'),
    { text: 'ä', old: true },
  );
  assert.deepEqual(decodeText(Uint8Array.from([0xff, 0xfe, 0x61, 0])), { text: 'a', old: true });
  assert.equal(mixedText(Buffer.concat([Buffer.from('-é\n', 'latin1'), Buffer.from('+é\n')])), '-é\n+é\n');
  assert.equal(namedEncoding('% \\usepackage[latin1]{inputenc}\n\\usepackage[utf8]{inputenc}'), 'utf8');
  assert.equal(namedEncoding('50\\% \\usepackage[T1,ansinew]{inputenc}'), 'ansinew');
  const say = (t: string) => sayUtf8(t).reduceRight((s, e) => s.slice(0, e.from) + e.insert + s.slice(e.to), t);
  assert.equal(
    say('%!TeX encoding = latin1\n\\usepackage [ applemac ] {inputenc}\\inputencoding{cp1252}'),
    '%!TeX encoding = UTF-8\n\\usepackage [utf8] {inputenc}\\inputencoding{utf8}',
  );
  assert.equal(say('\\usepackage[utf8x]{inputenc}%\\usepackage[latin1]{inputenc}'), '\\usepackage[utf8x]{inputenc}%\\usepackage[latin1]{inputenc}');
  const files = inUtf8('main.tex', [
    ['main.tex', '\\usepackage[applemac]{inputenc}'],
    ['a.tex', Uint8Array.from([0x8a])],
    ['b.tex', 'fine'],
    ['p.svg', latin1('é')],
  ]);
  assert.deepEqual(
    [...files],
    [
      ['a.tex', 'ä'],
      ['main.tex', '\\usepackage[utf8]{inputenc}'],
    ],
  );
});
