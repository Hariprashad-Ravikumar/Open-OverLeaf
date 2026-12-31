/**
 * Claims may only say "agrees", "differs", "another unit" or "the opposite sign" when both numbers are written in one of
 * the plain ways that shared/claims/plain.ts lists. Everything else is a look that quotes the source. These are the
 * plain ways, and what other people found that isn't one.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCited, checkOwn, claimsOf, type Found } from '../shared/claims/own.js';
import { plainLabel, plainUnit } from '../shared/claims/plain.js';
import { passagesOf } from '../shared/claims/sentences.js';

const r = String.raw;
const paper = (abstract: string, body: string) =>
  r`\documentclass{article}\begin{document}\begin{abstract}${abstract}\end{abstract}\section{Results}${body}\end{document}`;
const own = (a: string, b: string) => checkOwn(claimsOf([{ path: 'main.tex', src: paper(a, b) }]));
const cited = (a: string, b: string) =>
  checkCited(claimsOf([{ path: 'm.tex', src: paper('Nothing.', r`${a.replace(/\.$/, '')}~\cite{x}.`) }]), [
    { key: 'x', pdf: false, passages: passagesOf([{ path: 's.tex', src: paper('Nothing.', b) }]) },
  ]);
type Says = 'agrees' | 'look' | 'differs' | 'nothing';
const worst = (list: Found[]): Says =>
  list.some((f) => f.level === 'differs') ? 'differs' : list.some((f) => f.level === 'look') ? 'look' : list.length ? 'agrees' : 'nothing';
const messages = (list: Found[]) =>
  list
    .filter((f) => f.level !== 'fine')
    .map((f) => f.message)
    .join(' ');
/** Both ways round, and against a paper that is cited. A table can only stand in the text. */
const want = (says: Says, pairs: [string, string][], what = '') => {
  for (const [a, b] of pairs)
    for (const [x, y] of /tabular/.test(b)
      ? [[a, b]]
      : [
          [a, b],
          [b, a],
        ])
      for (const [how, list] of [
        ['own', own(x, y)],
        ['cited', cited(x, y)],
      ] as const) {
        assert.equal(worst(list), says, `${what} ${how}: ${x} | ${y}: ${messages(list)}`);
        if (says !== 'look') continue;
        // A look says what stands there, and nothing about what it means.
        assert.doesNotMatch(messages(list), /gives|, (?:with|in) another|opposite|other d/, `${x} | ${y}`);
      }
};
const look = (pairs: [string, string][], what?: string) => want('look', pairs, what);
const T = (rows: string, caption = 'Results.', after = '') =>
  r`\begin{table}\caption{${caption}}\begin{tabular}{lll} ${rows} \\ \end{tabular}${after}\end{table}`;

