/** Which piece of source someone means who points at a place in it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closest, passageAt } from '../shared/passage.js';

const src = `\\documentclass{article}
\\title{On Waves}
\\author{Ada}
\\begin{document}
\\maketitle
Straight after the title,
two lines.

% a remark for us
\\section{First \\emph{things}}\\label{sec:first}
Text with an equation
\\begin{equation}
  a = b
\\end{equation}
that goes on after it.
% hidden
Still the same paragraph.\\footnote{With

two parts.}

We list:
\\begin{itemize}
  \\item One thing,
    on two lines.
  \\item Another \\begin{enumerate}\\item inner one \\item inner two\\end{enumerate} and the rest.
\\end{itemize}
After the list.

\\begin{figure}[t]
  \\centering
  \\includegraphics{x}
  \\caption[Short]{A long caption
    in two lines.}
\\end{figure}

\\begin{theorem}[Ada]\\label{t}
All waves are \\[ x^2 \\] waves.
\\end{theorem}
\\begin{table}\\begin{tabular}{ll}
a & b

\\end{tabular}\\end{table}
\\begin{verbatim}
raw

raw two
\\end{verbatim}
Last words \\input{x}
\\end{document}
`;
const at = (needle: string, off = 1) => {
  const p = passageAt(src, src.indexOf(needle) + off);
  return p && src.slice(p.from, p.to);
};

test('a paragraph, a heading, an item, a caption or a formula, and never half of anything', () => {
  assert.equal(at('two lines.'), 'Straight after the title,\ntwo lines.');
  assert.equal(at('things}'), '\\section{First \\emph{things}}');
  const whole = src.slice(src.indexOf('Text with'), src.indexOf('\n\nWe list'));
  for (const s of ['Text with', 'that goes on', 'Still the', 'With', 'two parts']) assert.equal(at(s), whole, s);
  assert.equal(at('a = b'), '\\begin{equation}\n  a = b\n\\end{equation}');
  assert.equal(at('We list'), 'We list:');
  assert.equal(at('on two lines'), '\\item One thing,\n    on two lines.');
  assert.equal(at('Another'), '\\item Another');
  assert.equal(at('inner two'), '\\item inner two');
  assert.equal(at('and the rest'), 'and the rest.');
  assert.equal(at('After the'), 'After the list.');
  assert.equal(at('long caption'), '\\caption[Short]{A long caption\n    in two lines.}');
  assert.equal(at('includegraphics'), '\\includegraphics{x}');
  assert.equal(at('All waves'), 'All waves are \\[ x^2 \\] waves.');
  assert.equal(at('x^2'), '\\[ x^2 \\]');
  assert.equal(at('a & b'), '\\begin{tabular}{ll}\na & b\n\n\\end{tabular}');
  assert.equal(at('raw two'), '\\begin{verbatim}\nraw\n\nraw two\n\\end{verbatim}');
  assert.equal(at('Last words'), 'Last words');
  assert.equal(at('On Waves'), '\\title{On Waves}');
  assert.equal(at('After the list', 0), 'After the list.');
  assert.equal(at('Text with an', 0), whole);
  // Between two pieces it is the one before, since TeX sets a paragraph when it ends.
  assert.equal(at('two lines.\n\n', 11), 'Straight after the title,\ntwo lines.');
  assert.equal(at('\\maketitle'), 'Straight after the title,\ntwo lines.');
  assert.equal(passageAt('', 0), null);
});

test('text that moved is found again, the nearest of several', () => {
  const s = 'one two one two one';
  assert.equal(closest(s, 'one', 8), 8);
  assert.equal(closest(s, 'one', 9), 8);
  assert.equal(closest(s, 'one', 100), 16);
  assert.equal(closest(s, 'three', 0), -1);
});

test('a broken file and a very long one take no time', () => {
  const t = performance.now();
  for (const s of [
    '\\begin{equation}'.repeat(5000),
    '\\section{'.repeat(5000),
    '$'.repeat(9999),
    `${'word '.repeat(20)}\n\n`.repeat(10_000),
    '\\[ x'.repeat(10_000),
  ]) {
    const p = passageAt(s, Math.floor(s.length / 2));
    assert.ok(p === null || p.to >= p.from);
  }
  assert.ok(performance.now() - t < 3000, `${performance.now() - t} ms`);
});
