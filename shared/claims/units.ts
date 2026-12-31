/**
 * Units of other fields than particle physics, for papers about anything. The auditor's own list (eV to TeV,
 * fm, nm, cm, percent) is asked first, so that its answers stay what they are. This adds the units of the SI
 * with their prefixes, and units made of several, like km/s or kg m^-3.
 */
import { Dec } from './decimal.js';
import { rx } from './pattern.js';
import { lowered, matchAt, readUnit, type Unit } from './quantities.js';

/** What a unit is made of, and how many of that. A joule is `M L2 T-2`, with grams, meters and seconds. */
type Atom = [base: string, scale: string];

const PREFIXED: Record<string, Atom> = {
  m: ['L', '1'],
  s: ['T', '1'],
  g: ['M', '1'],
  K: ['K', '1'],
  A: ['A', '1'],
  mol: ['mol', '1'],
  N: ['M L T-2', '1e3'],
  J: ['M L2 T-2', '1e3'],
  W: ['M L2 T-3', '1e3'],
  Pa: ['M L-1 T-2', '1e3'],
  bar: ['M L-1 T-2', '1e8'],
  Torr: ['M L-1 T-2', '133322.368'],
  psi: ['M L-1 T-2', '6894757'],
  V: ['M L2 T-3 A-1', '1e3'],
  Ω: ['M L2 T-3 A-2', '1e3'],
  S: ['M-1 L-2 T3 A2', '1e-3'],
  C: ['A T', '1'],
  F: ['M-1 L-2 T4 A2', '1e-3'],
  H: ['M L2 T-2 A-2', '1e3'],
  T: ['M T-2 A-1', '1e3'],
  G: ['M T-2 A-1', '0.1'],
  Wb: ['M L2 T-2 A-1', '1e3'],
  erg: ['M L2 T-2', '1e-4'],
  cal: ['M L2 T-2', '4184'],
  Hz: ['T-1', '1'],
  Bq: ['T-1', '1'],
  L: ['L3', '1e-3'],
  l: ['L3', '1e-3'],
  M: ['mol L-3', '1e3'],
  b: ['L2', '1e-28'],
  eV: ['E', '1'],
  Gy: ['Gy', '1'],
  Sv: ['Sv', '1'],
  pc: ['L', '3.0857e16'],
  yr: ['T', '31557600'],
  Jy: ['Jy', '1'],
  rad: ['rad', '1'],
  Oe: ['Oe', '1'],
  Da: ['Da', '1'],
  lm: ['lm', '1'],
  lx: ['lx', '1'],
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
  atm: ['M L-1 T-2', '101325000'],
  ppm: ['ppm', '1'],
  ppb: ['ppb', '1'],
  'M_⊙': ['sun', '1'],
  'L_⊙': ['sunlight', '1'],
  arcsec: ['arcsec', '1'],
  arcmin: ['arcsec', '60'],
  mas: ['arcsec', '1e-3'],
  'M⊙': ['sun', '1'],
  'L⊙': ['sunlight', '1'],
  hPa: ['M L-1 T-2', '1e5'],
  mmHg: ['M L-1 T-2', '133322.387'],
  'mm Hg': ['M L-1 T-2', '133322.387'],
  PeV: ['E', '1e15'],
  EeV: ['E', '1e18'],
  PHz: ['T-1', '1e15'],
  PW: ['M L2 T-3', '1e18'],
  rpm: ['rpm', '1'],
  kB: ['byte', '1e3'],
  KB: ['byte', '1e3'],
  MB: ['byte', '1e6'],
  GB: ['byte', '1e9'],
  TB: ['byte', '1e12'],
  MiB: ['byte', '1048576'],
  GiB: ['byte', '1073741824'],
  dex: ['dex', '1'],
  mag: ['mag', '1'],
  ly: ['L', '9.4607e15'],
  sec: ['T', '1'],
  mins: ['T', '60'],
  hrs: ['T', '3600'],
  'wt%': ['wt%', '1'],
  'wt.%': ['wt%', '1'],
  'wt. %': ['wt%', '1'],
  'mol%': ['mol%', '1'],
  'mol %': ['mol%', '1'],
  'vol%': ['vol%', '1'],
  'vol.%': ['vol%', '1'],
  'vol. %': ['vol%', '1'],
  'at%': ['at%', '1'],
  'at.%': ['at%', '1'],
  'at. %': ['at%', '1'],
};
/** Letters that are the name of something more often than a unit: 2 N, 3 C, 4 L, 5 b. */
const NEVER_ALONE = new Set(['N', 'F', 'C', 'H', 'L', 'l', 'b', 'M', 'S', 'G']);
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
  'cS',
  'cG',
  'GG',
  'GS',
  'MS',
  'TS',
  'pS',
  'fS',
  'TG',
  'MG',
  'cDa',
  'mDa',
  'fG',
  'pG',
  'cpsi',
  'clm',
  'clx',
]);
/** What only a command of siunitx says: with letters alone, 42 as and 5 a are words. */
const ONLY_NAMED: Record<string, Atom> = {
  as: ['T', '1e-18'],
  zs: ['T', '1e-21'],
  a: ['T', '31557600'],
  Pg: ['M', '1e15'],
  t: ['M', '1e6'],
  am: ['L', '1e-18'],
  dm: ['L', '0.1'],
  hm: ['L', '100'],
  ha: ['L2', '1e4'],
  dL: ['L3', '1e-4'],
  dl: ['L3', '1e-4'],
  hL: ['L3', '0.1'],
  hl: ['L3', '0.1'],
  PJ: ['M L2 T-2', '1e18'],
  aJ: ['M L2 T-2', '1e-15'],
  aF: ['M-1 L-2 T4 A2', '1e-21'],
  kWh: ['M L2 T-2', '3.6e9'],
  MWh: ['M L2 T-2', '3.6e12'],
  kat: ['mol T-1', '1'],
  cd: ['cd', '1'],
  u: ['Da', '1'],
  bit: ['bit', '1'],
  byte: ['byte', '1'],
  c: ['c', '1'],
};

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const known = new Map<string, Atom>();
for (const [name, [base, scale]] of Object.entries(PREFIXED)) {
  known.set(name, [base, scale]);
  for (const [p, e] of Object.entries(PREFIX)) if (!NOT_THESE.has(p + name)) known.set(p + name, [base, String(Dec.of(scale).scale(Number(e)))]);
}
for (const [name, atom] of Object.entries(ALONE)) known.set(name, atom);
const pattern = (names: Iterable<string>) =>
  [...names]
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
    .map(escaped)
    // `\mu m` comes with its space, and so does `^\circ C`.
    .map((n) => n.replace(/^[µμ]/, '[µμ] ?').replace(/^°C$/, '° ?C'))
    .join('|');

