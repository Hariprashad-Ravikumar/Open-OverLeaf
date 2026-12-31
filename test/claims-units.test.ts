/** What Claims says about two numbers when their units, signs, powers or commas are written in other ways, and when it can't know. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCited, checkOwn, claimsOf, type Found } from '../shared/claims/own.js';
import { parse } from '../shared/claims/quantities.js';
import { passagesOf } from '../shared/claims/sentences.js';
import { readAnyUnit } from '../shared/claims/units.js';

const r = String.raw;
const paper = (abstract: string, body: string) =>
  r`\documentclass{article}\begin{document}\begin{abstract}${abstract}\end{abstract}\section{Results}${body}\end{document}`;
const loud = (list: Found[]) => list.filter((f) => f.level !== 'fine').map((f) => `${f.level}: ${f.message}`);
/** Without the ones that are read as the same. */
const loudest = (list: Found[]) => loud(list.filter((f) => !f.alike));
const own = (abstract: string, body: string) => checkOwn(claimsOf([{ path: 'main.tex', src: paper(abstract, body) }]));

/**
 * What it says: agrees, or the worst of what it shows, or nothing at all. `alike` is a look at two numbers that are
 * read as the same, where one isn't written in a plain way. Which ways are plain is tested in claims-plain.test.ts.
 */
type Says = 'agrees' | 'alike' | 'look' | 'differs' | 'nothing';
const says = (a: string, b: string): Says => {
  const list = own(a, b);
  const shown = loud(list);
  return shown.some((x) => x.startsWith('differs'))
    ? 'differs'
    : list.some((f) => f.level === 'look' && !f.alike)
      ? 'look'
      : shown.length
        ? 'alike'
        : list.length
          ? 'agrees'
          : 'nothing';
};
const want = (allowed: Says[], a: string, b: string, ways: 1 | 2 = 2) => {
  for (const [x, y] of ways === 2
    ? [
        [a, b],
        [b, a],
      ]
    : [[a, b]])
    assert.ok(allowed.includes(says(x, y)), `${x} | ${y}: ${says(x, y)}, ${loud(own(x, y)).join(' ')}`);
};
/** Both are read as the same. */
const agrees = (a: string, b: string, ways?: 1 | 2) => want(['agrees', 'alike'], a, b, ways);
const shown = (a: string, b: string, ways?: 1 | 2) => want(['look', 'differs'], a, b, ways);
const look = (a: string, b: string, ways?: 1 | 2) => want(['look'], a, b, ways);
/** The same thing, so whatever it can't tell it must not call a difference. */
const harmless = (a: string, b: string, ways?: 1 | 2) => want(['agrees', 'alike', 'look'], a, b, ways);

const table = (head: string, cell: string, caption = 'Results.') =>
  r`\begin{table}\caption{${caption}}\begin{tabular}{lll} Sample & ${head} & Other \\ A & ${cell} & 1.7 \\ B & 9.99(9) & 2.2 \\ \end{tabular}\end{table}`;

