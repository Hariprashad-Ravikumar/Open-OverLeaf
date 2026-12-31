/**
 * The TeX that runs inside the browser, run here by Node. It needs the folder that browser/pack.mjs
 * writes, so without OPEN_OVERLEAF_TEX these tests are skipped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { nodeEngine } from '../client/src/local/tex/node';
import { latexmk, type Built } from '../client/src/local/tex/latexmk';
import { parseSync, pdfToSource, sourceToPdf } from '../shared/synctex';
import type { Files } from '../client/src/local/tex/engine';
import { parseTexLog } from '../shared/logparser';
import { fillTemplate } from '../shared/project';
import { png } from './helpers';

const dir = process.env.OPEN_OVERLEAF_TEX;
const opts = { skip: dir ? false : 'OPEN_OVERLEAF_TEX is not set' };
const engine = dir ? nodeEngine(dir) : null!;
const templates = path.resolve(import.meta.dirname, '../templates');
const files = (list: Record<string, string>): Files => new Map(Object.entries(list).map(([k, v]) => [k, new TextEncoder().encode(v)]));
const template = (id: string): Files => {
  const out: Files = new Map();
  for (const f of fs.readdirSync(path.join(templates, id), { recursive: true, encoding: 'utf8' })) {
    const abs = path.join(templates, id, f);
    if (f !== 'template.json' && fs.statSync(abs).isFile()) out.set(f, new TextEncoder().encode(fillTemplate(fs.readFileSync(abs, 'utf8'), 'A paper', 'Ada')));
  }
  return out;
};
const errors = (b: Built) => parseTexLog(b.log, '/work').filter((e) => e.severity === 'error');

for (const id of fs.readdirSync(templates))
  test(`the ${id} template compiles with its references settled`, opts, async () => {
    const b = await latexmk(await engine, { files: template(id), main: 'main.tex', aux: new Map() });
    assert.ok(b.pdf && b.pdf.length > 3000, b.output.slice(-2000));
    assert.deepEqual(errors(b), []);
    assert.doesNotMatch(b.log, /undefined references|Citation .* undefined/);
  });

test('a mistake is reported with its file and line, and the pages before it are kept', opts, async () => {
  const src = '\\documentclass{article}\n\\begin{document}\nOne\n\n\\textbff{two}\n\\end{document}\n';
  const b = await latexmk(await engine, { files: files({ 'main.tex': src }), main: 'main.tex', aux: new Map() });
  assert.ok(b.pdf);
  assert.deepEqual(
    errors(b).map((e) => [e.file, e.line]),
    [['main.tex', 5]],
  );
});

test('a package that does not exist says so', opts, async () => {
  const src = '\\documentclass{article}\n\\usepackage{nosuchpackage}\n\\begin{document}\nOne\n\\end{document}\n';
  const b = await latexmk(await engine, { files: files({ 'main.tex': src }), main: 'main.tex', aux: new Map() });
  assert.match(errors(b)[0].message, /nosuchpackage/);
});

test('an index is sorted and a second compile is one run', opts, async () => {
  const src =
    '\\documentclass{article}\\usepackage{makeidx}\\makeindex\\begin{document}\\tableofcontents\\section{A}zebra\\index{zebra} apple\\index{apple}\\printindex\\end{document}\n';
  const first = await latexmk(await engine, { files: files({ 'main.tex': src }), main: 'main.tex', aux: new Map() });
  const ind = new TextDecoder().decode(first.aux.get('main.ind'));
  assert.ok(ind.indexOf('apple') < ind.indexOf('zebra') && ind.includes('apple'));
  const second = await latexmk(await engine, { files: files({ 'main.tex': src }), main: 'main.tex', aux: first.aux });
  assert.equal(second.output.match(/^\$ /gm)?.length, 1);
});

test('a paper in a folder finds its own files, and one chapter can be set alone', opts, async () => {
  const list = files({
    'paper/main.tex':
      '\\documentclass{report}\\begin{document}\\include{chapters/one}\\include{chapters/two}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}\n',
    'paper/chapters/one.tex': '\\chapter{One}\\label{one}First \\cite{k}.\n',
    'paper/chapters/two.tex': '\\chapter{Two}See \\ref{one}.\n',
    'paper/refs.bib': '@book{k, author={A}, title={B}, year=2000, publisher={C}}\n',
  });
  const whole = await latexmk(await engine, { files: list, main: 'paper/main.tex', aux: new Map() });
  assert.deepEqual(errors(whole), []);
  assert.doesNotMatch(whole.log, /undefined references|Citation .* undefined/);
  assert.deepEqual(whole.read.sort(), [...list.keys()].sort());
  const part = await latexmk(await engine, { files: list, main: 'paper/main.tex', aux: whole.aux, only: 'paper/chapters/two.tex' });
  assert.equal(part.part, 'chapters/two');
  assert.doesNotMatch(part.log, /undefined references/);
});

test('a draft has boxes in place of the pictures', opts, async () => {
  const list = files({
    'main.tex': '\\documentclass{article}\\usepackage{graphicx}\\begin{document}Text \\includegraphics[width=2cm]{a.png}\\end{document}\n',
  });
  list.set('a.png', new Uint8Array(png(40, 40)));
  const has = (b: Built) => /\/Subtype\s*\/Image/.test(Buffer.from(b.pdf!).toString('latin1'));
  assert.ok(has(await latexmk(await engine, { files: list, main: 'main.tex', aux: new Map() })));
  const draft = await latexmk(await engine, { files: list, main: 'main.tex', aux: new Map(), draft: true });
  assert.deepEqual(errors(draft), []);
  assert.ok(!has(draft));
});

test('the PDF and the source point to each other', opts, async () => {
  const src =
    '\\documentclass{article}\n\\begin{document}\nFirst paragraph.\n\n\\vspace{5cm}\nSecond paragraph.\n\\newpage\nThird paragraph.\n\\end{document}\n';
  const b = await latexmk(await engine, { files: files({ 'main.tex': src }), main: 'main.tex', aux: new Map() });
  const s = parseSync(gunzipSync(b.synctex!).toString());
  const at = (line: number) => sourceToPdf(s, 'main.tex', line)[0];
  assert.equal(at(3).page, 1);
  assert.equal(at(8).page, 2);
  assert.ok(at(6).v - at(3).v > 100);
  for (const line of [3, 6, 8]) {
    const box = at(line);
    const { file, line: found } = pdfToSource(s, box.page, box.h + 20, box.v - 3)!;
    assert.deepEqual([file, found], ['main.tex', line]);
  }
});

const bib = (keys: string[]) => keys.map((k) => `@book{${k}, author={Author ${k}}, title={Title ${k}}, year=2000, publisher={P}}\n`).join('');
const paper = (cites: string, extra = '') =>
  `\\documentclass{article}\\begin{document}${extra}\\section{Alpha}Text ${cites}.\\bibliographystyle{plain}\\bibliography{refs}\\end{document}\n`;
const undefinedIn = (b: Built) => /undefined references|undefined citations|Citation .* undefined/.test(b.log);

test('a paper that comes with its finished references and no database keeps them', opts, async () => {
  const bbl = '\\begin{thebibliography}{1}\\bibitem{a} Author a.\\end{thebibliography}\n';
  const list = files({ 'main.tex': paper('\\cite{a}'), 'main.bbl': bbl });
  let aux: Files = new Map();
  for (let i = 0; i < 2; i++) {
    const b = await latexmk(await engine, { files: list, main: 'main.tex', aux });
    assert.equal(undefinedIn(b), false);
    assert.equal(b.blg, '');
    aux = b.aux;
  }
});

test('an old .bbl in the project does not win over the database', opts, async () => {
  const old = '\\begin{thebibliography}{1}\\bibitem{a} Old.\\end{thebibliography}\n';
  let aux: Files = new Map();
  for (const cites of ['\\cite{a}', '\\cite{a,b}', '\\cite{a,b}']) {
    const b = await latexmk(await engine, { files: files({ 'main.tex': paper(cites), 'main.bbl': old, 'refs.bib': bib(['a', 'b']) }), main: 'main.tex', aux });
    assert.equal(undefinedIn(b), false, cites);
    assert.match(new TextDecoder().decode(b.aux.get('main.bbl')), /Title a/);
    aux = b.aux;
  }
});

test('old build files in the project do not freeze the contents list', opts, async () => {
  const stale = { 'main.toc': '\\contentsline {section}{\\numberline {1}Old}{1}{}%\n', 'main.aux': '\\relax\n' };
  const b = await latexmk(await engine, {
    files: files({ 'main.tex': paper('x', '\\tableofcontents').replace(/\\bibliography.*(?=\\end\{doc)/, ''), ...stale }),
    main: 'main.tex',
    aux: new Map(),
  });
  assert.match(new TextDecoder().decode(b.aux.get('main.toc')), /Alpha/);
  assert.ok((b.output.match(/^\$ pdflatex/gm)?.length ?? 0) >= 2);
});

test('stopping at the first error still settles references when there is none', opts, async () => {
  const b = await latexmk(await engine, {
    files: files({ 'main.tex': paper('\\cite{a}'), 'refs.bib': bib(['a']) }),
    main: 'main.tex',
    aux: new Map(),
    stopOnError: true,
  });
  assert.equal(undefinedIn(b), false);
});

test('taking the bibliography out takes its errors away', opts, async () => {
  const bad = await latexmk(await engine, {
    files: files({ 'main.tex': paper('\\cite{a}'), 'refs.bib': '@book{a, title={T}\n' }),
    main: 'main.tex',
    aux: new Map(),
  });
  assert.notEqual(bad.blg, '');
  const b = await latexmk(await engine, {
    files: files({ 'main.tex': '\\documentclass{article}\\begin{document}x\\end{document}' }),
    main: 'main.tex',
    aux: bad.aux,
  });
  assert.equal(b.blg, '');
  assert.equal(b.aux.has('main.bbl'), false);
});

test('biblatex works with BibTeX, and an unknown key does not run TeX over and over', opts, async () => {
  const src =
    '\\documentclass{article}\\usepackage[backend=bibtex]{biblatex}\\addbibresource{refs.bib}\\begin{document}\\cite{a} \\cite{nope}\\printbibliography\\end{document}\n';
  const b = await latexmk(await engine, { files: files({ 'main.tex': src, 'refs.bib': bib(['a']) }), main: 'main.tex', aux: new Map() });
  assert.match(new TextDecoder().decode(b.aux.get('main.bbl')), /Title a/);
  assert.equal(b.aux.has('main.bcf'), false);
  assert.ok(b.output.match(/^\$ pdflatex/gm)!.length <= 4, String(b.output.match(/^\$ pdflatex/gm)!.length));
});
