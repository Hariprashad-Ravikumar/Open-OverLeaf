import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { macrosIn, numbersText } from '../shared/claims/onetext.js';
import { checkOwn } from '../shared/claims/own.js';
import { claimsOf, passagesOf } from '../shared/claims/sentences.js';
import { parse } from '../shared/claims/quantities.js';
import { readAnyUnit } from '../shared/claims/units.js';

const r = String.raw;
const one = (body: string) => claimsOf([{ path: 'main.tex', src: body }]);

test('LaTeX becomes one line with its numbers intact', () => {
  const cases: [string, string][] = [
    [r`g_{A}=1.246(28)\,\mathrm{fm}`, 'g_A = 1.246(28) fm'],
    [
      r`$g_{A}^{u-d} = 1.246(28)_{\rm stat}(11)_{\mathrm{sys}}$~\cite[see][p.~3]{Smith:2020ab}, in Fig.~\ref{fig:a}.`,
      'g_A^{u-d} = 1.246(28)_stat(11)_sys, in Fig. ….',
    ],
    [r`\SI{1.2(3)}{\giga\electronvolt}`, '1.2(3) GeV'],
    [r`\qty{5,2 +- 0.3}{\kilo\meter\per\second\squared}`, '(5.2 ± 0.3) km s^{-2}'],
    [r`\num{1.23e-26}`, '1.23 × 10^{-26}'],
    [r`\SIrange{10}{20}{\GeV}`, '10–20 GeV'],
    [r`\SI{87.3}{\percent}`, '87.3%'],
    [r`\SI{5}{\giga\electronvolt\per\clight\squared}`, '5 GeV/c^2'],
    [r`$0.71^{+0.05}_{-0.03}$`, '0.71^{+0.05}_{-0.03}'],
    [r`$a=\phantom{-}0.12$`, 'a = 0.12'],
    [r`0{,}5 of 12{,}345`, '0.5 of 12,345'],
    [r`10--20\,\% and $-0.05$`, '10–20 % and -0.05'],
    [r`25\,$^\circ$C`, '25 °C'],
    [r`Schr\"odinger's $\sqrt[3]{8t_0}$`, "Schrödinger's √(8t_0)"],
    [r`\textcolor{red}{\textbf{87.3}}\footnote{Or 88.}`, '87.3'],
    // Broken LaTeX is read as far as it goes.
    [r`{\bf 1.2(3`, '1.2(3'],
    [r`\frac{1}`, '1/'],
  ];
  for (const [tex, text] of cases) assert.equal(numbersText(tex), text);
});

test("the paper's own macros are read, and one that never ends does not hang", () => {
  const macros = macrosIn([r`\newcommand{\gA}{g_A}\newcommand{\res}[2]{#1(#2)}\def\GeV{\ensuremath{\,\mathrm{GeV}}\xspace}\newcommand{\v}[1][0.3]{#1}`]);
  assert.equal(numbersText(r`$\gA = \res{1.246}{28}$ at 5\GeV, \v and \v[0.4]`, macros), 'g_A = 1.246(28) at 5 GeV, 0.3 and 0.4');
  const bomb = 'abcdefghijkl'.split('').map((c, i, all) => r`\newcommand{\${c}x}{${r`\${all[i + 1] ?? 'z'}x`.repeat(20)}}`);
  const start = performance.now();
  numbersText(r`\ax \ax`, macrosIn([bomb.join('')]));
  assert.ok(performance.now() - start < 2000);
});

test('units of any field are read', () => {
  const unit = (text: string) => parse(text, readAnyUnit)[0].unit;
  const same = (a: string, b: string) => {
    const [x, y] = [a, b].map((t) => parse(t, readAnyUnit)[0]);
    assert.equal(x.unit?.kind, y.unit?.kind, `${a} ${b}`);
    assert.ok(Math.abs(Number(x.value.mul(x.unit!.scale).div(y.value.mul(y.unit!.scale))) - 1) < 1e-9, `${a} ${b}`);
  };
  same('5 m/s', '18 km/h');
  same('5 µm', '5000 nm');
  same('10 Hz', '10 s^{-1}');
  same('1 bar', '100 kPa');
  same('2 h', '120 min');
  same('1.5 kg m^{-3}', '1.5 g/L'.replace('g/L', 'kg/m^3'));
  for (const none of ['2m c^2', '2 N', '0.5 m_π', '3 apples', '12 samples', '4 Markov chains']) assert.equal(unit(none), null, none);
  assert.equal(unit('77.3 ± 0.5 km s^{-1} Mpc^{-1}')!.name, 'km s^-1 Mpc^-1');
});

