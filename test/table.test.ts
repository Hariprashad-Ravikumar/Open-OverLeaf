import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addColumn,
  addRow,
  cellAt,
  cellText,
  deleteColumn,
  deleteRow,
  frameOf,
  linesOf,
  merge,
  moveColumn,
  moveRow,
  newTable,
  readTable,
  setAlign,
  setCaption,
  setCell,
  setLabel,
  setLines,
  split,
  tableAround,
  type Edit,
  type Table,
} from '../client/src/editor/table.js';
import { change, mask } from '../shared/latex.js';

const read = (src: string): Table => {
  const t = readTable(src, 0);
  assert.ok(t, `not read:\n${src}`);
  return t;
};
/** The cells as text, with a merged cell written once and dots for the columns it covers. */
const grid = (src: string) => {
  const t = read(src);
  return t.rows.map((_, r) =>
    Array.from({ length: t.width }, (_x, c) => {
      const cell = cellAt(t, r, c);
      return !cell ? '' : cell.col === c ? cell.text : '..';
    }),
  );
};
const apply = (src: string, edit: Edit): string => {
  if (typeof edit === 'string') assert.fail(edit);
  const sorted = [...edit].sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].from >= sorted[i - 1].to, `changes overlap: ${JSON.stringify(sorted)}`);
  return change(src, edit);
};
const run = (src: string, edit: (src: string, t: Table) => Edit) => apply(src, edit(src, read(src)));

const SAMPLE = `\\begin{table}[h]
  \\centering
  \\begin{tabular}{lrr}
    \\toprule
    Case & Value & Error \\\\
    \\midrule
    A & 1.00 & 0.02 \\\\
    B & 2.50 & 0.05 \\\\
    \\bottomrule
  \\end{tabular}
  \\caption{Example results.}
  \\label{tab:results}
\\end{table}
`;
const ODD = `\\begin{tabular*}{\\linewidth}[t]{@{}l>{\\bfseries}p{3cm}*{2}{S[table-format=1.2]}@{}} % four columns
  \\hline
  \\multicolumn{2}{c}{Both $x \\& y$} & {a} & {b} \\\\ % the head
  \\cmidrule(lr){1-2}\\cline{3-4}
  \\rowcolor[gray]{0.9} one & two % a note
    & 1.5 & 2.5 \\\\[2pt]
  % nothing here
  \\multirow{2}{*}{Tall} & \\begin{tabular}{c}in\\\\ner\\end{tabular} & & \\cellcolor{red} 4
\\end{tabular*}`;

test('a table is read into rows and cells', () => {
  assert.deepEqual(grid(SAMPLE), [
    ['Case', 'Value', 'Error'],
    ['A', '1.00', '0.02'],
    ['B', '2.50', '0.05'],
  ]);
  const t = read(SAMPLE);
  assert.equal(linesOf(t), 'booktabs');
  assert.deepEqual(
    t.columns!.map((c) => c.align),
    ['left', 'right', 'right'],
  );
});

test('what the grid does not know is kept around the cells it does', () => {
  assert.deepEqual(grid(ODD), [
    ['Both $x \\& y$', '..', '{a}', '{b}'],
    ['one', 'two', '1.5', '2.5'],
    ['Tall', '\\begin{tabular}{c}in\\\\ner\\end{tabular}', '', '\\cellcolor{red} 4'],
  ]);
  const t = read(ODD);
  assert.deepEqual(
    t.columns!.map((c) => c.fixed),
    [false, true, true, true],
  );
  const out = apply(ODD, setCell(ODD, t, 1, 1, 'three'));
  assert.equal(out, ODD.replace('two', 'three'));
});

test('verbatim text in a cell keeps its signs', () => {
  const src = '\\begin{tabular}{ll}\\verb|a&{| & b \\\\ c & \\verb*+\\\\+ \\\\\\end{tabular}';
  assert.deepEqual(grid(src), [
    ['\\verb|a&{|', 'b'],
    ['c', '\\verb*+\\\\+'],
  ]);
  assert.deepEqual(cellText('\\verb|a&%| %'), { text: '\\verb|a&%| \\%' });
});