// ---------------------------------------------------------------- units
/** One unit in each row, in several spellings. */
const UNITS = [
  ['kWh', r`$\mathrm{kWh}$`, r`\,kWh`],
  ['MWh'],
  ['MJ'],
  ['ha', 'hectares'],
  [r`km$^2$`, 'km2', 'square kilometers', r`km\textsuperscript{2}`],
  [r`m$^2$`, 'm2'],
  ['acres'],
  ['Mt'],
  ['kt'],
  ['kg', 'kilograms'],
  ['lb'],
  ['oz'],
  ['Ma'],
  ['ka'],
  ['Gyr'],
  ['mCi'],
  ['Bq', 'becquerels'],
  ['Hz'],
  [r`$\mu$Ci`],
  [r`$^\circ$F`, r`\textdegree F`, 'degrees Fahrenheit'],
  [r`$^\circ$C`, '°C', 'degrees Celsius'],
  ['Ry'],
  ['eV', 'electronvolts'],
  ['Ha'],
  ['dBm'],
  ['dB'],
  ['TFLOPS'],
  ['GFLOPS'],
  ['GMACs'],
  ['MMACs'],
  ['M€', r`M\texteuro`],
  ['k€'],
  ['MEUR'],
  ['Mbit/s'],
  ['GB/s'],
  [r`t ha$^{-1}$`, 't/ha'],
  [r`kg ha$^{-1}$`, 'kg/ha'],
  [r`mm yr$^{-1}$`, 'mm/yr', r`mm a$^{-1}$`, 'mm per year', 'mm/a'],
  [r`mm d$^{-1}$`, 'mm/day'],
  ['mm/month'],
  [r`mm kyr$^{-1}$`, 'mm/kyr'],
  [r`\%/K`, r`\%~K$^{-1}$`, r`\% per kelvin`, r`\%/$^\circ$C`, r`$\,\%\,\mathrm{K}^{-1}$`, r`\%\,$(\mathrm{K})^{-1}$`],
  [r`\% yr$^{-1}$`, r`\%/yr`, r`\% per year`, r`\% a$^{-1}$`],
  [r`\% per decade`, r`\%/decade`, r`\% decade$^{-1}$`],
  [r`\%`, 'percent'],
  ['ppm'],
  ['ppmv'],
  ['inches', 'inch'],
  ['feet', 'ft'],
  ['nautical miles'],
  ['miles'],
  ['furlongs'],
  ['fathoms'],
  ['patients'],
  ['kgf'],
  ['N', 'newtons'],
  ['kN'],
  ['T'],
  ['G'],
  ['emu/g'],
  [r`emu/cm$^3$`],
  [r`$\mu_B$`],
  [r`$\mu_B$/f.u.`],
  [r`$T_c$`],
  [r`$T_N$`],
  ['cP', r`mPa\,s`],
  ['V/m', r`V m$^{-1}$`],
  ['V m', r`V$\cdot$m`],
  ['kVA'],
  ['sccm'],
  ['slm'],
  [r`W m$^{-2}$`, r`W/m$^2$`, 'W/m2'],
  ['W/(m K)', r`W m$^{-1}$ K$^{-1}$`],
  ['wt\\%', r`\% by weight`, 'weight percent', 'wt.-\\%', r`\% (w/w)`],
  ['vol\\%', r`\% by volume`],
];
test('two units agree when they are the same or written the same, and never when one of them is not known', () => {
  const say = (unit: string) => `The sample used 63.7 ${unit} here.`;
  for (const [i, row] of UNITS.entries()) {
    for (const a of row) for (const b of row) want(['agrees', 'alike'], say(a), say(b), 1);
    for (const [k, other] of UNITS.entries()) if (i !== k) shown(say(row[0]), say(other[0]), 1);
  }
});

test('a unit that is not known is never called another unit', () => {
  for (const [a, b] of [
    ['kt', 'Mt'],
    ['Ma', 'Myr'],
    ['furlongs', 'fathoms'],
    ['GMACs', 'MMACs'],
    ['MEUR', 'M€'],
    ['Mev', 'GeV'],
    ['um', r`$\mu$m`],
    ['kt/yr', 'Mt/yr'],
    ['mm/decade', 'mm/yr'],
    [r`mm$^2$/widget`, r`mm$^2$/gadget`],
    ['pounds', 'dollars'],
    ['N cm', 'N m'],
    [r`$\sigma$`, r`\%`],
    ['TeV', 'TeV/nucleon'],
  ])
    for (const [x, y] of [
      [a, b],
      [b, a],
    ]) {
      const list = loud(own(`The sample used 63.7(2) ${x} here.`, `The sample used 63.7(2) ${y} here.`)).join();
      assert.match(list, /^look: The abstract has “.*63\.7\(2\) \S.*”\. The text has “.*63\.7\(2\) \S.*”\. Compare the units\.$/, `${x} | ${y}`);
    }
});

