/** What happens to projects that come in from elsewhere, without a server: reading zips, settings and first problems. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { fingerprint, fromBytes, listZip, openEntry, unpackDrop, zipGuard } from '../shared/zip.js';
import { detectSettings, verdict } from '../shared/moving.js';
import type { LogEntry } from '../shared/logparser.js';

const drop = (name: string, data: Uint8Array) => ({ name, data: fromBytes(data) });
const paper = (text: string) => zipSync({ 'main.tex': strToU8(text), 'figs/a.png': new Uint8Array([1, 2, 3]) });

test('a zip is listed without unpacking it, and one file comes out right', async () => {
  const data = zipSync({ 'a b/é.tex': strToU8('hello '.repeat(500)), 'stored.bin': [new Uint8Array([9, 8, 7]), { level: 0 }] });
  const src = fromBytes(data);
  const list = await listZip(src);
  assert.deepEqual(
    list.map((e) => [e.name, e.size]),
    [
      ['a b/é.tex', 3000],
      ['stored.bin', 3],
    ],
  );
  const text = await openEntry(src, list[0]);
  assert.equal(strFromU8(await text.read(0, text.size)), 'hello '.repeat(500));
  const stored = await openEntry(src, list[1]);
  assert.deepEqual([...(await stored.read(1, 3))], [8, 7]);
  await assert.rejects(listZip(fromBytes(strToU8('no zip'))), /not a zip/);
  await assert.rejects(listZip(fromBytes(data.slice(0, data.length - 40))), /not a zip|damaged/);
});

test('a zip that says less than it holds gives no more than it said', async () => {
  const data = zipSync({ 'a.txt': new Uint8Array(100_000) });
  // The size in the list of contents, changed to 10.
  const view = new DataView(data.buffer);
  for (let i = 0; i < data.length - 4; i++) if (view.getUint32(i, true) === 100_000) view.setUint32(i, 10, true);
  const src = fromBytes(data);
  await assert.rejects(
    openEntry(src, (await listZip(src))[0]).then((e) => e.read(0, e.size)),
    /damaged/,
  );
});

test('the zip with one zip for each project becomes a list of projects', async () => {
  const outer = zipSync({
    'Thesis.zip': [paper('one'), { level: 0 }],
    'Übung (draft 2).zip': [paper('two'), { level: 6 }],
    '__MACOSX/._Thesis.zip': strToU8('junk'),
  });
  const { parcels, refused } = await unpackDrop([drop('Overleaf Projects (2 items).zip', outer)]);
  assert.deepEqual(
    parcels.map((p) => p.name),
    ['Thesis', 'Übung (draft 2)'],
  );
  assert.deepEqual(refused, []);
  for (const [i, text] of ['one', 'two'].entries()) {
    const src = await parcels[i].open();
    const list = await listZip(src);
    const main = await openEntry(
      src,
      list.find((e) => e.name === 'main.tex')!,
    );
    assert.equal(strFromU8(await main.read(0, main.size)), text);
  }
});

test('several zips and a folder of zips work too, and other files are named', async () => {
  const { parcels, refused } = await unpackDrop([
    drop('a.zip', paper('a')),
    drop('from overleaf/b.zip', paper('b')),
    drop('notes.docx', strToU8('x')),
    drop('.DS_Store', strToU8('x')),
    drop('broken.zip', strToU8('not a zip at all, just some text that is long enough')),
    drop('empty.zip', zipSync({})),
  ]);
  assert.deepEqual(
    parcels.map((p) => p.name),
    ['a', 'b'],
  );
  assert.deepEqual(
    refused.map((r) => r.name),
    ['notes.docx', 'broken.zip', 'empty.zip'],
  );
  assert.match(refused[0].why, /not a \.zip/);
});

test('an ordinary project that happens to hold a zip stays one project', async () => {
  const one = zipSync({ 'main.tex': strToU8('x'), 'data/raw.zip': zipSync({ 'a.csv': strToU8('1') }) });
  const { parcels } = await unpackDrop([drop('Paper.zip', one)]);
  assert.deepEqual(
    parcels.map((p) => p.name),
    ['Paper'],
  );
});

test('only one level is unpacked', async () => {
  const deep = zipSync({ 'outer.zip': zipSync({ 'inner.zip': zipSync({ 'main.tex': strToU8('x') }) }) });
  const { parcels } = await unpackDrop([drop('x.zip', deep)]);
  await assert.rejects(parcels[0].open(), /more zips/);
});

test('the same project downloaded twice has the same fingerprint, whatever the dates in the zip say', async () => {
  const at = (mtime: string, text = 'same') => zipSync({ 'main.tex': [strToU8(text), { mtime }], 'b.tex': [strToU8('b'), { mtime }] });
  const print = async (z: Uint8Array) => fingerprint(await listZip(fromBytes(z)));
  assert.equal(await print(at('2020-01-01')), await print(at('2024-05-05')));
  assert.notEqual(await print(at('2020-01-01')), await print(at('2020-01-01', 'diff')));
});

test('too much, too many and too tightly packed are refused before anything is unpacked', () => {
  const big = zipGuard(1000);
  assert.ok(big({ originalSize: 900, size: 500 }));
  assert.throws(() => big({ originalSize: 200, size: 100 }), /larger than/);
  const many = zipGuard(1e9);
  assert.throws(() => {
    for (let i = 0; i < 30_000; i++) many({ originalSize: 1, size: 1 });
  }, /files/);
  assert.throws(() => zipGuard(1e9)({ originalSize: 200e6, size: 200e3 }), /unpack/i);
});

const settings = (files: Record<string, string>) => detectSettings(Object.keys(files), (p) => files[p] ?? '');
const doc = (preamble = '') => `\\documentclass{article}\n${preamble}\n\\begin{document}x\\end{document}\n`;

test('the compiler comes from the magic comment, latexmkrc or what the document loads', () => {
  assert.deepEqual(settings({ 'main.tex': doc() }), { main: 'main.tex', compiler: 'pdflatex' });
  assert.equal(settings({ 'main.tex': `% !TeX program = xelatex\n${doc()}` }).compiler, 'xelatex');
  assert.equal(settings({ 'main.tex': `%!TEX TS-program = LuaLaTeX\n${doc()}` }).compiler, 'lualatex');
  assert.equal(settings({ 'main.tex': `% !TEX program=latexmk\n${doc()}` }).compiler, 'pdflatex');
  assert.equal(settings({ 'main.tex': doc(), latexmkrc: '$pdf_mode = 4; # lualatex' }).compiler, 'lualatex');
  assert.equal(settings({ 'main.tex': doc(), '.latexmkrc': '$pdf_mode=5;' }).compiler, 'xelatex');
  assert.equal(settings({ 'main.tex': doc(), latexmkrc: "$pdflatex = 'xelatex -synctex=1 %O %S';" }).compiler, 'xelatex');
  assert.equal(settings({ 'main.tex': doc(), latexmkrc: '# $pdf_mode = 4;\n$pdf_mode = 1;' }).compiler, 'pdflatex');
  assert.equal(settings({ 'main.tex': doc('\\usepackage{fontspec}\n\\setmainfont{Inter}') }).compiler, 'xelatex');
  assert.equal(settings({ 'main.tex': doc('\\usepackage[no-math]{amsmath, unicode-math}') }).compiler, 'xelatex');
  assert.equal(settings({ 'main.tex': doc('% \\usepackage{fontspec}') }).compiler, 'pdflatex');
  assert.equal(settings({ 'main.tex': doc('\\usepackage{luacode}') }).compiler, 'lualatex');
  assert.equal(settings({ 'main.tex': '\\documentclass[UTF8]{ctexart}\\begin{document}x\\end{document}' }).compiler, 'xelatex');
  // A template that works with either looks before it loads.
  assert.equal(settings({ 'main.tex': doc('\\usepackage{iftex}\\ifPDFTeX\\usepackage[T1]{fontenc}\\else\\usepackage{fontspec}\\fi') }).compiler, 'pdflatex');
  // The university class loads it, not the document.
  assert.equal(settings({ 'main.tex': '\\documentclass{uni}\\begin{document}x\\end{document}', 'uni.cls': '\\RequirePackage{fontspec}' }).compiler, 'xelatex');
  assert.equal(settings({ 'main.tex': doc(), 'unused.cls': '\\RequirePackage{fontspec}' }).compiler, 'pdflatex');
});

test('the main document comes from what the files say about themselves', () => {
  assert.equal(settings({ 'a.tex': doc(), 'main.tex': doc() }).main, 'main.tex');
  assert.equal(settings({ 'a.tex': doc(), 'main.tex': doc(), latexmkrc: "@default_files = ('a.tex');" }).main, 'a.tex');
  assert.equal(
    settings({ 'a.tex': doc(), 'z.tex': doc(), 'ch/one.tex': '% !TeX root = ../z.tex\nText', 'ch/two.tex': '% !TeX root = ../z.tex' }).main,
    'z.tex',
  );
  assert.equal(settings({ 'a.tex': doc(), 'one.tex': '% !TeX root = gone.tex\nText' }).main, 'a.tex');
  assert.equal(settings({ 'a.tex': doc(), 'one.tex': '% !TeX root = ../../../etc/passwd\nText' }).main, 'a.tex');
  assert.deepEqual(settings({ 'data.csv': '1' }), { main: 'main.tex', compiler: 'pdflatex' });
});

const failed = (message: string, more: Partial<LogEntry> = {}) =>
  verdict({ status: 'error', pdf: false, entries: [{ severity: 'error', message, file: 'main.tex', line: 3, context: '', ...more }] });

test('a finished compile says so, and a problem comes in plain words with what to do', () => {
  assert.deepEqual(verdict({ status: 'success', pdf: true, pages: 12, entries: [] }), { kind: 'ok', text: 'PDF made, 12 pages' });
  assert.equal(verdict({ status: 'success', pdf: true, pages: 1, entries: [] }).text, 'PDF made, 1 page');
  const half = verdict({
    status: 'failure',
    pdf: true,
    pages: 3,
    entries: [{ severity: 'error', message: 'Undefined control sequence.', file: 'a.tex', line: 9, context: 'l.9 \\foo', hint: '\\foo is misspelled.' }],
  });
  assert.equal(half.kind, 'partly');
  assert.match(half.text, /^PDF made, 3 pages, with 1 error/);
  assert.match(half.todo!, /foo is misspelled/);
  assert.deepEqual([half.file, half.line], ['a.tex', 9]);
});

test('the problems people meet right after moving are named', () => {
  let v = failed("LaTeX Error: File `siunitx.sty' not found.");
  assert.equal(v.text, 'The package siunitx is missing');
  assert.match(v.todo!, /install/);
  v = failed("LaTeX Error: File `elsevier-new.cls' not found.");
  assert.equal(v.text, 'The document class elsevier-new is missing');
  assert.match(v.todo!, /upload elsevier-new\.cls/i);
  v = failed('Package minted Error: You must invoke LaTeX with the -shell-escape flag.');
  assert.match(v.text, /minted runs other programs/);
  assert.match(v.todo!, /OPEN_OVERLEAF_SHELL_ESCAPE/);
  v = failed("Package svg Error: File `a_svg-tex.pdf' is missing.");
  assert.match(v.text, /svg runs other programs/);
  assert.match(v.todo!, /PDF/);
  v = failed("Package tikz Error: Sorry, the system call 'pdflatex -halt-on-error' did NOT result in a usable output file 'main-figure0'");
  assert.match(v.text, /tikz runs other programs/);
  v = failed('Package fontspec Error: The font "Garamond Nowhere" cannot be found.');
  assert.equal(v.text, 'The font Garamond Nowhere is missing');
  assert.match(v.todo!, /\.otf or \.ttf/);
  v = failed('Fatal Package fontspec Error: The fontspec package requires either XeTeX or');
  assert.match(v.todo!, /XeLaTeX/);
  v = failed("LaTeX Error: File `missing.tex' not found.");
  assert.equal(v.text, 'The file missing.tex is missing');
  v = failed("BibTeX: I couldn't open style file nojournal.bst");
  assert.equal(v.text, 'The bibliography style nojournal is missing');
  v = failed('Font \\x=nofont at 10.0pt not loadable: Metric (TFM) file not found.');
  assert.equal(v.text, 'The font nofont is missing');
  v = verdict({ status: 'timeout', pdf: false, entries: [] });
  assert.match(v.text, /took too long/);
  v = failed('Something nobody has seen before.');
  assert.equal(v.text, 'Something nobody has seen before.');
  assert.match(v.todo!, /line 3 of main\.tex/);
});

test('a picture that is there as EPS is not called missing', () => {
  const v = verdict(
    {
      status: 'failure',
      pdf: true,
      entries: [{ severity: 'error', message: "LaTeX Error: File `figs/a' not found.", file: 'main.tex', line: 1, context: '' }],
    },
    ['main.tex', 'figs/a.eps'],
  );
  assert.match(v.todo!, /figs\/a\.eps.*PDF/);
});

test('the browser says plainly what it cannot run', () => {
  const v = failed('XeLaTeX does not run in the browser.', { hint: 'Choose pdfLaTeX in Settings, or open this project on an Open-OverLeaf server.' });
  assert.equal(v.text, 'XeLaTeX does not run in the browser.');
  assert.match(v.todo!, /pdfLaTeX/);
});
