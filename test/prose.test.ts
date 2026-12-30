/** What a grammar checker gets to read of a paper, and where in the source each letter of it stands. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { changeable, HOLE, placeOf, proseOf, sound } from '../shared/prose.js';

const Z = HOLE;
const read = (src: string) => proseOf(src).text.trim();
/** Where words stand in the prose. */
const at = (p: { text: string }, words: string): [number, number] => {
  const i = p.text.indexOf(words);
  assert.ok(i >= 0, `"${words}" in "${p.text}"`);
  return [i, i + words.length];
};
/** The source that a mark on these words would cover. */
const under = (src: string, words: string) => {
  const p = proseOf(src);
  const { from, to } = placeOf(p, ...at(p, words));
  return src.slice(from, to);
};
const mayChange = (src: string, words: string) => {
  const p = proseOf(src);
  return changeable(p, ...at(p, words));
};

test('commands go and their words stay', () => {
  assert.equal(read('The \\emph{recieved} signal of an $n$-body system~\\cite{x}.'), `The recieved signal of an ${Z}-body system.`);
  assert.equal(under('The \\emph{recieved} signal', 'recieved'), 'recieved');
  assert.equal(read('see~\\cite{a}.'), 'see.');
  assert.equal(read('as shown in \\cite{a}.'), `as shown in ${Z}.`);
  assert.equal(read('\\citet{a} find this.'), `${Z} find this.`);
  assert.equal(read('\\cite{a} shows this.'), `${Z} shows this.`);
  assert.equal(read('Section~\\ref{a} and Eq.~\\eqref{b} show it.'), `Section ${Z} and Eq. ${Z} show it.`);
  assert.equal(read("It isn't ``new'' -- or is it?"), 'It isn’t “new” – or is it?');
});

test('a formula, code or a number with a unit is one word', () => {
  assert.equal(read('A \\begin{equation}\\label{e} a = b \\end{equation} where $a$ is'), `A ${Z} where ${Z} is`);
  assert.equal(read('We get\n\\[ a = b. \\]\nThis is'), `We get ${Z}. This is`);
  for (const code of [
    '\\SI{3}{K}',
    '\\url{http://a.b/c}',
    '\\verb|x y|',
    '\\texttt{main.tex}',
    '\\path{a/b}',
    '\\qty[per-mode=symbol]{3}{K}',
    '\\gls{qcd}',
    '\\lstinline{a b}',
  ])
    assert.equal(read(`We take ${code} and go on.`), `We take ${Z} and go on.`, code);
  assert.equal(proseOf('$a$ and $b$').holes.length, 2);
  const p = proseOf('A \\begin{align} a &= b \\\\ c &= d \\end{align} where');
  assert.equal(p.holes.length, 1);
});

test('a mark beside a formula can only be about the word itself', () => {
  const p = proseOf('Take an $n$-body system of recieved $x$ here.');
  assert.equal(sound(p, ...at(p, 'an')), false);
  assert.equal(sound(p, ...at(p, 'recieved')), false);
  assert.equal(sound(p, ...at(p, 'recieved'), 0), true);
  assert.equal(sound(p, ...at(p, 'system of')), true);
  assert.equal(sound(p, 0, p.text.length, 0), false, 'over a formula');
});

test('tables, code, names and the preamble are not read', () => {
  const src = String.raw`\documentclass{article}\title{Setup here}
\begin{document}
\author{Ada Lovelace}\affiliation{Univercity}
Before.
\begin{table}\caption{A caption.}\begin{tabular}{ll} cel & cel \\ \end{tabular}\end{table}
\begin{lstlisting}
codde
\end{lstlisting}
\begin{tikzpicture}\node {drawwing};\end{tikzpicture}
% a commment
\iffalse hiden \fi
\begin{verbatim}
verbb
\end{verbatim}
\begin{thebibliography}{9}\bibitem{a} Someboddy.\end{thebibliography}
\end{document}
Behindd.`;
  const text = read(src);
  assert.deepEqual(text.split(/\s*\n\s*/), ['Before.', 'A caption.']);
  assert.equal(
    read('\\begin{frontmatter}\\author{X Y}\\begin{abstract}We find it.\\end{abstract}\\begin{keyword}a \\sep b\\end{keyword}\\end{frontmatter}'),
    'We find it.',
  );
});

test('a note is read after its paragraph, and its marks point into it', () => {
  const src = 'First.\\footnote{This are.} Second.\n\nThird.';
  const p = proseOf(src);
  assert.deepEqual(p.text.trim().split('\n'), ['First. Second.', 'This are.', 'Third.']);
  assert.equal(under(src, 'This are'), 'This are');
  assert.equal(sound(p, ...at(p, 'This are')), true);
});