test('two units that people use for the same thing are no difference', () => {
  for (const [a, b] of [
    ['K', r`$^\circ$C`],
    ['wt\\%', r`\%`],
    ['ppm', 'mg/L'],
    ['kDa', 'kg/mol'],
    ['rad/s', r`s$^{-1}$`],
    ['Oe', 'G'],
    ['mGy', 'mSv'],
    ['A', r`\AA`],
    [r`$^\circ$`, r`$^\circ$C`],
    ['A GeV', 'GeV'],
    ['Mbps', 'Mbit/s'],
    ['GeV/A', 'A GeV'],
    ['kt/yr', r`kt a$^{-1}$`],
    ['Bq', r`s$^{-1}$`],
  ])
    harmless(`It rose by 42.5(3) ${a} here.`, `It rose by 42.5(3) ${b} here.`);
  // A number below the line is a part of the unit.
  for (const [a, b] of [
    ['per 100,000 people', 'per 1,000 people'],
    ['cases per 100,000 people', 'deaths per 100,000 people'],
    ['mg per 100 g', 'mg per 10 g'],
    ['mg/100 g', 'mg/g'],
  ])
    shown(`The rate rose by 3.5(2) ${a} here.`, `The rate rose by 3.5(2) ${b} here.`);
  agrees('The rate is 3.5(2) per 100,000 people.', 'The rate is 3.5(2) per 100,000 inhabitants.');
  agrees('It holds 3.5(2) mg/100 g.', 'It holds 3.5(2) mg per 100 g.');
  agrees('The dose is 3.5(2) mg/kg/day.', r`The dose is 3.5(2) mg kg$^{-1}$ d$^{-1}$.`);
  // What is known stays a difference.
  for (const [a, b] of [
    ['wt\\%', 'mol\\%'],
    ['K', r`$^\circ$F`],
    ['mJ', 'kJ'],
    [r`\%/K`, r`\%/mK`],
    ['cells/mL', r`cells/$\mu$L`],
    ['millimeters', 'cm'],
    ['ppm', 'ppb'],
  ])
    shown(`It rose by 42.5(3) ${a} here.`, `It rose by 42.5(3) ${b} here.`);
  agrees('It has 42.5 ppm.', 'It has 42.5 mg/kg.');
  agrees('It turns 3000 rpm.', r`It turns 3000 min$^{-1}$.`);
  shown('A 42.5-MeV beam.', 'A beam of 42.5 GeV.');
  agrees('A 42.5-MeV beam.', 'A beam of 42.5 MeV.');
  // The unit behind two numbers belongs to both only in a list.
  agrees('We made three 20 GeV beams.', 'We made three beams with 20 GeV and heard 2.67 kHz.', 1);
  // What stands behind a unit is no part of it.
  for (const more of [' (coarse)', r` for A$^{-1}$`, ' W bosons', ', K and s', ' in a day']) agrees('It has 42.5(3) GeV.', `It has 42.5(3) GeV${more}.`);
});

test('a rate in per cent is shown whole, also beside a cited paper', () => {
  const [found] = loud(own(r`The coefficient is $-0.41(2)$~\%/K.`, r`The coefficient is $-0.41(2)$ \%~V$^{-1}$.`));
  assert.equal(
    found,
    r`look: The abstract has “The coefficient is $-0.41(2)$~\%/K.”. The text has “The coefficient is $-0.41(2)$ \%~V$^{-1}$.”. Compare the units.`,
  );
  const cited = (unit: string) =>
    loudest(
      checkCited(claimsOf([{ path: 'm.tex', src: paper('Nothing.', r`The coefficient is $-0.41(2)$~\%/K~\cite{a}.`) }]), [
        { key: 'a', pdf: false, passages: passagesOf([{ path: 's.tex', src: paper('Nothing.', `The coefficient is $-0.41(2)$ ${unit}.`) }]) },
      ]),
    ).length;
  assert.deepEqual([cited(r`\%~K$^{-1}$`), cited(r`\%`)], [0, 1]);
});

test('a number counts with the word behind it: thousand, million, billion', () => {
  shown('It has 6.37 billion parameters.', 'It has 6.37 million parameters.');
  agrees('It has 6.37 billion parameters.', r`It has $6.37\times10^9$ parameters.`);
  agrees('It has 6.37 million parameters.', 'It has 6,370,000 trainable parameters.');
  look('It has 6.37B parameters.', 'It has 6.37M parameters.');
  agrees('The sun is 4.57 billion years old.', 'The sun is 4.57 Gyr old.');
  agrees('It costs 63.7 €.', 'It costs €63.7.');
  shown(r`It costs \$63.7.`, 'It costs €63.7.');
  agrees('It has 1.602e-19 C.', r`It has $1.602\times10^{-19}$ C.`);
  // In a table the word stands in the head.
  agrees('It has 6.37 million parameters.', table('Params (M)', '6.37'), 1);
  look('It has 6.37 billion parameters.', table('Params (M)', '6.37'), 1);
});

