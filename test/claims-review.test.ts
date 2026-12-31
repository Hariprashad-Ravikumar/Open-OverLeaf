/** What a second reader found in Claims: places where it told people something wrong, or passed over a number without a word. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { quoted } from '../shared/claims/judge.js';
import { macrosIn, numbersText } from '../shared/claims/onetext.js';
import { checkCited, checkOwn, claimsOf, type Found } from '../shared/claims/own.js';
import { passagesOfPdf, textOfPage } from '../shared/claims/pdf.js';
import { parse } from '../shared/claims/quantities.js';
import { checkingClaims } from '../shared/claims/report.js';
import { passagesOf, type Passage } from '../shared/claims/sentences.js';
import { finish } from '../shared/pagetext.js';
import { readAnyUnit } from '../shared/claims/units.js';

const r = String.raw;
const paper = (body: string, abstract = 'Nothing.', before = '') =>
  r`\documentclass{article}${before}\begin{document}\begin{abstract}${abstract}\end{abstract}\section{Results}${body}\end{document}`;
const own = (abstract: string, body: string, before = '') => checkOwn(claimsOf([{ path: 'main.tex', src: paper(body, abstract, before) }]));
const loud = (list: Found[]) => list.filter((f) => f.level !== 'fine').map((f) => `${f.level}: ${f.message}`);
/** All but what is read as the same and only isn't written in a plain way. */
const otherwise = (list: Found[]) => loud(list.filter((f) => !f.alike));
/** The two are read as the same, and the number was compared. */
const same = (abstract: string, body: string, before = '') => {
  const list = own(abstract, body, before);
  assert.deepEqual(otherwise(list), [], `${abstract} | ${body}`);
  assert.ok(list.length, `nothing compared: ${abstract}`);
};
const other = (abstract: string, body: string, says: RegExp) => assert.match(loud(own(abstract, body)).join('\n'), says, `${abstract} | ${body}`);

// ---------------------------------------------------------------- a PDF
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/claims-pdf.json', import.meta.url), 'utf8'));
const pieces = (page: any[]) => page.map(([str, a, b, c, d, x, y, width, eol]) => ({ str, transform: [a, b, c, d, x, y], width, hasEOL: !!eol }));
const cite = (lines: string[], passages: Passage[], pdf = true) =>
  checkCited(claimsOf([{ path: 'm.tex', src: paper(lines.map((l) => l.replace(/\.$/, r`~\cite{a}.`)).join('\n')) }]), [{ key: 'a', pdf, passages }]);
const readings = Object.entries<any[]>(fixture.pages).flatMap(([made, pages]): [string, Passage[]][] => [
  [`${made}, by its places`, passagesOfPdf(pages.map((p) => textOfPage(pieces(p))))],
  // As it was read before, all on one line.
  [`${made}, on the line`, passagesOfPdf(pages.map((p) => p.map((i: any[]) => i[0] + (i[8] ? '\n' : '')).join('')))],
]);

test('correct numbers agree with a PDF, whatever is raised and lowered in it', () => {
  for (const [name, passages] of readings) {
    const list = cite(fixture.tex, passages);
    assert.ok(list.length > 65, `${name}: ${list.length}`);
    assert.deepEqual(otherwise(list), [], name);
  }
});

test('wrong numbers beside a PDF are still shown', () => {
  const wrong: [string, (l: string) => string][] = [
    ['two digits swapped', (l) => l.replace(/\.(\d*?)(\d)(\d)/, (all, a, x, y) => (x === y ? all : `.${a}${y}${x}`))],
    ['the other sign', (l) => (l.includes('= -') ? l.replace('= -', '= ') : l.replace(/= (\d)/, '= -$1'))],
    ['another error', (l) => l.replace(/\((\d+)\)/, (_, e) => `(${Number(e) + (Number(e) > 8 ? -5 : 3)})`)],
    ['another power', (l) => l.replace(/10\^\{(-?)(\d+)\}/, (_, s, n) => `10^{${s}${Number(n) + 1}}`)],
    ['another unit', (l) => l.replace(/ (m|M|G)(eV|m|Hz|b|T)\b/, (_, p, u) => ` ${p === 'm' ? 'k' : 'm'}${u}`)],
  ];
  for (const [name, passages] of readings)
    for (const [what, change] of wrong)
      for (const line of fixture.tex as string[]) {
        const now = change(line);
        if (now !== line) assert.ok(loud(cite([now], passages)).length, `${name}, ${what}: ${now}`);
      }
  const across = passagesOfPdf(['The exponent is ν⊥ = 1.0969(3) for this one.']);
  assert.deepEqual(otherwise(cite([r`It is $\nu_\perp = 1.0969(3)$.`], across)), []);
  // Another quantity with the same number.
  const tn = passagesOfPdf(['The transition is at Tn = 38.6(4) K and it is sharp.']);
  assert.deepEqual(loud(cite(['It is at $T_c = 38.6(4)$ K.'], tn)), [
    r`look: You write “It is at $T_c = 38.6(4)$ K~\cite{a}.”. The text of a, as it was read here, has “The transition is at Tn = 38.6(4) K and it is sharp.”. Compare what the numbers stand for.`,
  ]);
});

