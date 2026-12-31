import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOwn, claimsOf } from '../shared/claims/own.js';

const paper = (abstract: string, body: string) =>
  checkOwn(
    claimsOf([
      {
        path: 'main.tex',
        src: `\\documentclass{article}\\begin{document}\n\\begin{abstract}${abstract}\\end{abstract}\n\\section{Results}\n${body}\n\\end{document}`,
      },
    ]),
  );
const differs = (f: ReturnType<typeof paper>) => f.filter((x) => x.level === 'differs').map((x) => x.message);
/** Something on the page asks the person to look: it is not passed over as the same. */
/** Nothing is said to agree. */
const unsure = (f: ReturnType<typeof paper>) => f.length > 0 && f.every((x) => x.level !== 'fine');
const asks = (f: ReturnType<typeof paper>) => f.some((x) => x.level !== 'fine' && !x.alike);

test('a first value that the paper goes on from is not called a difference', () => {
  for (const [abstract, body] of [
    ['We find $g_A=1.246(28)$.', 'We find $g_A=1.246(11)$. This error is only statistical. Adding the systematic one gives $g_A=1.246(28)$.'],
    ['The lifetime is 879.4(6) s.', 'The lifetime is 879.4(3) s. This error is only statistical, and with the other one it becomes 879.4(6) s.'],
    ['The lifetime is 879.4(3) s.', 'The lifetime is 879.4(3) s. This error is only statistical, and a systematic one of 0.5 s adds to it.'],
    ['We find $U=4.75(3)$ eV.', 'We find $U=-4.75(3)$ eV. From here on we give its size, $U=4.75(3)$ eV.'],
    ['The lifetime is 879.4(3) s.', 'The lifetime is 879.4(6) s. That is before the correction for the walls.'],
  ])
    assert.deepEqual(differs(paper(abstract, body)), [], body);
});

test('a number in a list with a power of ten at its end is not taken for the number alone', () => {
  for (const body of [
    'The rates of A and B are 1.23(4) and 5.61(4)$\\times10^{-3}$ s$^{-1}$, respectively.',
    'The rates rose from 1.23(4) to $5.61(4)\\times10^{-3}$ s$^{-1}$.',
    'We measure 1.23(4), 2.45(4) and 5.61(4)$\\times10^{-3}$ s$^{-1}$.',
  ])
    assert.ok(unsure(paper('The rate of A is 1.23(4) s$^{-1}$.', body)), body);
});

test('a rise and a fall by the same amount are not the same', () => {
  for (const [a, b] of [
    ['increased by', 'decreased by'],
    ['rose by', 'fell by'],
    ['showed a gain of', 'showed a loss of'],
    ['is faster by', 'is slower by'],
  ])
    assert.ok(asks(paper(`The yield ${a} 12.4\\%.`, `The yield ${b} 12.4\\%.`)), `${a} / ${b}`);
  assert.ok(!asks(paper('The yield rose by 12.4\\%.', 'The yield rose by 12.4\\%.')));
});

test('a number is plain in a table only with its own caption and nothing said above it', () => {
  const rows = '\\begin{tabular}{lr}\\hline Sample & Density (cm$^{-3}$) \\\\ A & 3.18(7) \\\\ \\hline\\end{tabular}';
  const abstract = 'The density is $3.18(7)$ cm$^{-3}$.';
  assert.ok(!asks(paper(abstract, `\\begin{table}\\centering${rows}\\caption{Densities of the samples.}\\end{table}`)));
  for (const body of [
    `\\begin{center}\\captionof{table}{Densities ($\\times10^{19}$).}${rows}\\end{center}`,
    `\\begin{table}\\centering (in units of $10^{-4}$)\n\n${rows}\\caption{Densities of the samples.}\\end{table}`,
    `We list the densities in units of $10^{19}$:\n\n\\begin{center}${rows}\\end{center}`,
  ])
    assert.ok(unsure(paper(abstract, body)), body);
});