test('text that a macro makes is read and can not be changed there', () => {
  const src =
    '\\newcommand{\\eg}{e.g.\\ }\\newcommand{\\gA}{\\ensuremath{g_A}}\\newcommand{\\who}[1]{\\textbf{#1}} We take \\eg this, \\gA and \\who{somme} more.';
  assert.equal(read(src), `We take e.g. this, ${Z} and somme more.`);
  assert.equal(under(src, 'e.g.').trim(), '\\eg');
  assert.equal(mayChange(src, 'e.g.'), false);
  assert.equal(mayChange(src, 'somme'), true, 'its argument stands in the text');
});

test('nothing is changed that would take something hidden along', () => {
  assert.equal(mayChange('see the the end', 'the the'), true);
  assert.equal(mayChange('see the\nthe end', 'the the'), true);
  assert.equal(mayChange('see the~the end', 'the the'), true);
  assert.equal(mayChange('see \\emph{the} the end', 'the the'), false);
  assert.equal(mayChange('see the\\label{a} the end', 'the the'), false);
  assert.equal(mayChange('see the % why\nthe end', 'the the'), false);
  assert.equal(mayChange('see the~\\cite{a} the end', 'the the'), false);
  assert.equal(mayChange("a caf\\'e here", 'café'), true);
  assert.equal(under("a caf\\'e here", 'café'), "caf\\'e");
});

test('each heading, item and argument stands on its own line', () => {
  assert.deepEqual(read('\\section{One}\nText.\n\\begin{itemize}\\item a\\item b\\end{itemize}\\[x\\]\n\\section{Two}').split(/ ?\n/), [
    'One',
    'Text.',
    'a',
    'b',
    Z,
    'Two',
  ]);
  assert.deepEqual(read('\\block{Why}{One question.}').split('\n'), ['Why', 'One question.']);
  assert.equal(read('\\question One.\n\\part What is it?'), 'One.\nWhat is it?');
});

test('it knows where something is cited', () => {
  const p = proseOf('It is known~\\cite{a}. It is not.');
  assert.equal(p.cites.length, 1);
  assert.equal(p.text.slice(0, p.cites[0]).trim(), 'It is known');
});

test('nothing stops it: broken files, other languages, old line ends', () => {
  for (const src of [
    '',
    '$',
    'a $b',
    '\\',
    '\\begin{',
    '\\begin{equation} a',
    '\\verb',
    '\\verb|a',
    '\\[ a',
    '{{{',
    '\\SI{3',
    '\\newcommand{\\a}{\\a}\\a',
    '\\newcommand{\\b}{$\\b$}\\b',
  ])
    proseOf(src);
  assert.equal(read('Die Größe der Schwingung wächst.'), 'Die Größe der Schwingung wächst.');
  assert.equal(read('Das ist \\"uber 5\\,m.'), 'Das ist über 5 m.');
  // One dollar sign too few hides its paragraph and nothing more.
  assert.equal(read('A $x is here.\n\nThe next one is fine.').split('\n').at(-1), 'The next one is fine.');
  const crlf = 'One line\r\nand \\emph{annother}.\r\n\r\nTwo.';
  assert.equal(under(crlf, 'annother'), 'annother');
  assert.equal(read(crlf), 'One line and annother.\nTwo.');
  const wide = 'The 𝑎 and é of recieved.';
  assert.equal(under(wide, 'recieved'), 'recieved');
});

const papers = [
  ...fs
    .readdirSync('templates', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.tex'))
    .map((f) => path.join('templates', f)),
  'scripts/demo-paper/main.tex',
];
test('in every template each letter points to the source that made it', () => {
  for (const f of papers) {
    const src = fs.readFileSync(f, 'utf8');
    const p = proseOf(src);
    assert.equal(p.from.length, p.text.length);
    const inHole = new Set(p.holes.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i)));
    for (let k = 0; k < p.text.length; k++) {
      if (inHole.has(k) || p.hard[k] || /\s/.test(p.text[k])) continue;
      const source = src.slice(p.from[k], p.to[k]);
      assert.ok(source.includes(p.text[k]) || /^(\\|--|``|''|'|`)/.test(source), `${f}: "${p.text[k]}" from "${source}"`);
    }
    for (const [a, b] of p.holes) assert.equal(p.text.slice(a, b), Z, f);
  }
});

test('a thesis of 60,000 words is read quickly', () => {
  const words = 'The \\emph{signal} of an $n$-body system~\\cite{x} was measured in the second run, and we compare it with theory in Sec.~\\ref{s}. ';
  const src = Array.from({ length: 300 }, (_, i) => `\\section{Part ${i}}\n${words.repeat(10)}\\footnote{A note.}\n\n`).join('');
  const count = src.split(/\s+/).length;
  assert.ok(count > 55_000, String(count));
  for (let i = 0; i < 3; i++) proseOf(src);
  const start = performance.now();
  proseOf(src);
  const ms = performance.now() - start;
  console.log(`# ${count} words read in ${ms.toFixed(0)} ms`);
  assert.ok(ms < 600, `${ms} ms`);
});