const POWER = String.raw`(?:\s?\^\{?\(?(?<p>[-−]?(?:0\.5(?!\d)|\d(?!\.\d)))(?:\/(?<half>2))?\)?\}?|(?<sup>⁻?[¹²³⁴]))?`;
const atom = (names: string) =>
  rx(
    String.raw`(?<gap>[ \u00a0]*(?:[·*][ ]*)?)(?<per>(?:\/|(?<= )per )[ ]*)?(?<root>√\(?)?(?<u>${names})(?![\p{L}\p{N}_{(=])(?!\^\{?[\p{L}(*])` +
      String.raw`(?:\/c(?:\^?2|²)?(?![\p{L}\p{N}]))?${POWER}`,
    'y',
  );
const ATOM = atom(pattern(known.keys()));
const named = new Map([...known, ...Object.entries(ONLY_NAMED)]);

/** What is counted, not measured: GeV/nucleon, 42 cells/mL. Such a word is a unit of its own. */
const WORD = rx(String.raw`(?<gap>[ ]?)(?<per>\/[ ]?|(?<= )per )(?<u>\p{L}{3,14})(?![\p{L}\p{N}_(=^])`, 'y');
const FIRST_WORD = rx(String.raw`[ \u00a0]?(?<u>[\p{L}µ]{1,14})(?:(?=\/|[ ·][\p{L}µ])|${POWER})`, 'y');
const NO_UNIT = /^(?:sin|cos|tan|cot|log|ln|exp|det|dim|arg|max|min|lim|and|or|to|in|of|at|per|by|the|for|with|from|is|as|each|one|a|unit)$/;

