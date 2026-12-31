/**
 * Units of other fields than particle physics, for papers about anything. The auditor's own list (eV to TeV,
 * fm, nm, cm, percent) is asked first, so that its answers stay what they are. This adds the units of the SI
 * with their prefixes, and units made of several, like km/s or kg m^-3.
 */
import { Dec } from './decimal.js';
import { rx } from './pattern.js';
import { compatible, lowered, matchAt, readUnit, type Unit } from './quantities.js';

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
  St: ['L2 T-1', '1e-4'],
  G: ['M T-2 A-1', '0.1'],
  Wb: ['M L2 T-2 A-1', '1e3'],
  erg: ['M L2 T-2', '1e-4'],
  cal: ['M L2 T-2', '4184'],
  Hz: ['T-1', '1'],
  // Decays each second. Hertz counts turns, and s^-1 may be either.
  Bq: ['decay T-1', '1'],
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
  Ci: ['decay T-1', '3.7e10'],
  Ah: ['A T', '3600'],
  Wh: ['M L2 T-2', '3.6e6'],
  Ry: ['E', '13.605693'],
  Ha: ['E', '27.211386'],
  bps: ['bit T-1', '1'],
  bit: ['bit', '1'],
  FLOPS: ['flops', '1'],
  '€': ['EUR', '1'],
  $: ['USD', '1'],
  '£': ['GBP', '1'],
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
  '°': ['arcsec', '3600'],
  degrees: ['arcsec', '3600'],
  degree: ['arcsec', '3600'],
  deg: ['arcsec', '3600'],
  dB: ['dB', '1'],
  sr: ['sr', '1'],
  atm: ['M L-1 T-2', '101325000'],
  ppm: ['', '1e-6'],
  ppb: ['', '1e-9'],
  '‰': ['‰', '1'],
  '°F': ['fahrenheit', '1'],
  '℃': ['celsius', '1'],
  '℉': ['fahrenheit', '1'],
  'degrees Celsius': ['celsius', '1'],
  'degree Celsius': ['celsius', '1'],
  'degrees C': ['celsius', '1'],
  'degrees Fahrenheit': ['fahrenheit', '1'],
  dBm: ['dBm', '1'],
  dBi: ['dBi', '1'],
  dBc: ['dBc', '1'],
  cP: ['M L-1 T-1', '1'],
  dyn: ['M L T-2', '1e-2'],
  dL: ['L3', '1e-4'],
  dl: ['L3', '1e-4'],
  dm: ['L', '0.1'],
  ha: ['L2', '1e4'],
  hectares: ['L2', '1e4'],
  tonnes: ['M', '1e6'],
  lb: ['M', '453.59237'],
  lbs: ['M', '453.59237'],
  ft: ['L', '0.3048'],
  feet: ['L', '0.3048'],
  inch: ['L', '0.0254'],
  inches: ['L', '0.0254'],
  mile: ['L', '1609.344'],
  miles: ['L', '1609.344'],
  mph: ['L T-1', '0.44704'],
  PFLOPS: ['flops', '1e15'],
  micron: ['L', '1e-6'],
  microns: ['L', '1e-6'],
  'M_⊙': ['sun', '1'],
  'L_⊙': ['sunlight', '1'],
  arcsec: ['arcsec', '1'],
  arcseconds: ['arcsec', '1'],
  arcmin: ['arcsec', '60'],
  arcminutes: ['arcsec', '60'],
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
  rpm: ['T-1', '0.01666666666666666666666666667'],
  kB: ['byte', '1e3'],
  KB: ['byte', '1e3'],
  MB: ['byte', '1e6'],
  GB: ['byte', '1e9'],
  TB: ['byte', '1e12'],
  MiB: ['byte', '1048576'],
  GiB: ['byte', '1073741824'],
  // Newton meters, written without a gap. A nanometer has a small n.
  Nm: ['M L2 T-2', '1e3'],
  kNm: ['M L2 T-2', '1e6'],
  mNm: ['M L2 T-2', '1'],
  Pas: ['M L-1 T-1', '1e3'],
  mPas: ['M L-1 T-1', '1'],
  Ωm: ['M L3 T-3 A-2', '1e3'],
  Ωcm: ['M L3 T-3 A-2', '10'],
  mΩcm: ['M L3 T-3 A-2', '1e-2'],
  µΩcm: ['M L3 T-3 A-2', '1e-5'],
  FLOPs: ['flop', '1'],
  kFLOPs: ['flop', '1e3'],
  MFLOPs: ['flop', '1e6'],
  GFLOPs: ['flop', '1e9'],
  TFLOPs: ['flop', '1e12'],
  PFLOPs: ['flop', '1e15'],
  dex: ['dex', '1'],
  mag: ['mag', '1'],
  ly: ['L', '9.4607e15'],
  sec: ['T', '1'],
  mins: ['T', '60'],
  yrs: ['T', '31557600'],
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
/** Units as words: 42.5 millimeters, 3 kelvin. */
const SPELLED: Record<string, string> = Object.fromEntries(
  (
    'meter=m metre=m gram=g kelvin=K ampere=A amp=A volt=V watt=W joule=J pascal=Pa hertz=Hz tesla=T newton=N farad=F ohm=Ω mole=mol electronvolt=eV liter=L litre=L ' +
    'becquerel=Bq sievert=Sv parsec=pc angstrom=Å calorie=cal dalton=Da second=s barn=b'
  )
    .split(' ')
    .map((p) => p.split('=')),
);
const SPELLED_PREFIX: Record<string, string> = {
  femto: 'f',
  pico: 'p',
  nano: 'n',
  micro: 'µ',
  milli: 'm',
  centi: 'c',
  kilo: 'k',
  mega: 'M',
  giga: 'G',
  tera: 'T',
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
  hm: ['L', '100'],
  hL: ['L3', '0.1'],
  hl: ['L3', '0.1'],
  PJ: ['M L2 T-2', '1e18'],
  aJ: ['M L2 T-2', '1e-15'],
  aF: ['M-1 L-2 T4 A2', '1e-21'],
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
for (const [word, short] of Object.entries(SPELLED)) {
  const [base, scale] = PREFIXED[short] ?? ALONE[short];
  for (const [p, e] of [['', '0'], ...Object.entries(SPELLED_PREFIX).map(([p, k]) => [p, PREFIX[k]])])
    for (const end of /z$/.test(word) ? [''] : ['', 's']) known.set(p + word + end, [base, String(Dec.of(scale).scale(Number(e)))]);
}
for (const [name, atom] of Object.entries(ALONE)) known.set(name, atom);
/** What a share is a share of. */
const SHARES: [RegExp, string][] = [
  [/^(?:wt|weight|mass|w\/w|m\/m)/, 'wt%'],
  [/^(?:vol|v\/v)/, 'vol%'],
  [/^mol/, 'mol%'],
  [/^at/, 'at%'],
];
const SHARE = rx(
  String.raw`[ \u00a0]*(?:(?<a>wt|weight|mass|vol|volume|mole?|at|atomic|atom)[ .-]{0,3}(?:%|percent\b)|(?:%|percent\b|per cent\b)[ ]?(?:by (?<b>weight|mass|volume|mole|atom)s?\b|\(?(?<c>w\/w|m\/m|v\/v)(?!\p{L})\)?))`,
  'y',
);
const pattern = (names: Iterable<string>) =>
  [...names]
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
    .map(escaped)
    // `\mu m` comes with its space, and so does `^\circ C`.
    .map((n) =>
      n
        .replace(/^[µμ]/, '[µμ] ?')
        .replace(/^°([CF])$/, '° ?$1')
        .replace(/^degrees$/, 'degrees(?! of freedom)')
        .replace(/^seconds?$/, '$&(?!-)'),
    )
    .join('|');

const POWER = String.raw`(?:\s?\^\{?\(?(?<p>[-−]?(?:0\.5(?!\d)|\d(?!\.\d)))(?:\/(?<half>2))?(?:(?<=\^\{?\([^()]{1,6})\))?\}?|(?<sup>⁻?[¹²³⁴]))?`;
const atom = (names: string) =>
  rx(
    String.raw`(?<gap>[ \u00a0]*(?:[·*][ ]*)?)(?<per>(?:\/|(?<= )per )[ ]*)?(?<root>√\(?)?(?<u>${names})(?![\p{L}\p{Nd}_{(=])(?!\^\{?[\p{L}(*])` +
      String.raw`(?:\/c(?:\^?2|²)?(?![\p{L}\p{N}]))?${POWER}`,
    'y',
  );
const ATOM = atom(pattern(known.keys()));
const named = new Map([...known, ...Object.entries(ONLY_NAMED)]);

/** What is counted, not measured: GeV/nucleon, 42 cells/mL. Such a word is a unit of its own. */
const FIRST_WORD = rx(String.raw`[ \u00a0]?(?<u>[\p{L}µ]{1,14})(?:(?=\/|[ ·][\p{L}µ])|${POWER})`, 'y');
const NO_UNIT = /^(?:sin|cos|tan|cot|log|ln|exp|det|dim|arg|max|min|lim|and|or|to|in|of|at|per|by|the|for|with|from|is|as|each|one|a|unit)$/;

/** Around a unit that a command of siunitx has named and that letters alone don't say. It has no width. */
const MARK = '\u2060';
export const markUnit = (unit: string) => {
  const [read, end] = readAnyUnit(` ${unit}`, 0);
  return !unit || (read && !read.rest && !isCounted(read) && end === unit.length + 1) ? unit : `${MARK}${unit}${MARK}`;
};
/** It has a word in it that is no unit known here: 42 events/day. */
export const isCounted = (u: Unit) => !!u.kind?.includes('"');

/** Puts together what a unit is made of. */
class Parts {
  private dims = new Map<string, number>();
  private scale = Dec.one;
  private names: string[] = [];
  private exact = true;
  add(name: string, [base, size]: Atom, power: number) {
    for (const part of base ? base.split(' ') : []) {
      const [, key, n] = /^(.*?)(-?\d+)?$/.exec(part)!;
      this.dims.set(key, (this.dims.get(key) ?? 0) + Number(n ?? 1) * power);
    }
    if (Number.isInteger(power)) this.scale = this.scale.mul(Dec.of(size).pow(power));
    else if (size !== '1') this.exact = false;
    this.names.push(`${name}${power === 1 ? '' : `^${Number.isInteger(power) ? power : `${power * 2}/2`}`}`);
  }
  /** What was put together so far. */
  said = () => this.names.join(' ');
  word = (name: string, power: number) => {
    // Images/s in the head of a column is images/s in the text.
    const plain = /^\p{Lu}\p{Ll}{3,}$/u.test(name) ? name.toLowerCase() : name;
    this.add(name, [`"${plain.length > 3 ? plain.replace(/s$/, '') : plain}"`, '1'], power);
  };
  unit(): Unit {
    const name = this.names.join(' ');
    // In a rate one degree Celsius is one kelvin.
    const degrees = this.dims.get('celsius');
    if (degrees && (this.dims.size > 1 || degrees !== 1)) {
      this.dims.delete('celsius');
      this.dims.set('K', (this.dims.get('K') ?? 0) + degrees);
    }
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
const PRODUCT = /^[fpnµμmkMG]?(?:N m|[AVWCPJ]a? [sh]|T m|C m|V m|A m|W m|K m|Ω m|N s|kg m|V A)$/;

/** In `mm a^{-1}` and `kg/d` it is a year and a day. Elsewhere `a` is mostly the lattice spacing. */
const A_YEAR = /^(?:%|m w\.?e\.?|[kcmµ]?m(?:\^3)?|[kmµnTGMP]?g|m?L|[mµ]?mol|kcal|[kM]J|[kMG]?t)(?: (?:kg|g|ha|k?m|cm)\^-[123])?$/;

// ---------------------------------------------------------------- what is not known
/** Words that go on with the sentence. Any other word right behind a number may be its unit, or say what it counts: 1204 pictures, 42.5 furlongs. */
const GOING_ON = new Set(
  (
    'a an as at by be do if in is it no of on or so to up us we he and are but can did for had has her his how its may nor not now off one our out own per she the too two use via was way ' +
    'who why yet you all any few new old far see set got let eq eqs fig figs ref refs sec tab vs cf et al ie eg etc i.e e.g st nd rd th his him ' +
    'with from have been were which when than then that this these those they there into over under also only such both each more less about after before where while between within without ' +
    'against because since until using given gives give find finds found obtained measured reported estimated compared respectively through during upon does agrees agree lies would could ' +
    'should must will shows show shown whereas although however though if once above below across around along among toward towards here near away respective approximately according based ' +
    'due instead rather even still just very much many most least total mean averaged average combined statistical systematic followed corresponding together depending assuming including ' +
    'long wide thick high deep tall large small larger smaller higher lower greater apart ago later earlier smaller faster slower better worse times might shall cannot being doing done else ' +
    'like unlike versus plus minus except whose what every some other another same again always never often thus hence therefore moreover furthermore nor either neither whether onto ' +
    'becomes become remains remain seems seem appears appear yields yield makes make takes take comes come goes holds hold means corresponds correspond equals follows follow leads lead ' +
    'differs differ exceeds exceed provides provide represents indicates indicate suggests suggest implies imply confirms confirm supports support results result value values error errors ' +
    'uncertainty significant significantly nearly almost already additional overall final first second third last next previous'
  ).split(' '),
);
/** Beside these the word behind them is another unit: square meters, nautical miles. */
const CHANGES_IT = /^(?:square|cubic|nautical|metric|long|short|fluid|light|lunar|solar|human|imperial|half|double)$/;
/** What may stand behind a number and isn't always a unit. At the end of a sentence it is. */
const MOSTLY_WORDS = /^(?:in|as|at|a)$/;

/** One part of something that may be a unit, with letters of any kind: `kt`, `T_c`, `CO2`, `/widget`. */
const PIECE = rx(
  String.raw`(?<gap>[ \u00a0]*)(?<op>[\/·*⋅]|(?<= )per )?[ ]*(?<open>\()?(?<u>(?:\p{L}\.){2,}|[\p{L}°€$£¥₹‰′″%℃℉]+(?:\d+\p{L}+)*(?:_(?:\{[^{}]{1,16}\}|[\p{L}\p{N}⊙⊕⊥∥]{1,8}))?)(?<flat>[23](?!\d|\.\d))?${POWER}(?<odd>\^(?:\{[^{}]{1,12}\}|[^\s{}]{1,3}))?(?!\p{N})`,
  'y',
);
/** The parts of a unit from `pos` on, as far as something there says that they belong together. */
function pieces(text: string, pos: number): { list: [name: string, power: number][]; end: number; doubt: boolean } {
  const list: [string, number][] = [];
  let [at, end, sure, below] = [pos, pos, 0, false];
  /** Something was multiplied behind a slash, and may stand above or below the line. */
  let doubt = false;
  let slashed = false;
  while (list.length < 6) {
    const m = matchAt(PIECE, text, at);
    if (!m) break;
    const { gap, op, open, flat, odd } = m.groups!;
    if (gap.length > 1 || (!gap && !op && list.length)) break;
    const next = m.index + m[0].length;
    const written = (flat ? Number(flat) : powerIn(m.groups!)) * (op && op !== '·' && op !== '*' && op !== '⋅' ? -1 : 1);
    const u = m.groups!.u.replace(/μ/g, 'µ') + (odd ?? '');
    const goesOn = !!op || written !== 1;
    if (!goesOn && GOING_ON.has(u.toLowerCase()) && !(MOSTLY_WORDS.test(u) && !list.length && /^\s*(?:$|[.,;)\]])/.test(text.slice(next, next + 4)))) break;
    // W/(m K) and W (m K)^{-1}. Other brackets hold a remark: 42.5 fm (coarse).
    if (open && !(below = (op ? /^[^()]{0,30}\)/ : /^[^()]{0,30}\)\^\{?[-−]1/).test(text.slice(next, next + 40)))) break;
    const power = below && !op ? -Math.abs(written) : written;
    if (slashed && !below && power > 0) doubt = true;
    slashed ||= !!op && power < 0;
    list.push([u, power]);
    at = next;
    if (below && text[at] === ')') [at, below] = [at + 1 + (/^\^\{?[-−]1\}?/.exec(text.slice(at + 1, at + 8))?.[0].length ?? 0), false];
    if (op || power < 0 || list.length === 1) [sure, end] = [list.length, at];
  }
  return { list: list.slice(0, sure), end, doubt };
}

