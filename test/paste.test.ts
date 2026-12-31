import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { figure, imagePath, rowsOf, table } from '../client/src/editor/paste.js';
import { mathAt } from '../client/src/editor/mathat.js';

const parse = (html: string) => new JSDOM(html).window.document;

test('cells copied from a spreadsheet become a table', () => {
  const rows = rowsOf({ html: '', text: 'Sample\tMass (g)\tNote\nA_1\t12.5\t5% off\nB\t-3\tA & B\n' }, parse)!;
  assert.deepEqual(rows[1], ['A_1', '12.5', '5% off']);
  assert.equal(
    table(rows, '\\usepackage{booktabs}', false),
    [
      '\\begin{table}[htbp]',
      '  \\centering',
      '  \\caption{|}',
      '  \\label{tab:}',
      '  \\begin{tabular}{lrl}',
      '    \\toprule',
      '    Sample & Mass (g) & Note \\\\',
      '    \\midrule',
      '    A\\_1 & 12.5 & 5\\% off \\\\',
      '    B & $-3$ & A \\& B \\\\',
      '    \\bottomrule',
      '  \\end{tabular}',
      '\\end{table}',
      '',
    ].join('\n'),
  );
  assert.match(table(rows, '', false), /\\hline/);
  assert.doesNotMatch(table(rows, '', false), /toprule/);
});

test('inside a table only the rows go in', () => {
  assert.equal(
    table(
      [
        ['a', 'b'],
        ['1', '2'],
      ],
      '',
      true,
    ),
    'a & b \\\\\n1 & 2 \\\\\n',
  );
});

test('a table copied from a web page keeps merged cells in place', () => {
  const html = '<meta><table><tr><th>One</th><th colspan="2">Two</th></tr><tr><td>1</td><td>2<br>x</td><td>3</td></tr></table>';
  assert.deepEqual(rowsOf({ html, text: 'One Two' }, parse), [
    ['One', 'Two', ''],
    ['1', '2 x', '3'],
  ]);
});

test('ordinary text is left alone', () => {
  for (const text of ['one line', 'a\tb', 'if x:\n\treturn 1\n', 'two\nlines', '\ta\n\tb'])
    assert.equal(rowsOf({ html: '', text }, parse), null, JSON.stringify(text));
  assert.equal(rowsOf({ html: '<p>a <b>b</b></p>', text: 'a b' }, parse), null);
});

test('LaTeX that already is a table is pasted as it is', () => {
  assert.equal(rowsOf({ html: '', text: '\\begin{tabular}{ll}\na\t& b \\\\\nc\t& d \\\\\n\\end{tabular}' }, parse), null);
});

test('a pasted picture gets the next free name beside the other pictures', () => {
  assert.equal(imagePath(['main.tex'], 'image/png'), 'figures/image-1.png');
  assert.equal(imagePath(['main.tex', 'img/plot.pdf', 'img/image-1.png'], 'image/jpeg'), 'img/image-2.jpg');
  assert.equal(imagePath(['main.tex', 'plot.png'], 'image/png'), 'image-1.png');
  assert.equal(imagePath(['main.tex'], 'image/tiff'), null);
  assert.match(figure('img/image-2.jpg'), /\\includegraphics\[width=0\.8\\linewidth\]\{img\/image-2\.jpg\}\n {2}\\caption\{\|\}/);
});

test('the formula around the cursor is found, and nothing else', () => {
  const at = (src: string) => {
    const pos = src.indexOf('|');
    const m = mathAt(src.replace('|', ''), pos);
    return m && [m.tex, m.display];
  };
  assert.deepEqual(at('Let $a+|b$ and $c$.'), ['a+b', false]);
  assert.deepEqual(at('Let $a$ and $|c$.'), ['c', false]);
  assert.equal(at('Let $a$ a|nd $c$.'), null);
  assert.equal(at('It costs \\$5 and |\\$6.'), null);
  assert.deepEqual(at('Then \\(x|^2\\) holds'), ['x^2', false]);
  assert.deepEqual(at('\\[ x|^2 \\]'), ['x^2', true]);
  assert.deepEqual(at('$$ x|^2 $$'), ['x^2', true]);
  assert.deepEqual(at('\\begin{align}\n a &= b|\\label{eq:x} \\\\\n c &= d\n\\end{align}'), ['\\begin{align}\n a &= b \\\\\n c &= d\n\\end{align}', true]);
  assert.equal(at('% $a|$'), null);
  assert.equal(at('$a$\n\n|b'), null);
});