test('the head of a table can name a unit that is not known', () => {
  for (const head of ['Energy (kWh)', 'Energy [kWh]', 'Energy, kWh', 'Energy / kWh', 'Energy in kWh']) {
    agrees('The energy is 63.7 kWh.', table(head, '63.7'), 1);
    shown('The energy is 63.7 MWh.', table(head, '63.7'), 1);
  }
  look('The mass of the sample is 63.7(2) Mt.', table('Mass (kt)', '63.7(2)'), 1);
  look(r`The moment is 63.7 emu/g.`, table(r`Moment ($\mu_B$/f.u.)`, '63.7'), 1);
  agrees('The accuracy is 63.7(2).', table('Ours (HISQ)', '63.7(2)'), 1);
});

// ---------------------------------------------------------------- signs
test('a minus typed as a dash stays a minus behind another number', () => {
  const shift = 'The shift is $-4.75(3)$ mV.';
  for (const s of [
    '2.31(3) mV and --4.75(3) mV',
    '2.31(3) mV and –4.75(3) mV',
    '2.31(3) mV to --4.75(3) mV',
    'from 2.31(3) to --4.75(3) mV',
    '2.31(3) mV or --4.75(3) mV',
    '2.31(3), --4.75(3) mV',
    '2.31(3) mV, and --4.75(3) mV',
    '2.31(3) mV but --4.75(3) mV',
    '2.31(3) mV followed by --4.75(3) mV',
    '2.31(3) mV for A and --4.75(3) mV for B',
    '2.31(3) mV while sample 3 gives --4.75(3) mV',
    '2.31(3) mV while level 2 sits at –4.75(3) mV',
    r`2.31(3) mV and \textminus4.75(3) mV`,
    r`2.31(3) mV and $-$4.75(3) mV`,
    r`2.31(3) mV and $-$ 4.75(3) mV`,
    r`2.31(3) mV and $-(4.75\pm0.03)$ mV`,
  ]) {
    agrees(shift, `The shifts are ${s}.`, 1);
    agrees(`The shifts are ${s}.`, 'Shifts of 2.31(3) mV and $-4.75(3)$ mV.', 1);
  }
  for (const cell of [r`\textminus 4.75(3)`, '--4.75(3)', '$-$4.75(3)', '–4.75(3)', '−4.75(3)', '$-$ 4.75(3)', r`$-4.75 \pm 0.03$`])
    agrees(shift, table('V (mV)', cell), 1);
  // Still a mistake.
  for (const s of ['The shift is 4.75(3) mV.', 'The shifts are 2.31(3) mV and 4.75(3) mV.', 'The shift is close to 4.75(3) mV.']) shown(shift, s);
});

test('where a dash may be a minus or not, or a word says the sign, nobody is told that a sign is wrong', () => {
  for (const s of [
    'We see 2.31 furlongs –4.75(3) mV.',
    'The value – 4.75(3) mV – is large.',
    'The value---4.75(3) mV---is large.',
    'It covers 2.31(3) mV – 4.75(3) mV.',
    'It is minus 4.75(3) mV.',
    'The level drops by 4.75(3) mV.',
    'It has a magnitude of 4.75(3) mV.',
    'We have $|V| = 4.75(3)$ mV.',
  ])
    harmless('The shift is $-4.75(3)$ mV.', s);
  assert.match(loud(own('The shift is $-4.75(3)$ mV.', 'The level drops by 4.75(3) mV.')).join(), /^look: .* Compare the signs\.$/);
  for (const s of ['1.25 -- 4.75 GeV', '1.25 GeV -- 4.75 GeV', '1.25 GeV--4.75 GeV', '$1.25-4.75$ GeV', '1.25---4.75 GeV', '1.25$-$4.75 GeV', '1.25 –4.75 GeV'])
    agrees('It ends at 4.75 GeV.', `We cover ${s}.`, 1);
});