test('sentences end where they end', () => {
  const all = one(
    r`We follow Smith et al. \cite{a} and Eq. (3), e.g. for $x = 1.5$. \emph{A second. With braces.} The third is about Fig.~\ref{f}.~\cite{b,c} Now
\begin{equation}\label{e} g_A = 1.2(3) . \end{equation}
A new one\footnote{A note with 7~GeV. Two.} goes on, i.e.\ here
\[ x = 2 \]
where it ends without a stop`,
  );
  const list = all.filter((c) => !/note|Two/.test(c.text));
  assert.deepEqual(
    list.map((c) => c.text),
    [
      'We follow Smith et al. and Eq. (3), e.g. for x = 1.5.',
      'A second. With braces.',
      'The third is about Fig. ….',
      'Now g_A = 1.2(3).',
      'A new one goes on, i.e. here x = 2 where it ends without a stop',
    ],
  );
  assert.deepEqual(list[2].cites, ['b', 'c']);
  assert.deepEqual(list[0].cites, ['a']);
});

test('the parts of a paper are told apart', () => {
  const where = (src: string) => one(src).map((c) => `${c.where}: ${c.text}`);
  assert.deepEqual(
    where(
      r`\abstract{One.}\begin{document}\title{No.}\author[1]{No.}\maketitle\section{Results and discussion}Two.\section{Conclusions}\subsection{a}Three.\section*{Acknowledgments}Four.\end{document} No.`,
    ),
    ['abstract: One.', 'text: Two.', 'conclusion: Three.', 'text: Four.'],
  );
  assert.deepEqual(where(r`\section*{Abstract} One. \section{Introduction} Two.`), ['abstract: One.', 'text: Two.']);
  assert.deepEqual(where(r`\begin{thebibliography}{9}\bibitem{a} 1.2(3)\end{thebibliography}\begin{tikzpicture}\draw (1.5,2.5);\end{tikzpicture}% 1.3(2)`), []);
});

test('each row of a table says what its numbers are', () => {
  const rows = (src: string) =>
    one(src)
      .filter((c) => c.where === 'table')
      .map((c) => c.text);
  assert.deepEqual(
    rows(r`\begin{table}\centering\begin{tabular*}{\textwidth}[t]{@{}l|cc}\toprule & \multicolumn{2}{c}{Mass [GeV]} \\ \cmidrule(lr){2-3} Run & $\pi$ & $K$ \\ \midrule[1pt]
\multirow{2}{*}{A \& B} & 0.138(2) & \textbf{0.495} \\[2pt] & 0.139 & -- \\ \bottomrule\end{tabular*}\caption{Masses.}\label{t}\end{table}`),
    ['Masses. Run: A & B; Mass [GeV] π: 0.138(2) GeV; Mass [GeV] K: 0.495 GeV.', 'Masses. Run: A & B; Mass [GeV] π: 0.139 GeV; Mass [GeV] K: –.'],
  );
  assert.deepEqual(
    rows(
      r`\begin{deluxetable}{cc}\tablecaption{Stars.}\tablehead{\colhead{Name} & \colhead{Period (s)}}\startdata A & 1.5 \\ B & 2.5\enddata\end{deluxetable}`,
    ),
    ['Stars. Name: A; Period (s): 1.5 s.', 'Stars. Name: B; Period (s): 2.5 s.'],
  );
  // The unit of a row, when the rows are the quantities.
  assert.deepEqual(rows(r`\begin{tabular}{lcc} Quantity & A & B \\ $M$ [MeV] & 1.5 & 2.5(1) \\ \end{tabular}`), [
    'Quantity: M [MeV]; A: 1.5 MeV; B: 2.5(1) MeV.',
  ]);
});

