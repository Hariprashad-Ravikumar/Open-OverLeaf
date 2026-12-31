/**
 * Writes units, tables and signs in many ways and checks that nothing false is said: two that are the same are never
 * called a difference, and two that are not never agree. What each one means is worked out here, apart from the code
 * that reads them.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCited, checkOwn, claimsOf, type Found } from '../shared/claims/own.js';
import { passagesOf } from '../shared/claims/sentences.js';

const r = String.raw;
const paper = (abstract: string, body: string) =>
  r`\documentclass{article}\begin{document}\begin{abstract}${abstract}\end{abstract}\section{Results}${body}\end{document}`;
const own = (a: string, b: string) => checkOwn(claimsOf([{ path: 'main.tex', src: paper(a, b) }]));
const cited = (a: string, b: string) =>
  checkCited(claimsOf([{ path: 'm.tex', src: paper('Nothing.', r`${a.replace(/\.$/, '')}~\cite{x}.`) }]), [
    { key: 'x', pdf: false, passages: passagesOf([{ path: 's.tex', src: paper('Nothing.', b) }]) },
  ]);
const worst = (list: Found[]) =>
  list.some((f) => f.level === 'differs') ? 'differs' : list.some((f) => f.level === 'look') ? 'look' : list.length ? 'agrees' : 'nothing';
const messages = (list: Found[]) =>
  list
    .filter((f) => f.level !== 'fine')
    .map((f) => f.message)
    .join(' ');

let seed = 20261231;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
/** How many of each answer there were, so that a test can say that it isn't looking at nothing. */
const counter = () => {
  const seen: Record<string, number> = {};
  return { seen, add: (key: string) => void (seen[key] = (seen[key] ?? 0) + 1) };
};

