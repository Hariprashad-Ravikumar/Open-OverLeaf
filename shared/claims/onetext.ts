/**
 * LaTeX as one line of text with its numbers intact: `g_{A}=1.246(28)\,\mathrm{fm}` becomes
 * `g_A = 1.246(28) fm`, the same way every time. This is `latex.py` of the AI Research Auditor (MIT), which reads
 * formulas. What was added reads the text around them: the macros of a paper, siunitx, citations.
 */
import { closeOf, mask } from '../latex.js';
import { macrosIn as allMacros, type Macro } from '../pagetext.js';
import { markUnit } from './units.js';

export type Macros = Record<string, Macro>;
/** The macros of a paper, and the units that it names itself: \DeclareSIUnit\gauss{G}. */
export function macrosIn(sources: string[]): Macros {
  const out: Macros = {};
  for (const src of sources) {
    if (!src.includes('\\DeclareSIUnit')) continue;
    const s = mask(src);
    for (const m of [...s.matchAll(/\\DeclareSIUnit\s*(?:\[[^\]]{0,200}\]\s*)?\{?\s*\\([A-Za-z]+)\s*\}?\s*(?=\{)/g)].slice(0, 300)) {
      const at = m.index + m[0].length;
      const end = closeOf(s, at);
      if (end > 0) out[m[1]] = { args: 0, first: null, body: s.slice(at + 1, end - 1) };
    }
  }
  return { ...out, ...allMacros(sources) };
}

const pairs = (s: string) => Object.fromEntries(s.split(' ').map((p) => p.split('=')));
const words = (s: string) => new Set(s.split(' '));
const SYMBOLS: Record<string, string> = {
  ...pairs(
    'alpha=α beta=β gamma=γ delta=δ epsilon=ε varepsilon=ε zeta=ζ eta=η theta=θ vartheta=θ iota=ι kappa=κ lambda=λ mu=μ nu=ν xi=ξ pi=π varpi=ϖ rho=ρ varrho=ρ sigma=σ tau=τ ' +
      'upsilon=υ phi=φ varphi=φ chi=χ psi=ψ omega=ω Gamma=Γ Delta=Δ Theta=Θ Lambda=Λ Xi=Ξ Pi=Π Sigma=Σ Upsilon=Υ Phi=Φ Psi=Ψ Omega=Ω ell=ℓ hbar=ħ partial=∂ cdot=· ast=* star=* ' +
      "infty=∞ dagger=† langle=⟨ rangle=⟩ sum=Σ int=∫ prod=∏ ldots=... dots=... cdots=... prime=' circ=° %=% percent=% otimes=⊗ oplus=⊕ nabla=∇ odot=⊙ degree=° textdegree=° " +
      'textminus=− texteuro=€ euro=€ EUR=€ pounds=£ textsterling=£ textyen=¥ textperthousand=‰ permil=‰ ohm=Ω micro=µ textmu=µ upmu=µ AA=Å angstrom=Å Angstrom=Å &=& #=# $=$ _=_ {={ }=} |=| lbrace={ rbrace=} vert=| lvert=| rvert=| mid=| textendash=– textemdash=— slash=/ ' +
      'ss=ß ae=æ AE=Æ oe=œ OE=Œ o=ø O=Ø aa=å l=ł L=Ł i=i j=j textless=< textgreater=> perp=⊥ parallel=∥',
  ),
  ...{ pm: ' ± ', mp: ' ∓ ', times: ' × ', sim: ' ~ ', simeq: ' ≃ ', approx: ' ≈ ', equiv: ' ≡ ', neq: ' ≠ ', ne: ' ≠ ', leq: ' ≤ ', le: ' ≤ ', geq: ' ≥ ' },
  ...{
    ge: ' ≥ ',
    leqslant: ' ≤ ',
    geqslant: ' ≥ ',
    lesssim: ' ≲ ',
    gtrsim: ' ≳ ',
    ll: ' ≪ ',
    gg: ' ≫ ',
    to: ' → ',
    rightarrow: ' → ',
    in: ' ∈ ',
    propto: ' ∝ ',
  },
  ...{ textpm: ' ± ', texttimes: ' × ', textasciitilde: ' ~ ', cong: ' ≃ ', celsius: '°C', degreeCelsius: '°C', textcelsius: '°C' },
};
const SPACES = new Set([',', ';', ':', '!', ' ', 'quad', 'qquad', 'enspace', 'thinspace', 'space', 'xspace', '\n', '/', '-', '@']);
/** Their argument is read as if the command weren't there. */
const WRAPPERS = words(
  'mathrm cal mathbbm text textrm mathbf mathit mathsf mathcal mathbb mathfrak operatorname bm boldsymbol textbf textit rm bf it mbox hbox overline bar hat tilde vec widetilde ' +
    'widehat boldmath textsc underline mathscr textsf texttt ensuremath emph textnormal pmb displaystyle textstyle scriptstyle scriptscriptstyle limits nolimits ' +
    'bfseries itshape em sl sc tt sf normalfont mdseries upshape small footnotesize scriptsize tiny normalsize large Large centering raggedright noindent indent protect unboldmath makecell ' +
    'ul uline textup textmd textsl mathop mathbin mathrel si unit num relax par medskip smallskip bigskip shortstack colhead best second',
);
const DROP = words(
  'left right big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr middle nonumber notag strut hfill hline newpage clearpage endhead endfirsthead endfoot endlastfoot nobreak allowbreak',
);
/** Left out with their argument. \phantom{-} aligns a column, and reading it would flip a sign. */
const INVISIBLE = words(
  'phantom hphantom vphantom label hspace vspace color footnote footnotemark footnotetext tablefootnote thanks index glossary rowcolor cellcolor includegraphics input ' +
    'bibliographystyle bibliography todo marginpar tnote tablenotemark cline cmidrule addlinespace vskip hskip nocite',
);
const REFERENCES = words('ref eqref autoref cref Cref pageref nameref subref vref ref* hyperref');
/** Read as well as it goes, but they may change what a number says, or give two things the same name. */
const CHANGES = words(
  'phantom hphantom vphantom footnote footnotemark footnotetext tablefootnote todo marginpar tnote tablenotemark bar hat tilde vec overline widetilde widehat underline mathcal cal mathbb mathbbm ' +
    'mathfrak mathscr begin end multicolumn multirow added replaced deleted sout st ang farcs farcm arcsec arcmin frac dfrac tfrac nicefrac sfrac strut ul uline',
);
const HARMLESS = words('dot ddot LaTeX TeX S P copyright');
/** What stands in for a reference to a figure or an equation. */
const REF = '…';