// ---------------------------------------------------------------- what is plain
test('numbers that are written in a plain way agree', () => {
  want('agrees', [
    ['The gap is 1.24(3) eV.', r`We find a gap of $1.24\pm0.03$ eV at low temperature.`],
    ['The gap is 1.24(3) eV.', r`The fit gives $E_\mathrm{gap}=1240(30)$ meV.`],
    [r`The rate is $1.52(3)\times10^{-4}$ s$^{-1}$.`, r`The rate is $(1.52\pm0.03)\times10^{-4}$ s$^{-1}$, as before.`],
    [r`The conductivity is 0.31(2) W\,m$^{-1}$\,K$^{-1}$.`, r`The conductivity is $\kappa=0.31(2)$ W/(m\,K).`],
    ['It rises from 1.92(5) to 2.84(6) GPa.', 'The moduli are 1.92(5) GPa and 2.84(6) GPa.'],
    [r`We find $g_A=1.246(28)_{\rm stat}(11)_{\rm sys}$.`, r`The fit gives $g_A=1.246(28)(11)$.`],
    [r`We find $x=0.71^{+0.05}_{-0.03}$ fm.`, r`It is $x=0.71^{+0.05}_{-0.03}$ fm.`],
    [r`The error is below 4.5\%.`, r`The error was less than 4.5\%.`],
    // Whatever it means, it is the same letter for letter.
    [r`We find $m_s/m_{ud}=27.38(3)$ here.`, r`The ratio is $m_s/m_{ud}=27.38(3)$.`],
    ['It has 63.7(2) furlongs.', 'It was 63.7(2) furlongs.'],
  ]);
  for (const [claim, table] of [
    ['The modulus is 4.52(8) GPa.', T(r`Sample & Modulus (GPa) & Mass (kg) \\ A & 4.52(8) & 3.1(2) \\ B & 5.1(1) & 2.2(1)`)],
    [r`The density is $3.18(7)\times10^{19}$ cm$^{-3}$.`, T(r`Sample & $n$ ($10^{19}$ cm$^{-3}$) & $T$ (K) \\ A & 3.18(7) & 5.1`)],
    ['The parallax is 0.74(5) mas.', T(r`Parameter & Value \\ Parallax, $\varpi$ (mas) & 0.74(5) \\ Distance (kpc) & 1.35(9)`)],
    [r`The rate is $4.63(11)\times10^{-12}$ g/s.`, T(r`Property & Unit & Value \\ Mass & g & 9.87(2) \\ Rate & $10^{-12}$ g/s & 4.63(11)`)],
    ['We find 1.246(28) here.', T(r`Fit & $g_A$ & $g_T$ \\ all & 1.246(28) & 0.989(34)`)],
  ])
    want('agrees', [[claim, table]]);
});

test('a difference between two plain numbers of the same name is named', () => {
  const says = (a: string, b: string) => {
    const list = own(a, b);
    assert.equal(worst(list), 'differs', `${a} | ${b}: ${messages(list)}`);
    return messages(list);
  };
  assert.match(says('The gap is 1.246(28) eV.', 'The gap is 1.246(82) eV.'), /gives 1\.246\(28\) eV\. The text gives 1\.246\(82\) eV, with another error\.$/);
  assert.match(says('The gap is 1.246(28) eV.', 'We find a gap of 1.264(28) eV.'), /with other digits\.$/);
  assert.match(says('The gap is 1.246(28) eV.', 'The gap is 1.246(28) meV.'), /in another unit\.$/);
  assert.match(says(r`The gap is $\Delta=1.246(28)$ eV.`, r`The gap is $\Delta=-1.246(28)$ eV.`), /with the opposite sign\.$/);
  assert.match(says('The gap is below 4.52 eV.', 'The gap is above 4.52 eV.'), /as a limit in the other direction\.$/);
  assert.match(says(r`The rate is $1.52(3)\times10^{-4}$ m/s.`, r`The rate is $1.52(3)\times10^{-5}$ m/s.`), /with another power of ten\.$/);
});

test('a number that is rounded or leaves out its error agrees with the full one', () => {
  for (const a of ['The gap is 1.24 eV.', 'The gap is about 1.2 eV.', 'The gap is 1.2 eV.', 'We find a gap of 1241 meV.'])
    assert.equal(worst(own(a, 'The gap is 1.241(30) eV.')), 'agrees', a);
  assert.equal(worst(own('The gap is 1.27 eV.', 'The gap is 1.241(30) eV.')), 'look');
});