test('what is raised and lowered on a page is found by its place', () => {
  const at = (str: string, x: number, y: number, size: number, width: number, hasEOL = false) => ({ str, transform: [size, 0, 0, size, x, y], width, hasEOL });
  const line = [at('T', 0, 100, 10, 6), at('c', 6, 98.5, 7, 3), at(' ', 9, 100, 0, 3), at('= 38 K', 12, 100, 10, 30, true)];
  assert.equal(textOfPage(line), 'T_{c} = 38 K\n');
  const both = [at('x', 0, 50, 10, 5), at('+0.05', 5, 54, 7, 14, true), at('−', 5, 47, 7, 5), at('0.03', 10, 47, 7, 9), at(' m', 20, 50, 10, 12)];
  assert.equal(textOfPage(both), 'x^{+0.05}_{−0.03} m');
  // A footnote in small letters below, and small capitals, are neither.
  assert.equal(textOfPage([at('End.', 0, 50, 10, 20, true), at('1 A note.', 0, 20, 7, 20)]), 'End.\n1 A note.');
  assert.equal(textOfPage([at('N', 0, 50, 10, 7), at('ASA', 7, 50, 7.5, 15), at(' sent', 22, 50, 10, 20)]), 'NASA sent');
});

// ---------------------------------------------------------------- dashes
test('a dash between two numbers, or around an aside, is no minus', () => {
  for (const [range, low, high] of [
    ['1.25 -- 4.75 GeV', '1.25 GeV', '4.75 GeV'],
    ['1.25 – 4.75 GeV', '1.25 GeV', '4.75 GeV'],
    ['$1.25$ -- $4.75$ GeV', '1.25 GeV', '4.75 GeV'],
    ['$1.25 - 4.75$ GeV', '1.25 GeV', '4.75 GeV'],
    ['1.25 –4.75 GeV', '1.25 GeV', '4.75 GeV'],
    ['1.25 GeV -- 4.75 GeV', '1.25 GeV', '4.75 GeV'],
    ['1.25(3) -- 4.75(4) GeV', '1.25(3) GeV', '4.75(4) GeV'],
    [r`12.5 -- 17.5\%`, r`12.5\%`, r`17.5\%`],
    [r`12.5\%--17.5\%`, r`12.5\%`, r`17.5\%`],
    [r`12.5\% -- 17.5\%`, r`12.5\%`, r`17.5\%`],
    ['120 nm -- 450 nm', '120 nm', '450 nm'],
    [r`$25^\circ$--$85^\circ$`, r`$25^\circ$`, r`$85^\circ$`],
    ['15 mg/L -- 90 mg/L', '15 mg/L', '90 mg/L'],
    [r`0.12~fm$^{-1}$ -- 0.24~fm$^{-1}$`, r`0.12~fm$^{-1}$`, r`0.24~fm$^{-1}$`],
    ['$-4.75$ -- $-2.35$ eV', '$-4.75$ eV', '$-2.35$ eV'],
    [r`15 -- 25 $\times 10^3$ V`, r`$15\times10^3$ V`, r`$25\times10^3$ V`],
  ]) {
    same(`We cover ${range}.`, `It starts at ${low} and it ends at ${high}.`);
    same(`It starts at ${low} and it ends at ${high}.`, `We cover ${range}.`);
  }
  same('The mass -- 4.75 GeV -- is large.', 'The mass is 4.75 GeV.');
  same('We find 60.9 µL/min.', r`The flow goes from 0 – 60.9 µL/min, with $0 \pm 1$ mL/min at rest.`);
  // A minus stays one.
  same(r`The shift is $- 4.75$ eV.`, 'The shift is $-4.75$ eV.');
  same('The shift lies in $[-4.75, 2.35]$ eV.', 'It goes from $-4.75$ eV to 2.35 eV.');
  other('The shift of the level is $x = -4.75$ eV.', 'The shift of the level is $x = 4.75$ eV.', /^differs: .* with the opposite sign\.$/);
  other('The scan of the energy covers 1.25 -- 4.75 GeV.', 'The scan of the energy covers 1.25 -- 4.57 GeV.', /4\.75 GeV.*4\.57 GeV.*Compare the numbers/);
  const values = (text: string) => parse(text, readAnyUnit).map((q) => Number(q.value));
  assert.deepEqual(values('0.12 −0.45 0.33'), [0.12, -0.45, 0.33]);
  assert.deepEqual(values('at 1.5 ± 0.2 – 3.5 ± 0.2 eV'), [1.5, 3.5]);
  // The auditor's own reading, which its recorded answers hold, is another one.
  assert.deepEqual(
    parse('1.25 – 4.75 GeV').map((q) => Number(q.value)),
    [1.25, -4.75],
  );
});