// ---------------------------------------------------------------- powers of ten in a head
test('the power of ten in the head of a table is compared', () => {
  const density = r`The density is $3.18(7)\times10^{19}$ cm$^{-3}$.`;
  for (const head of [
    r`$n$ ($10^{19}$ cm$^{-3}$)`,
    r`$n$ [$10^{19}$\,cm$^{-3}$]`,
    r`$n$ ($\times 10^{19}$ cm$^{-3}$)`,
    r`$n/10^{19}$ cm$^{-3}$`,
    r`$n$ in 10$^{19}$ cm$^{-3}$`,
    r`$n$ (1e19 cm$^{-3}$)`,
    r`$n$ ($10^{25}$ m$^{-3}$)`,
    // Some write what the cells were multiplied with.
    r`$n \times 10^{-19}$ (cm$^{-3}$)`,
  ]) {
    agrees(density, table(head, '3.18(7)'), 1);
    for (const [from, to] of [
      ['19', '18'],
      ['19', '16'],
      ['25', '19'],
    ])
      if (head.includes(from)) shown(density, table(head.replace(from, to), '3.18(7)'), 1);
    shown(density, table(head, '3.18(9)'), 1);
  }
  assert.deepEqual(loud(own(density, table(r`$n$ ($10^{18}$ cm$^{-3}$)`, '3.18(7)'))), [
    r`look: The abstract has “The density is $3.18(7)\times10^{19}$ cm$^{-3}$.”. A table has “A & 3.18(7) & 1.7”. Compare the powers of ten and the units. Read the head and the caption of the table too.`,
  ]);
  shown(r`The rate is $3.18\times10^3$.`, table(r`Rate ($10^{-4}$)`, '3.18'), 1);
  agrees(density, table('$n$', '3.18(7)', 'Densities in units of $10^{19}$ cm$^{-3}$.'), 1);
  agrees('The mass is 3.18 kg.', table('Mass ($10^3$ g)', '3.18'), 1);
  shown('The mass is 3.18 kg.', table('Mass ($10^3$ kg)', '3.18'), 1);
  // Here the power is the name of a row.
  agrees(
    'The gain is 3.18(7) dB.',
    r`\begin{table}\caption{Gain.}\begin{tabular}{ll} Doping & Gain \\ $10^{18}$ cm$^{-3}$ & 3.18(7) \\ \end{tabular}\end{table}`,
    1,
  );
  const cited = (power: number) =>
    loudest(
      checkCited(claimsOf([{ path: 'm.tex', src: paper('Nothing.', r`The density is $3.18(7)\times10^{19}$ cm$^{-3}$~\cite{a}.`) }]), [
        { key: 'a', pdf: false, passages: passagesOf([{ path: 's.tex', src: paper('Nothing.', table(`$n$ ($10^{${power}}$ cm$^{-3}$)`, '3.18(7)')) }]) },
      ]),
    ).length;
  assert.deepEqual([cited(19), cited(18)], [0, 1]);
});

// ---------------------------------------------------------------- commas, and errors in a column of their own
test('a comma can be a decimal point', () => {
  agrees('It is 0,532(4) nm.', 'It is 0.532(4) nm.');
  agrees('It is $-0,532(4)$ nm.', 'It is $-0.532(4)$ nm.');
  agrees('It is 0,5 nm.', 'It is 0.5 nm.');
  agrees('It is 5,27(3) nm.', 'It is 5.27(3) nm.');
  agrees('It is 12,345(6) nm.', 'It is 12345(6) nm.');
  agrees('It is 6,370,000 m.', 'It is 6370 km.');
  look('It is 5,270(3) nm.', 'It is 5.270(3) nm.');
  shown('It is 0,532(4) nm.', 'It is 0.523(4) nm.');
  agrees('For $n = 0,1$ it is 42.5 nm.', 'For $n = 0,1$ it is 42.5 nm.');
});

test('a value and its error can stand in two columns', () => {
  const two = (spec: string, head: string) =>
    r`\begin{table}\caption{All.}\begin{tabular}{${spec}} Quantity & ${head} \\ width & 5.27 & 0.03 \\ \end{tabular}\end{table}`;
  for (const t of [two('lrr', 'Value & Error'), two(r`lr@{$\,\pm\,$}l`, r`\multicolumn{2}{c}{Value (nm)}`)]) {
    agrees('The width is $5.27(3)$ nm.', t, 1);
    agrees(r`The width is $5.27\pm0.03$ nm.`, t, 1);
    look('The width is $5.27(4)$ nm.', t, 1);
  }
});