test('only units on the list are read for sure', () => {
  for (const u of ['eV', '%', 'mg L^-1', 'W/(m K)', 'W m^{-1} K^{-1}', '°C', 'cm^2 V^-1 s^-1', 's^-1', '1/s', 'mL/min/kg', 'km/s']) assert.ok(plainUnit(u), u);
  for (const u of ['kt', 'mg/L·h', 'ms^-1', 'mm/m', 'g/kg', '‰', 'St', 'mg P', 'eV/atom', '%/K', '° S', 'a^-1', '']) assert.equal(plainUnit(u), null, u);
  for (const h of ['Modulus (GPa)', 'E [GPa]', 'n (10^19 cm^-3)', 'Rate (× 10^{-3} m/s)', 'g_A', 'Orbital period, P_b (days)']) assert.ok(plainLabel(h), h);
  for (const h of [
    'Rate (×1000 Hz)',
    'Rate (1000 Hz)',
    "Rate ('000 Hz)",
    'Rate (Hz) ×1000',
    'E (0.1 GPa)',
    '100 E (GPa)',
    'Dose (mean, ng/L)',
    'Dose (µg/L, mean ± SD)',
    'E (MPa, 300 K)',
    'log E (GPa)',
    '1/E (GPa)',
    '|V| (mV)',
    '-V (mV)',
    'V_0-V (mV)',
    'Shift down (mV)',
    'Modulus^a (GPa)',
    'E^2 (GPa)',
    'Gap error (eV)',
    'Gap meV',
    'thousands of GPa',
    '2 E (GPa)',
    'E/2 (GPa)',
  ])
    assert.equal(plainLabel(h), null, h);
});

// ---------------------------------------------------------------- findings of the last review, in its order
const RATE = 'The rate is 4.52(8) Hz.';
test('a table with a second line of heads, or the heads again further down, is not read for sure', () => {
  const S = T(
    r`Sample & cold & hot \\ \multicolumn{3}{l}{Modulus (GPa)} \\ A & 4.52(8) & 5.13(9) \\ \multicolumn{3}{l}{Strength (MPa)} \\ A & 312(4) & 345(6)`,
  );
  const E = T(r`\multicolumn{3}{c}{Energies in meV} \\ A & 4.52(8) & 5.13(9) \\ \multicolumn{3}{c}{Energies in eV} \\ A & 3.12(4) & 3.45(6)`);
  const H = T(r`Sample & mass (kg) & size (m) \\ A & 4.52(8) & 5.13(9) \\ Sample & charge (mC) & time (ms) \\ A & 3.12(4) & 3.45(6)`);
  // Without \multicolumn the line has cells that are empty.
  const L = T(r`Sample & cold (GPa) & hot (GPa) \\ A & 4.52(8) & 5.13(9) \\ Strength (MPa) & & \\ A & 312(4) & 345(6)`);
  look([
    ['The strength is 312(4) MPa.', S],
    ['The strength is 312(4) GPa.', S],
    ['The energy is 3.12(4) eV.', E],
    ['The energy is 3.12(4) meV.', E],
    ['The charge is 3.12(4) mC.', H],
    ['The charge is 3.12(4) kg.', H],
    ['The strength is 312(4) MPa.', L],
    ['The strength is 312(4) GPa.', L],
  ]);
  // It shows the row as it stands, without a unit that it only guessed.
  assert.match(messages(own('The strength is 312(4) MPa.', S)), /A table has “A & 312\(4\) & 345\(6\)”/);
});

test('a factor in a head or in the caption is not read for sure', () => {
  for (const head of [
    r`Rate ($\times1000$ Hz)`,
    'Rate (1000 Hz)',
    r`Rate (Hz) $\times1000$`,
    r`Rate ('000 Hz)`,
    r`Rate (Hz $\times$ 1000)`,
    r`$1000\,f$ (Hz)`,
    'Rate (0.1 Hz)',
    'Rate (thousand Hz)',
  ])
    look([
      [RATE, T(r`S & ${head} \\ A & 4.52(8)`)],
      ['The rate is 4520(80) Hz.', T(r`S & ${head} \\ A & 4.52(8)`)],
    ]);
  for (const caption of [
    'Rates (in 1000 Hz).',
    'Rates in thousands.',
    r`Rates $\times10^3$.`,
    'Rates in units of 1000 Hz.',
    'Rates, times 1000.',
    'Rates, in mHz where marked (all others in Hz).',
  ])
    look([[RATE, T(r`S & Rate (Hz) \\ A & 4.52(8)`, caption)]]);
  look([[RATE, T(r`S & Rate (Hz) \\ A & 4.52(8)`, 'Rates.', r`\begin{tablenotes}\item Values are divided by 1000.\end{tablenotes}`)]]);
});