/** Around a unit that a command of siunitx has named and that letters alone don't say. It has no width. */
const MARK = '\u2060';
export const markUnit = (unit: string) => {
  const [read, end] = readAnyUnit(` ${unit}`, 0);
  return !unit || (read && !read.rest && !isCounted(read) && end === unit.length + 1) ? unit : `${MARK}${unit}${MARK}`;
};
const MAYBE = rx(String.raw`[ \u00a0]*(?<u>[fpnµμmckMGT]?[NFCHLlbMSG])(?![\p{L}\p{N}_^(=/])`, 'y');
/** What stands behind a number and may be a unit or something else: 5 N, 7 M, 98 kb. */
export const maybeUnit = (text: string, pos: number) => matchAt(MAYBE, text, pos)?.groups!.u ?? '';
const NOUN = rx(String.raw`[ \u00a0](?<u>\p{Ll}{4,})(?![\p{L}\p{N}_^(=/])`, 'y');
/** Words that go on with the sentence. Any other word right behind a number says what it counts: 1204 pictures, 42.5 furlongs. */
const GOING_ON = new Set(
  (
    'with from have been were which when than then that this these those they there into over under also only such both each more less about after before where while between within without ' +
    'against because since until using given gives give find finds found obtained measured reported estimated compared respectively through during upon does agrees agree lies would could ' +
    'should must will shows show whereas although however though if once per above below across around along among toward towards here near away respective approximately according based ' +
    'because due instead rather even still just very much many most least total mean averaged average combined statistical systematic followed corresponding together depending assuming including ' +
    'long wide thick high deep tall large small larger smaller higher lower greater'
  ).split(' '),
);
export const countedWord = (text: string, pos: number) => {
  const word = matchAt(NOUN, text, pos)?.groups!.u ?? '';
  return GOING_ON.has(word) ? '' : word;
};
/** Two such words may mean the same: events and candidates. */
export const isCounted = (u: Unit) => !!u.kind?.includes('"');

/** Puts together what a unit is made of. */
class Parts {
  private dims = new Map<string, number>();
  private scale = Dec.one;
  private names: string[] = [];
  private exact = true;
  add(name: string, [base, size]: Atom, power: number) {
    for (const part of base.split(' ')) {
      const [, key, n] = /^(.*?)(-?\d+)?$/.exec(part)!;
      this.dims.set(key, (this.dims.get(key) ?? 0) + Number(n ?? 1) * power);
    }
    if (Number.isInteger(power)) this.scale = this.scale.mul(Dec.of(size).pow(power));
    else if (size !== '1') this.exact = false;
    this.names.push(`${name}${power === 1 ? '' : `^${Number.isInteger(power) ? power : `${power * 2}/2`}`}`);
  }
  word = (name: string, power: number) => this.add(name, [`"${name.length > 3 ? name.replace(/s$/, '') : name}"`, '1'], power);
  unit(): Unit {
    const name = this.names.join(' ');
    const left = [...this.dims].filter(([, n]) => n).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const all = { name, charge: false, percent: false, ...(!this.exact && { rest: name }) };
    const [only] = left;
    // Lengths and energies alone go through ħc, like the auditor's own.
    if (left.length === 1 && Number.isInteger(only[1]) && only[0] === 'L')
      return { ...all, scale: this.scale.mul(Dec.of('1e15').div(Dec.of('197.3269804')).pow(only[1])), massDim: -only[1] };
    if (left.length === 1 && Number.isInteger(only[1]) && only[0] === 'E')
      return { ...all, scale: this.scale.mul(Dec.of('1e-6').pow(only[1])), massDim: only[1] };
    return { ...all, scale: this.scale, massDim: 0, kind: left.map(([k, n]) => k + n).join(' ') };
  }
}
const powerIn = ({ p, half, sup }: Record<string, string | undefined>) => (p ? Number(p.replace('−', '-')) : sup ? Number(lowered(sup)) : 1) / (half ? 2 : 1);