// ---------------------------------------------------------------- units
test('a short unit of siunitx is read, and one that is not known agrees with no other', () => {
  const about = 'The value of the sample is';
  for (const [a, b] of [
    ['um', 'nm'],
    ['us', 'ms'],
    ['ug', 'mg'],
    ['uA', 'nA'],
    ['uL', 'mL'],
    ['uV', 'mV'],
    ['uW', 'mW'],
    ['umol', 'mmol'],
    ['uohm', 'kohm'],
    ['fs', 'as'],
    ['kcal', 'cal'],
    ['newton', 'joule'],
    ['gauss', 'tesla'],
  ]) {
    const says = loud(own(r`${about} \qty{42.5(3)}{${'\\' + a}}.`, r`${about} \SI{42.5(3)}{${'\\' + b}}.`));
    assert.match(says.join(), /in another unit\.$|Compare (?:the powers of ten and )?the units\.$/, `${a} ${b}`);
    same(r`${about} \qty{42.5(3)}{${'\\' + a}}.`, r`${about} \SI{42.5(3)}{${'\\' + a}}.`);
  }
  // Nobody here knows what a gadget is.
  for (const a of ['widget', 'kcal'])
    assert.match(loud(own(r`${about} \qty{42.5(3)}{${`\\${a}`}}.`, r`${about} \SI{42.5(3)}{\gadget}.`)).join(), /^look: .* Compare the units\.$/);
  same(r`${about} \qty{42.5(3)}{\gadget}.`, r`${about} \SI{42.5(3)}{\gadget}.`);
  for (const [a, b] of [
    [r`\qty{42.5}{\um}`, r`42.5 $\mu$m`],
    [r`\qty{42.5}{\um}`, r`42.5 $\mu m$`],
    [r`\qty{42.5}{\um}`, r`42.5 \textmu m`],
    [r`\qty{42.5}{\um}`, r`42.5\,\unit{\micro\metre}`],
    [r`\qty{42.5}{\kohm}`, r`42.5 k$\Omega$`],
    [r`\qty{42.5}{\kcal}`, r`\qty{42.5}{\kilo\calorie}`],
    [r`\qty{42.5}{\ml}`, r`42.5 cm$^3$`],
    [r`\qty{42.5}{\Pa}`, r`42.5 N/m$^2$`],
    [r`\qty{42.5}{\degreeCelsius}`, r`42.5$^\circ$ C`],
    [r`\qty{42.5}{\J\per\kg\per\K}`, '42.5 J/(kg K)'],
    [r`\qty{42.5}{\J\per\kg\per\K}`, r`42.5 J kg$^{-1}$ K$^{-1}$`],
    [r`42.5 nV/$\sqrt{\mathrm{Hz}}$`, r`42.5 nV Hz$^{-1/2}$`],
    ['42.5 U/mL', r`42.5 U mL$^{-1}$`],
    ['42.5 km/h', '42.5 km per hour'],
    [r`\qty{42.5}{\hubble}`, r`42.5 km s$^{-1}$ Mpc$^{-1}$`],
    [r`\qty{42.5}{\mine}`, '42.5 nm'],
  ])
    for (const [x, y] of [
      [a, b],
      [b, a],
    ])
      same(`It is ${x}.`, `It is ${y}.`, r`\DeclareSIUnit\hubble{\km\per\s\per\mega\parsec}\newcommand{\mine}{\nano\metre}`);
  other('The film is \\SI{42.5}{\\um} thick.', 'The film is \\SI{42.5}{\\nm} thick.', /42\.5 µm.*42\.5 nm, in another unit\.$/);
  other('The dose is 42.5 U/mL.', 'The dose is 42.5 mU/mL.', /^look: .* Compare the units\.$/);
  other('The energy is 13.6 TeV.', 'The energy is 13.6 TeV/nucleon.', /^look: .* Compare the units\.$/);
  // One letter may be a unit or something else.
  other('The force is 42.5(3) N.', 'The force is 42.5(3) kN.', /^look: .* Compare the units\.$/);
  other('It reads 98.6(2) kb.', 'It reads 98.6(2) Mb.', /^look: .* Compare the units\.$/);
  other('It is 42.5 m long.', 'It is 42.5 furlongs long.', /^look: .* Compare the units\.$/);
  same('It is 42.5 m long.', 'It is 42.5 long, measured in m.');
  same('The force is 42.5(3) N.', r`The force is \qty{42.5(3)}{\newton}.`);
  // Nobody means a kelvin above the line here, but an hour may stand there.
  same('The heat is 42.5 J/kg K.', r`The heat is 42.5 J kg$^{-1}$ K$^{-1}$.`);
  other('The exposure is 42.5 mg/L h.', r`The exposure is 42.5 mg L$^{-1}$ h$^{-1}$.`, /^look: .* Compare the units\.$/);
});

