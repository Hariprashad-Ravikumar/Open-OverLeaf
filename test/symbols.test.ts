import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePicture, symbolsOf } from '../shared/project.js';

const files: Record<string, string> = {
  'main.tex': [
    '\\documentclass{article}',
    '\\usepackage[a]{amsmath, booktabs}',
    '\\graphicspath{{img/}}',
    '\\newcommand{\\R}{\\mathbb{R}}',
    '\\newtheorem{claim}{Claim}',
    '\\begin{document}',
    '\\section{First steps}\\label{sec:first}',
    '\\begin{equation}\\label{eq:one} a = b \\end{equation}',
    '\\begin{align}',
    '  x &= 1 \\label{eq:x} \\\\',
    '  y &= \\begin{cases} 1 \\\\ 2 \\end{cases} \\label{eq:y}',
    '\\end{align}',
    '\\begin{figure}\\centering',
    '  \\includegraphics[width=1cm]{plot}',
    '  \\caption[short]{A plot of $x$.}\\label{fig:plot}',
    '\\end{figure}',
    '\\begin{claim}[Mine]\\label{cl:a} All is well. \\end{claim}',
    '% \\label{gone}',
    '\\begin{lstlisting}[caption={Some code}, label=lst:a]',
    'x \\label{notme}',
    '\\end{lstlisting}',
    '\\begin{thebibliography}{9}\\bibitem{old} A. Author, \\emph{Old book}, 1950.\\end{thebibliography}',
    '\\end{document}',
  ].join('\n'),
  'refs.bib':
    '@book{one, title={One}, year=2001}\n\n@article{two,\n author={Noether, Emmy and Curie, Marie}, title={Two}, journal={J}, year=1918, ids={deux, zwei}}\n',
};
const list = [...Object.keys(files), 'img/plot.pdf', 'other/plot.png'].map((path) => ({ path, size: (files[path] ?? '').length }));
const symbols = (aux: string[] = []) => symbolsOf(list, (p) => files[p] ?? null, aux);

test('a label says what it is on', () => {
  const by = Object.fromEntries(symbols().labels.map((l) => [l.name, l]));
  assert.deepEqual(by['sec:first'], { name: 'sec:first', file: 'main.tex', line: 7, kind: 'section', text: 'First steps' });
  assert.equal(by['eq:one'].kind, 'equation');
  assert.equal(by['eq:one'].text, 'a = b');
  assert.equal(by['eq:x'].text, 'x &= 1');
  assert.match(by['eq:y'].text, /^y &= \\begin\{cases\} 1 \\\\ 2 \\end\{cases\}$/);
  assert.equal(by['eq:y'].line, 11);
  assert.deepEqual([by['fig:plot'].kind, by['fig:plot'].text, by['fig:plot'].picture], ['figure', 'A plot of $x$.', 'img/plot.pdf']);
  assert.deepEqual([by['cl:a'].kind, by['cl:a'].text], ['claim', 'All is well.']);
  assert.deepEqual([by['lst:a'].kind, by['lst:a'].text, by['lst:a'].line], ['listing', 'Some code', 19]);
  assert.equal(by.gone, undefined);
  assert.equal(by.notme, undefined);
});

test('numbers and pages come from the last compile', () => {
  const aux =
    '\\newlabel{sec:first}{{1}{3}{First steps}{section.1}{}}\n\\newlabel{sec:first@cref}{{[section][1][]1}{[1][3][]3}}\n\\newlabel{fig:plot}{{2{a}}{4}}\n';
  const by = Object.fromEntries(symbols([aux]).labels.map((l) => [l.name, l]));
  assert.deepEqual([by['sec:first'].number, by['sec:first'].page], ['1', '3']);
  assert.equal(by['fig:plot'].number, '2a');
  assert.equal(by['eq:one'].number, undefined);
});

test('references say who wrote them and where they are', () => {
  const s = symbols();
  const two = s.cites.find((c) => c.key === 'two')!;
  assert.deepEqual([two.people, two.line, two.ids], ['Emmy Noether, Marie Curie', 3, ['deux', 'zwei']]);
  const old = s.cites.find((c) => c.key === 'old')!;
  assert.deepEqual([old.title, old.file, old.line], ['A. Author, Old book, 1950.', 'main.tex', 22]);
  assert.deepEqual(s.packages, ['amsmath', 'booktabs']);
  assert.deepEqual(s.macros, { '\\R': '\\mathbb{R}' });
  assert.deepEqual(s.unsure, { labels: false, cites: false });
  assert.equal(symbolsOf([{ path: 'big.bib', size: 3_000_000 }], () => null).unsure.cites, true);
  const one = (text: string) => symbolsOf([{ path: 'a.tex', size: 1 }], () => text).unsure;
  assert.deepEqual(one('\\bibliography{refs}'), { labels: false, cites: true });
  assert.deepEqual(one('\\newcommand{\\eqn}[1]{\\label{eq:#1}}'), { labels: true, cites: false });
  assert.deepEqual(one('\\externaldocument{other}'), { labels: true, cites: false });
});

test('a picture is found the way LaTeX finds it', () => {
  const all = ['a.png', 'img/b.pdf', 'img/b.png', 'deep/er/c.jpg', 'notes.tex'];
  assert.equal(resolvePicture(all, 'a'), 'a.png');
  assert.equal(resolvePicture(all, 'b', ['./img/']), 'img/b.pdf');
  assert.equal(resolvePicture(all, 'img/b.png'), 'img/b.png');
  assert.equal(resolvePicture(all, 'c.jpg'), 'deep/er/c.jpg');
  assert.equal(resolvePicture(all, 'notes'), null);
  assert.equal(resolvePicture(all, ''), null);
});
