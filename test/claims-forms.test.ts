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
  list.some((f) => f.level === 'differs')
    ? 'differs'
    : list.some((f) => f.level === 'look' && !f.alike)
      ? 'look'
      : list.some((f) => f.level === 'look')
        ? 'alike'
        : list.length
          ? 'agrees'
          : 'nothing';
const messages = (list: Found[]) =>
  list
    .filter((f) => f.level !== 'fine')
    .map((f) => f.message)
    .join(' ');

let seed = 20261231;
/** The same numbers in each run. */
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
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
    } else assert.ok(said !== 'agrees' && said !== 'nothing', where);
  }
  // Most of what is the same is seen to be, and most of what isn't too.
  assert.ok(seen['same agrees'] + seen['same alike'] > 0.8 * (seen['same agrees'] + seen['same alike'] + seen['same look']), JSON.stringify(seen));
  assert.ok(!seen['other alike'] && seen['other differs'] > 0.25 * seen['other look'], JSON.stringify(seen));
});

// ---------------------------------------------------------------- tables
/** A quantity in a unit, with the units that it is often given in and how large they are. */
const QUANTITIES: { name: string; symbol: string; units: [tex: string, power: number][] }[] = [
  {
    name: 'density',
    symbol: '$n$',
    units: [
      [r`cm$^{-3}$`, 6],
      [r`m$^{-3}$`, 0],
    ],
  },
  {
    name: 'gap',
    symbol: r`$\Delta$`,
    units: [
      ['eV', 0],
      ['meV', -3],
      ['keV', 3],
    ],
  },
  {
    name: 'conductivity',
    symbol: r`$\kappa$`,
    units: [
      [r`W/(m\,K)`, 0],
      [r`mW/(m\,K)`, -3],
      [r`W/(cm\,K)`, 2],
      [r`W/m$\cdot$K`, 0],
      [r`W\,m$^{-1}$\,K$^{-1}$`, 0],
      [r`W/mK`, 0],
    ],
  },
  {
    name: 'mobility',
    symbol: r`$\mu$`,
    units: [
      [r`cm$^2$/(V\,s)`, -4],
      [r`m$^2$/(V\,s)`, 0],
      [r`cm$^2$/V$\cdot$s`, -4],
      [r`cm$^2$\,V$^{-1}$\,s$^{-1}$`, -4],
    ],
  },
  {
    name: 'modulus',
    symbol: '$E$',
    units: [
      ['GPa', 9],
      ['MPa', 6],
      ['Pa', 0],
    ],
  },
  {
    name: 'rate',
    symbol: r`$\Gamma$`,
    units: [
      ['1/s', 0],
      ['s$^{-1}$', 0],
      ['kHz', 3],
      ['MHz', 6],
      ['Hz', 0],
    ],
  },
  {
    name: 'toughness',
    symbol: '$K_c$',
    units: [
      [r`MPa$\sqrt{\mathrm{m}}$`, 6],
      [r`MPa\,m$^{1/2}$`, 6],
      [r`kPa$\sqrt{\mathrm{m}}$`, 3],
    ],
  },
  {
    name: 'heat capacity',
    symbol: '$c_p$',
    units: [
      [r`J/(g\,K)`, 3],
      [r`J/(kg\,K)`, 0],
      [r`kJ/(kg$\cdot$K)`, 3],
      [r`J/g$\cdot$K`, 3],
    ],
  },
];
type Place = (what: { head: string; ten: string; unit: string; cell: string }) => { body: string; caption?: string };
const tabular = (rows: string[]) => r`\begin{tabular}{llll} ${rows.join(r` \\ `)} \\ \end{tabular}`;
const column = (head: string, cell: string) => tabular([`Sample & ${head} & Other`, `A & ${cell} & 1.7`, 'B & 9.99(9) & 2.2']);
/** Where a table says its unit and its power of ten. */
const PLACES: Record<string, Place> = {
  'round brackets': ({ head, ten, unit, cell }) => ({ body: column(`${head} (${ten}${unit})`, cell) }),
  'square brackets': ({ head, ten, unit, cell }) => ({ body: column(`${head} [${ten}${unit}]`, cell) }),
  comma: ({ head, ten, unit, cell }) => ({ body: column(`${head}, ${ten}${unit}`, cell) }),
  slash: ({ head, ten, unit, cell }) => ({ body: column(`${head} / ${ten}${unit}`, cell) }),
  in: ({ head, ten, unit, cell }) => ({ body: column(`${head} in ${ten}${unit}`, cell) }),
  'second line': ({ head, ten, unit, cell }) => ({
    body: tabular([`Sample & ${head} & $T$`, `& (${ten}${unit}) & (K)`, `A & ${cell} & 1.7`, 'B & 9.99(9) & 2.2']),
  }),
  'second line without brackets': ({ head, ten, unit, cell }) => ({
    body: tabular([`Sample & ${head} & $T$`, ` & ${ten}${unit} & K`, `A & ${cell} & 1.7`, 'B & 9.99(9) & 2.2']),
  }),
  'column for units': ({ head, ten, unit, cell }) => ({
    body: tabular(['Property & Unit & Value', `${head} & ${ten}${unit} & ${cell}`, 'Mass & kg & 9.99(9)']),
  }),
  'column for units at the end': ({ head, ten, unit, cell }) => ({
    body: tabular(['Property & Value & Units', `${head} & ${cell} & ${ten}${unit}`, 'Mass & 9.99(9) & kg']),
  }),
  'name of the row': ({ head, ten, unit, cell }) => ({ body: tabular([' & A & B', `${head} (${ten}${unit}) & ${cell} & 9.99(9)`, '$T$ (K) & 5.1 & 6.2']) }),
  'two columns': ({ head, ten, unit, cell }) => ({
    body: tabular([r`Sample & \multicolumn{2}{c}{${head} (${ten}${unit})}`, '& cold & warm', `A & ${cell} & 5.1(2)`]),
  }),
  makecell: ({ head, ten, unit, cell }) => ({ body: column(r`\makecell{${head}\\(${ten}${unit})}`, cell) }),
  caption: ({ head, ten, unit, cell }) => ({ body: column(head, cell), caption: `The ${head} in units of ${ten}${unit}.` }),
  'the cell': ({ head, ten, unit, cell }) => ({ body: column(head, `${cell}${ten.replace(/^\$(?!\\times)/, r`$\times`)} ${unit}`) }),
  'the cell and a head for the unit': ({ head, ten, unit, cell }) => ({
    body: column(`${head} (${unit})`, `${cell}${ten.replace(/^\$(?!\\times)/, r`$\times`)}`),
  }),
  'a power behind the bracket': ({ head, ten, unit, cell }) => ({ body: column(`${head} (${unit}) ${ten}`, cell) }),
  'a note': ({ head, ten, unit, cell }) => ({
    body: tabular([`Sample & ${head}$^a$ & Other`, `A & ${cell} & 1.7`, r`\multicolumn{3}{l}{$^a$ In units of ${ten}${unit}.}`]),
  }),
};
const CAPTIONS = [
  'Results.',
  r`Samples doped at $10^{19}$ cm$^{-3}$.`,
  r`Converged to $10^{-3}$ eV.`,
  'Moduli in MPa and gaps in eV.',
  'Trained on one million images.',
  '',
  r`Errors are below $10^{-2}$.`,
];