test('text that is meant to keep the reader of units busy does not', () => {
  const start = performance.now();
  for (const s of [
    '1 a',
    '1 kt/',
    '1 (kt ',
    '1 a.',
    '– 1 ',
    '1 – ',
    '1 mV and – ',
    '1,111,111',
    '1,',
    '0,1',
    '1 a_{b',
    '1 a^{b',
    '-(1 ± 1',
    '€1',
    '1 million ',
    '|x| = 1',
    '1 square ',
    '10^{3} ',
    '1 % by ',
    '1 A GeV/',
    '1-a',
  ])
    parse(s.repeat(Math.ceil(10_000 / s.length)), readAnyUnit);
  assert.ok(performance.now() - start < 8000, `${performance.now() - start} ms`);
});

// ---------------------------------------------------------------- what a third reader found
test('a unit is read whole: slashes, products, hyphens, roots and brackets', () => {
  const say = (unit: string) => `The coefficient is 38.4(9) ${unit} here.`;
  for (const [a, b] of [
    ['J/(g K)', r`J/g$\cdot$K`],
    ['W/(m K)', r`W/m$\cdot$K`],
    ['W/(m K)', 'W/mK'],
    ['W/(m K)', 'W/m-K'],
    [r`cm$^2$ V$^{-1}$ s$^{-1}$`, r`cm$^2$/V$\cdot$s`],
    [r`cm$^2$ V$^{-1}$ s$^{-1}$`, r`cm$^2$/V s`],
    [r`cm$^2$ V$^{-1}$ s$^{-1}$`, r`cm$^2$/Vs`],
    ['mg/kg/day', r`mg/kg$\cdot$day`],
    ['mg/kg/day', 'mg/kg-day'],
    ['kJ/(kg K)', 'kJ/kg-K'],
    [r`kcal/(mol \AA)`, r`kcal/mol-\AA`],
    [r`$\Omega$ cm`, r`$\Omega$-cm`],
    [r`$\Omega$ cm`, 'ohm-cm'],
    ['Pa s', 'Pa-s'],
    ['mN m', 'mN-m'],
    ['eV nm', 'eV-nm'],
    ['kWh', 'kW-h'],
    [r`MPa m$^{1/2}$`, r`MPa$\sqrt{\mathrm{m}}$`],
    [r`MPa m$^{1/2}$`, r`MPa~$\sqrt{m}$`],
    [r`km s$^{-1}$ Mpc$^{-1}$`, r`$\frac{\mathrm{km}}{\mathrm{s\,Mpc}}$`],
    [r`$\mu_B$`, r`$\mu_\mathrm{B}$`],
    [r`$k_BT$`, r`$k_{\rm B} T$`],
    ['days', 'd'],
    [r`fb$^{-1}$`, 'inverse femtobarns'],
  ])
    agrees(say(a), say(b));
  // Here nobody can tell whether the hour stands above the line, or whether it is a millikelvin.
  for (const [a, b] of [
    ['mg h/L', r`mg/L$\cdot$h`],
    ['mg/(L h)', r`mg/L$\cdot$h`],
    [r`mW/(m K)`, 'mW/mK'],
  ])
    look(say(a), say(b));
  for (const [a, b] of [
    ['MPa', r`MPa$\sqrt{m}$`],
    ['W/(m K)', 'W/m'],
    ['mg h/L', 'mg/(L h)'],
    [r`$\Omega$ cm`, r`$\Omega$-m`],
    ['person-years', 'person-days'],
  ])
    shown(say(a), say(b));
  // The end of an interval in per cent, and a word behind a unit.
  harmless(r`It takes $12.3\pm0.4$ s.`, r`It takes $12.3\pm3.3\%$ s.`);
  agrees('It takes 12.3(4) nm.', 'It takes a 12.3(4) nm-thick film.');
});