// ---------------------------------------------------------------- units
/** Length, mass, time, temperature, amount, charge. An angstrom is a tenth of a nanometer, and so on. */
type Dims = [L: number, M: number, T: number, K: number, mol: number, Q: number];
type Atom = [tex: string, dims: Dims, size: number];
const A: Record<string, Atom> = {
  m: ['m', [1, 0, 0, 0, 0, 0], 1],
  cm: ['cm', [1, 0, 0, 0, 0, 0], 1e-2],
  nm: ['nm', [1, 0, 0, 0, 0, 0], 1e-9],
  AA: [r`\AA`, [1, 0, 0, 0, 0, 0], 1e-10],
  um: [r`$\mu$m`, [1, 0, 0, 0, 0, 0], 1e-6],
  L: ['L', [3, 0, 0, 0, 0, 0], 1e-3],
  mL: ['mL', [3, 0, 0, 0, 0, 0], 1e-6],
  kg: ['kg', [0, 1, 0, 0, 0, 0], 1],
  g: ['g', [0, 1, 0, 0, 0, 0], 1e-3],
  mg: ['mg', [0, 1, 0, 0, 0, 0], 1e-6],
  s: ['s', [0, 0, 1, 0, 0, 0], 1],
  min: ['min', [0, 0, 1, 0, 0, 0], 60],
  h: ['h', [0, 0, 1, 0, 0, 0], 3600],
  K: ['K', [0, 0, 0, 1, 0, 0], 1],
  mol: ['mol', [0, 0, 0, 0, 1, 0], 1],
  J: ['J', [2, 1, -2, 0, 0, 0], 1],
  kJ: ['kJ', [2, 1, -2, 0, 0, 0], 1e3],
  W: ['W', [2, 1, -3, 0, 0, 0], 1],
  mW: ['mW', [2, 1, -3, 0, 0, 0], 1e-3],
  V: ['V', [2, 1, -2, 0, 0, -1], 1],
  mV: ['mV', [2, 1, -2, 0, 0, -1], 1e-3],
  MPa: ['MPa', [-1, 1, -2, 0, 0, 0], 1e6],
  Pa: ['Pa', [-1, 1, -2, 0, 0, 0], 1],
  mN: ['mN', [1, 1, -2, 0, 0, 0], 1e-3],
  ohm: [r`$\Omega$`, [2, 1, -1, 0, 0, -2], 1],
  Hz: ['Hz', [0, 0, -1, 0, 0, 0], 1],
};
/** Parts with their powers. All with a power below zero can stand behind a slash. */
type Unit = [name: string, power: number][];
const REAL: Unit[] = [
  [
    ['kg', 1],
    ['m', 1],
    ['s', -2],
  ],
  [
    ['W', 1],
    ['m', -2],
    ['K', -4],
  ],
  [
    ['W', 1],
    ['m', -1],
    ['K', -1],
  ],
  [
    ['mW', 1],
    ['cm', -1],
    ['K', -1],
  ],
  [
    ['W', 1],
    ['m', -2],
    ['K', -1],
  ],
  [
    ['J', 1],
    ['g', -1],
    ['K', -1],
  ],
  [
    ['kJ', 1],
    ['kg', -1],
    ['K', -1],
  ],
  [
    ['kJ', 1],
    ['mol', -1],
    ['K', -1],
  ],
  [
    ['cm', 2],
    ['V', -1],
    ['s', -1],
  ],
  [
    ['m', 2],
    ['V', -1],
    ['s', -1],
  ],
  [
    ['mL', 1],
    ['min', -1],
    ['kg', -1],
  ],
  [
    ['mg', 1],
    ['kg', -1],
    ['h', -1],
  ],
  [
    ['mg', 1],
    ['L', -1],
    ['h', -1],
  ],
  [
    ['mg', 1],
    ['h', 1],
    ['L', -1],
  ],
  [
    ['kJ', 1],
    ['mol', -1],
    ['AA', -1],
  ],
  [
    ['g', 1],
    ['m', -2],
    ['h', -1],
  ],
  [
    ['mW', 1],
    ['cm', -2],
    ['s', -1],
  ],
  [
    ['mW', 1],
    ['s', 1],
    ['cm', -2],
  ],
  [
    ['MPa', 1],
    ['m', 0.5],
  ],
  [['MPa', 1]],
  [
    ['mV', 1],
    ['Hz', -0.5],
  ],
  [['mV', 1]],
  [
    ['ohm', 1],
    ['cm', 1],
  ],
  [['ohm', 1]],
  [
    ['Pa', 1],
    ['s', 1],
  ],
  [
    ['mN', 1],
    ['m', 1],
  ],
  [
    ['mN', 1],
    ['m', -1],
  ],
  [
    ['kJ', 1],
    ['m', -3],
  ],
  [
    ['m', 1],
    ['s', -2],
  ],
  [
    ['m', 1],
    ['s', -1],
  ],
  [
    ['K', 1],
    ['m', -1],
  ],
  [['s', -1]],
  [['s', 1]],
  [['cm', -2]],
  [
    ['um', 1],
    ['h', -1],
  ],
  [
    ['nm', 1],
    ['min', -1],
  ],
];
const meaning = (u: Unit) => {
  const dims = [0, 0, 0, 0, 0, 0];
  let size = 0;
  for (const [n, p] of u) {
    A[n][1].forEach((d, i) => (dims[i] += d * p));
    size += Math.log10(A[n][2]) * p;
  }
  return { dims: dims.join(), size };
};
const same = (a: Unit, b: Unit) => {
  const [x, y] = [meaning(a), meaning(b)];
  return x.dims === y.dims && Math.abs(x.size - y.size) < 1e-9;
};
const raised = (n: string, p: number) => {
  const {
    [n]: [tex],
  } = A;
  if (p === 1) return tex;
  if (p === 0.5) return pick([r`${tex}$^{1/2}$`, r`$\sqrt{\mathrm{${tex.replace(/\$/g, '')}}}$`, r`${tex}$^{0.5}$`]);
  if (p === -0.5) return r`${tex}$^{-1/2}$`;
  return pick([`${tex}$^{${p}}$`, r`${tex}\textsuperscript{${p}}`, ...(/\$/.test(tex) ? [] : [r`$\mathrm{${tex}^{${p}}}$`])]);
};
const COMMANDS: Record<string, string> = {
  m: r`\metre`,
  cm: r`\centi\metre`,
  nm: r`\nano\metre`,
  AA: r`\angstrom`,
  um: r`\micro\metre`,
  L: r`\litre`,
  mL: r`\milli\litre`,
  kg: r`\kilogram`,
  g: r`\gram`,
  mg: r`\milli\gram`,
  s: r`\second`,
  min: r`\minute`,
  h: r`\hour`,
  K: r`\kelvin`,
  mol: r`\mole`,
  J: r`\joule`,
  kJ: r`\kilo\joule`,
  W: r`\watt`,
  mW: r`\milli\watt`,
  V: r`\volt`,
  mV: r`\milli\volt`,
  MPa: r`\mega\pascal`,
  Pa: r`\pascal`,
  mN: r`\milli\newton`,
  ohm: r`\ohm`,
  Hz: r`\hertz`,
};
const siunitx = (u: Unit) =>
  r`\unit{${u.map(([n, p]) => (p < 0 ? r`\per` : '') + COMMANDS[n] + (p % 4 === 0 ? r`\tothe{4}` : Math.abs(p) === 2 ? r`\squared` : Math.abs(p) === 3 ? r`\cubed` : '')).join('')}}`;