const TOKEN = /\\([A-Za-z@]+\*?|[^])|([{}^_&~$])|(\s+)|([^\\{}^_&~$\s])/gu;
type Token = [kind: 'cmd' | 'ctl' | 'ws' | 'chr', val: string];

function tokens(src: string): Token[] {
  const out: Token[] = [];
  for (const m of src.matchAll(TOKEN)) out.push(m[1] !== undefined ? ['cmd', m[1]] : m[2] ? ['ctl', m[2]] : m[3] ? ['ws', ' '] : ['chr', m[4]]);
  return out;
}

/** Macros can hold each other. More steps than this no sentence needs. */
const MOST = 200_000;

class Reader {
  private i = 0;
  private math = false;
  constructor(
    private toks: Token[],
    private macros: Macros,
    private left: { steps: number; depth: number; odd?: boolean } = { steps: MOST, depth: 0 },
  ) {}

  private is(kind: string, val: string) {
    const t = this.toks[this.i];
    return !!t && t[0] === kind && t[1] === val;
  }
  private skipSpace() {
    while (this.toks[this.i]?.[0] === 'ws') this.i++;
  }
  /** One argument: a braced group or a single token. */
  private group(): string {
    this.skipSpace();
    if (this.i >= this.toks.length) return '';
    if (!this.is('ctl', '{')) return this.one();
    this.i++;
    return this.run('}');
  }
  /** The tokens of one argument, unread. */
  private rawGroup(): Token[] {
    this.skipSpace();
    if (!this.is('ctl', '{')) return this.toks.slice(this.i, ++this.i);
    let depth = 0;
    const from = this.i + 1;
    for (; this.i < this.toks.length; this.i++) {
      if (this.is('ctl', '{')) depth++;
      else if (this.is('ctl', '}') && !--depth) break;
    }
    return this.toks.slice(from, this.i++);
  }
  /** Goes past an argument in square brackets and gives what is in it. */
  private option(): Token[] | null {
    const at = this.i;
    this.skipSpace();
    if (!this.is('chr', '[')) return ((this.i = at), null);
    let depth = 0;
    const from = this.i + 1;
    for (; this.i < this.toks.length; this.i++) {
      if (this.is('ctl', '{')) depth++;
      else if (this.is('ctl', '}')) depth--;
      else if (!depth && this.is('chr', ']')) return this.toks.slice(from, this.i++);
    }
    this.i = at;
    return null;
  }
  private inside(toks: Token[]): string {
    const r = new Reader(toks, this.macros, this.left);
    r.math = this.math;
    return r.run();
  }

