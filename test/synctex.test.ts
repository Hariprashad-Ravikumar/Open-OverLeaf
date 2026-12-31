/** The reader of SyncTeX files, against the program that comes with TeX. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { guessWords, parseSync, passageToPdf, pdfToSource, sourceToPdf } from '../shared/synctex.js';
import { paper } from './paper.js';

const body = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
The energy density is the density of energy in a field, and the energy density grows when \\emph{the field} grows, as
$E = mc^2$ shows, although the energy density of an \\textbf{empty} space is not zero, and we
go on with office affairs until this line has reached the end of the third line on the page.
\\begin{equation}
  \\frac{a}{b} = \\sum_{i=1}^n x_i^2
\\end{equation}
\\input{two}
\\end{document}
`;
const long = Array.from({ length: 160 }, (_, i) => `word${i}`).join(' ');

for (const engine of ['pdflatex', 'xelatex', 'lualatex'])
  test(`${engine}: a line and a point on the page find each other`, async () => {
    const p = await paper({ 'main.tex': body, 'two.tex': `${long}\n` }, engine, 1);
    for (const line of [3, 4, 5, 6]) {
      const own = sourceToPdf(p.sync, 'main.tex', line)[0];
      const args = ['view', '-i', `${line}:0:${path.join(p.dir, 'main.tex')}`, '-o', path.join(p.dir, 'main.pdf')];
      const theirs = [...spawnSync('synctex', args, { encoding: 'utf8' }).stdout.matchAll(/^v:([\d.]+)$/gm)].map((m) => Number(m[1]));
      assert.ok(
        theirs.some((v) => Math.abs(v - own.v) < 1),
        `line ${line}: ${own.v} in ${theirs}`,
      );
    }
    for (const w of p.words.filter((x) => /^word\d+$/.test(x.text))) {
      const n = Number(w.text.slice(4));
      const at = pdfToSource(p.sync, w.page, w.x, w.y)!;
      assert.deepEqual([at.file, at.line], ['two.tex', 1]);
      assert.ok(Math.abs(at.part! * 160 - n) <= 2, `${w.text} is said to be word ${at.part! * 160}`);
    }
    // Four words of a paragraph that is one line of source.
    const spot = (n: number) => ({ line: 1, part: n / 160, words: 160 });
    const [a, b] = ['word80', 'word84'].map((t) => p.words.find((w) => w.text === t)!);
    const boxes = passageToPdf(p.sync, 'two.tex', spot(80), spot(84));
    assert.ok(boxes.length <= 4 && boxes.some((x) => a.y < x.v && a.y > x.v - x.height - 2), JSON.stringify(boxes));
    const guess = guessWords(p.sync, 'two.tex', spot(80), spot(84));
    if (Math.abs(a.y - b.y) < 2) {
      assert.equal(guess.length, 1);
      assert.ok(guess[0].h < a.x && guess[0].h > a.x - 40, `${guess[0].h} for ${a.x}`);
      assert.ok(guess[0].h + guess[0].width < b.x && guess[0].h + guess[0].width > b.x - 45, `${guess[0].h + guess[0].width} for ${b.x}`);
    }
  });

test('the lines at the top and the bottom of a page belong to no passage', async () => {
  const body = Array.from(
    { length: 90 },
    (_, i) => `Paragraph ${i} of the text says something that is a little longer than one line of the page, so that it takes two.\n`,
  ).join('\n');
  for (const style of ['headings', 'plain']) {
    const src = `\\documentclass{report}\n\\pagestyle{${style}}\n\\begin{document}\n\\chapter{One}\n${body}\n\\chapter{Two}\nEnd.\n\\end{document}\n`;
    const p = await paper({ 'main.tex': src });
    const pages = new Map(p.words.filter((w, i) => /^\d+$/.test(w.text) && p.words[i - 1]?.text === 'Paragraph').map((w) => [w.text, w]));
    assert.ok(p.sync.pages.size >= 4);
    for (const [n, w] of pages) {
      const line = src.split('\n').findIndex((l) => l.startsWith(`Paragraph ${n} `)) + 1;
      const boxes = passageToPdf(p.sync, 'main.tex', { line, part: 0, words: 20 }, { line, part: 1, words: 20 });
      assert.ok(boxes.length === 2 && Math.abs(boxes[0].v - w.y) < 8, `${style} ${n}: ${JSON.stringify(boxes)} for ${w.page}, ${w.y}`);
    }
    assert.deepEqual(
      new Set(sourceToPdf(p.sync, 'main.tex', src.split('\n').indexOf('\\chapter{Two}') + 1).map((b) => b.page)),
      new Set([p.sync.pages.size]),
      style,
    );
  }
});

test('names of files on Windows, where TeX turns the strokes around', () => {
  const file = (written: string) => 'SyncTeX Version:1\nInput:1:' + written + '\nUnit:1\nContent:\n';
  for (const written of [
    'C:/Users/A B/papers/x/ch/one.tex',
    'c:\\Users\\A B\\papers\\x\\ch\\one.tex',
    '.\\ch\\one.tex',
    './ch/one.tex',
    'C:/Users/A B/papers/x/./ch/one.tex',
  ])
    assert.equal(parseSync(file(written), 'C:\\Users\\A B\\papers\\x').files.get(1), 'ch/one.tex', written);
  assert.equal(parseSync(file('C:/texlive/2026/x.sty'), 'C:\\papers\\x').files.get(1), 'C:/texlive/2026/x.sty');
  // Elsewhere it is a letter like any other.
  assert.equal(parseSync(file('/papers/x/a\\b.tex'), '/papers/x').files.get(1), 'a\\b.tex');
});
