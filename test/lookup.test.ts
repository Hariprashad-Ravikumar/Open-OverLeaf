import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookUp } from '../client/src/editor/lookup.js';
import { thingAt } from '../shared/names.js';
import { symbolsOf } from '../shared/project.js';

const files: Record<string, string> = {
  'main.tex': '\\graphicspath{{img/}}\\section{Old title}\\label{sec:a}\\input{parts/one}\\bibliography{refs}',
  'parts/one.tex':
    '\\chapter{One}\\label{ch:one}\n\\begin{equation}\\label{eq:a} a=b \\end{equation}\n\\begin{figure}\\includegraphics{plot}\\caption{A \\emph{plot}}\\label{fig:a}\\end{figure}',
  'refs.bib': '@article{noether,\n author={Emmy Noether}, title={Invariante Variationsprobleme}, journal={Nachrichten}, year={1918}}',
};
const symbols = symbolsOf(
  [...Object.keys(files), 'img/plot.pdf'].map((path) => ({ path, size: 1 })),
  (p) => files[p] ?? null,
  ['\\newlabel{eq:a}{{2.1}{7}}\n\\newlabel{sec:a}{{1}{1}}\n'],
);
const look = (marked: string, path = 'main.tex') => {
  const doc = marked.replace('|', '');
  const { missing, ...rest } = lookUp(thingAt(doc, marked.indexOf('|'))!, doc, path, symbols);
  return missing ? rest.title : rest;
};

test('a reference says what it points at, in another file too', () => {
  assert.deepEqual(look('\\eqref{eq|:a}'), {
    title: 'Equation 2.1',
    note: 'page 7 · parts/one.tex, line 2',
    formula: 'a=b',
    at: { file: 'parts/one.tex', line: 2 },
  });
  assert.deepEqual(look('\\ref{fig|:a}'), {
    title: 'Figure',
    note: 'parts/one.tex, line 3',
    text: 'A \\emph{plot}',
    picture: 'img/plot.pdf',
    at: { file: 'parts/one.tex', line: 3 },
  });
  assert.equal((look('\\ref{ch|:one}') as { title: string }).title, 'Chapter');
  assert.equal(look('\\ref{no|ne}'), 'There is no label called none');
});

test('what was just typed in this file counts before what was saved', () => {
  const now = look('\\section{New title}\n\\label{sec:a}\nSee \\ref{sec:|a}') as { title: string; text: string; at: object };
  assert.deepEqual([now.title, now.text, now.at], ['Section 1', 'New title', { file: 'main.tex', line: 2 }]);
});

test('citations, pictures and files are found', () => {
  assert.deepEqual(look('\\cite{noe|ther}'), {
    title: 'Invariante Variationsprobleme',
    text: 'Emmy Noether',
    note: 'Nachrichten, 1918 · refs.bib',
    at: { file: 'refs.bib', line: 1 },
  });
  assert.deepEqual(look('\\includegraphics{pl|ot}'), { title: 'img/plot.pdf', picture: 'img/plot.pdf', at: { file: 'img/plot.pdf' } });
  assert.deepEqual(look('\\input{parts/|one}'), { title: 'parts/one.tex', lines: 'parts/one.tex', at: { file: 'parts/one.tex' } });
  assert.deepEqual((look('\\input{o|ne}', 'parts/two.tex') as { at: object }).at, { file: 'parts/one.tex' });
  assert.deepEqual((look('\\bibliography{re|fs}') as { at: object }).at, { file: 'refs.bib' });
  assert.equal(look('\\input{thr|ee}'), 'There is no file called three');
});