test('tables that cannot be read for sure stay code', () => {
  for (const body of ['a & \\verb|& \\\\', 'a & {b \\\\', 'a } & b \\\\', '\\input{rows}', 'a & b \\hline', '\\multicolumn{2}{c}{a} b & c \\\\'])
    assert.equal(readTable(`\\begin{tabular}{ll}\n${body}\n\\end{tabular}`, 0), null, body);
  assert.equal(readTable('\\begin{tabular}{ll} a & b', 0), null);
  assert.equal(readTable('\\begin{tabular}{ll}\\end{tabular}', 0), null);
  // The cells can be typed in, and the columns stay as they are.
  assert.equal(read('\\begin{tabular}{\\mycolumns}a & b\\end{tabular}').columns, null);
  assert.equal(read('\\begin{tabular}{l}a & b\\end{tabular}').columns, null, 'more cells than columns');
});

test('typing in a cell changes only that cell', () => {
  const t = read(SAMPLE);
  assert.deepEqual(setCell(SAMPLE, t, 1, 1, '1.75'), [{ from: SAMPLE.indexOf('1.00') + 2, to: SAMPLE.indexOf('1.00') + 4, insert: '75' }]);
  assert.deepEqual(setCell(SAMPLE, t, 1, 1, '1.00'), []);
  const empty = '\\begin{tabular}{lll}\n  a & & \\\\\n  && c\\\\\n  d \\\\\n  e\n\\end{tabular}';
  assert.equal(
    run(empty, (s, x) => setCell(s, x, 0, 1, 'X')),
    empty.replace('a & &', 'a & X &'),
  );
  assert.equal(
    run(empty, (s, x) => setCell(s, x, 0, 2, 'X')),
    empty.replace('& \\\\', '& X \\\\'),
  );
  assert.equal(
    run(empty, (s, x) => setCell(s, x, 1, 0, 'X')),
    empty.replace('&& c', 'X && c'),
  );
  assert.equal(
    run(empty, (s, x) => setCell(s, x, 1, 1, 'X')),
    empty.replace('&& c', '& X & c'),
  );
  assert.equal(
    run(empty, (s, x) => setCell(s, x, 2, 2, 'X')),
    empty.replace('d \\\\', 'd & & X \\\\'),
  );
  assert.equal(
    run(empty, (s, x) => setCell(s, x, 3, 1, 'X')),
    empty.replace('e\n', 'e & X\n'),
  );
});

test('what is typed becomes LaTeX that stays in its cell', () => {
  assert.deepEqual(cellText('5% & more #1'), { text: '5\\% \\& more \\#1' });
  assert.deepEqual(cellText('5\\% \\& $a_1$'), { text: '5\\% \\& $a_1$' });
  assert.deepEqual(cellText('$\\begin{smallmatrix}a & b\\\\c\\end{smallmatrix}$'), { text: '$\\begin{smallmatrix}a & b\\\\c\\end{smallmatrix}$' });
  assert.deepEqual(cellText('[x]', true), { text: '{[}x]' });
  assert.deepEqual(cellText(' a\n\n\nb '), { text: 'a\nb' });
  for (const bad of ['a {b', 'a} b', '$a', 'a \\\\ b', 'a\\', '\\begin{x}', '\\hline', '\\verb|a']) assert.ok('why' in cellText(bad), bad);
});

test('rows are added and deleted with the lines around them left in place', () => {
  assert.equal(
    run(SAMPLE, (s, t) => addRow(s, t, 2, 'below')),
    SAMPLE.replace('0.05 \\\\\n', '0.05 \\\\\n    & & \\\\\n'),
  );
  assert.equal(
    run(SAMPLE, (s, t) => addRow(s, t, 1, 'above')),
    SAMPLE.replace('    A &', '    & & \\\\\n    A &'),
  );
  assert.equal(
    run(SAMPLE, (s, t) => deleteRow(s, t, 1)),
    SAMPLE.replace('    A & 1.00 & 0.02 \\\\\n', ''),
  );
  const boxed = '\\begin{tabular}{|l|l|}\n  \\hline\n  a & b \\\\\n  \\hline\n  c & d \\\\\n  \\hline\n\\end{tabular}';
  assert.equal(linesOf(read(boxed)), 'all');
  const more = run(boxed, (s, t) => addRow(s, t, 1, 'below'));
  assert.equal(linesOf(read(more)), 'all');
  assert.equal(
    run(more, (s, t) => deleteRow(s, t, 2)),
    boxed,
  );
  assert.equal(
    run('\\begin{tabular}{l}a\\end{tabular}', (s, t) => addRow(s, t, 0, 'below')),
    '\\begin{tabular}{l}a \\\\\n\\\\\\end{tabular}',
  );
  assert.equal(typeof deleteRow(ODD, read('\\begin{tabular}{l}a\\end{tabular}'), 0), 'string');
});