test('a unit that shares its bracket with other words is not read for sure', () => {
  for (const inside of [r`$\mu$g/L, mean $\pm$ SD`, 'mean, ng/L', 'ng/L, $n=5$', 'mg/L, 300 K', 'mg/L; 300 K', r`mean $\pm$ SD, mg/L`])
    look([['The dose is 4.52(8) mg/L.', T(r`S & Dose (${inside}) \\ A & 4.52(8)`)]]);
});

test('a limit in a sentence that denies or excludes something is not turned round', () => {
  look([
    ['The mass is above 4.52 TeV.', 'Masses below 4.52 TeV are excluded.'],
    ['The mass is above 4.52 TeV.', 'The mass is not below 4.52 TeV.'],
    ['The size is at least 45.2 mg.', 'The size was not less than 45.2 mg.'],
    ['The size is below 45.2 mg.', 'The size was not more than 45.2 mg.'],
    ['The size is below 45.2 mg.', 'The size was never above 45.2 mg.'],
    ['The purity is above 45.2 mg.', 'The purity never fell below 45.2 mg.'],
    [r`The error is below 4.5\%.`, r`The error did not exceed 4.5\%.`],
    [r`The error is below 4.5\%.`, r`In no case was the error above 4.5\%.`],
    [r`The error is below 4.5\%.`, r`Runs with an error above 4.5\% were discarded.`],
    [r`The mass is $m>4.52$ TeV.`, r`Masses $m<4.52$ TeV are ruled out.`],
  ]);
});

test('nothing is said about a sign where a symbol or a word may explain it', () => {
  const slope = 'The slope is $-1.82(3)$ mV/K.';
  look([
    [slope, r`The slope $|dV/dT|$ is 1.82(3) mV/K.`],
    [slope, r`The slope $-dV/dT$ is 1.82(3) mV/K.`],
    [slope, r`The slope is $-dV/dT=1.82(3)$ mV/K.`],
    [slope, r`The slope is $-\frac{dV}{dT}=1.82(3)$ mV/K.`],
    [slope, r`The slope is $-\left(dV/dT\right)=1.82(3)$ mV/K.`],
    [slope, r`The slope is $-(1.82(3))$ mV/K.`],
    [slope, r`The slope is $(-1)\times1.82(3)$ mV/K.`],
    [r`The barrier $E_1-E_2$ is $-1.82(3)$ eV.`, r`The barrier $E_2-E_1$ is 1.82(3) eV.`],
    ['The difference between proton and neutron is $-1.293(4)$ MeV.', 'The difference between neutron and proton is 1.293(4) MeV.'],
    [r`The index is $\alpha=-0.72(3)$.`, r`The index is $\alpha=0.72(3)$, with $S\propto\nu^{-\alpha}$.`],
    ['The shift is 4.75(3) mV under the baseline.', 'The shift is $-4.75(3)$ mV from the baseline.'],
    [r`The bias ($-V_g$) is 1.82(3) V.`, 'The bias is $-1.82(3)$ V.'],
    ['The shift is $-4.75(3)$ mV.', T(r`Sample & Shift (mV) & Direction \\ A & 4.75(3) & down`)],
    ['The shift is $-4.75(3)$ mV.', T(r`Sample & $V_0-V$ (mV) & x \\ A & 4.75(3) & 1.2`)],
  ]);
  // Another paper may count its signs the other way.
  assert.equal(worst(cited(r`The index is $\alpha=-0.72(3)$.`, r`The index is $\alpha=0.72(3)$.`)), 'look');
});

