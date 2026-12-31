import test from 'node:test';
import assert from 'node:assert/strict';
import { asTyped, typedText } from '../shared/typed.js';

const OLD = 'The standard deviation was 0.03 in all cases. The first equation is';
const over = (s: string, old = OLD, what = '0.03') =>
  typedText(
    old,
    old.replace(what, () => s),
  );

test('a sign that someone types over words is shown on the page', () => {
  const cases: [string, string][] = [
    ['5%', '5\\%'],
    ['R&D level', 'R\\&D level'],
    ['T_max', 'T\\_max'],
    ['item #3', 'item \\#3'],
    ['10^3', '10\\textasciicircum{}3'],
    ['$0.03', '\\$0.03'],
    ['{a}', '\\{a\\}'],
    ['~3', '\\textasciitilde{}3'],
    ['C:\\temp', 'C:\\textbackslash{}temp'],
    ['a \\cite{b}', 'a \\textbackslash{}cite\\{b\\}'],
    ['p < 0.05 | q', 'p \\textless{} 0.05 \\textbar{} q'],
    ['$x$ and $$', '\\$x\\$ and \\$\\$'],
    ['\\', '\\textbackslash{}'],
  ];
  for (const [typed, want] of cases) {
    const r = over(typed);
    assert.equal(
      r.text,
      OLD.replace('0.03', () => want),
      typed,
    );
    assert.equal(r.broken, undefined, typed);
    assert.ok(r.signs.length, typed);
  }
  assert.deepEqual(over('0.05'), { text: OLD.replace('0.03', '0.05'), signs: [] });
  // Whoever knows that a percent sign needs a backslash has written one.
  assert.deepEqual(over('5\\% of R\\&D'), { text: OLD.replace('0.03', '5\\% of R\\&D'), signs: [] });
});

test('words that held LaTeX keep it', () => {
  const same = (old: string, now: string, want = now) => assert.deepEqual([typedText(old, now).text, typedText(old, now).broken], [want, undefined], now);
  same('A rise of 3~m, see Figure~\\ref{fig_1}.', 'A rise of 4~m, see Figure~\\ref{fig_1}.');
  same('A \\emph{very} long $x_2$ row', 'A \\emph{rather} long $x_2$ and T_max row', 'A \\emph{rather} long $x_2$ and T\\_max row');
  // Inside of an argument a percent sign would take the bracket along.
  same('It was \\emph{0.03} then', 'It was \\emph{5%} then', 'It was \\emph{5\\%} then');
  same('\\section{Results of 2020}', '\\section{Results of R&D #1}', '\\section{Results of R\\&D \\#1}');
  // The old percent sign had a backslash, and the new one hasn't.
  same('It rose by 5\\% then', 'It rose by 6% then', 'It rose by 6\\% then');
  same('It rose by 5\\% then', 'It rose by 6\\% then');
  same('Costs \\$5 and R\\&D', 'Costs $6 and T&E', 'Costs \\$6 and T\\&E');
  same('Read \\url{https://x.org/a_b} now', 'Read \\url{https://x.org/a_b%20c#d} now');
  same('As \\cite{smith} says', 'As \\cite{smith_2020} says');
  same('Use \\verb|a_b| here', 'Use \\verb|a_b| there & now', 'Use \\verb|a_b| there \\& now');
  same('Hello % a note\nworld', 'Hello 5% % a note\nworld', 'Hello 5\\% % a note\nworld');
  same('% to do: cite\nHello', '% to do: cite two\nHello & bye', '% to do: cite two\nHello \\& bye');
});

test('a formula stays one, and what would end it is shown', () => {
  const same = (old: string, now: string, want = now) => assert.deepEqual([typedText(old, now).text, typedText(old, now).broken], [want, undefined], now);
  same('So $x = 3$ holds', 'So $x = y_2^{3} + \\alpha$ holds');
  same('So $x = 3$ holds', 'So $x = 5%$ holds', 'So $x = 5\\%$ holds');
  same('So $x = 3$ holds', 'So $x = #3 & 4$ holds', 'So $x = \\#3 \\& 4$ holds');
  same('\\begin{align}\nx &= 3\n\\end{align}', '\\begin{align}\nx &= 3\\\\\ny &= 4%\n\\end{align}', '\\begin{align}\nx &= 3\\\\\ny &= 4\\%\n\\end{align}');
  same('So $x_{\\text{max}} = 3$', 'So $x_{\\text{R&D_max}} = 3$', 'So $x_{\\text{R\\&D\\_max}} = 3$');
  same('$a$$b$ and c', '$a$$b$ and 5%', '$a$$b$ and 5\\%');
  same('So $x = 3$ holds', 'So $x = 3$$ holds', 'So $x = 3$\\$ holds');
  // A price in place of a formula.
  same('It was $0.03$ then', 'It was $5 then', 'It was \\$5 then');
  same('It was $0.03$ then', 'It was 5 then');
  // The formula is gone, and its sign is a sign.
  same('So $T_m$ holds', 'So T_m holds', 'So T\\_m holds');
  same('So $x = 3$ holds', 'So $x = }3$ holds', 'So $x = \\}3$ holds');
  same('So $x = 3$ holds', 'So $x =\n\n4$ holds', 'So $x =\n 4$ holds');
});

test('a bracket that is gone is told, since the paper would not compile', () => {
  for (const [old, now] of [
    ['A \\emph{very long} row', 'A \\emph{very long row'],
    ['So $x = 3$ holds', 'So $x = 3 holds'],
    ['\\begin{align}\nx &= 3\n\\end{align}', '\\begin{align}\nx &= 3'],
  ])
    assert.match(typedText(old, now).broken ?? '', /Put it back/, now);
  // What was broken before is no fault of whoever changes a word there.
  assert.equal(typedText('A \\emph{very long row', 'A \\emph{very short row').broken, undefined);
});

test('a command with something typed into its name is told as well', () => {
  const old = 'See \\ref{f_1} and \\emph{this} now.';
  for (const now of ['See \\r5%ef{f_1} and \\emph{this} now.', 'See \\5%ref{f_1} and \\emph{this} now.', 'See \\ref{f_1} and \\em so ph{this} now.'])
    assert.match(typedText(old, now).broken ?? '', /cut in two/, now);
  for (const now of [
    'See \\eqref{f_1} and \\emph{this} now.',
    'See 5\\% of ref and \\emph{this} now.',
    'See 5% and \\ref{f_1} and \\emph{this} now.',
    'See and this now.',
  ])
    assert.equal(typedText(old, now).broken, undefined, now);
  // The name of a figure without its command is a word like any other.
  assert.equal(typedText(old, 'See f_1 and \\emph{this} now.').text, 'See f\\_1 and \\emph{this} now.');
});

test('words are shown to people as they typed them', () => {
  for (const typed of ['10^3', '5% of R&D', 'a_b ~ <c> | {d} $5 #1 \\'])
    assert.equal(asTyped(typedText('It was 0.03 then', `It was ${typed} then`).text), `It was ${typed} then`);
  assert.equal(asTyped('\\emph{so} \\textbf{it}'), '\\emph{so} \\textbf{it}');
});

test('a long paragraph takes no time', () => {
  const old = 'Some words with \\emph{more} and $x_2$ in them, 5\\% of all. '.repeat(1500);
  const start = Date.now();
  const r = typedText(old, `${old.replaceAll('words', 'other & words')} 5%`);
  assert.ok(r.text.endsWith('5\\%') && !r.broken);
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});