test('units that are made of letters with other uses are read where they go on', () => {
  const unit = (text: string) => parse(numbersText(text), readAnyUnit)[0].unit;
  for (const [text, name] of [
    ['42.5 N/m$^2$', 'N m^-2'],
    ['42.5 N m', 'N m'],
    ['42.5 mA h g$^{-1}$', 'mA h g^-1'],
    ['3.4 M$^{-1}$ s$^{-1}$', 'M^-1 s^-1'],
    ['42.5 mPa s', 'mPa s'],
    ['42.5 G/cm', 'G cm^-1'],
  ])
    assert.equal(unit(text)?.name, name, text);
  for (const text of ['5 N nuclei', '3 C atoms', '5 s A', '12 H bonds', '3 N and 4 m']) assert.ok(!/ /.test(unit(text)?.name ?? ''), text);
});

test('words behind a number are no unit', () => {
  for (const text of ['42 as a whole', '5 a day', '5 G networks', '3 and/or 4', '5 training/test splits', '2 sin^-1', '12 samples', '7 M'])
    assert.equal(parse(text, readAnyUnit)[0].unit, null, text);
  assert.match(numbersText(r`\qty{3}{\foo}`, macrosIn([r`\DeclareSIUnit\foo{bar}`])), /^3 \u2060?bar\u2060?$/);
});

// ---------------------------------------------------------------- a number of this paper beside a citation
const report = (abstract: string, body: string, source: string) =>
  finish(
    checkingClaims({
      main: 'main.tex',
      files: [{ path: 'main.tex', text: paper(body, abstract) }],
      paper: (key) => (key === 'one' ? { from: 'arXiv', at: 0, passages: passagesOf([{ path: 's.tex', src: source }]) } : null),
      canFetch: false,
    }),
  );

test('no number beside a citation is passed over without a word', () => {
  const shown = report('We get $1.25(3)$~eV.', r`The gap is $1.25(3)$~eV~\cite{one}.`, 'The gap is $1.52(3)$~eV.');
  assert.deepEqual(
    shown.cited.rows.map((x) => `${x.level}: ${x.message}`),
    [
      r`look: You write “The gap is $1.25(3)$~eV~\cite{one}.”. The text of one, as it was read here, has “The gap is 1.52(3) eV.”. Compare the numbers. The same number may stand in a sentence without a citation, so it may be your own.`,
    ],
  );
  assert.deepEqual({ ...shown.left }, { plain: 0, own: 0, unread: 0 });
  // The sentence compares the two itself.
  const compared = report('We get $g=1.246(28)$.', r`Our $1.246(28)$ agrees with $1.264(28)$~\cite{one}.`, 'We get $g=1.264(28)$.');
  assert.deepEqual([compared.cited.rows.length, compared.cited.agree, compared.left.own], [0, 1, 1]);
  assert.equal(report('We get $g=1.246(28)$.', r`Our $g=1.246(28)$ agrees with~\cite{one}.`, 'We get $g=1.31(9)$.').left.own, 1);
  assert.equal(report('Nothing.', r`It is 7.77(3)~eV~\cite{one,two}.`, 'We get 1.25(3)~eV.').left.unread, 1);
});

test('numbers without an error or a unit are counted when they are not compared', () => {
  const { own: found, left } = report(
    'The AUC is 0.87 on 1204 images of 12 people from 2019, and $x = 1.25(3)$.',
    'We have $x = 1.25(3)$. The AUC is 0.78.',
    '',
  );
  assert.deepEqual([found.compared, found.agree, left.plain], [1, 1, 2]);
});