test('a row moves past its neighbour and rules stay where they are', () => {
  const down = run(SAMPLE, (s, t) => moveRow(s, t, 1, 1));
  assert.equal(down, SAMPLE.replace(/( {4}A.*\n)( {4}B.*\n)/, '$2$1'));
  const past = run(SAMPLE, (s, t) => moveRow(s, t, 1, -1));
  assert.deepEqual(
    grid(past).map((r) => r[0]),
    ['A', 'Case', 'B'],
  );
  assert.ok(past.indexOf('midrule') < past.indexOf('Case'));
  assert.equal(typeof moveRow(SAMPLE, read(SAMPLE), 0, -1), 'string');
});

test('columns come, go and swap in every row, in the column list and in partial lines', () => {
  assert.equal(
    run(SAMPLE, (s, t) => addColumn(s, t, 1)),
    SAMPLE.replace('{lrr}', '{lrrr}').replace('Case &', 'Case & &').replace('A &', 'A & &').replace('B &', 'B & &'),
  );
  const wide = run(ODD, (s, t) => addColumn(s, t, 1));
  assert.match(wide, /\\multicolumn\{3\}\{c\}/);
  assert.match(wide, /\\cmidrule\(lr\)\{1-3\}\\cline\{4-5\}/);
  assert.match(wide, /\{@\{\}ll>\{\\bfseries\}p\{3cm\}S\[table-format=1\.2\]S\[table-format=1\.2\]@\{\}\} % four/);
  const back = run(wide, (s, t) => deleteColumn(s, t, 1));
  assert.deepEqual(grid(back), grid(ODD));
  assert.match(back, /\\cmidrule\(lr\)\{1-2\}\\cline\{3-4\}/);
  assert.deepEqual(grid(run(SAMPLE, (s, t) => moveColumn(s, t, 0, 1)))[1], ['1.00', 'A', '0.02']);
  assert.match(
    run(SAMPLE, (s, t) => moveColumn(s, t, 0, 1)),
    /\{rlr\}/,
  );
  assert.match(moveColumn(ODD, read(ODD), 1, 1) as string, /merged cells/);
  assert.match(
    run('\\begin{tabular}{|l|c|}a & b\\end{tabular}', (s, t) => addColumn(s, t, 2)),
    /\{\|l\|c\|c\|\}a & b &/,
  );
});

test('alignment changes one letter, and a fixed type says why it does not', () => {
  assert.deepEqual(setAlign(SAMPLE, read(SAMPLE), 0, 1, 'center'), [{ from: SAMPLE.indexOf('{lrr}') + 2, to: SAMPLE.indexOf('{lrr}') + 3, insert: 'c' }]);
  assert.match(setAlign(ODD, read(ODD), 1, 1, 'center') as string, /p\{3cm\}/);
  assert.match(
    run(ODD, (s, t) => setAlign(s, t, 0, 1, 'left')),
    /\\multicolumn\{2\}\{l\}/,
  );
});

test('cells are merged and split again', () => {
  const two = run(SAMPLE, (s, t) => merge(s, t, 0, 1));
  assert.match(two, /Case & \\multicolumn\{2\}\{c\}\{Value Error\} \\\\/);
  const three = run(two, (s, t) => merge(s, t, 0, 0));
  assert.match(three, /^ {4}\\multicolumn\{3\}\{c\}\{Case Value Error\} \\\\$/m);
  assert.match(
    run(two, (s, t) => split(s, t, 0, 2)),
    /Case & Value Error & \\\\/,
  );
  assert.match(merge(SAMPLE, read(SAMPLE), 0, 2) as string, /no cell to the right/);
  const boxed = '\\begin{tabular}{|l|l|}& \\\\ a \\end{tabular}';
  assert.match(
    run(boxed, (s, t) => merge(s, t, 0, 0)),
    /\\multicolumn\{2\}\{\|c\|\}\{\} \\\\/,
  );
});