test('the head of a table is read whole, or its unit is said to be unclear', () => {
  const q = (unit: string, head: string, cell = '12.7(3)', caption?: string): [string, string, 1] => [
    `The coefficient is 12.7(3) ${unit}.`,
    table(head, cell, caption),
    1,
  ];
  for (const [unit, head] of [
    ['cm$^2$/(V s)', r`$\mu$ (cm$^2$/(V\,s))`],
    ['J/(kg K)', r`$c_p$ (J/(kg$\cdot$K))`],
    [r`kcal/(mol \AA)`, r`Force (kcal/(mol\,\AA))`],
    ['mL/(min kg)', r`CL (mL/(min\,kg))`],
    [r`km s$^{-1}$ Mpc$^{-1}$`, r`$H_0$ [$\frac{\mathrm{km}}{\mathrm{s\,Mpc}}$]`],
    ['images/s', 'Images/s'],
    ['days', '$P$ (d)'],
  ])
    agrees(...q(unit, head));
  for (const [unit, head] of [
    ['W/(m K)', r`$\kappa$ (mW/(m\,K))`],
    ['W/(m K)', r`$\kappa$ (W/(cm\,K))`],
    ['V s', r`$\mu$ (cm$^2$/(V\,s))`],
    ['s', 'Images/s'],
    ['s', 'Rate (1/s)'],
    ['m', '$q$ (1/m)'],
    ['s', 'Rate/s'],
    ['eV', 'Gap meV'],
    ['eV', r`Gap$_{\rm meV}$`],
  ])
    shown(...q(unit, head));
  shown(...q('GPa', '$E$', '12.7(3)', 'Moduli in MPa.'));
  // A label in brackets is no current.
  look(...q('K', 'Sample (A)'));
});

test('a sign that a word, a head or a caption may say is never called wrong', () => {
  const both = (a: string, b: string) => {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ])
      assert.doesNotMatch(loud(own(x, y)).join(), /differs|opposite/, `${x} | ${y}`);
  };
  both(r`Pressure changed by $-8.71$~mmHg (95\% CI $-10.52$ to $-6.93$).`, r`Pressure fell by 8.71~mmHg (95\% CI 6.93 to 10.52).`);
  both(
    'Pressure changed by $-8.71(12)$ mmHg at 12 weeks and $-7.33(14)$~mmHg at 24 weeks.',
    'Pressure fell by 8.71(12)~mmHg at 12 weeks and 7.33(14)~mmHg at 24 weeks.',
  );
  for (const s of [
    'The molecule binds with 1.24(3)~eV.',
    'The binding energy is 1.24(3)~eV.',
    'It is stable by 1.24(3)~eV.',
    'The energy released is 1.24(3)~eV.',
  ])
    both('The adsorption energy is $-1.24(3)$~eV.', s);
  both('The trend is $-1.24(3)$~mV.', table(r`$-\Delta H$ (mV)`, '1.24(3)'));
  both('The trend is $-1.24(3)$~mV.', table(r`$|\Delta V|$ (mV)`, '1.24(3)'));
  both('The trend is $-1.24(3)$~mV.', table('Trend (mV)', '1.24(3)', 'Cathodic trends.'));
  // The minus that Word types.
  agrees('The shift is $-4.75(3)$ mV.', 'The shift is \u20114.75(3) mV.');
  // Copied without its sign, or the same name with another one.
  shown('The shift is $-4.75(3)$ mV.', 'The shift is 4.75(3) mV.');
  shown(r`We find $g_A = -1.246(28)$ here.`, r`The fit gives $g_A = 1.246(28)$ for all.`);
});

test('a power of ten in the caption does not take the place of the one in the head', () => {
  const density = r`The density is $3.18(7)\times10^{19}$ cm$^{-3}$.`;
  look(density, table(r`$n$ ($10^{18}$ cm$^{-3}$)`, '3.18(7)', r`Samples doped at $10^{19}$ cm$^{-3}$.`), 1);
  look(density, table(r`$n$ (cm$^{-3}$)`, '3.18(7)', r`Samples doped at $10^{19}$ cm$^{-3}$.`), 1);
  look(r`The rate is $4.52(8)\times10^{-5}$.`, table(r`Rate ($10^{-4}$)`, '4.52(8)', r`Rates for a threshold of $10^{-5}$.`), 1);
  look('The gap is 4.52(8) meV.', table(r`Gap ($10^{-2}$ eV)`, '4.52(8)', r`Gaps, converged to $10^{-3}$ eV.`), 1);
  // Multiplied with 10^4 is not divided by it.
  look(r`The rate is $4.52(8)\times10^{-4}$.`, table(r`Rate ($10^{4}$)`, '4.52(8)'), 1);
});