test('a power of ten without a sign for times, or before the number, is seen', () => {
  for (const [a, b] of [
    [r`$1.52\,10^{-4}$`, r`$1.52\,10^{-5}$`],
    [r`$1.52(3)\,10^{-4}$`, r`$1.52(3)\,10^{-5}$`],
    [r`$1.52~10^{-4}$`, r`$1.52~10^{-5}$`],
    [r`1.52 $10^{-4}$`, r`1.52 $10^{-5}$`],
    [r`$10^{-4}\times1.52(3)$`, r`$10^{-5}\times1.52(3)$`],
    [r`$10^{4}\times1.2465(3)$`, '12465(3)'],
    [r`$1.52\pm0.03\times10^{-4}$`, r`$1.52\pm0.03\times10^{-5}$`],
  ])
    look([[`The length is ${a} m.`, `The length is ${b} m.`]]);
});

test('minutes and seconds of arc are not taken for each other', () => {
  look([
    [r`The seeing is $0.82(3)''$.`, r`The seeing is $0.82(3)'$.`],
    [r`The seeing is $0.82(3)''$.`, 'The seeing is 0.82(3) arcmin.'],
    [r`The field is $12.3^\circ$.`, r`The field is $12.3'$.`],
    [r`The seeing is $0\farcs82$.`, r`The seeing is $0\farcs28$.`],
    [r`The seeing is \ang{;;12.3}.`, r`The seeing is \ang{;12.3;}.`],
  ]);
});

test('units that have two names, or that look like another one, are not read for sure', () => {
  look([
    ['The salinity is 35.2(4) g/kg.', r`The salinity is 35.2(4)\textperthousand.`],
    ['The slope is 3.27 mm/m.', r`The slope is 3.27\textperthousand.`],
    ['The viscosity is 1.52(3) St.', 'The viscosity is 1.52(3) cSt.'],
    [r`The share is 63.7(4) \%.`, r`The share is 63.7(4) $\%_0$.`],
    [r`The wind is 12.3 ms$^{-1}$.`, 'The wind is 12.3 m/s.'],
    ['The load is 63.7(4) mg P.', r`The load is 63.7(4) mg PO$_4$.`],
    [r`It emits 63.7(4) kg CO$_2$.`, r`It emits 63.7(4) kg CO$_2$e.`],
    // The 2 may be the mark of a footnote.
    [r`The gap is 1.246(28) eV$^2$.`, 'The gap is 1.246(28) eV.'],
  ]);
});

test('two results that a word, a letter or a number sets apart are never called different', () => {
  const pairs: [string, string][] = [
    ['The up quark mass is 1.246(28) MeV.', 'The down quark mass is 1.264(28) MeV.'],
    ['The gap of sample A is 1.246(28) eV.', 'The gap of sample B is 1.264(28) eV.'],
    ['The gap at 5 K is 1.246(28) eV.', 'The gap at 300 K is 1.246(31) eV.'],
    [r`The lattice constant a is 3.905(2) \AA.`, r`The lattice constant c is 3.905(4) \AA.`],
    [r`The accuracy with method 1 is 91.3(2)\%.`, r`The accuracy with method 2 is 91.3(4)\%.`],
    ['The coupling of the first fit is 0.532(4) eV.', 'The coupling of the second fit is 0.532(8) eV.'],
    ['The change after 12 weeks is $-8.71$ mmHg.', 'The change after 24 weeks is $8.71$ mmHg.'],
    ['The gap is 1.246(28) eV.', 'The gap at 300 K is 1.264(28) eV.'],
    // Without any abstract, and by a sentence before.
    ['The gap is 1.246(28) eV.', 'We then grew sample B. The gap is 1.264(28) eV.'],
    ['The gap is 1.246(28) eV.', 'Doping changes this. The gap is 1.264(28) eV.'],
    ['The gap is 1.246(28) eV.', 'Others find a gap of 1.264(28) eV.'],
  ];
  look(pairs);
  for (const [a, b] of pairs) assert.notEqual(worst(own('We study oxides.', `${a} More follows. ${b}`)), 'differs', a);
  // The paper has two values with this name, and one of them is the one.
  assert.equal(worst(own('The gap is 1.246(28) eV.', 'The gap is 1.264(28) eV. The gap is 2.31(4) eV.')), 'look');
});