test('every template is read, and each claim points at its own source', () => {
  const root = fileURLToPath(new URL('../templates/', import.meta.url));
  let count = 0;
  for (const name of fs.readdirSync(root)) {
    const files = (fs.readdirSync(path.join(root, name), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tex'))
      .sort((a, b) => Number(b === 'main.tex') - Number(a === 'main.tex'))
      .map((f) => ({ path: f, src: fs.readFileSync(path.join(root, name, f), 'utf8') }));
    const claims = claimsOf(files);
    for (const c of claims) {
      const src = files.find((f) => f.path === c.file)!.src.slice(c.from, c.to);
      assert.ok(src.trim() && src === src.trim(), `${name} ${JSON.stringify(src)}`);
      assert.ok(!/\\(begin|end|section)/.test(c.text), c.text);
    }
    // Nobody who starts from a template should see a finding.
    assert.deepEqual(
      checkOwn(claims).filter((f) => f.level === 'differs'),
      [],
      name,
    );
    count += claims.length;
  }
  assert.ok(count > 100, String(count));
});

test('a cited paper becomes passages', () => {
  const list = passagesOf([
    {
      path: 'a.tex',
      src: r`\begin{abstract}One. Two.\end{abstract} Three.

Four. \begin{table}\caption{Cap.}\begin{tabular}{cc}a & b \\ 1 & 2\\ 3 & 4\end{tabular}\end{table}`,
    },
  ]);
  assert.deepEqual(
    list.map((p) => `${p.kind}: ${p.text}`),
    ['text: One. Two.', 'text: Three.', 'text: Four.', 'caption: Cap.', 'table: Cap. a: 1; b: 2.', 'table: Cap. a: 3; b: 4.'],
  );
});

test('a file that is broken on purpose does not keep the reader busy', () => {
  const start = performance.now();
  for (const piece of [
    r`\begin{table}`,
    r`\begin{tabular}{c}`,
    r`\title{`,
    r`\caption{`,
    r`{`,
    r`$`,
    r`\begin{table}\begin{figure}`,
    r`\footnote{a. `,
    r`a & `,
    r`\x{`,
    'A. ',
    r`\[ `,
    r`\section{`,
  ]) {
    const src = r`\newcommand{\x}[1]{\y{#1}\y{#1}\y{#1}}\newcommand{\y}[1]{\z{#1}\z{#1}}\newcommand{\z}[1]{#1#1 1.2(3)}` + piece.repeat(200_000 / piece.length);
    const from = performance.now();
    passagesOf([{ path: 'a.tex', src }]);
    assert.ok(performance.now() - from < 8000, `${piece}: ${performance.now() - from}`);
  }
  console.log(`# broken files: ${Math.round(performance.now() - start)} ms`);
});

/** A thesis of about 200 pages, with a number in every third sentence and 60 tables. */
export function thesis(): string {
  const out = [r`\documentclass{book}\begin{document}\begin{abstract}We find $g_A = 1.246(28)$ and $M = 938.2(4)$~MeV.\end{abstract}`];
  let n = 0;
  for (let c = 0; c < 10; c++) {
    out.push(r`\chapter{Chapter ${c}}`);
    for (let p = 0; p < 100; p++) {
      const s: string[] = [];
      for (let k = 0; k < 9; k++, n++)
        s.push(
          n % 3
            ? `The sentence with number ${n % 7} talks about the lattice and what it does for the nucleon.`
            : r`In this run $x_{${n % 40}} = ${(n % 900) / 1000 + 1}${n % 10}(${(n % 80) + 10})$~GeV at a spacing of 0.${n % 90}~fm \cite{a${n % 200}}.`,
        );
      out.push(s.join(' '), '');
      if (p % 17 === 0)
        out.push(
          r`\begin{table}\caption{Runs.}\begin{tabular}{lccc} Run & $a$ [fm] & $m$ [GeV] & $g$ \\ ${Array.from({ length: 20 }, (_, i) => `r${i} & 0.${i + 10}${p % 9} & 1.${i + 20}(${i + 11}) & 0.${i + 300 + p}(${i + 5})`).join(r` \\ `)} \end{tabular}\end{table}`,
        );
    }
  }
  return `${out.join('\n')}\\end{document}`;
}

test('a thesis of 200 pages is compared in about a second', () => {
  const src = thesis();
  assert.ok(src.length > 700_000, String(src.length));
  const start = performance.now();
  const claims = claimsOf([{ path: 'main.tex', src }]);
  const read = performance.now();
  checkOwn(claims);
  const done = performance.now();
  console.log(`# ${claims.length} claims, read in ${Math.round(read - start)} ms, compared in ${Math.round(done - read)} ms`);
  // Twice of what it takes on a slow machine.
  assert.ok(done - start < 6000, `${Math.round(done - start)} ms`);
});