  run(stop?: string): string {
    const parts: string[] = [];
    while (this.i < this.toks.length && this.left.steps > 0) {
      if (stop && this.is('ctl', stop)) {
        this.i++;
        break;
      }
      parts.push(this.one());
    }
    return parts.join('');
  }

  private one(): string {
    // Nobody nests braces this deep, and the stack has an end.
    if (this.left.depth > 400) return (this.i++, '');
    this.left.depth++;
    const text = this.next();
    this.left.depth--;
    return text;
  }

  /** Nothing stands before the sign that was just read, so that it isn't between two numbers. */
  private alone(): boolean {
    let k = this.i - 2;
    while (this.toks[k]?.[0] === 'ws') k--;
    if (k < 0) return true;
    const [kind, val] = this.toks[k];
    return kind === 'ctl'
      ? val !== '}'
      : kind === 'chr'
        ? /[=<>(,;[|]/.test(val)
        : /^(\(|\[|pm|mp|times|cdot|sim|simeq|approx|leq?|geq?|leqslant|geqslant|lesssim|gtrsim)$/.test(val);
  }

  private next(): string {
    this.left.steps--;
    const [kind, val] = this.toks[this.i++];
    if (kind === 'ws') return ' ';
    if (kind === 'chr') {
      if (val === '-' && !this.math && this.is('chr', '-')) {
        this.i++;
        if (!this.is('chr', '-')) return '–';
        this.i++;
        return '—';
      }
      // TeX sets `$- 4.75$` as one number. In a text the same signs may be a dash.
      if (val === '-' && this.math && this.alone()) this.skipSpace();
      if ((val === '`' || val === "'") && this.is('chr', val)) return (this.i++, '"');
      return { '=': ' = ', '<': ' < ', '>': ' > ' }[val] ?? val;
    }
    if (kind === 'ctl') {
      if (val === '$') {
        if (this.is('ctl', '$')) this.i++;
        this.math = !this.math;
        return '';
      }
      if (val === '{') return this.decimalComma() ?? this.run('}');
      if (val === '^' || val === '_') return this.script(val);
      return val === '&' || val === '~' ? ' ' : '';
    }
    return this.command(val);
  }

  /** `0{,}5` is a decimal, `12{,}345` twelve thousand. */
  private decimalComma(): string | null {
    if (!this.is('chr', ',') || this.toks[this.i + 1]?.[1] !== '}') return null;
    this.i += 2;
    let digits = 0;
    while (/^\d$/.test(this.toks[this.i + digits]?.[1] ?? '')) digits++;
    return digits && digits !== 3 ? '.' : ',';
  }

  private script(sign: string): string {
    // \mu_\mathrm{B}: the command only says how its letters look.
    this.skipSpace();
    if (this.toks[this.i]?.[0] === 'cmd' && /^(?:math|text)(?:rm|bf|it|sf|cal|normal)$|^text$/.test(this.toks[this.i][1])) this.i++;
    const arg = this.group().trim();
    if (sign === '^' && arg.startsWith('°')) return arg;
    return arg ? sign + ([...arg].length === 1 || /^[-+]?[\p{L}\p{N}_]+$/u.test(arg) ? arg : `{${arg}}`) : '';
  }

  private command(name: string): string {
    const star = name.endsWith('*') ? name.slice(0, -1) : name;
    const own = Object.hasOwn(this.macros, star) ? this.macros[star] : undefined;
    if (own) return this.macro(star, own);
    if (CHANGES.has(star)) this.left.odd = true;
    if (/^[td]?frac$|^nicefrac$|^sfrac$/.test(star)) {
      const [num, den] = [this.group().trim(), this.group().trim()];
      return [...num].length > 1 || [...den].length > 1 ? `(${num})/(${den})` : `${num}/${den}`;
    }
    // The package changes: what is there now counts.
    if (star === 'added' || star === 'replaced') {
      this.option();
      const now = this.group();
      if (star === 'replaced') this.rawGroup();
      return now;
    }
    if (star === 'deleted' || star === 'sout' || star === 'st') return (this.option(), this.rawGroup(), '');
    // 0\farcs82 is 0.82 seconds of arc.
    if ((star === 'farcs' || star === 'farcm') && /^\d$/.test(this.toks[this.i]?.[1] ?? '')) {
      let digits = '';
      while (/^\d$/.test(this.toks[this.i]?.[1] ?? '')) digits += this.toks[this.i++][1];
      return `.${digits} ${star === 'farcs' ? 'arcsec' : 'arcmin'}`;
    }
    if (star === 'sqrt') return (this.option(), `√(${this.group().trim()})`);
    if (star === '(' || star === '[') return ((this.math = true), '');
    if (star === ')' || star === ']') return ((this.math = false), '');
    if (SPACES.has(star)) return star === '!' || star === '/' || star === '-' || star === '@' || star === 'xspace' ? '' : ' ';
    if (star === '\\' || star === 'newline' || star === 'tabularnewline') return (this.option(), ' ');
    if (star === 'begin' || star === 'end') return (this.rawGroup(), star === 'begin' && this.option(), ' ');
    if (/cite/i.test(star)) return this.cite();
    if (REFERENCES.has(star)) return (star === 'hyperref' ? this.option() : null) ? this.group() : (this.rawGroup(), REF);
    if (star === 'textsuperscript') return this.script('^');
    if (star === 'textsubscript') return this.script('_');
    if (/^(SI|qty|num|si|unit|SIrange|qtyrange|numrange|SIlist|qtylist|numlist|ang)$/.test(star)) return this.siunitx(star);
    if (star === 'multicolumn' || star === 'multirow') return (this.option(), this.rawGroup(), this.option(), this.rawGroup(), this.option(), this.group());
    if (star === 'textcolor' || star === 'colorbox' || star === 'href' || star === 'rotatebox' || star === 'resizebox' || star === 'scalebox')
      return (this.option(), this.rawGroup(), star === 'resizebox' && this.rawGroup(), this.group());
    if (star === 'url') return (this.rawGroup(), '');
    if (INVISIBLE.has(star)) {
      this.option();
      if (this.is('chr', '(')) while (this.i < this.toks.length && !this.is('chr', ')')) this.i++;
      if (star !== 'footnotemark' && star !== 'addlinespace') this.rawGroup();
      return '';
    }
    if (WRAPPERS.has(star)) return '';
    if (/^(top|mid|bottom)rule$/.test(star)) return (this.option(), '');
    if (DROP.has(star)) {
      if (this.is('chr', '.')) this.i++; // \right.
      return '';
    }
    // Accents: Schr\"odinger.
    if (/^["'`^~=.]$|^[uvHckbdr]$/.test(star)) {
      const mark = {
        '"': '\u0308',
        "'": '\u0301',
        '`': '\u0300',
        '^': '\u0302',
        '~': '\u0303',
        '=': '\u0304',
        '.': '\u0307',
        c: '\u0327',
        v: '\u030c',
        u: '\u0306',
        H: '\u030b',
      }[star];
      return (this.group() + (mark ?? '')).normalize('NFC');
    }
    if (!Object.hasOwn(SYMBOLS, star) && !HARMLESS.has(star)) this.left.odd = true;
    return SYMBOLS[star] ?? star;
  }

  private macro(name: string, m: Macro): string {
    const args: Token[][] = [];
    for (let k = 0; k < m.args; k++) {
      const left = k === 0 && m.first !== null ? this.option() : null;
      args.push(k === 0 && m.first !== null ? (left ?? tokens(m.first)) : this.rawGroup());
    }
    const body: Token[] = [];
    const toks = tokens(m.body);
    for (let k = 0; k < toks.length; k++) {
      const n = toks[k][1] === '#' ? Number(toks[k + 1]?.[1]) : 0;
      if (n >= 1 && n <= args.length) (body.push(['ctl', '{'], ...args[n - 1], ['ctl', '}']), k++);
      else body.push(toks[k]);
      if (body.length > this.left.steps) return '';
    }
    this.left.steps -= body.length;
    // A macro that uses its own name wraps the command of a package, which is read as that one then.
    const { [name]: _, ...others } = this.macros;
    const r = new Reader(body, others, this.left);
    r.math = this.math;
    return r.run();
  }

  /** A citation says nothing about the numbers of its sentence, and `Smith:2020ab` would add one. */
  private cite(): string {
    while (this.option());
    if (this.is('ctl', '{')) this.rawGroup();
    return '';
  }

  /** A unit, with the macros in it that the paper has made. */
  private unit(toks: Token[]): string {
    for (let round = 0; round < 5 && toks.length < 200; round++) {
      const next = toks.flatMap((t): Token[] =>
        t[0] === 'cmd' && Object.hasOwn(this.macros, t[1]) && !this.macros[t[1]].args ? tokens(this.macros[t[1]].body) : [t],
      );
      if (next.length === toks.length && next.every((t, i) => t === toks[i])) break;
      toks = next;
    }
    return unitText(toks);
  }

  private siunitx(name: string): string {
    this.option();
    const range = name.endsWith('range');
    const bare = name.startsWith('num');
    if (name === 'ang') {
      const parts = this.inside(this.rawGroup()).split(';').map(number);
      // \ang{;;12.3} is 12.3 seconds of arc.
      return parts.flatMap((p, i) => (p ? (i ? `${p} ${['arcmin', 'arcsec'][i - 1] ?? ''}` : `${p}°`) : [])).join(' ');
    }
    if (name === 'si' || name === 'unit') return markUnit(this.unit(this.rawGroup()));
    const values = [this.inside(this.rawGroup())];
    if (range) values.push(this.inside(this.rawGroup()));
    if (name === 'SI') this.option();
    const unit = bare ? '' : markUnit(this.unit(this.rawGroup()));
    const list = values.flatMap((v) => v.split(';')).map(number);
    const say = range ? list.join('–') : list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '');
    return !unit ? say : `${/±/.test(say) ? `(${say})` : say}${unit === '%' ? '' : ' '}${unit}`;
  }
}

/** A number as siunitx takes it: 1.2(3)e-4, 1,5 +- 0.2. */
function number(s: string): string {
  const t = s
    .replace(/\s+/g, '')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/\+-|\+\/-/g, ' ± ');
  const m = /^(.*?)(?:[eEdD]|[x×]10\^?\{?)([-+−]?\d+)\}?$/.exec(t);
  if (!m) return t;
  return !m[1] ? `10^{${m[2]}}` : `${m[1].includes('±') ? `(${m[1]})` : m[1]} × 10^{${m[2]}}`;
}

const PREFIXES = pairs(
  'zepto=z atto=a femto=f pico=p nano=n micro=µ milli=m centi=c deci=d hecto=h kilo=k mega=M giga=G tera=T peta=P exa=E textmu=µ upmu=µ mu=µ',
);
const UNITS: Record<string, string> = {
  ...pairs(
    'meter=m metre=m second=s gram=g kelvin=K ampere=A volt=V watt=W joule=J pascal=Pa hertz=Hz tesla=T newton=N farad=F coulomb=C henry=H ohm=Ω mole=mol electronvolt=eV barn=b bar=bar ' +
      'liter=L litre=L becquerel=Bq gray=Gy sievert=Sv parsec=pc year=yr minute=min hour=h day=days percent=% degree=° celsius=°C degreeCelsius=°C angstrom=Å radian=rad steradian=sr ' +
      'decibel=dB arcsecond=arcsec arcminute=arcmin astronomicalunit=AU molar=M kilogram=kg kg=kg clight=c lightyear=ly dalton=Da solarmass=M_⊙ ' +
      'siemens=S weber=Wb candela=cd lumen=lm lux=lx katal=kat hectare=ha tonne=t atomicmassunit=u gauss=G oersted=Oe torr=Torr mmHg=mmHg calorie=cal ' +
      'AA=Å Angstrom=Å ohm=Ω Omega=Ω degC=°C textcelsius=°C textdegree=° arcsec=arcsec deg=° ppm=ppm ppb=ppb rpm=rpm bohr=a_0 hartree=E_h',
  ),
};
/** The short names of siunitx: \um, \kohm. Others that a paper makes up mostly say the unit with their letters. */
const shortName = (cmd: string) => cmd.replace(/^u(?=(?:m|s|g|A|V|W|J|L|l|N|H|F|C|T|K|M|G|S|Pa|Hz|eV|b|rad|mol|ohm)$)/, 'µ').replace(/(?<=^[kMGmµ]?)ohm$/, 'Ω');

/** The unit of a siunitx command: \giga\electronvolt\per\clight\squared, or typed as `kg.m^{-3}`. */
function unitText(toks: Token[]): string {
  const src = toks
    .map(([k, v]) => (k === 'cmd' ? `\\${v} ` : v))
    .join('')
    // What stands in braces is typed, and so is \text{cells}.
    .replace(/\\(?:text[a-z]*|mathrm|mathit|mathsf|ensuremath|rm|operatorname) \s*\{([^{}]*)\}/g, ' $1 ')
    .replace(/\^\s*\{?\s*\\circ \s*\}?\s*|\\degree\s+(?=C(?![a-z]))/g, ' °');
  const out: string[] = [];
  let [prefix, per, next] = ['', false, 1];
  const push = (unit: string, power = 1) => {
    const p = (per ? -1 : 1) * next * power;
    out.push(prefix + unit + (p === 1 ? '' : `^${p < 0 || p > 9 ? `{${p}}` : p}`));
    [prefix, per, next] = ['', false, 1];
  };
  const again = (by: number) => {
    const last = out.pop();
    if (!last) return;
    const m = /^(.*?)(?:\^\{?(-?\d+)\}?)?$/.exec(last)!;
    const p = Number(m[2] ?? 1) * by;
    out.push(`${m[1]}^${p < 0 ? `{${p}}` : p}`);
  };
  for (const m of src.matchAll(/\\([A-Za-z]+)\s*|\^\s*\{?\s*([-−]?\d+)\s*\}?|\{([^{}]*)\}|(\/)|([A-Za-zµμΩÅ°%]+)/g)) {
    const [, cmd, power, , slash, typed] = m;
    if (cmd === 'per' || slash) per = true;
    else if (cmd === 'squared') again(2);
    else if (cmd === 'cubed') again(3);
    else if (cmd === 'square') next = 2;
    else if (cmd === 'cubic') next = 3;
    else if (cmd === 'tothe') {
      const p = /\\tothe\s*\{\s*([-−]?\d+)/.exec(src.slice(m.index));
      if (p) again(Number(p[1].replace('−', '-')));
    } else if (cmd && PREFIXES[cmd]) prefix = PREFIXES[cmd];
    else if (cmd && !/^(mathrm|text|rm|si|unit|raiseto|of|cdot|times|quad|ensuremath)$/.test(cmd)) push(UNITS[cmd] ?? shortName(cmd));
    else if (power) again(Number(power.replace('−', '-')));
    else if (typed) push(typed);
  }
  // Energies over c are masses, and the reader of numbers knows them with a slash.
  return out.join(' ').replace(/ c\^\{-(\d)\}/g, (_, p) => (p === '1' ? '/c' : `/c^${p}`));
}

/** LaTeX as one line of text. `budget.odd` is set when a command in it isn't known here, or may change what a number says. */
export function numbersText(src: string, macros: Macros = {}, budget: { steps: number; odd?: boolean } = { steps: MOST }): string {
  const clean = src.replace(/%\n/g, '').replace(/\\(?:penalty\s*-?\d*|[hvm]skip\s*-?[\d.]+\s*(?:pt|em|ex|mu|cm)(?:\s*plus\s*[\d.]+\w+)?)/g, ' ');
  // One sentence gets a share, and all of a paper have one budget, so that macros that hold each other end somewhere.
  const left: { steps: number; depth: number; odd?: boolean } = { steps: Math.min(MOST, budget.steps), depth: 0 };
  const text = new Reader(tokens(clean), macros, left).run();
  budget.steps -= Math.min(MOST, budget.steps) - Math.max(0, left.steps);
  budget.odd = !!left.odd || left.steps <= 0;
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\u2010\u2011]/g, '-') // Word has a hyphen of its own that never ends a line
    .replace(/(\d\)?\}? ?[µμ]) (?=(?:m|s|g|A|V|W|J|L|l|F|T|K|N|H|M|eV|Pa|mol|Hz)(?![\p{L}\p{N}]))/gu, '$1') // 5 $\mu m$ is set without the space
    .replace(/([(⟨])\s+/g, '$1')
    .replace(/\s+([),.;⟩])(?!\d)/g, '$1')
    .replace(/(\d)\s+\((\d[\d.]*)\)/g, '$1($2)') // 1.246 (28) -> 1.246(28)
    .trim();
}
