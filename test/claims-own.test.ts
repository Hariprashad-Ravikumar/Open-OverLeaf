import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCited, checkOwn, claimsOf, type Found } from '../shared/claims/own.js';
import { passagesOf } from '../shared/claims/sentences.js';

const paper = (abstract: string, body: string, conclusion = 'We are done.') => [
  {
    path: 'main.tex',
    src: String.raw`\documentclass{article}\newcommand{\GeV}{\,\mathrm{GeV}}\begin{document}\begin{abstract}${abstract}\end{abstract}
\section{Results}
${body}
\section{Conclusion}
${conclusion}
\end{document}`,
  },
];
const loud = (list: Found[]) => list.filter((f) => f.level !== 'fine');
const say = (list: Found[]) => loud(list).map((f) => `${f.level}: ${f.message}`);
const check = (...parts: [string, string, string?]) => say(checkOwn(claimsOf(paper(...parts))));
const r = String.raw;

const TABLE = (rows: string, caption = 'The axial charge of the nucleon.', heads = r`Ensemble & $g_A$ & $m_\pi$ [MeV]`) =>
  r`\begin{table}\caption{${caption}}\label{tab:a}\begin{tabular}{lcc}\hline ${heads} \\ \midrule ${rows} \\ \hline\end{tabular}\end{table}`;

test('results that agree are left alone', () => {
  const agree: [string, string, string?][] = [
    [r`We find $g_A = 1.246(28)$.`, r`The fit gives $g_A = 1.246(28)$.`],
    // Rounded.
    [r`We find $g_A = 1.25(3)$.`, r`The fit gives $g_A = 1.246(28)$.`],
    [r`The radius is about $0.8$~fm.`, r`We get $r = 0.84(2)$~fm.`],
    // Another unit.
    [r`The mass is $0.938\GeV$.`, r`It weighs $938.3(4)$~MeV.`],
    [r`It moves at \SI{5.2(1)}{\kilo\metre\per\second}.`, r`The speed is \SI{5200(100)}{\metre\per\second}.`],
    [r`The accuracy is 87.3\%.`, r`The accuracy is 0.873.`],
    [r`The accuracy is 0.873.`, TABLE(r`ours & 87.3 & 88.1`, 'Accuracy.', r`Model & A [\%] & B [\%]`)],
    [r`The pion mass is $138.2(5)$~MeV.`, TABLE(r`a12 & 1.2 & 138.2(5)`)],
    [r`The pion mass is $138.2(5)$~MeV.`, TABLE(r`a12 & 1.2 & 0.1382(5)`, 'Runs.', r`Ensemble & $g_A$ & $m_\pi$ [GeV]`)],
    // Errors put together, and written in another way.
    [r`We find $g_A = 1.246(30)$.`, r`The fit gives $g_A = 1.246(28)(11)$.`],
    [r`We find $g_A = 1.246 \pm 0.028$.`, r`The fit gives $g_A = 1.246(28)$.`],
    [r`We find $g_A = 1.246(28)_{\rm stat}(11)_{\rm sys}$.`, r`The fit gives $g_A = 1.246(28)(11)$.`],
    [r`We find $x = 0.71^{+0.05}_{-0.03}$.`, r`The fit gives $x = 0.71^{+0.05}_{-0.03}$.`],
    [r`The rate is $1.31(4)\times10^{-20}$.`, TABLE(r`a & 1.31(4) & 5`, 'Rates.', r`Run & $\dot P$ ($10^{-20}$) & $n$`)],
    // Counts, years and names of things.
    [r`In 2019 we took 12 samples with SU(3) and $N_f = 2+1$.`, r`Nothing here.`],
    // Another symbol for the same thing, with more in it.
    [r`We find $g_A^{u-d} = 1.246(28)$.`, r`The fit gives $g_A = 1.246(28)$.`],
    // Two results of one kind, each where it belongs.
    [r`We find $g_A = 1.246(28)$ and $g_T = 0.989(34)$.`, TABLE(r`all & 1.246(28) & 0.989(34)`, 'Charges.', r`Fit & $g_A$ & $g_T$`)],
  ];
  for (const parts of agree) assert.deepEqual(check(...parts), [], parts[0]);
});