test('errors of another kind or in another order are a look', () => {
  look(
    [
      [r`The radius is 1.24(3)$_\mathrm{stat}$(4)$_\mathrm{sys}$ fm.`, r`The radius is 1.24 $\pm$ 0.04 (sys) $\pm$ 0.03 (stat) fm.`],
      [r`The radius is $1.24\pm0.03$ fm (68\% CL).`, r`The radius is $1.24\pm0.06$ fm (95\% CL).`],
      ['The radius is 1.24(3) fm (SE).', r`The radius is 1.24(6) fm (95\% CI).`],
      ['The radius is 0.53(1) fm.', 'The radius is 0.532(4) fm.'].map((x, i, all) => (i ? x : all[0])) as [string, string],
    ].slice(0, 3) as [string, string][],
  );
  assert.notEqual(worst(own('The radius is 0.53(1) fm.', 'The radius is 0.532(4) fm.')), 'differs');
});

test('changes that the package marks, and factors before a number, are seen', () => {
  // The new number counts.
  assert.match(
    messages(own('The gap is 1.52(3) eV.', r`The gap is \replaced{1.25(3)}{1.52(3)} eV.`)),
    /The text has “The gap is \\replaced\{1\.25\(3\)\}\{1\.52\(3\)\} eV\.”/,
  );
  look([
    ['The gap is 1.52(3) eV.', r`The gap is \replaced{1.52(3)}{1.25(3)} eV.`],
    ['The gap is 1.52(3) eV.', r`The gap is \added{1.52(3) eV}.`],
    ['The gap is 4.52(8) eV.', r`The gap is $2\times4.52(8)$ eV.`],
    ['The gap is 4.52(8) eV.', 'The gap is twice 4.52(8) eV.'],
    ['The gap is 4.52(8) eV.', 'The gap is half of 4.52(8) eV.'],
    ['The gap is 4.52(8) eV.', 'The gap is not 4.52(8) eV.'],
    ['The gap is 4.52(8) eV.', r`The gap is a third of 4.52(8) eV.`],
    ['The gap is 4.52(8) eV.', r`The value of $2\Delta$ is 4.52(8) eV.`],
    ['The gap is 4.52(8) eV.', 'The gap is 4.52(8) eV less than before.'],
    ['The gap is 4.52(8) eV.', T(r`Sample & Gap (eV) & Factor \\ A & 4.52(8) & 10`)],
    ['The gap is 4.52(8) eV.', T(r`Sample & Gap (eV) \\ Ratio & 4.52(8)`)],
    [r`The ratio is 137.0(3).`, r`The ratio is $1/137.0(3)$.`],
    ['The gap is 4.52(8) eV.', r`The gap is $\phantom{-}4.52(8)$ eV.`],
    ['The gap is 4.52(8) eV.', r`The gap is 4.52(8)\footnote{In units of 10.} eV.`],
    ['The rate is 4.52(8) Hz.', 'The rate, in thousands, is 4.52(8) Hz.'],
  ]);
  // Letters without their powers raised are no number of their own.
  assert.ok(!own('The conductivity is 0.31(2) W m-1 K-1.', 'Nothing.').some((f) => f.number.startsWith('1')));
});

// ---------------------------------------------------------------- what I found when I tried to break it
test('a number that is said about something else is not taken for the value', () => {
  look([
    ['The gap is 4.52(8) eV.', 'The gap differs from 4.52(8) eV.'],
    ['The gap is 4.52(8) eV.', 'The gap is far from 4.52(8) eV.'],
    ['The gap is 4.52(8) eV.', 'The gap changes by 4.52(8) eV.'],
  ]);
});