// ---------------------------------------------------------------- names
test('the names of lattice QCD stay in lattice QCD', () => {
  same('$w_0=-1.03(6)$.', 'The equation of state today is $w(0)=-1.03(6)$.');
  for (const [a, b] of [
    ['w_0 = 25.3(4)', 'w_1 = 25.3(4)'],
    ['d_n = 5.43(2)', 'd_p = 5.43(2)'],
    [r`\sigma_c = 42.5(3)`, r`\sigma_y = 42.5(3)`],
    [r`\mu_n = 1.35(4)`, r`\mu_h = 1.35(4)`],
  ]) {
    const says = loud(own(`We find $${a}$.`, `We find $${b}$.`)).join();
    assert.match(says, /Compare what the numbers stand for\.$/, a);
    assert.doesNotMatch(says, /flow|EDM|sigma term|moment/, a);
  }
  // In a paper of that field they are what they were.
  other('The nucleon has $g_A = 1.246(28)$.', 'The nucleon has $g_T = 1.246(28)$.', /Compare what the numbers stand for/);
  other('With the gradient flow of QCD, $w_0 = 0.171(1)$~fm.', 'The lattice spacing of QCD is 0.171(1)~fm.', /Compare what the numbers stand for/);
});

// ---------------------------------------------------------------- not found, but not far
const TABLE = (cells: string) => r`\begin{table}\caption{Transport.}\begin{tabular}{lll} Quantity & Value & Unit \\ ${cells} \\ \end{tabular}\end{table}`;
test('a number that stands somewhere with another power, unit or sign is led to', () => {
  other(
    r`The current is $3.17(12)\times10^6$ A/cm$^2$.`,
    TABLE(r`Current & $3.17(12)\times10^5$ & A/cm$^2$`),
    /^look: The abstract has “.*10\^6\$ A\/cm\$\^2\$\.”\. A table has “Current .*10\^5\$ & A\/cm\$\^2\$”\. Compare the powers of ten and the units\./,
  );
  same(r`The current is 42.5(3) mA.`, TABLE('Current & 42.5(3) & mA'));
  same(r`The current is 42.5(3) mA.`, TABLE('Current & 0.0425(3) & A'));
  other('It is $0.52 \\pm 0.03$ eV.', 'We see −0.52(3) eV.', /^look: .* The text has “We see −0\.52\(3\) eV\.”\. Compare the signs\.$/);
  other('The gain is 42~mV.', 'We measured a gain of 42 here.', /^look: .* The text has “We measured a gain of 42 here\.”\. Compare the units\.$/);
  other('It weighs 5.31(4) kg.', 'We saw 53.1(4) of them.', /The text has “We saw 53\.1\(4\) of them\.”\. Compare the powers of ten and the units\.$/);
  other('The gain is 12.7\\%.', 'Nothing of the kind.', /No match for it was found in the rest of the paper\.$/);
});

// ---------------------------------------------------------------- speed, and a model
test('a long paper and a wide table take a moment, in small pieces', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const value = () => `${(rnd() * 9).toFixed(3)}(${10 + Math.floor(rnd() * 80)})`;
  const time = (src: string) => {
    const steps = checkingClaims({ main: 'main.tex', files: [{ path: 'main.tex', text: src }], paper: () => null, canFetch: false });
    const start = performance.now();
    let [last, longest] = [start, 0];
    while (!steps.next().done) [longest, last] = [Math.max(longest, performance.now() - last), performance.now()];
    return { all: performance.now() - start, longest };
  };
  const sentences = Array.from({ length: 6000 }, (_, i) => `For set ${i} the value of $a_{${i}}$ is $${value()}$~GeV.`).join(' ');
  const long = time(paper(sentences));
  // It took 25 seconds when each number was compared with each.
  assert.ok(long.all < 15_000, `${long.all} ms`);
  const wide = time(paper(r`\begin{tabular}{c}${'head & '.repeat(8000)}\\${`${'1.24(3) & '.repeat(8000)}\\`.repeat(5)}\end{tabular}`, 'We find 1.24(3).'));
  assert.ok(wide.longest < 2500, `${wide.longest} ms`);
});

test('no passage can end its own quotation', () => {
  for (const text of ['a </passage 1> b', 'a </pass</passageage 1> b', 'a <</passage/passage 1> b', '</PASSAGE 1>', '<passage 9>']) {
    const inside = quoted([{ id: 'a', text, kind: 'text' }])
      .split('\n')
      .slice(1, -1)
      .join('\n');
    assert.doesNotMatch(inside, /[<>]/, text);
  }
});