test('lines go from one style to another and back', () => {
  const none = run(SAMPLE, (s, t) => setLines(s, t, 'none'));
  assert.equal(linesOf(read(none)), 'none');
  assert.doesNotMatch(none, /rule|hline/);
  const all = run(none, (s, t) => setLines(s, t, 'all'));
  assert.equal(linesOf(read(all)), 'all');
  assert.match(all, /\{\|l\|r\|r\|\}/);
  assert.equal(all.match(/\\hline/g)!.length, 4);
  assert.equal(
    run(all, (s, t) => setLines(s, t, 'booktabs')),
    SAMPLE,
  );
  // Partial lines are not part of a style, and only "none" takes them away.
  assert.match(
    run(ODD, (s, t) => setLines(s, t, 'booktabs')),
    /\\toprule[^]*\\cmidrule\(lr\)\{1-2\}\\cline\{3-4\}[^]*\\bottomrule/,
  );
});

test('the caption moves with its label, and a bare table gets a float', () => {
  const above = run(SAMPLE, (s, t) => setCaption(s, t, 'above'));
  assert.match(above, /\\centering\n {2}\\caption\{Example results\.\}\n {2}\\label\{tab:results\}\n {2}\\begin\{tabular\}/);
  assert.equal(
    run(above, (s, t) => setCaption(s, t, 'below')),
    SAMPLE,
  );
  assert.equal(
    run(SAMPLE, (s, t) => setCaption(s, t, 'none')),
    SAMPLE.replace(/ {2}\\caption.*\n.*\n/, ''),
  );
  assert.equal(
    run(SAMPLE, (s, t) => setCaption(s, t, 'below', 'Example $x$.')),
    SAMPLE.replace('results.', '$x$.'),
  );
  assert.equal(
    run(SAMPLE, (s, t) => setLabel(s, t, 'tab:other')),
    SAMPLE.replace('tab:results', 'tab:other'),
  );
  const bare = 'Text\n\n\\begin{tabular}{l}\n  a\n\\end{tabular}\n';
  const framed = run(bare, (s, t) => setCaption(s, t, 'above', 'Mine'));
  assert.equal(framed, 'Text\n\n\\begin{table}[ht]\n\\centering\n\\caption{Mine}\n\\begin{tabular}{l}\n  a\n\\end{tabular}\n\\end{table}\n');
  assert.match(
    run(framed, (s, t) => setLabel(s, t, 'tab:a')),
    /\\caption\{Mine\}\n\\label\{tab:a\}\n/,
  );
  assert.match(setLabel(bare, read(bare), 'x') as string, /caption first/);
  const pair = SAMPLE.replace('\\end{tabular}', '\\end{tabular}\\begin{tabular}{l}x\\end{tabular}');
  assert.equal(frameOf(pair, read(pair))!.alone, false);
});

test('a table of the size picked reads back empty', () => {
  for (const nice of [true, false]) {
    const src = newTable(3, 4, nice);
    assert.deepEqual(grid(src), Array(3).fill(['', '', '', '']));
    assert.equal(frameOf(src, read(src))!.place, 'above');
  }
});

test('the table around the cursor is the one that holds it', () => {
  const two = `${SAMPLE}\nBetween.\n${ODD}`;
  assert.equal(tableAround(two, two.indexOf('2.50'))!.env, 'tabular');
  assert.equal(tableAround(two, two.indexOf('Between')), null);
  assert.equal(tableAround(two, two.indexOf('Tall'))!.env, 'tabular*');
  assert.equal(tableAround(two, 0), null);
});

test('any run of edits leaves a table with the cells it should have', () => {
  const comments = (s: string) => s.match(/% [xyz]/g)?.length ?? 0;
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const starts = [
    SAMPLE,
    '\\begin{tabular}{|l|c|}\n\\hline a&b\\\\ \\hline\nc&\\\\\\hline\\end{tabular}',
    '\\begin{tabular}{*{3}{c}}\n  a & b % x\n   & c \\\\ % y\n\n  d\n  % z\n\\end{tabular}',
  ];
  for (let round = 0; round < 400; round++) {
    let src = starts[round % starts.length];
    let want = grid(src);
    for (let step = 0; step < 8; step++) {
      const t = read(src);
      const r = rnd(t.rows.length);
      const c = rnd(t.width);
      const kind = rnd(8);
      const next = want.map((x) => [...x]);
      let edit: Edit;
      if (kind === 0) {
        edit = setCell(src, t, r, c, `t${step}`);
        next[r][c] = `t${step}`;
      } else if (kind === 1) {
        edit = setCell(src, t, r, c, '');
        next[r][c] = '';
      } else if (kind === 2) {
        const below = rnd(2) as 0 | 1;
        edit = addRow(src, t, r, below ? 'below' : 'above');
        next.splice(r + below, 0, Array(t.width).fill(''));
      } else if (kind === 3 && t.rows.length > 1) {
        edit = deleteRow(src, t, r);
        next.splice(r, 1);
      } else if (kind === 4 && r + 1 < t.rows.length) {
        edit = moveRow(src, t, r, 1);
        [next[r], next[r + 1]] = [next[r + 1], next[r]];
      } else if (kind === 5) {
        edit = addColumn(src, t, c);
        for (const x of next) x.splice(c, 0, '');
      } else if (kind === 6 && t.width > 1) {
        edit = deleteColumn(src, t, c);
        for (const x of next) x.splice(c, 1);
      } else if (kind === 7 && c + 1 < t.width) {
        edit = moveColumn(src, t, c, 1);
        for (const x of next) [x[c], x[c + 1]] = [x[c + 1], x[c]];
      } else continue;
      const before = src;
      src = apply(src, edit);
      if (kind !== 3 && kind !== 6) assert.equal(comments(src), comments(before), `a comment was lost\n${before}\n-->\n${src}`);
      want = next;
      assert.deepEqual(grid(src), want, `edit ${kind} at ${r}, ${c}\n${before}\n-->\n${src}`);
    }
  }
});