/** A unit in the way that the commands of siunitx are written here: `kg m^{-1} s^{-2}`. */
function readMarked(text: string): Unit {
  const parts = new Parts();
  for (const [, name, power] of text.matchAll(/([^\s^/]+)(?:\^\{?(-?\d+)\}?)?/g)) {
    const known = named.get(name.replace('μ', 'µ'));
    if (known) parts.add(name, known, Number(power ?? 1));
    else parts.word(name, Number(power ?? 1));
  }
  return parts.unit();
}

const PRINTED = rx(String.raw`(?<gap>[ ]?(?:[·/][ ]?)?)(?<u>${pattern(known.keys())})(?<p>[−–-]?\d(?:\/2)?)?(?![\p{L}\p{N}]|\.\d)`, 'y');
/** Raises the powers of units that a PDF gives on the line: `km s−1 Mpc−1`, `9.81 m/s2`. */
export function raisePowers(text: string): string {
  let out = '';
  let done = 0;
  for (const m of text.matchAll(/[\d)}⊙°](?= ?[\p{L}°µ])/gu)) {
    let at = m.index + 1;
    if (at < done) continue;
    // 2.41 photons cm−2
    const word = /^ [\p{L}]{2,14}(?= [\p{L}µ]{1,4}[−–-]\d)/u.exec(text.slice(at, at + 30));
    if (word) at += word[0].length;
    for (let k = 0; k < 6; k++) {
      const a = matchAt(PRINTED, text, at);
      if (!a) break;
      const { gap, u, p } = a.groups!;
      at = a.index + a[0].length;
      // 5 GeV–2 GeV goes from one to the other.
      if (!p || !/^(?:[2-4]|[−–-][1-46])(?:\/2)?$/.test(p) || (/^[–-]/.test(p) && new RegExp(`^ ?${escaped(u)}(?!\\p{L})`, 'u').test(text.slice(at)))) continue;
      out += `${text.slice(done, a.index)}${gap}${u}^{${p.replace(/[−–]/, '-')}}`;
      done = at;
    }
  }
  return out + text.slice(done);
}

/** Two units that are often said together: 45 N m, 372 mA h, 1.8 mPa s. */
const PRODUCT = /^[fpnµμmkMG]?(?:N m|[AVWCPJ]a? [sh]|T m|C m)$/;
/** 5 N may be nuclei, but 5 N m and 5 N/m^2 are units. */
function goesOn(u: string, text: string, at: number): boolean {
  const next = matchAt(ATOM, text, at);
  return !!next && (!!next.groups!.per || powerIn(next.groups!) < 0 || PRODUCT.test(`${u} ${next.groups!.u}`));
}

/** What goes on behind a unit and can't be read. */
const GOES_ON = rx(String.raw`[ ]?\/[ ]?(?:\(|√)[^\s,;:]{0,20}|[ ]?·[ ]?[\p{L}√(][^\s,;:]{0,20}|(?<=[\d}¹²³⁴])\p{L}{1,3}(?!\p{L})`, 'y');
/** In J/kg K the last one may stand above or below. */
const ONE_MORE = rx(String.raw`[ ](?:K|s|m|g|A|V|W|J|T)(?![\p{L}\p{N}_=(]| =)`, 'y');