test('each kind of difference is named', () => {
  const found = (...parts: [string, string, string?]) => {
    const list = check(...parts);
    assert.equal(list.length, 1, JSON.stringify(list));
    return list[0];
  };
  const body = r`The fit gives $g_A = 1.246(28)$.`;
  assert.equal(found(r`We find $g_A = 1.246(11)$.`, body), 'differs: The abstract gives 1.246(11). The text gives 1.246(28), with another error.');
  assert.equal(found(r`We find $g_A = -1.246(28)$.`, body), 'differs: The abstract gives -1.246(28). The text gives 1.246(28), with the opposite sign.');
  assert.equal(found(r`We find $g_A = 12.46(28)$.`, body), 'differs: The abstract gives 12.46(28). The text gives 1.246(28), with another power of ten.');
  assert.equal(found(r`We find $g_A = 1.264(28)$.`, body), 'differs: The abstract gives 1.264(28). The text gives 1.246(28), with other digits.');
  assert.equal(
    found(r`We find $g_T = 1.246(28)$.`, body),
    r`look: The abstract has “We find $g_T = 1.246(28)$.”. The text has “The fit gives $g_A = 1.246(28)$.”. Compare what the numbers stand for.`,
  );
  assert.equal(found(r`The mass is $938$~GeV.`, r`The mass is $938$~MeV.`), 'differs: The abstract gives 938 GeV. The text gives 938 MeV, in another unit.');
  assert.equal(
    found(r`The area is $0.841(12)$~fm.`, r`The area is $0.841(12)$~fm$^2$.`),
    // The 2 may be the mark of a footnote.
    r`look: The abstract has “The area is $0.841(12)$~fm.”. The text has “The area is $0.841(12)$~fm$^2$.”. Compare the units.`,
  );
  assert.equal(
    found(r`We find $g_A = 1.246(28)$.`, r`The fit gives $g_A = 1.246(28)(11)$.`),
    r`look: The abstract has “We find $g_A = 1.246(28)$.”. The text has “The fit gives $g_A = 1.246(28)(11)$.”. Compare the errors.`,
  );
  assert.match(found(r`We find $g_A = 1.246(39)$.`, r`The fit gives $g_A = 1.246(28)(11)$.`), /^look: .* Compare the errors\.$/);
  assert.match(found(r`We find $g_A = 1.25$.`.replace('1.25', '1.23'), r`The fit gives $g_A = 1.246(28)$.`), /^look: .* Compare the numbers\.$/);
  assert.equal(
    found(r`The gain is 12.7\%.`, r`Nothing of the kind.`),
    r`look: The abstract has “The gain is 12.7\%.”. No match for it was found in the rest of the paper.`,
  );
  assert.equal(
    found(r`We find $g_A = 1.51(3)$.`, body),
    r`look: The abstract has “We find $g_A = 1.51(3)$.”. No match for it was found in the rest of the paper. The text has “The fit gives $g_A = 1.246(28)$.”, and that may be about the same thing.`,
  );
  assert.match(
    found(r`The rate is below 4.5\%.`, r`The rate is above 4.5\%.`),
    /^differs: The abstract gives < 4.5%\. The text gives > 4.5%, as a limit in the other direction\.$/,
  );
  assert.match(found(r`The solubility is less than 0.5~mg/L.`, r`The solubility exceeds 0.5~mg/L.`), /^look: .* Compare the limits\.$/);
  assert.match(
    found(r`We find $g_A = 1.246(11)$.`, TABLE('all & 1.246(28) & 138')),
    /^look: .* A table has “all & 1\.246\(28\) & 138”\. Compare the errors\. Read the head/,
  );
  assert.match(found(r`Nothing.`, body, r`We found $g_A = 1.246(11)$.`), /^differs: The conclusion gives 1.246\(11\)\./);
  // The abstract is right, and the text has a slip that only the table shows.
  // The table has the abstract's value too, so which of the two is meant is not for the page to say.
  assert.match(
    found(r`We find $g_A = 1.246(28)$.`, r`The fit gives $g_A = 1.246(82)$. ${TABLE('all & 1.246(28) & 138')}`),
    /^look: The text has “The fit gives \$g_A = 1.246\(82\)\$\.”\. The abstract has .* Compare the errors\.$/,
  );
  // The same slip in the abstract and in the conclusion agrees with itself.
  assert.equal(check(r`We find $g_A = 1.246(11)$.`, body, r`We found $g_A = 1.246(11)$.`).length, 2);
});

test('numbers that only look alike are not called a mistake', () => {
  const quiet = (abstract: string, body: string) => check(abstract, body).filter((s) => s.startsWith('differs'));
  assert.deepEqual(quiet(r`We cool to 20~K.`, r`The field is 20~T and the length 0.2~m.`), []);
  assert.deepEqual(quiet(r`The gap is $1.5(2)$~eV.`, r`We sample at $15$~meV and heat to $150$~K.`), []);
  // Runs of one table may share a value and not its error.
  assert.deepEqual(check(r`Nothing.`, TABLE(r`a & 0.93(2) & 220 \\ b & 0.93(4) & 310 \\ c & 0.95(2) & 220`)), []);
  assert.deepEqual(check(r`Nothing.`, r`Run a has $x = 0.93(2)$. Run b has $y = 0.93(4)$.`), []);
});