test('a power of ten in a second line of heads, a column for units or a note is read', () => {
  const density = r`The density is $3.18(7)\times10^{19}$ cm$^{-3}$.`;
  const tab = (...rows: string[]) => r`\begin{table}\caption{Results.}\begin{tabular}{lll} ${rows.join(r` \\ `)} \\ \end{tabular}\end{table}`;
  const places = (power: number) => [
    tab('Sample & $n$ & $T$', ` & ($10^{${power}}$ cm$^{-3}$) & (K)`, 'A & 3.18(7) & 5.1'),
    tab('Sample & $n$ & $T$', ` & $10^{${power}}$ cm$^{-3}$ & K`, 'A & 3.18(7) & 5.1'),
    tab('Property & Unit & Value', `Density & $10^{${power}}$/cm$^3$ & 3.18(7)`),
    tab('Property & Value & Unit', `Density & 3.18(7) & $10^{${power}}$ cm$^{-3}$`),
    tab('Sample & $n$ $^a$ & $T$', 'A & 3.18(7) & 5.1', r`\multicolumn{3}{l}{$^a$ In units of $10^{${power}}$ cm$^{-3}$.}`),
    tab(`Sample & $10^{${-power}} n$ (cm$^{-3}$) & $T$`, 'A & 3.18(7) & 5.1'),
  ];
  for (const t of places(19)) agrees(density, t, 1);
  for (const t of places(18))
    assert.match(loud(own(density, t)).join(), /^look: .* A table has “.*3\.18\(7\).*”\. Compare the powers of ten and the units\./, t);
  assert.match(loud(own(density, tab('Sample & $n$ & $T$', 'A & 3.18(7) & 5.1'))).join(), /A table has “A & 3\.18\(7\) & 5\.1”\. Compare the powers of ten/);
});

test('two names that may be one thing are no difference', () => {
  look('We find $T_c = 38.6(4)$ K.', r`The fit gives $T_{\rm onset} = 38.6(4)$ K.`);
  // The same digits for something else are worth a look, and no more.
  look('The yield strength is 1.284(17) GPa.', 'The load at the crack is 1.284(17) MPa.');
  // The unit and the power stand beside the symbol, in the second column.
  agrees(
    r`The nonlinear index is $2.44(7)\times10^{-19}$~m$^2$/W.`,
    r`\begin{table}\caption{Results.}\begin{tabular}{lll} Quantity & Symbol & Value \\ Nonlinear index & $n_2$ ($10^{-19}$~m$^2$\,W$^{-1}$) & 2.44(7) \\ \end{tabular}\end{table}`,
    1,
  );
});

test('an error can have a power of ten or a unit of its own', () => {
  const e = (error: string) => r`The width is $1.52\times10^{-4}\pm${error}$ m.`;
  shown(e(r`3\times10^{-6}`), e(r`3\times10^{-5}`));
  agrees(e(r`3\times10^{-6}`), r`The width is $1.52(3)\times10^{-4}$ m.`);
  agrees('It takes $12.3\\pm0.4$ s.', r`It takes 12.3 s $\pm$ 0.4 s.`);
  agrees('It takes $1.23\\pm0.04$ m.', r`It takes 1.23 m $\pm$ 4 cm.`);
  agrees(r`It is $(1.52^{+0.04}_{-0.03})\times10^{-4}$ here.`, r`It is $1.52^{+0.04}_{-0.03}\times10^{-4}$ here.`);
  // 0.31 or 3.1?
  look(r`It is $15.2\pm3.1\times10^{-1}$ m.`, r`It is $1.52(31)$ m.`);
});

test("what can't be read is shown whole in the message", () => {
  for (const unit of ['Earth radii', 'person-years', 'furlongs'])
    assert.match(loud(own(`The value is 4.52(8) ${unit} here.`, 'The value is 4.52(8) km here.')).join(), new RegExp(`has “.*4\\.52\\(8\\) ${unit} here\\.”`));
});