test('whatever part of a table says the unit and the power of ten, a right cell is never called different and a wrong one never agrees', () => {
  const { seen, add } = counter();
  for (let i = 0; i < 9000; i++) {
    const q = pick(QUANTITIES);
    const [[mine, a], [theirs, b]] = [pick(q.units), pick(q.units)];
    const power = pick([0, 0, 3, -3, 5, -6, 19]);
    const digits = pick(['3.18(7)', '31.8(7)', r`3.18 $\pm$ 0.07`, '0.318(7)', '3.18']);
    const shift = digits.startsWith('31.8') ? 1 : digits.startsWith('0.318') ? -1 : 0;
    // The power that the table has to have, and now and then another.
    const right = power + a - b - shift;
    const said = rnd() < 0.5 ? right : right + pick([-3, -1, 1, 2, 3, 6, -2 * right]);
    const ten = said ? pick([`$10^{${said}}$ `, r`$\times10^{${said}}$ `, `$10^{${said}}\\,$`]) : '';
    const [where, place] = pick(Object.entries(PLACES));
    const { body, caption = pick(CAPTIONS) } = place({ head: pick([q.symbol, q.name]), ten, unit: theirs, cell: digits });
    // Nobody writes 5 1/s.
    if (mine === '1/s' || (theirs === '1/s' && where.startsWith('the cell'))) continue;
    const table = r`\begin{table}${caption && r`\caption{${caption}}`}${body}\end{table}`;
    const claim = `The ${q.name} is ${power ? r`$3.18(7)\times10^{${power}}$` : '3.18(7)'} ${mine}.`;
    const list = (i % 3 ? own : cited)(claim, table);
    const answer = worst(list);
    const equal = said === right;
    add(`${equal ? 'right' : 'wrong'} ${answer}`);
    if (equal) add(`${where} ${answer}`);
    const line = `${where}: ${claim} | ${table}: ${answer}. ${messages(list)}`;
    if (equal) {
      assert.notEqual(answer, 'differs', line);
      assert.doesNotMatch(messages(list), /in another unit|another power|another error|opposite/, line);
    } else assert.ok(answer !== 'agrees' && answer !== 'nothing', line);
  }
  assert.ok(seen['right agrees'] + seen['right alike'] > 0.6 * (seen['right agrees'] + seen['right alike'] + seen['right look']), JSON.stringify(seen));
});