test('comments, verbatim text and addresses are blanked, and nothing moves', () => {
  const src = 'a % $x\n\\verb|$|b \\url{http://a.b/%7E$} 5\\% c\n\\begin{verbatim}\n\\begin{x} $\n\\end{verbatim}\\\\% end';
  const m = mask(src);
  assert.equal(m.length, src.length);
  assert.doesNotMatch(m, /\$|http|begin\{x\}| end/);
  assert.match(m, /5\\% c\n\\begin\{verbatim\}/);
  assert.equal(m.split('\n').length, src.split('\n').length);
});

test('TeX takes every table that the grid writes', () => {
  const two = '\\begin{tabular}{ll}\n  a & b \\\\\n  c & d\n\\end{tabular}';
  const x =
    '\\begin{tabularx}{\\linewidth}{lXr}\n  \\toprule\n  One & a long text that goes over the end of a line and then some & 2 \\\\\n  \\bottomrule\n\\end{tabularx}';
  const out = [newTable(3, 4, true), newTable(2, 1, false), SAMPLE, run(two, (s, t) => setCaption(s, t, 'above', 'A \\& B'))];
  for (const src of [SAMPLE, two, x, ODD.replace('\\cellcolor{red} ', '').replace('\\rowcolor[gray]{0.9} ', '')]) {
    const steps: ((s: string, t: Table) => Edit)[] = [
      (s, t) => setLines(s, t, 'all'),
      (s, t) => addRow(s, t, 0, 'below'),
      (s, t) => addColumn(s, t, 1),
      (s, t) => setCell(s, t, 1, 0, '{[}x] 5\\%'),
      (s, t) => merge(s, t, t.rows.length - 1, 0),
      (s, t) => setLines(s, t, 'booktabs'),
      (s, t) => addColumn(s, t, t.width),
      (s, t) => moveRow(s, t, 1, 1),
      (s, t) => split(s, t, t.rows.length - 1, 0),
      (s, t) => setLines(s, t, 'none'),
      (s, t) => moveColumn(s, t, t.width - 2, 1),
      (s, t) => deleteColumn(s, t, 0),
      (s, t) => deleteRow(s, t, 0),
    ];
    let now = src;
    for (const step of steps) {
      const edit = step(now, read(now));
      // An edit that says why it can't be made is fine too.
      if (typeof edit !== 'string') now = apply(now, edit);
      out.push(now);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ool-table-'));
  fs.writeFileSync(
    path.join(dir, 'a.tex'),
    `\\documentclass{article}\\usepackage{booktabs,tabularx,multirow,siunitx,colortbl}\\extrafloats{100}\\begin{document}\n${out.map((t) => `${t}\n\n\\clearpage\n`).join('')}\\end{document}\n`,
  );
  const r = spawnSync('pdflatex', ['-interaction=nonstopmode', '-no-shell-escape', 'a.tex'], { cwd: dir, encoding: 'latin1', timeout: 60_000 });
  assert.equal(r.error, undefined);
  const wrong = r.stdout.split('\n').filter((l) => l.startsWith('!'));
  assert.deepEqual(wrong, [], r.stdout.slice(Math.max(0, r.stdout.indexOf('\n!')), r.stdout.indexOf('\n!') + 600));
});