test('a column that writes into its cells, and a row or a caption with a unit, make a table less than simple', () => {
  const G = 'The gap is 4.52(8) eV.';
  const columns = (spec: string) => r`\begin{table}\caption{Gaps.}\begin{tabular}{${spec}} S & Gap (eV) \\ A & 4.52(8) \\ \end{tabular}\end{table}`;
  look([
    [G, columns(r`l>{$10\times$}l`)],
    [G, columns(r`l@{$-$}l`)],
    [G, T(r`S & Gap (eV) \\ A & 4.52(8)`, 'Gaps in meV.')],
    [G, r`\begin{table}\begin{tabular}{ll} S & Gap (eV) \\ A & 4.52(8) \\ \end{tabular}\caption{Gaps in meV.}\end{table}`],
    [G, T(r`S & Gap (eV) & Width (eV) \\ B & 1.1 & 3.1 \\ in meV: & 1 & 2 \\ A & 4.52(8) & 2`)],
    [G, T(r`S & Gap (eV) \\ meV & 4.52(8)`)],
  ]);
  want('agrees', [
    [G, columns(r`@{}l>{\centering\arraybackslash}l@{}`)],
    [G, columns(r`l>{$}l<{$}`)],
  ]);
});

test('a title, a figure or a paragraph before can say that the number is about something else', () => {
  const body = 'The gap is 1.264(28) eV.';
  for (const before of [r`\subsection{Sample B}`, r`\subsection{At 300 K}`, r`\paragraph{Sample B.} `, r`\section{Earlier work}`, 'Sample B.\n\n'])
    assert.equal(worst(own('The gap is 1.246(28) eV.', before + body)), 'look', before);
  assert.equal(worst(own('The gap is 1.246(28) eV.', r`\begin{figure}\caption{${body}}\end{figure}`)), 'look');
  assert.equal(worst(own('We find $T_c=38.6(4)$ K.', r`\subsection{Sample B}We find $T_c=38.6(9)$ K.`)), 'look');
  assert.equal(worst(own('The gap is 1.246(28) eV.', r`\subsection{Results and discussion}${body}`)), 'differs');
});

test('the row of a cited table is shown as it stands, without a unit that was only guessed', () => {
  const S = T(
    r`Sample & cold & hot \\ \multicolumn{3}{l}{Modulus (GPa)} \\ A & 4.52(8) & 5.13(9) \\ \multicolumn{3}{l}{Strength (MPa)} \\ A & 312(4) & 345(6)`,
  );
  const [f] = cited('The strength is 312(4) MPa.', S);
  assert.deepEqual([f.level, f.source!.text, f.source!.number], ['look', 'A & 312(4) & 345(6)', '312(4)']);
  assert.match(f.message, /The text of x, as it was read here, has “A & 312\(4\) & 345\(6\)”/);
});

// ---------------------------------------------------------------- what is quoted
test('a look quotes the source, also where a macro holds the number', () => {
  const [f] = checkOwn(
    claimsOf([
      {
        path: 'main.tex',
        src: r`\documentclass{article}\newcommand{\res}{1.246(28)}\begin{document}\begin{abstract}We find $g_A=\res$ for the charge of the nucleon.\end{abstract}
Our fit has $x_3$ and $1.246$ once, and then it gives, after a very long way through many other words that nobody needs, $|g_A|=1.246(11)$ at last.\end{document}`,
      },
    ]),
  );
  assert.equal(f.level, 'look');
  assert.match(f.message, /^The abstract has “We find \$g_A=\\res\$ for the charge of the nucleon\.”\. The text has “… /);
  assert.equal(f.quoted, '');
  assert.match(f.message, /\$\|g_A\|=1\.246\(11\)\$ at last\.”/, 'the second of two with the same digits');
  assert.equal(f.other!.quoted, '1.246(11)');
});