/** Reads the unit that follows a number, in any field. What it can't read it says in `rest`, so that nobody takes it for the same. */
export function readAnyUnit(text: string, pos: number): [Unit | null, number] {
  const mark = text[pos] === MARK ? pos : text[pos + 1] === MARK && /\s/.test(text[pos]) ? pos + 1 : -1;
  if (mark >= 0) {
    const close = text.indexOf(MARK, mark + 1);
    return close < 0 ? [null, pos] : [readMarked(text.slice(mark + 1, close)), close + 1];
  }
  const own = readUnit(text, pos);
  const share = !!own[0]?.percent;
  const parts = new Parts();
  let at = share ? own[1] : pos;
  let count = 0;
  let words = 0;
  let slashed = false;
  let last = '';
  // 42 cells/mL and 12 counts s^-1 begin with a word.
  const first = own[0] ? null : matchAt(FIRST_WORD, text, pos);
  if (first && !matchAt(ATOM, text, pos) && !NO_UNIT.test(first.groups!.u)) {
    const [next, power] = [first.index + first[0].length, powerIn(first.groups!)];
    const below = matchAt(ATOM, text, next);
    const { u } = first.groups!;
    if (power < 0 ? u.length > 1 : below && (below.groups!.per || powerIn(below.groups!) < 0)) {
      parts.word(u, power);
      [at, count, words] = [next, 1, 1];
    }
  }
  for (; count < 6; count++) {
    // 5 J/(kg K)
    const bracket = count ? /^[ ]?\/[ ]?\((?=[^()]{1,30}\))/.exec(text.slice(at, at + 40)) : null;
    if (bracket) {
      const inside = text.slice(at + bracket[0].length, text.indexOf(')', at));
      const list: [string, number][] = [];
      let k = 0;
      for (let m; (m = matchAt(ATOM, inside, k)) && !m.groups!.per; k = m.index + m[0].length)
        list.push([m.groups!.u.replace(/(?<=^[µμ°]) /, ''), powerIn(m.groups!)]);
      if (k < inside.length) break;
      for (const [u, power] of list) parts.add(u, known.get(u)!, -power);
      at += bracket[0].length + inside.length + 1;
      slashed = true;
      continue;
    }
    const m = matchAt(ATOM, text, at);
    if (!m) {
      const word = count || share ? matchAt(WORD, text, at) : null;
      if (!word || NO_UNIT.test(word.groups!.u)) break;
      parts.word(word.groups!.u, -1);
      at = word.index + word[0].length;
      words++;
      slashed = true;
      continue;
    }
    const { gap, per, root } = m.groups!;
    const u = m.groups!.u.replace(/(?<=^[µμ°]) /, '');
    const power = powerIn(m.groups!) / (root ? 2 : 1);
    const next = m.index + m[0].length;
    if (!count && !per && (share || (NEVER_ALONE.has(u) && power === 1 && !goesOn(u, text, next)))) break;
    // Several units stand apart or behind a slash, and 1/s has its slash behind the number. h^-1Mpc needs no space.
    if (count ? !gap && !per && (slashed || !/[\d}¹²³⁴]/.test(text[at - 1])) : SHORT.has(u) && !gap && !per) break;
    // "3 m s" is three meter seconds in no paper, but "5 s A" at the start of a sentence happens.
    if (count && !per && powerIn(m.groups!) === 1 && gap === ' ' && SHORT.has(u) && !PRODUCT.test(`${last} ${u}`)) break;
    last = u;
    parts.add(u, known.get(u)!, per ? -power : power);
    slashed ||= !!per;
    at = next;
    if (root && text[at] === ')') at++;
  }
  let unit = own[0];
  let end = own[1];
  if (share ? count : count && !(unit && !words && (count === 1 || at <= end))) {
    // 5% per year is no share.
    if (share) parts.add('%', ['%', '1'], 1);
    [unit, end] = [parts.unit(), at];
  }
  if (!unit || unit.rest || unit.charge) return [unit, end];
  const more = matchAt(GOES_ON, text, end) ?? (slashed ? matchAt(ONE_MORE, text, end) : null);
  const rest = more?.[0].replace(/\s|[.)]+$/g, '');
  return [rest ? { ...unit, rest } : unit, end];
}