test('a number is found in every file of the paper, through macros and tables of its own', () => {
  const files = [
    {
      path: 'main.tex',
      src: r`\documentclass{revtex4-2}\newcommand{\res}{1.246(28)}\begin{document}\begin{abstract}We find $g_A=\res$ at \SI{2}{\giga\electronvolt}.\end{abstract}
\input{sections/results}\include{end}\end{document}`,
    },
    { path: 'sections/results.tex', src: r`\section{Results}\input{tab} The scale is 2\,GeV. % $g_A = 9.9(1)$` },
    { path: 'tab.tex', src: r`\begin{longtable}{l|c}\caption{All.}\\ Fit & $g_A$ \\ \endhead \multirow{2}{*}{A} & 1.246(28) \\ & 1.3(1) \\ \end{longtable}` },
    { path: 'end.tex', src: r`\section{Summary and outlook} We got $g_A = 1.246(82)$` },
    { path: 'old.tex', src: r`We got $g_A = 1.246(77)$.` },
  ];
  const list = checkOwn(claimsOf(files));
  const [f, ...more] = loud(list).filter((x) => !x.alike);
  assert.deepEqual(
    [say([f]), more],
    [
      [
        r`look: The conclusion has “We got $g_A = 1.246(82)$”. A table has “\multirow{2}{*}{A} & 1.246(28)”. Compare the errors. Read the head and the caption of the table too.`,
      ],
      [],
    ],
  );
  assert.equal(files[3].src.slice(f.claim.from, f.claim.to), 'We got $g_A = 1.246(82)$');
  assert.equal(f.other!.claim.file, 'tab.tex');
});

test('labels bring the numbers of tables', () => {
  const claims = claimsOf(paper(r`We find $g_A = 1.246(11)$.`, TABLE('all & 1.246(28) & 138')));
  assert.match(checkOwn(claims, { label: (l) => (l === 'tab:a' ? '3' : undefined) })[0].message, /Table 3 has “all & 1\.246\(28\) & 138”/);
});

const CITED = passagesOf([
  {
    path: 'main.tex',
    src: r`\documentclass{article}\begin{document}\begin{abstract}We obtain $g_A = 1.218(25)(30)$.\end{abstract} We use a box of 5.8~fm at a pion mass of 135~MeV.
${TABLE(r`a09 & 1.231(25) & 220(2)`)} The tensor charge is $g_T = 0.989(34)$.\end{document}`,
  },
]);
const cite = (text: string, pdf = false, more = 'Nothing.') =>
  say(checkCited(claimsOf(paper('Nothing.', `${text} ${more}`)), [{ key: 'a', pdf, passages: CITED }], { paper: () => 'Gupta et al. (2018)' }));

test('a number is looked up in the paper that its sentence cites', () => {
  assert.deepEqual(cite(r`Earlier work found $g_A = 1.218(39)$~\cite{a}.`), []);
  assert.deepEqual(cite(r`Earlier work found $1.22$ at 0.135~GeV~\cite{a}.`), []);
  assert.deepEqual(cite(r`Earlier work found $g_A = 1.218(52)$~\cite{a}.`), [
    r`look: You write “Earlier work found $g_A = 1.218(52)$~\cite{a}.”. The text of Gupta et al. (2018), as it was read here, has “We obtain g_A = 1.218(25)(30).”. Compare the errors.`,
  ]);
  assert.deepEqual(cite(r`Earlier work found $g_A = 0.989(34)$~\cite{a}.`), [
    r`look: You write “Earlier work found $g_A = 0.989(34)$~\cite{a}.”. The text of Gupta et al. (2018), as it was read here, has “The tensor charge is g_T = 0.989(34).”. Compare what the numbers stand for.`,
  ]);
  assert.deepEqual(cite(r`Earlier work found $x = 7.77(1)$~\cite{a}.`), [
    r`look: You write “Earlier work found $x = 7.77(1)$~\cite{a}.”. No match for it was found in the text of Gupta et al. (2018). It may be in a figure, or in another version.`,
  ]);
  // From a PDF nothing is certain.
  assert.match(cite(r`Earlier work found $g_A = 1.218(52)$~\cite{a}.`, true)[0], /^look/);
  // The number is this paper's own, or another paper of the sentence wasn't read.
  assert.deepEqual(cite(r`Our $g_A = 1.51(3)$ is above \cite{a}.`, false, r`We find $g_A = 1.51(3)$.`), []);
  assert.deepEqual(cite(r`Others have $g_A = 1.51(3)$~\cite{a,b}.`), []);
  // A sentence without a citation is not looked up.
  assert.deepEqual(cite(r`Our $g_A = 1.51(3)$.`), []);
});