/** Something behind a number that may be its unit, and isn't known for sure. */
export interface Loose {
  unit: Unit;
  end: number;
  /** Where all that belongs to it ends: 4.52(8) Earth radii, 3.27(4) person-years. */
  shown: number;
  /** The words, when it is no more than that: "training images". */
  phrase: string;
}
/** 12.3 cases per 100,000 people, 3.5 mg/100 g. A number below the line belongs to the unit. */
const PER_NUMBER = rx(
  String.raw`(?<what>(?:[ ][\p{L}-]{2,20}){0,2})(?:[ ]per[ ]|[ ]?\/[ ]?(?=10+(?!\d)|10[\d,]*,000))(?<n>10\^\{?\d{1,2}\}?|\d[\d,]*|hundred|thousand|million|billion)(?!\.\d)(?<of>[ ]\p{L}+)?`,
  'y',
);
const SAID: Record<string, string> = { hundred: '100', thousand: '1000', million: '1000000', billion: '1000000000' };
const amount = (n: string) => SAID[n] ?? (n.startsWith('10^') ? `1${'0'.repeat(Number(n.replace(/\D/g, '').slice(2)))}` : n.replace(/,/g, ''));

/** Reads what stands behind a number and may be its unit or something else: 5 N, 7 M, 98 kb, 63.7 kt, 1204 pictures. */
export function looseUnit(text: string, pos: number): Loose | null {
  const from = text[pos] === '-' && /^\p{L}/u.test(text.slice(pos + 1, pos + 3)) ? pos + 1 : pos;
  const per = matchAt(PER_NUMBER, text, pos);
  if (per && !per.groups!.what.split(' ').some((w) => w && GOING_ON.has(w))) {
    const parts = new Parts();
    const { what, n } = per.groups!;
    if (what) parts.word(what.trim(), 1);
    parts.word(amount(n), -1);
    const past = per.index + per[0].length;
    return {
      unit: parts.unit(),
      end: past,
      shown: past + (/^(?:-\p{Ll}+|[ ](?:years?|days?|hours?)(?!\p{L}))/u.exec(text.slice(past, past + 40))?.[0].length ?? 0),
      phrase: '',
    };
  }
  const { list, end, doubt } = pieces(text, from);
  if (!list.length) return null;
  const [name, power] = list[0];
  const after = text.slice(end, end + 6);
  // What comes behind the number is a name of its own: "of 1.25, x = 3", "2 f(x)", "5 x 7".
  if (/^(?:\(|\s?[=<>≈≃~≤≥±≡])/.test(after) || (/^[x×]$/i.test(name) && /^\s?\d/.test(after))) return null;
  if (list.length === 1 && power === 1 && /^\p{Ll}{3,}(?:ed|ing|ly)$/u.test(name)) return null;
  const parts = new Parts();
  for (const [u, p] of list) {
    const atom = /^[ad]$/.test(u) && p < 0 && A_YEAR.test(parts.said()) ? known.get(u === 'a' ? 'yr' : 'day') : named.get(u);
    if (atom) parts.add(u, atom, p);
    else parts.word(u, p);
  }
  // Person-years, GPU hours
  const long =
    list.length === 1 && power === 1
      ? /^(?:-(\p{Ll}{3,20})|[ ]((?:second|minute|hour|day|week|month|year)s?))(?![\p{L}\p{N}_^(=/-])/u.exec(text.slice(end, end + 24))
      : null;
  if (long) parts.word(long[1] ?? long[2], 1);
  const words =
    list.length === 1 && power === 1
      ? (/^[ -]?((?:\p{Ll}{3,20}[ -]){0,3}\p{Ll}{3,20})(?![\p{L}\p{N}_^(=/])/u.exec(text.slice(from, from + 90))?.[1].split(/[ -]/) ?? [])
      : [];
  const stop = words.findIndex((w) => GOING_ON.has(w));
  const unit = parts.unit();
  if (doubt) unit.rest = text.slice(from, end).replace(/\s/g, '');
  // What a message shows goes on for as long as the words may belong to it.
  const all =
    list.length === 1 && power === 1 ? (/^[ -]?\p{L}{3,20}(?:[ -]\p{Ll}{3,20}){0,3}(?![\p{L}\p{N}_^(=/])/u.exec(text.slice(from, from + 90))?.[0] ?? '') : '';
  const cut = [...all.matchAll(/[ -](\p{L}+)/gu)].find((m) => GOING_ON.has(m[1].toLowerCase()))?.index;
  const spaced = /^[ -]/.test(text.slice(from, from + 1));
  const past = long ? end + long[0].length : end;
  return {
    unit,
    end: past,
    shown: Math.max(past, spaced ? from + (cut ?? all.length) : 0),
    phrase: (stop < 0 ? words : words.slice(0, stop)).map((w) => w.replace(/(?<=\p{L}{3})s$/u, '')).join(' '),
  };
}

/** The same unit, whatever its parts are called. */
export const sameUnit = (a: Unit, b: Unit): boolean => compatible(a, b) && a.scale.eq(b.scale) && (a.rest ?? '') === (b.rest ?? '') && !a.also === !b.also;
/** 1204 training images are 1204 images. Square meters are no meters. */
export function samePhrase(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return (
    long.endsWith(` ${short}`) &&
    !long
      .slice(0, -short.length)
      .trim()
      .split(' ')
      .some((w) => CHANGES_IT.test(w))
  );
}

const alikeKind = (u: Unit) =>
  (u.kind ?? '')
    .split(' ')
    .map((k) => k.replace(/^celsius/, 'K').replace(/^(?:rad|sr|decay)-?\d+$/, ''))
    .filter(Boolean)
    .sort()
    .join(' ');
const SHARE_KIND = /^(?:wt|vol|mol|at)%1$/;
/** Two units that are known, and that people use for the same thing now and then: a rise of 5 K or 5 °C, 12% and 12 wt%, 42 rad/s and 42 s^-1. */
export function maybeSame(a: Unit, b: Unit): boolean {
  const either = (test: (x: Unit, y: Unit) => boolean) => test(a, b) || test(b, a);
  // Without the ring, an angstrom looks like an ampere.
  if (either((x, y) => x.name.includes('Å') && x.name.replace(/Å/g, 'A') === y.name)) return true;
  if (a.massDim || b.massDim || a.charge !== b.charge) return false;
  // "At 25°" can be a temperature.
  if (either((x, y) => x.kind === 'arcsec1' && x.scale.eq(Dec.of(3600)) && /^(?:celsius|fahrenheit)1$/.test(y.kind ?? ''))) return true;
  // Gray, sievert and joules per kilogram.
  const dose = (u: Unit) => /^(?:Gy1|Sv1|L2 T-2)$/.test(u.kind ?? '');
  if (dose(a) && dose(b) && a.scale.eq(b.scale)) return true;
  if (either((x, y) => x.percent && SHARE_KIND.test(y.kind ?? ''))) return true;
  // Parts per million by weight, in water: one milligram in a liter.
  if (either((x, y) => x.kind === '' && y.kind === 'L-3 M1' && x.scale.mul(Dec.of('1e6')).eq(y.scale))) return true;
  // One dalton is one gram per mole, and in air an oersted is a gauss.
  if (either((x, y) => x.kind === 'Da1' && y.kind === 'M1 mol-1' && x.scale.eq(y.scale))) return true;
  if (either((x, y) => x.kind === 'Oe1' && y.kind === 'A-1 M1 T-2' && x.scale.mul(Dec.of('0.1')).eq(y.scale))) return true;
  return a.kind !== undefined && b.kind !== undefined && alikeKind(a) === alikeKind(b) && a.scale.eq(b.scale);
}

// ---------------------------------------------------------------- a unit as a whole
/** One part of a unit. Without an atom it is a word that is counted. */
interface Part {
  name: string;
  atom?: Atom;
  power: number;
  /** Multiplied behind a slash, as the hour in mg/L·h. It may stand above the line or below. */
  either?: boolean;
}
interface Gathered {
  list: Part[];
  /** What belongs to the unit and wasn't understood. */
  rest: string;
  end: number;
}
const NAME = rx(String.raw`(?<u>${pattern(known.keys())})(?![\p{L}\p{Nd}_{(=])(?!\^\{?[\p{L}(*])${POWER}`, 'y');
/** `W/m2` and `kg/m3` with the power on the line. */
const FLAT = rx(String.raw`(?<u>[fpnµμmcdk]?m)(?<flat>[23])(?![\p{N}_]|\.\d)`, 'y');
const SEPARATOR = rx(
  String.raw`(?<gap>[ \u00a0]*)(?:(?<slash>\/)[ ]?|(?<per>(?<= )per )|(?<dot>[·⋅*])[ ]?|(?<hyphen>-)(?=[\p{L}√°])|(?<point>(?<=\p{L})\.)(?=[\p{L}√]))?`,
  'y',
);
const THERMAL = rx(String.raw`[ \u00a0]k_(?:\{B\}|B)[ ]?T(?![\p{L}\p{N}_^{(/])`, 'y');
const INVERSE = rx(String.raw`[ ](?:inverse|reciprocal)[ ]`, 'y');
const DAYS = rx(String.raw`[ \u00a0]d(?![\p{L}\p{N}_^{(/·-]|\s?[=<>])`, 'y');
const LIGHT = rx(String.raw`c(?:\^\{?-?2\}?|\^\{-1\}|²)?(?![\p{L}\p{N}_^{])`, 'y');
/** Behind a gap these may be the next word of the sentence: "a 5 GeV second beam", "2.5 mg/kg days 1 to 5". */
const WORDY = /^(?:\p{Ll}{4,}|days?|feet|inch|bar|bit|mag|mas|dex|deg|min|sec|ft|lbs?|ha|au|AU|atm|hr|at.*)$/u;
/** What comes behind a unit that is finished: the end, a sign, or a word that goes on with the sentence. */
const finished = (text: string, at: number) => {
  const next = /^[ ]?-?([\p{L}]+)/u.exec(text.slice(at, at + 24));
  return !next || (text[at] === ' ' && GOING_ON.has(next[1].toLowerCase()));
};
const saidOf = (list: Part[]) => list.map(({ name, power }) => (power === 1 ? name : `${name}^${power}`)).join(' ');
const baseOf = (p: Part) => p.atom?.[0] ?? '"';

/**
 * In W/m·K the kelvin stands below the line, whatever the rules for writing units say, and in mg/L·h the hour mostly
 * stands above. Only the first kind is sure, and only for units that nobody writes otherwise.
 */
function surelyBelow(above: Part[], y: Part, z: Part): boolean {
  const [a, b] = [baseOf(y), baseOf(z)];
  const watts: boolean = above.some((p) => /T-3/.test(baseOf(p)) || /^l[mx]$/.test(baseOf(p)));
  if (b === 'K' || b === 'celsius') return z.power === 1 || z.power === 4;
  const only = (base: string) => above.length > 0 && above.every((p) => baseOf(p) === base);
  if (b === 'Oe') return a === 'mol';
  // Kilograms for each meter and second are a viscosity. A newton second for each meter is a friction.
  if (b === 'T' && a === 'L' && y.power === 1) return only('M');
  if (b === 'L' && a === 'L' && y.power === 1) return only('T');
  if (b === 'T') return a === 'E' || a === 'M' || a === 'mol' || y.name === 'V' || (!watts && a === 'L' && y.power === 2);
  if (b === 'M') return a === 'T';
  if (b === 'L') return (a === 'mol' && z.power === 1) || (a === 'T' && z.name.endsWith('pc')) || (a === 'L' && y.power === 2 && /^[nµμ]m$/.test(z.name));
  return b === 'sr' && a === 'L';
}

/** Two units behind a slash without a gap: Vs, kgK, molK. In W/mK it is no millikelvin. */
function apart(run: string, above: Part[]): Part[] | null {
  const milli = run === 'mK';
  if ((milli && !above.some((p) => p.name === 'W' && p.power === 1)) || (!milli && known.has(run))) return null;
  const m = /^(.+?)([Ksh])$/.exec(run);
  const [y, z] = m ? [known.get(m[1]), known.get(m[2])] : [];
  if (!y || !z) return null;
  const parts = [
    { name: m![1], atom: y, power: 1 },
    { name: m![2], atom: z, power: 1 },
  ];
  return [parts[0], { ...parts[1], either: !surelyBelow(above, parts[0], parts[1]) }];
}

/** All parts of a unit from `pos` on, with every slash, dot, hyphen, bracket and root. What belongs to it and can't be read is its `rest`. */
function gather(
  text: string,
  pos: number,
  { start = [], share = false, inside = false }: { start?: Part[]; share?: boolean; inside?: boolean } = {},
): Gathered {
  const list = [...start];
  let at = pos;
  /** What stands behind the last slash that no bracket closes. */
  let below: Part | null = null;
  /** Something that can't be read, up to the next gap. */
  const unread = (from: number): Gathered => {
    let more = /^[ ]?[^\s,;:]{1,24}/.exec(text.slice(from))?.[0].replace(/[.]+$/, '') ?? '';
    const open = (more.match(/[([]/g)?.length ?? 0) - (more.match(/[)\]]/g)?.length ?? 0);
    if (open < 0) more = more.slice(0, open).replace(/[.]+$/, '');
    return { list, rest: more.trim() || '?', end: Math.max(at, from + more.length) };
  };
  while (list.length < 9) {
    const sep = matchAt(SEPARATOR, text, at)!;
    const { gap, slash, per, dot, hyphen, point } = sep.groups!;
    const line = slash ?? per;
    const op = line ?? dot ?? hyphen ?? point;
    const next = sep.index + sep[0].length;
    const none = !list.length && !share;
    if (none && op && !line) break;
    // h^-1Mpc needs no gap.
    if (!op && !gap && !none && !/[\d}¹²³⁴)⊙]/.test(text[at - 1] ?? '') && text[next] !== '√') break;
    let found: Part[] | null = null;
    let to = next;
    let told = false;

    if (text[next] === '√') {
      const m = /^√(?:\(([^()]{1,30})\)|)/.exec(text.slice(next, next + 40))!;
      const root = m[1] !== undefined ? gather(m[1], 0, { inside: true }) : null;
      const one = root ? null : matchAt(NAME, text, next + 1);
      to = root ? next + m[0].length : one ? one.index + one[0].length : next;
      // √(s) = 13 TeV
      if (!op && /^\s?[=<>≈~]/.test(text.slice(to, to + 2))) break;
      const parts = root ? (root.rest || root.end < m[1].length || root.list.some((p) => p.either) ? null : root.list) : one ? [partOf(one)] : null;
      if (!parts?.length) return unread(at);
      found = parts.map((p) => ({ ...p, power: p.power / 2 }));
    } else if (text[next] === '(') {
      const m = /^\(([^()]{1,60})\)(?:\^\{?([-−]?\d)\}?|(⁻¹))?(?!\^)/.exec(text.slice(next, next + 72));
      const power = m?.[2] ? Number(m[2].replace('−', '-')) : m?.[3] ? -1 : 1;
      const leads = none && !!m && (m[2] || m[3] || /^[ ]?\//.test(text.slice(next + m[0].length, next + m[0].length + 2)));
      // Other brackets hold a remark: 42.5 fm (coarse).
      if (!(op || leads || (m && power < 0))) break;
      const group = m && gather(m[1], 0, { inside: true });
      if (!group?.list.length || group.rest || group.end < m![1].length || group.list.some((p) => p.either)) {
        if (leads) break;
        return unread(at);
      }
      found = group.list.map((p) => ({ ...p, power: p.power * power }));
      to = next + m![0].length;
      told = true;
    } else {
      const area = per ? /^(square|cubic) /.exec(text.slice(next, next + 7)) : null;
      const much = area && matchAt(NAME, text, next + area[0].length);
      const run = line ? /^\p{L}{2,6}(?![\p{L}\p{N}_^{(=⁻¹²³⁴])/u.exec(text.slice(next, next + 8))?.[0] : undefined;
      const two = run && apart(run, list);
      // Milliwatts for each millikelvin, or for each meter and kelvin.
      if (run === 'mK' && !two && list.some((p) => /^.W$/.test(p.name))) return unread(at);
      const name = two ? null : (matchAt(NAME, text, next) ?? matchAt(FLAT, text, next));
      if (much && much[0] === much.groups!.u)
        [found, to, told] = [[{ ...partOf(much), power: area[1] === 'square' ? 2 : 3 }], much.index + much[0].length, true];
      else if (two) [found, to] = [two, next + run.length];
      else if (name) [found, to, told] = [[partOf(name)], name.index + name[0].length, name[0] !== name.groups!.u];
      else {
        const light = list.length && baseOf(list.at(-1)!) === 'E' ? matchAt(LIGHT, text, next) : null;
        // Energies over c are masses.
        if (light && (line || /-/.test(light[0]))) {
          at = light.index + light[0].length;
          continue;
        }
        const year = /^[ad](?:\^\{?[-−]1\}?|⁻¹|(?![\p{L}\p{N}_^{(=⁻]))/u.exec(text.slice(next, next + 7))?.[0];
        if (year && (line ? year.length === 1 : year.length > 1) && (share && !list.length ? true : A_YEAR.test(saidOf(list)))) {
          const long = year[0] === 'a' ? 'yr' : 'day';
          [found, to, told] = [[{ name: long, atom: known.get(long), power: line ? 1 : -1 }], next + year.length, true];
        } else {
          const word = /^\p{L}{3,14}(?![\p{L}\p{N}_(=^⁻])/u.exec(text.slice(next, next + 16))?.[0];
          if ((line || dot) && word && !NO_UNIT.test(word) && !none) [found, to] = [[{ name: word, power: 1 }], next + word.length];
          // A 12 nm-thick film, 5 T-shaped ones.
          else if (hyphen || point ? word && /^\p{Ll}+$/u.test(word) : per || (dot && !/\S/.test(text[next] ?? ' ')) || !op) break;
          else if (none || (slash && !/[^\s\d,;:)\]]/.test(text[next] ?? ' '))) break;
          else return unread(at);
        }
      }
    }
    const [one] = found;
    const plain = found.length === 1 && !told && one.power === 1;
    // After a number without a space, these are a variable: 2m in a formula is twice the mass.
    if (none && !inside && !gap && !op && plain && SHORT.has(one.name)) break;
    if (!none && !inside) {
      const last = list.at(-1);
      if (hyphen && last && list.length === 1 && last.power === 1 && NEVER_ALONE.has(last.name) && !PRODUCT.test(`${last.name} ${one.name}`)) break;
      if (point && !(last?.atom && found[0].atom && (told || (plain && finished(text, to))))) break;
      if (!op && gap && plain) {
        const couple = !!last && PRODUCT.test(`${last.name} ${one.name}`) && !below;
        if (/^\s?=/.test(text.slice(to, to + 2))) break;
        if (share || (SHORT.has(one.name) && !couple)) {
          if (!finished(text, to)) {
            if (below) return unread(at);
            break;
          }
          // In mg h/L the unit goes on behind it.
          if (!below && !/^[ ]?[/·⋅]/.test(text.slice(to, to + 2))) return unread(at);
        } else if (!couple) {
          if (list.length === 1 && NEVER_ALONE.has(last!.name) && last!.power === 1) break;
          if (WORDY.test(one.name) && !SPELLED_OUT.test(`${last!.name} ${one.name}`)) return unread(at);
        }
      }
    }
    if (line) found = found.map((p) => ({ ...p, power: -p.power }));
    else if (below && !found.some((p) => p.power < 0)) {
      const [y, above]: [Part, Part[]] = [below, list.filter((p) => p.power > 0)];
      found = found.map((p): Part => ({ ...p, power: -p.power, either: p.either || !surelyBelow(above, { ...y, power: Math.abs(y.power) }, p) }));
    }
    list.push(...found);
    if (line) below = found.at(-1)!;
    at = to;
    // m^{1.5}, m^{1/3} and s^x
    if (/^(?:\^|\/\d+\}|\.\d|_)/.test(text.slice(at, at + 6))) return unread(at);
  }
  // cm-1 in plain letters, but not 5 GeV-2 GeV.
  const minus = list.length ? /^[-−–][1-4](?![\d.,]?\d)/.exec(text.slice(at, at + 4)) : null;
  if (minus && !matchAt(NAME, text, at + (text[at + 2] === ' ' ? 3 : 2))) return unread(at);
  return { list, rest: '', end: at };
}
/** Newton meters, watt hours. */
const SPELLED_OUT = /^\p{Ll}{4,} \p{Ll}{4,}$/u;
const partOf = (m: RegExpExecArray): Part => {
  const u = m.groups!.u.replace(/(?<=^[µμ°]) /, '');
  return { name: u, atom: known.get(u)!, power: m.groups!.flat ? Number(m.groups!.flat) : powerIn(m.groups!) };
};
function unitOf({ list, rest }: Pick<Gathered, 'list' | 'rest'>): Unit {
  const build = (above: boolean) => {
    const parts = new Parts();
    for (const { name, atom, power, either } of list) {
      const p = either && above ? -power : power;
      if (atom) parts.add(name, atom, p);
      else parts.word(name, p);
    }
    return parts.unit();
  };
  const unit = build(false);
  if (rest) return { ...unit, rest };
  return list.some((p) => p.either) ? { ...unit, also: build(true) } : unit;
}
/** A word that is a unit: kelvin, MeV, days. */
export const isUnitName = (word: string) => known.has(word) || /^(?:k|M|G|T|m|µ)?(?:eV|Hz|Pa|bar|mol)$/.test(word);
/** A unit that stands alone, in a bracket or a cell: `W/(m K)`, `1/s`. Null when a part of it can't be read. */
export function wholeUnit(text: string): Unit | null {
  const said = ` ${text.trim().replace(/^1[ ]?(?=\/)/, '')}`;
  const { list, rest, end } = gather(said, 1, { inside: true });
  if (list.length && !rest && end === said.length && list.every((p) => p.atom)) return unitOf({ list, rest });
  const [unit, past] = readAnyUnit(said, 0);
  return unit && !unit.rest && past === said.length ? unit : null;
}

/** The energy of heavy ions: 200 A GeV, 200 GeV/A. */
const NUCLEON = rx(String.raw`[ \u00a0]*(?:A[ .·]?(?<a>[kMGT]eV)|(?<b>[kMGT]eV)[ ]?\/[ ]?(?:A|u|nucleon))(?![\p{L}\p{N}_(=^])`, 'y');
const AREA = /[ \u00a0-](?:square|cubic|sq\.?|cu\.?)(?= )/uy;
const ARC = rx(String.raw`(?:\^\{['′"″”]{1,2}\}|\^?(?:['′]{1,2}|["″”]))(?![\p{L}\p{N}])`, 'y');
/** Reads the unit that follows a number, in any field. What it can't read it says in `rest`, so that nobody takes it for the same. */
export function readAnyUnit(text: string, pos: number): [Unit | null, number] {
  // 12.3' and 0.82'' are minutes and seconds of arc.
  const arc = /[\d)]/.test(text[pos - 1] ?? '') ? matchAt(ARC, text, pos) : null;
  if (arc) {
    const [name, parts] = [/^\^?\{?(?:['′]{2}|["″”])/.test(arc[0]) ? 'arcsec' : 'arcmin', new Parts()];
    parts.add(name, known.get(name)!, 1);
    return [parts.unit(), arc.index + arc[0].length];
  }
  const mark = text[pos] === MARK ? pos : text[pos + 1] === MARK && /\s/.test(text[pos]) ? pos + 1 : -1;
  if (mark >= 0) {
    const close = text.indexOf(MARK, mark + 1);
    return close < 0 ? [null, pos] : [readMarked(text.slice(mark + 1, close)), close + 1];
  }
  const part = matchAt(SHARE, text, pos);
  if (part) {
    const { a, b, c } = part.groups!;
    const parts = new Parts();
    const kind = SHARES.find(([re]) => re.test(a ?? b ?? c))![1];
    parts.add(kind, [kind, '1'], 1);
    return [parts.unit(), part.index + part[0].length];
  }
  // A 42.5-MeV beam.
  if (text[pos] === '-' && /^\p{L}/u.test(text.slice(pos + 1, pos + 3))) {
    const [unit, end] = readAnyUnit(` ${text.slice(pos + 1, pos + 40)}`, 0);
    return unit && !isCounted(unit) ? [unit, pos + end] : [null, pos];
  }
  const each = matchAt(NUCLEON, text, pos);
  if (each) {
    const parts = new Parts();
    const u = (each.groups!.a ?? each.groups!.b)!;
    parts.add(u, known.get(u)!, 1);
    parts.word('nucleon', -1);
    return [parts.unit(), each.index + each[0].length];
  }
  // 3 square kilometers
  const area = matchAt(AREA, text, pos);
  if (area) {
    const m = matchAt(ATOM, text, area.index + area[0].length);
    if (!m || m.groups!.per || powerIn(m.groups!) !== 1) return [null, pos];
    const parts = new Parts();
    parts.add(m.groups!.u, known.get(m.groups!.u)!, /^\s*sq/.test(area[0]) ? 2 : 3);
    return [parts.unit(), m.index + m[0].length];
  }
  // 3.2 k_B T and 3.2 k_BT
  const heat = matchAt(THERMAL, text, pos);
  if (heat) {
    const parts = new Parts();
    parts.word('k_BT', 1);
    return [parts.unit(), heat.index + heat[0].length];
  }
  // 12.3 inverse femtobarns
  const inverse = matchAt(INVERSE, text, pos);
  const under = inverse && matchAt(NAME, text, inverse.index + inverse[0].length);
  if (under) {
    const parts = new Parts();
    parts.add(under.groups!.u, known.get(under.groups!.u)!, -powerIn(under.groups!));
    return [parts.unit(), under.index + under[0].length];
  }
  // 8.421(3) d is a time, and 3 d orbitals are none.
  const days = matchAt(DAYS, text, pos);
  if (days && finished(text, days.index + days[0].length)) {
    const parts = new Parts();
    parts.add('d', known.get('day')!, 1);
    return [parts.unit(), days.index + days[0].length];
  }
  const own = readUnit(text, pos);
  const share = !!own[0]?.percent;
  const start: Part[] = [];
  let at = share ? own[1] : pos;
  // 42 cells/mL and 12 counts s^-1 begin with a word.
  const first = own[0] ? null : matchAt(FIRST_WORD, text, pos);
  if (first && !matchAt(ATOM, text, pos) && !NO_UNIT.test(first.groups!.u)) {
    const [next, power] = [first.index + first[0].length, powerIn(first.groups!)];
    const below = matchAt(ATOM, text, next);
    const { u } = first.groups!;
    if (power < 0 ? u.length > 1 : (below && (below.groups!.per || powerIn(below.groups!) < 0)) || /^[ ]?\/[ ]?\(/.test(text.slice(next, next + 3))) {
      start.push({ name: u, power });
      at = next;
    }
  }
  const read = gather(text, at, { start, share });
  // 5 N may be nuclei, but 5 N m and 5 N/m^2 are units.
  if (read.list.length === 1 && read.list[0].power === 1 && !read.rest && !start.length && !share && NEVER_ALONE.has(read.list[0].name)) return [null, pos];
  const count = read.list.length;
  let unit = own[0];
  let end = own[1];
  if (share ? count || read.rest : count > start.length && !(unit && !read.rest && !read.list.some((p) => !p.atom) && (count === 1 || read.end <= end))) {
    // 5% per year is no share.
    if (share) read.list.push({ name: '%', atom: ['%', '1'], power: 1 });
    [unit, end] = [unitOf(read), read.end];
  } else if (count) end = Math.max(end, read.end);
  if (!unit || unit.rest || unit.charge) return [unit, end];
  const per = matchAt(PER_NUMBER, text, end);
  if (per && !per.groups!.what) return [{ ...unit, rest: `/${amount(per.groups!.n)}${per.groups!.of ?? ''}` }, per.index + per[0].length];
  // Something with a power below the line, or behind a slash, belongs to the unit too: 42.5 mm kyr^{-1}.
  const tail = pieces(text, end);
  if (!tail.list.some(([, p]) => p < 0)) return [unit, end];
  if (share && !count) read.list.push({ name: '%', atom: ['%', '1'], power: 1 });
  if (!read.list.length) return [{ ...unit, rest: text.slice(end, tail.end).trim() }, tail.end];
  for (const [u, p] of tail.list) {
    const year = /^[ad]$/.test(u) && p < 0 && A_YEAR.test(saidOf(read.list));
    read.list.push({ name: u, atom: year ? known.get(u === 'a' ? 'yr' : 'day') : named.has(u) && !/^[adtuc]$/.test(u) ? named.get(u) : undefined, power: p });
  }
  if (tail.doubt) read.rest = text.slice(end, tail.end).replace(/\s/g, '');
  return [unitOf(read), tail.end];
}
