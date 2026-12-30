/**
 * Units of other fields than particle physics, for papers about anything. The auditor's own list (eV to TeV,
 * fm, nm, cm, percent) is asked first, so that its answers stay what they are. This adds the units of the SI
 * with their prefixes, and units made of several, like km/s or kg m^-3.
 */
import { Dec } from './decimal.js';
import { rx } from './pattern.js';
import { lowered, matchAt, readUnit, type Unit } from './quantities.js';

/** What a unit measures, as letters of its base units, and how many of them it is. */
type Atom = [base: string, scale: string];

const PREFIXED: Record<string, Atom> = {
  m: ['L', '1'],
  s: ['T', '1'],
  g: ['M', '1'],
  K: ['K', '1'],
  A: ['A', '1'],
  V: ['V', '1'],
  W: ['W', '1'],
  J: ['J', '1'],
  Pa: ['P', '1'],
  bar: ['P', '1e5'],
  Hz: ['/T', '1'],
  T: ['B', '1'],
  N: ['N', '1'],
  F: ['F', '1'],
  C: ['Q', '1'],
  H: ['H', '1'],
  Ω: ['R', '1'],
  mol: ['mol', '1'],
  eV: ['E', '1'],
  b: ['barn', '1'],
  L: ['l', '1'],
  l: ['l', '1'],
  Bq: ['Bq', '1'],
  Gy: ['Gy', '1'],
  Sv: ['Sv', '1'],
  pc: ['L', '3.0857e16'],
  yr: ['T', '31557600'],
  Jy: ['Jy', '1'],
  rad: ['rad', '1'],
  M: ['mol/l', '1'],
};
const PREFIX: Record<string, string> = { f: '-15', p: '-12', n: '-9', µ: '-6', μ: '-6', m: '-3', c: '-2', k: '3', M: '6', G: '9', T: '12' };
const ALONE: Record<string, Atom> = {
  Å: ['L', '1e-10'],
  AU: ['L', '1.495978707e11'],
  au: ['L', '1.495978707e11'],
  min: ['T', '60'],
  minutes: ['T', '60'],
  h: ['T', '3600'],
  hr: ['T', '3600'],
  hours: ['T', '3600'],
  hour: ['T', '3600'],
  days: ['T', '86400'],
  day: ['T', '86400'],
  weeks: ['T', '604800'],
  months: ['month', '1'],
  years: ['T', '31557600'],
  year: ['T', '31557600'],
  seconds: ['T', '1'],
  second: ['T', '1'],
  '°C': ['celsius', '1'],
  '°': ['deg', '1'],
  degrees: ['deg', '1'],
  deg: ['deg', '1'],
  dB: ['dB', '1'],
  sr: ['sr', '1'],
  atm: ['P', '101325'],
  ppm: ['ppm', '1'],
  ppb: ['ppb', '1'],
  'M_⊙': ['sun', '1'],
  'L_⊙': ['sunlight', '1'],
  arcsec: ['arcsec', '1'],
  arcmin: ['arcsec', '60'],
  mas: ['arcsec', '1e-3'],
};
/** Letters that are the name of something more often than a unit: 2 N, 3 C, 4 L, 5 b. */
const NEVER_ALONE = new Set(['N', 'F', 'C', 'H', 'L', 'l', 'b', 'M']);
/** After a number without a space, these are a variable: 2m in a formula is twice the mass. */
const SHORT = new Set(['m', 's', 'g', 'K', 'A', 'V', 'W', 'J', 'T', 'h', 'Ω']);
/** With a prefix these read as another word or symbol. */
const NOT_THESE = new Set([
  'cd',
  'pH',
  'mm_',
  'Gyr_',
  'cl',
  'cb',
  'cH',
  'cM',
  'cK',
  'cT',
  'cs',
  'cg',
  'cA',
  'cF',
  'cN',
  'cV',
  'cW',
  'cJ',
  'pM',
  'TM',
  'GM',
  'MM',
  'Tb',
  'kb',
  'Gb',
  'Mb',
  'cPa',
]);

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const known = new Map<string, Atom>();
for (const [name, [base, scale]] of Object.entries(PREFIXED)) {
  known.set(name, [base, scale]);
  for (const [p, e] of Object.entries(PREFIX)) if (!NOT_THESE.has(p + name)) known.set(p + name, [base, String(Dec.of(scale).scale(Number(e)))]);
}
for (const [name, atom] of Object.entries(ALONE)) known.set(name, atom);
const names = [...known.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)).map(escaped);

const ATOM = rx(
  String.raw`(?<gap>[ \u00a0]*(?:[·*][ ]*)?)(?<per>\/[ ]*)?(?<u>${names.join('|')})(?![\p{L}\p{N}_{(=])(?!\^\{?[\p{L}(*])` +
    String.raw`(?:\/c(?:\^?2|²)?(?![\p{L}\p{N}]))?(?:\s?\^\{?(?<p>[-−]?\d)\}?|(?<sup>⁻?[¹²³⁴]))?`,
  'y',
);

/** Reads the unit that follows a number, in any field. */
export function readAnyUnit(text: string, pos: number): [Unit | null, number] {
  const own = readUnit(text, pos);
  const dims = new Map<string, number>();
  let scale = Dec.one;
  let at = pos;
  let count = 0;
  let name = '';
  for (; count < 6; count++) {
    const m = matchAt(ATOM, text, at);
    if (!m) break;
    const { gap, per, u, p, sup } = m.groups!;
    if (!count && !own[0] && !per && NEVER_ALONE.has(u)) break;
    // Several units stand apart or behind a slash, and 1/s has its slash behind the number.
    if (count ? !gap && !per : (SHORT.has(u) && !gap && !per) || (own[0] && !!per)) break;
    // "3 m s" is three meter seconds in no paper, but "5 s A" at the start of a sentence happens.
    if (count && !per && !p && !sup && gap === ' ' && SHORT.has(u)) break;
    const power = (p ? Number(p.replace('−', '-')) : sup ? Number(lowered(sup)) : 1) * (per ? -1 : 1);
    const [base, size] = known.get(u)!;
    const [key, sign] = base[0] === '/' ? [base.slice(1), -1] : [base, 1];
    dims.set(key, (dims.get(key) ?? 0) + sign * power);
    scale = scale.mul(Dec.of(size).pow(power));
    name += `${name && ' '}${u}${power === 1 ? '' : `^${power}`}`;
    at = m.index + m[0].length;
  }
  if (!count || (own[0] && (count === 1 || at <= own[1]))) return own;
  const left = [...dims].filter(([, n]) => n).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const [only] = left;
  // Lengths and energies alone go through ħc, like the auditor's own.
  if (left.length === 1 && only[0] === 'L') {
    const fm = Dec.of('1e15').div(Dec.of('197.3269804')).pow(only[1]);
    return [{ name, scale: scale.mul(fm), massDim: -only[1], charge: false, percent: false }, at];
  }
  if (left.length === 1 && only[0] === 'E')
    return [{ name, scale: scale.mul(Dec.of('1e-6').pow(only[1])), massDim: only[1], charge: false, percent: false }, at];
  return [{ name, scale, massDim: 0, charge: false, percent: false, kind: left.map(([k, n]) => k + n).join(' ') }, at];
}
