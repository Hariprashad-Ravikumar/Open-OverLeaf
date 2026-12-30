/** Words on the page and the source that made them, with papers set by real TeX. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { flowOf, indexOf, Lines, locate, macrosIn, offsetOf, readable, wordsAt, type Facts } from '../shared/pagetext.js';
import { pdfToSource } from '../shared/synctex.js';
import { drag, paper, type Paper } from './paper.js';

const factsOf = (p: Paper): Facts => ({ macros: macrosIn(Object.values(p.files)) });

/** The source of what someone selected, the way POST /notes finds it. */
function find(p: Paper, from: string, to = from, nth = 1, around = true) {
  const d = drag(p, from, to, nth);
  const at = pdfToSource(p.sync, d.page, d.x, d.y);
  assert.ok(at && p.files[at.file], `${from}: ${JSON.stringify(at)}`);
  const src = p.files[at.file];
  const flow = flowOf(src, factsOf(p));
  const m = locate(indexOf(flow), { ...(around ? d : { quote: d.quote }), near: offsetOf(flow, new Lines(src), at.line, at.part) });
  return { file: at.file, quote: d.quote, text: m ? src.slice(m.from, m.to) : null, at: m?.from ?? -1, sure: m?.sure ?? 0 };
}
const plain = (src: string) =>
  flowOf(src, { macros: macrosIn([src]) })
    .text.replace(/\s+/g, ' ')
    .trim();

test('source reads the way TeX prints it', () => {
  assert.equal(plain("Caf\\'e na\\\"{\\i}ve \\c{c}a, \\OE uvre, stra\\ss e -- ``quoted'' 5~km"), 'Café naïve ça, Œuvre, straße – “quoted” 5 km');
  assert.equal(plain('A \\emph{very \\textbf{bold}} claim\\label{x} \\cite{k}, see Section~\\ref{x}.'), 'A very bold claim , see Section .');
  assert.equal(plain('One % two\nthree%\nfour'), 'One threefour');
  assert.equal(
    plain('\\newcommand{\\eg}{e.g.\\ }\\newcommand\\who[2][Ada]{#1 and \\emph{#2}}So \\eg \\who{Bob}, \\who[Cleo]{Dan}.'),
    'So e.g. Ada and Bob, Cleo and Dan.',
  );
  assert.equal(plain('Text\\footnote{A note.} goes on.\n\nNext.'), 'Text goes on. A note. Next.');
  assert.equal(plain('$E = mc^2$ and \\(\\alpha_{i}\\le\\frac{1}{2}\\)'), 'E = mc2 and αi≤1 2');
  assert.equal(plain('\\begin{tabular}{lc} a & b \\\\ \\hline c & d \\end{tabular} \\verb|\\x{y}| \\url{http://a.b/%20}'), 'a b c d \\x{y} http://a.b/%20');
  assert.equal(
    plain('\\documentclass{article}\\newcommand{\\a}{b}\\title{On Waves}\\author{Ada}\\begin{document}\\maketitle Hi\\end{document}junk'),
    'On Waves Ada Hi',
  );
});

test('macros that use each other come to an end', () => {
  const t = performance.now();
  const src = '\\newcommand{\\a}{\\b\\b\\b}\\newcommand{\\b}{\\a\\a\\a}' + '\\a '.repeat(1000);
  plain(src);
  plain('{'.repeat(50_000) + '\\textbf{'.repeat(5000));
  assert.ok(performance.now() - t < 3000, `${performance.now() - t} ms`);
});

const words5 = `\\documentclass{article}
\\usepackage{amsmath}
\\title{The energy of waves}
\\author{Ada Lovelace}
\\begin{document}
\\maketitle
\\section{Energy and mass}
The energy density is large. We find that the energy
density of a field\\footnote{The energy density of the vacuum is another matter altogether.} grows, and the energy
density falls when the \\emph{energy} density of the difficult fluid, which is the energy density of an
affine office, is given by $E = mc^2$ and by \\cite{smith} in \\eqref{one}.
\\begin{equation}
  \\int_0^1 \\frac{\\alpha + \\beta}{x} \\, dx = 42 \\label{one}
\\end{equation}
Here \\(\\alpha\\) is small, but the energy density stays as it was \\cite[p.~3]{smith,jones}, as we see in Table~\\ref{t}.
\\begin{table}
\\centering
\\begin{tabular}{lr} Name & Value \\\\ Copper & 8.96 \\\\ Gold & 19.3 \\end{tabular}
\\caption{Densities of two metals.}\\label{t}
\\end{table}
\\begin{itemize}
\\item First we look at copper.
\\item Then we look at gold.
\\end{itemize}
\\begin{thebibliography}{9}
\\bibitem{smith} J. Smith. A book of matter. 2001.
\\bibitem{jones} P. Jones. Another book. 2003.
\\end{thebibliography}
\\end{document}
`;
for (const engine of ['pdflatex', 'xelatex', 'lualatex'])
  test(`${engine}: selected words are found in the source, whichever of several they are`, async () => {
    const p = await paper({ 'main.tex': words5 }, engine);
    const src = words5;
    const flat = src.replace(/\s/g, ' ');
    // Every time the word is on the page it has to lead to its own place, in reading order.
    const places: number[] = [];
    for (let i = src.indexOf('\\section'); (i = flat.indexOf('density', i + 1)) >= 0;) places.push(i);
    const page = p.words.filter((w) => w.text.includes('density')).length;
    assert.equal(page, 7);
    // The footnote comes last on the page and second in the source.
    const order = [...places.slice(0, 2), ...places.slice(3), places[2]];
    for (let n = 1; n <= page; n++)
      for (const around of [true, false])
        assert.equal(find(p, 'density', 'density', n, around).at, order[n - 1], `${n}, ${around ? 'with' : 'without'} the text around`);
    const cases: [string, string, RegExp][] = [
      ['difficult', 'office,', /^difficult fluid, which is the energy density of an\naffine office,?$/],
      ['given', 'by', /^given by$/],
      ['given', '(1).', /^given by \$E = mc\^2\$ and by \\cite\{smith\} in \\eqref\{one\}\.?$/],
      ['Here', 'small,', /^Here \\\(\\alpha\\\) is small,?$/],
      ['stays', 'Table', /^stays as it was \\cite\[p\.~3\]\{smith,jones\}, as we see in Table$/],
      ['Densities', 'metals.', /^Densities of two metals\.?$/],
      ['altogether.', 'altogether.', /^altogether\.?$/],
      ['Copper', 'Copper', /^Copper$/],
      ['First', 'gold.', /^First we look at copper\.\n\\item Then we look at gold\.?$/],
      ['Another', '2003.', /^Another book\. 2003\.?$/],
      ['waves', 'waves', /^waves$/],
      ['Lovelace', 'Lovelace', /^Lovelace$/],
      ['mass', 'mass', /^mass$/],
    ];
    for (const [from, to, want] of cases) {
      const r = find(p, from, to);
      assert.match(String(r.text), want, `${r.quote} (${r.sure})`);
    }
  });

