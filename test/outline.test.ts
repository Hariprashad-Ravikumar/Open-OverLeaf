/** The contents of a paper across its files, against what real TeX numbers. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Paper } from '../shared/notes.js';
import { joinAux, titleText, type OutlineEntry } from '../shared/outline.js';
import { paper } from './paper.js';

const brief = (list: OutlineEntry[]) => list.map((o) => [o.kind, o.level, o.number, o.title, `${o.file}:${o.line}`, o.page, o.folio].join(' | '));
async function outlined(files: Record<string, string>, change?: Record<string, string>, engine?: string) {
  const p = await paper(files, engine);
  const aux = joinAux('main.aux', (n) => (fs.existsSync(path.join(p.dir, n)) ? fs.readFileSync(path.join(p.dir, n), 'utf8') : null));
  const now = { ...files, ...change };
  const it = new Paper(
    (f) => now[f] ?? null,
    () => Object.keys(now),
  );
  it.refresh();
  const before = brief(it.outline('main.tex'));
  it.use({ id: '1', sync: p.sync, texts: files, aux: [aux] });
  it.refresh();
  return { before, after: brief(it.outline('main.tex')) };
}

const thesis = {
  'main.tex': `\\documentclass{report}
\\usepackage{graphicx,hyperref}
\\newcommand{\\todo}[1]{}
\\begin{document}
\\pagenumbering{roman}
\\tableofcontents
\\chapter*{Thanks}
\\cleardoublepage\\pagenumbering{arabic}
\\part{First}
\\include{ch/one}
\\appendix
\\include{ch/two}
\\end{document}
`,
  'ch/one.tex': `\\chapter[Short]{The \\emph{long} title of $\\alpha$-decay\\footnote{x}}\\label{one}
Text. % TODO: say more
\\section{A}
\\todo{Check \\emph{this} value}
\\section*{No number}
\\begin{figure}Picture\\caption[Brief]{A long caption}\\label{f}\\end{figure}
\\clearpage
\\begin{table}Cells\\caption{Values for $x^2$ \\& more}\\end{table}
\\begin{verbatim}
\\section{Not a heading} % TODO nothing
\\end{verbatim}
\\section{B}
`,
  'ch/two.tex': `\\chapter{Proofs}\n\\section{Lemma~\\ref{one} and \\texorpdfstring{$x$}{x}}\n`,
};

test('a thesis: chapters in files, an appendix, short captions, to-dos and roman pages', async () => {
  const { before, after } = await outlined(thesis);
  assert.deepEqual(after, [
    'section | 1 |  | Thanks | main.tex:7 | 2 | ',
    'section | 0 | I | First | main.tex:9 | 3 | 1',
    'section | 1 | 1 | Short | ch/one.tex:1 | 4 | 2',
    'todo | 2 |  | say more | ch/one.tex:2 | 4 | ',
    'section | 2 | 1.1 | A | ch/one.tex:3 | 4 | 2',
    'todo | 3 |  | Check this value | ch/one.tex:4 | 4 | ',
    'section | 2 |  | No number | ch/one.tex:5 | 4 | ',
    'figure | 3 | 1.1 | Brief | ch/one.tex:6 | 4 | 2',
    'table | 3 | 1.1 | Values for $x^2$ & more | ch/one.tex:8 | 5 | 3',
    'section | 2 | 1.2 | B | ch/one.tex:12 | 5 | 3',
    'section | 1 | A | Proofs | ch/two.tex:1 | 6 | 4',
    'section | 2 | A.1 | Lemma and $x$ | ch/two.tex:2 | 6 | 4',
  ]);
  // Before the first compile the numbers are counted, and nobody knows a page.
  const numbers = (l: string[]) => l.map((x) => x.split(' | ')[2]);
  assert.deepEqual(numbers(before), numbers(after));
  assert.ok(before.every((x) => x.endsWith(' |  | ')));
});

test('an article that changed since the last compile keeps the numbers that still fit', async () => {
  const files = {
    'main.tex': `\\documentclass[twocolumn]{article}\\usepackage[T1]{fontenc}\\begin{document}
\\section{Pr\\'esentation}
\\subsection{D\\'etails}
\\section{Results}
\\section{Results}
\\subsection{More}
\\section{End}
\\end{document}`,
  };
  const now = files['main.tex'].replace("D\\'etails", 'Détails, encore').replace('\\section{End}', '\\section{New}\n% FIXME\n\\section{End}');
  const { after } = await outlined(files, { 'main.tex': now });
  assert.deepEqual(after, [
    'section | 2 | 1 | Présentation | main.tex:2 | 1 | 1',
    'section | 3 | 1.1 | Détails, encore | main.tex:3 | 1 | 1',
    'section | 2 | 2 | Results | main.tex:4 | 1 | 1',
    'section | 2 | 3 | Results | main.tex:5 | 1 | 1',
    'section | 3 | 3.1 | More | main.tex:6 | 1 | 1',
    'section | 2 |  | New | main.tex:7 | 1 | ',
    'todo | 3 |  | FIXME | main.tex:8 | 1 | ',
    'section | 2 | 4 | End | main.tex:9 | 1 | 1',
  ]);
});

test('titles are plain text with their formulas left as they are', () => {
  assert.equal(titleText('On \\textbf{the} $\\mathbb{R}^{n}$ case\\label{x} \\\\ of \\(a_1\\)'), 'On the $\\mathbb{R}^{n}$ case of $a_1$');
  assert.equal(titleText('\\me{} again', { me: { args: 0, first: null, body: 'Ada' } }), 'Ada again');
});

test('a long thesis takes no time between two keystrokes, and files that hold each other end', () => {
  const files: Record<string, string> = { 'main.tex': '\\documentclass{report}\\begin{document}' };
  for (let i = 0; i < 30; i++) {
    files['main.tex'] += `\\include{c${i}}\n`;
    files[`c${i}.tex`] =
      `\\chapter{C ${i}}\n` + Array.from({ length: 30 }, (_, k) => `\\section{S ${k}}\n${'Some words of text. '.repeat(100)}\n`).join('') + '\\input{main}';
  }
  const it = new Paper(
    (f) => files[f] ?? null,
    () => Object.keys(files),
  );
  it.refresh();
  assert.equal(it.outline('main.tex').length, 30 * 31);
  const t = performance.now();
  for (let i = 0; i < 5; i++) {
    files['c3.tex'] += 'x';
    it.refresh();
    it.outline('main.tex');
  }
  assert.ok((performance.now() - t) / 5 < 60, `${(performance.now() - t) / 5} ms`);
});