const small = (n: number) => [...String(n)].map((c) => ({ '-': '⁻', 1: '¹', 2: '²', 3: '³', 4: '⁴' })[c]).join('');
const letters = (n: string) => ({ AA: 'Å', um: 'µm', ohm: 'Ω' })[n] ?? n;
/** A unit in one of the ways that people write it, and whether it leaves a doubt about what stands below the line. */
function written(u: Unit): string {
  const [up, down] = [u.filter(([, p]) => p > 0), u.filter(([, p]) => p < 0)];
  const join = () => pick([' ', r`\,`, r`$\cdot$`, '~']);
  const all = (list: Unit, by = 1, how = join) => list.map(([n, p]) => raised(n, p * by)).join(how());
  const ways = [() => all([...up, ...down])];
  if (u.every(([, p]) => Number.isInteger(p))) {
    ways.push(
      () => siunitx(u),
      () => u.map(([n, p]) => letters(n) + (p === 1 ? '' : small(p))).join(pick([' ', '·'])),
    );
    if (up.length && down.length && down.every(([, p]) => p > -4))
      ways.push(() => `${all(up)} ${down.map(([n, p]) => `per ${p === -2 ? 'square ' : p === -3 ? 'cubic ' : ''}${A[n][0]}`).join(' ')}`);
  }
  if (up.length > 1 && !down.length)
    ways.push(
      () => all(up, 1, () => '-'),
      () => all(up, 1, () => r`$\cdot$`),
    );
  if (down.length && up.length) {
    const top = () => all(up);
    if (down.length === 1) ways.push(() => `${top()}/${all(down, -1)}`);
    else
      ways.push(
        () => `${top()}/(${all(down, -1)})`,
        () => `${top()}/${all(down, -1, () => '/')}`,
        () => `${top()}/${all(down, -1, () => r`$\cdot$`)}`,
        () => `${top()}/${all(down, -1, () => '-')}`,
        () => `${top()}/${all(down, -1, () => ' ')}`,
        () => `${top()}/${all(down, -1, () => '')}`,
        () => r`$\frac{\mathrm{${top().replace(/\$/g, '')}}}{\mathrm{${all(down, -1, () => r`\,`).replace(/\$/g, '')}}}$`,
      );
  }
  return pick(ways)();
}

test('units with many parts, written in many ways, are never called different when they are the same, and never agree when they are not', () => {
  const { seen, add } = counter();
  for (let i = 0; i < 6000; i++) {
    const a = pick(REAL);
    const b = rnd() < 0.5 ? a : pick(REAL);
    const [x, y] = [written(a), written(b)];
    const number = pick(['38.4(9)', '3.27', '412', r`$0.897\pm0.004$`]);
    const say = (u: string) => `The coefficient is ${number} ${u} here.`;
    const list = (i % 3 ? own : cited)(say(x), say(y));
    const said = worst(list);
    const equal = same(a, b);
    add(`${equal ? 'same' : 'other'} ${said}`);
    const where = `${x} | ${y}: ${said}. ${messages(list)}`;
    if (equal) {
      assert.notEqual(said, 'differs', where);
      assert.doesNotMatch(messages(list), /in another unit|another power|opposite/, where);
    } else assert.ok(said === 'look' || said === 'differs', where);
  }
  // Most of what is the same is seen to be, and most of what isn't too.
  assert.ok(seen['same agrees'] > 0.8 * (seen['same agrees'] + seen['same look']), JSON.stringify(seen));
  assert.ok(seen['other differs'] > 0.8 * (seen['other differs'] + seen['other look']), JSON.stringify(seen));
});