// ---------------------------------------------------------------- signs
/** Words that say a sign, or may. The code has a list of some of them, and must not need it. */
const TURNING = (
  'adsorption binding exothermic cathodic compressive downward diminishing cooling shrinking depth released lost lowered retreating approaching subsiding sinking drawdown debit shortfall ' +
  'penalty contraction quenching blueshift redshift stabilization attraction repulsion attenuation damping undershoot deceleration amplitude modulus absolute inverted reversed southern ' +
  'western reduced drained dissipated leaking falling dropping decreasing weakened narrower colder slower smaller deficit dip trough sink retardation'
).split(' ');
const THINGS = ['energy', 'shift', 'balance', 'trend', 'strain', 'charge', 'slope', 'velocity', 'potential', 'curvature'];
test('a sign is called wrong only where no word, head or caption can have said it', () => {
  const { seen, add } = counter();
  for (let i = 0; i < 4000; i++) {
    const thing = pick(THINGS);
    const word = pick(TURNING);
    const unit = pick(['~eV', '~mV', r`~\%`, '', '~km/s']);
    const value = pick(['1.24(3)', '124(3)', r`1.24\pm0.03`]);
    const plus = pick([
      `The ${word} ${thing} is $${value}$${unit}.`,
      `The ${thing} is $${value}$${unit}, ${word}.`,
      `The ${thing} (${word}) is $${value}$${unit}.`,
      `The ${word} was seen in the ${thing} at 5.1~K and is $${value}$${unit}.`,
      `Of the two, the ${thing} changes at 2.17 to $${value}$${unit}, ${word} throughout.`,
      `We find a ${word} with a ${thing} of $${value}$${unit}.`,
      column(`${word} ${thing}`, `$${value}$${unit}`),
      column(`$-X$, ${thing}`, `$${value}$${unit}`),
      column(`$|X|$ ${thing}`, `$${value}$${unit}`),
      r`\begin{table}\caption{The ${word} results.}${column(thing, `$${value}$${unit}`)}\end{table}`,
      tabular([` & A`, `${thing}, ${word} & $${value}$${unit}`]),
      `We have $-X = ${value}$${unit} for the ${thing}.`,
      `We have $|X| = ${value}$${unit} for the ${thing}.`,
    ]);
    const minus = pick([
      `The ${thing} is $-${value}$${unit}.`,
      `We find a ${thing} of $-${value}$${unit}.`,
      `We have $X = -${value}$${unit} for the ${thing}.`,
    ]);
    for (const [x, y] of [
      [minus, plus],
      [plus, minus],
    ]) {
      const list = own(x, y);
      add(worst(list));
      assert.notEqual(worst(list), 'differs', `${x} | ${y}: ${messages(list)}`);
      assert.doesNotMatch(messages(list), /opposite sign/, `${x} | ${y}`);
    }
    // The same sentence without its sign is a mistake, and so is the same name with another sign.
    const [lost, there] = pick([
      [`The ${thing} is $${value}$${unit}.`, `The ${thing} is $-${value}$${unit}.`],
      [`We find $X_c = ${value}$${unit} here.`, `The fit gives $X_c = -${value}$${unit}.`],
      [`The ${thing} at 5.1~K is $${value}$${unit}.`, `We find a ${thing} at 5.1~K of $-${value}$${unit}.`],
    ]);
    assert.match(messages(own(lost, there)), /with the opposite sign\./, `${lost} | ${there}`);
  }
  assert.ok(seen.look > 6000, JSON.stringify(seen));
});