test('two columns, a long line of source and words broken at the end of a line', async () => {
  const lorem = 'Experimentation demonstrates considerable international communication between investigators ';
  const src = `\\documentclass[twocolumn]{article}\n\\begin{document}\n${Array.from({ length: 60 }, (_, i) => `${lorem}number ${i} is done.`).join(' ')}\n\n${lorem}is over.\n\\end{document}\n`;
  const p = await paper({ 'main.tex': src });
  for (const n of [3, 20, 41, 58]) {
    const r = find(p, `${n}`, 'number');
    assert.equal(r.text, `${n} is done. ${lorem}number`, r.quote);
  }
  assert.equal(find(p, 'over.').text, 'over.');
  // Without its neighbors one of sixty is found by where it stands.
  let right = 0;
  for (let n = 1; n <= 60; n++) {
    const at = find(p, 'is', 'is', n, false).at;
    if (src.slice(0, at).split(' is ').length === n) right++;
  }
  assert.ok(right >= 57, `${right} of 60`);
});

test('a thesis in several files, and French with accents as commands and as letters', async (t) => {
  const p = await paper({
    'main.tex': `\\documentclass{report}
\\usepackage[T1]{fontenc}
\\usepackage[french]{babel}
\\newcommand{\\champ}[1]{champ de #1}
\\begin{document}
\\tableofcontents
\\include{ch/un}
\\include{ch/deux}
\\end{document}
`,
    'ch/un.tex': `\\chapter{Pr\\'esentation g\\'en\\'erale}
L'\\'energie du \\champ{jauge} est \\emph{conserv\\'ee} : c'est l'hypoth\\\`ese centrale, d'o\\\`u
l'\\oe uvre de No\\"ether. \\og Tr\\\`es bien \\fg{}, dit-elle.
`,
    'ch/deux.tex': `\\chapter{Résultats}\n\\section{Où l'été revient}\nL'été dernier, nous avons mesuré la même énergie que le flux efficace.\n`,
  }).catch((e) => {
    // Newer versions of babel stop where French is not installed.
    if (spawnSync('kpsewhich', ['french.ldf']).stdout?.toString().trim()) throw e;
  });
  if (!p) return t.skip('French is not installed for babel');
  assert.deepEqual(find(p, 'conserv', 'centrale').text, "conserv\\'ee} : c'est l'hypoth\\`ese centrale,");
  assert.equal(find(p, 'champ', 'jauge').text, '\\champ{jauge}');
  assert.equal(find(p, 'uvre', 'ther.').text, `l'\\oe uvre de No\\"ether.`);
  assert.equal(find(p, 'bien', 'dit').text?.startsWith('bien \\fg{}, dit'), true);
  const r = find(p, 'mesur', 'efficace');
  assert.deepEqual([r.file, r.text], ['ch/deux.tex', 'mesuré la même énergie que le flux efficace.']);
  // Chapter titles are in the contents too. The one of the chapter is the second.
  assert.equal(find(p, 'ésentation', 'ésentation', 2).text, "Pr\\'esentation");
});

test('what a piece of source is on the page, and the words beside a hole', () => {
  const src = 'The \\emph{energy} density\\footnote{Note.} of a field \\cite{a}.\n\nNext one.';
  const f = flowOf(src, { macros: {}, cites: new Map([['a', '7']]) });
  assert.equal(readable(f, 0, src.indexOf('field') + 5), 'The energy density of a field');
  assert.equal(readable(f, 0, src.indexOf('\n')), 'The energy density of a field [7].');
  assert.equal(readable(f, src.indexOf('Note'), src.indexOf('Note') + 5), 'Note.');
  assert.deepEqual(wordsAt(f, src.indexOf('of a')), { words: 'density of', before: 7 });
  assert.deepEqual(wordsAt(f, src.length), { words: 'Next one.', before: 7 });
});
