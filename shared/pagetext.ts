import { closeOf, mask } from './latex.js';
import type { Spot } from './synctex.js';
import { FLOATS, FORMULAS, HEADERS, LETTERS, NAMES, SETTINGS, SKIPPED } from './words.js';

/**
 * LaTeX source as it reads on the page, with the place in the source behind every letter. It is what
 * lets someone select words in the PDF and have them found in the source, and the other way round.
 */
export interface Flow {
  text: string;
  /** For every character of `text`, the source that made it. */
  from: number[];
  to: number[];
  /** TeX made this up from the source, for example the number of a citation. */
  soft: boolean[];
  /** The source of something that stands before this character and that nobody can tell from the source: a number, a bullet, a name. */
  gap: ([from: number, to: number] | null)[];
  /** The part of a note at the foot of the page, a figure or a table, which stands behind the text around it. */
  aside?: boolean[];
}

export interface Macro {
  args: number;
  /** What the first argument is when it is left out. Null when it can't be. */
  first: string | null;
  body: string;
}
/** What the rest of the project says about a file. */
export interface Facts {
  macros: Record<string, Macro>;
  /** The numbers of labels, and what citations look like, from the last compile. */
  refs?: ReadonlyMap<string, string>;
  cites?: ReadonlyMap<string, string>;
}

const pairs = (s: string) => Object.fromEntries(s.split(' ').map((p) => p.split('=')));
/** Commands that are one sign on the page. */
const SIGNS: Record<string, string> = {
  ...pairs(
    'alpha=α beta=β gamma=γ delta=δ epsilon=ϵ varepsilon=ε zeta=ζ eta=η theta=θ vartheta=ϑ iota=ι kappa=κ lambda=λ mu=μ nu=ν xi=ξ pi=π varpi=ϖ rho=ρ varrho=ϱ sigma=σ varsigma=ς tau=τ ' +
      'upsilon=υ phi=ϕ varphi=φ chi=χ psi=ψ omega=ω Gamma=Γ Delta=Δ Theta=Θ Lambda=Λ Xi=Ξ Pi=Π Sigma=Σ Upsilon=Υ Phi=Φ Psi=Ψ Omega=Ω hbar=ℏ ell=ℓ imath=ı jmath=ȷ Re=ℜ Im=ℑ aleph=ℵ ' +
      'times=× cdot=· cdots=⋯ ldots=… dots=… dotsc=… dotsb=⋯ vdots=⋮ ddots=⋱ pm=± mp=∓ div=÷ ast=∗ star=⋆ circ=∘ bullet=• oplus=⊕ otimes=⊗ leq=≤ le=≤ geq=≥ ge=≥ neq=≠ ne=≠ ll=≪ gg=≫ ' +
      'approx=≈ sim=∼ simeq=≃ cong=≅ equiv=≡ propto=∝ perp=⊥ parallel=∥ mid=∣ in=∈ ni=∋ notin=∉ subset=⊂ supset=⊃ subseteq=⊆ supseteq=⊇ cup=∪ cap=∩ setminus=∖ emptyset=∅ varnothing=∅ ' +
      'forall=∀ exists=∃ neg=¬ land=∧ wedge=∧ lor=∨ vee=∨ to=→ rightarrow=→ leftarrow=← leftrightarrow=↔ Rightarrow=⇒ Leftarrow=⇐ Leftrightarrow=⇔ implies=⇒ iff=⇔ mapsto=↦ uparrow=↑ ' +
      'downarrow=↓ infty=∞ partial=∂ nabla=∇ sum=∑ prod=∏ int=∫ iint=∬ oint=∮ langle=⟨ rangle=⟩ lvert=| rvert=| vert=| lVert=‖ rVert=‖ Vert=‖ prime=′ dagger=† ddagger=‡ degree=° ' +
      'textdegree=° S=§ P=¶ copyright=© textcopyright=© pounds=£ texteuro=€ euro=€ textendash=– textemdash=— textquoteleft=‘ textquoteright=’ textquotedblleft=“ textquotedblright=” ' +
      'guillemotleft=« guillemotright=» og=« fg=» textbackslash=\\ textasciitilde=~ textasciicircum=^ textbar=| textless=< textgreater=> textunderscore=_ textbullet=• textellipsis=… ' +
      'checkmark=✓ LaTeX=LaTeX TeX=TeX LaTeXe=LaTeX2ε XeTeX=XeTeX XeLaTeX=XeLaTeX LuaTeX=LuaTeX LuaLaTeX=LuaLaTeX pdfTeX=pdfTeX pdfLaTeX=pdfLaTeX BibTeX=BibTeX dh=ð DH=Ð dj=đ DJ=Đ ng=ŋ ' +
      'NG=Ŋ th=þ TH=Þ arcsin=arcsin arccos=arccos arctan=arctan sin=sin cos=cos tan=tan cot=cot sinh=sinh cosh=cosh tanh=tanh sec=sec csc=csc log=log ln=ln lg=lg exp=exp max=max min=min ' +
      'sup=sup inf=inf lim=lim limsup=limsup liminf=liminf det=det dim=dim ker=ker arg=arg deg=deg gcd=gcd hom=hom Pr=Pr bmod=mod mod=mod',
  ),
  quad: ' ',
  qquad: ' ',
  space: ' ',
  enspace: ' ',
  thinspace: ' ',
  par: '\n',
  newline: ' ',
  slash: '/',
};
const ACCENTS: Record<string, string> = {
  '`': '\u0300',
  "'": '\u0301',
  '^': '\u0302',
  '~': '\u0303',
  '=': '\u0304',
  u: '\u0306',
  '.': '\u0307',
  '"': '\u0308',
  r: '\u030a',
  H: '\u030b',
  v: '\u030c',
  d: '\u0323',
  c: '\u0327',
  k: '\u0328',
  b: '\u0331',
};
/** Arguments that are settings and not text, where it differs from what counting words needs. */
const PASSED: Record<string, number> = {
  ...NAMES,
  ...{
    date: 0,
    author: 0,
    affiliation: 0,
    affil: 0,
    address: 0,
    email: 0,
    institute: 0,
    received: 0,
    accepted: 0,
    hyperref: 0,
    IEEEauthorblockN: 0,
    IEEEauthorblockA: 0,
  },
  ...{
    multicolumn: 2,
    multirow: 2,
    parbox: 1,
    foreignlanguage: 1,
    num: 0,
    ang: 0,
    hyperlink: 1,
    hypertarget: 1,
    fontspec: 1,
    newline: 0,
    cline: 1,
    cmidrule: 1,
    specialrule: 3,
  },
  ...{
    addlinespace: 0,
    tikz: 1,
    setmainfont: 1,
    setsansfont: 1,
    setmonofont: 1,
    input: 1,
    bibliography: 1,
    theoremstyle: 1,
    DeclareMathOperator: 2,
    tag: 0,
    intertext: 0,
  },
};
const TABLES: Record<string, number> = {
  tabular: 1,
  'tabular*': 2,
  tabularx: 2,
  tabulary: 2,
  longtable: 1,
  array: 1,
  thebibliography: 1,
  alignat: 1,
  'alignat*': 1,
  tblr: 1,
};
const FLOAT_ARGS: Record<string, number> = { wrapfigure: 2, wraptable: 2 };
/** Pictures drawn with commands, and files inside the file. */
const DRAWN = new Set([...SKIPPED].filter((e) => !(e in TABLES) && !/^(verbatim|Verbatim|lstlisting|minted|alltt|algorithm)/.test(e)));
const AS_TYPED = /^(verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|alltt|tcblisting)\*?$/;
const STATEMENT = /^(theorem|lemma|proof|definition|corollary|proposition|remark|example|claim|conjecture|assumption|thm|lem|cor|prop|defn?|rem|ex)\*?$/;
const TITLE =
  /\\(title|subtitle|author|date|affiliation|affil|address|email|institute|keywords|abstract|dedication|IEEEauthorblock[NA])\s*(?:\[[^\]]{0,500}\]\s*)?(?=\{)/g;

/** Some source to read. Inside a macro all of it counts as standing where the macro was used. */
interface Frame {
  s: string;
  raw: string;
  place: [number, number] | null;
  args: { frame: Frame; from: number; to: number }[];
}

class Reader {
  readonly out: string[] = [];
  readonly from: number[] = [];
  readonly to: number[] = [];
  readonly soft: boolean[] = [];
  readonly gap: Flow['gap'] = [];
  readonly aside: boolean[] = [];
  private inAside = false;
  /** Notes and floats, which stand somewhere else on the page. They follow the paragraph. */
  private asides: [Frame, number, number][] = [];
  private pending: [number, number] | null = null;
  /** Macros that use each other must come to an end. */
  private left = 200_000;

  constructor(private facts: Facts) {}

  /** Notes that TeX prints something here. */
  private unknown(f: Frame, from: number, to: number) {
    if (f.place) [from, to] = f.place;
    this.pending = this.pending ? [Math.min(this.pending[0], from), Math.max(this.pending[1], to)] : [from, to];
  }

  private say(f: Frame, text: string, from: number, to: number, soft = false) {
    if (f.place) [from, to] = f.place;
    for (let k = 0; k < text.length; k++) {
      const space = text[k] === ' ' || text[k] === '\n';
      const last = this.out[this.out.length - 1];
      if (space && (last === '\n' || last === undefined)) continue;
      if (space && last === ' ') {
        if (text[k] === '\n') this.out[this.out.length - 1] = '\n';
        continue;
      }
      this.out.push(text[k]);
      this.from.push(from);
      this.to.push(to);
      this.soft.push(soft);
      this.aside.push(this.inAside);
      this.gap.push(space ? null : this.pending);
      if (!space) this.pending = null;
    }
  }

  private broken(f: Frame, at: number) {
    this.say(f, '\n', at, at);
    if (!f.place) this.flush();
  }

  /** Reads what was put aside. */
  flush() {
    const list = this.asides;
    this.asides = [];
    for (const [f, from, to] of list) {
      this.say(f, '\n', from, from);
      this.unknown(f, from, from);
      const inside = this.inAside;
      this.inAside = true;
      this.read(f, from, to, false, 1);
      this.inAside = inside;
      this.say(f, '\n', to, to);
    }
    if (this.asides.length && this.left-- > 0) this.flush();
  }

  /** Passes over arguments: `n` in braces, and any in square brackets on the way. */
  private pass(f: Frame, p: number, n: number, options = true): number {
    const s = f.s;
    for (;;) {
      let q = p;
      while (s[q] === ' ' || (s[q] === '\n' && s[q + 1] !== '\n')) q++;
      const option = options && s[p] === '[';
      if (!option && !(s[q] === '{' && n > 0)) return p;
      if (!option) n--;
      const end = closeOf(s, option ? p : q);
      if (end < 0) return q + 1;
      p = end;
    }
  }

  /** The next argument: a group, a command or one character. */
  private arg(f: Frame, p: number, to: number): [from: number, to: number, end: number] | null {
    const s = f.s;
    while (p < to && /\s/.test(s[p])) p++;
    if (p >= to || s[p] === '}') return null;
    if (s[p] === '{') {
      const end = closeOf(s, p, 200_000);
      return end < 0 ? null : [p + 1, end - 1, end];
    }
    const end = s[p] === '\\' ? p + /^\\(?:[A-Za-z@]+|[^])?/.exec(s.slice(p, p + 40))![0].length : p + String.fromCodePoint(s.codePointAt(p)!).length;
    return [p, end, end];
  }

  /** The numbers or names that stand for labels and citation keys. */
  private made(f: Frame, keys: string, known: ReadonlyMap<string, string> | undefined, from: number, to: number) {
    this.unknown(f, from, to);
    const list = keys.split(',').map((k) => known?.get(k.trim()));
    if (list.every(Boolean)) this.say(f, list.join(', '), from, to, true);
    this.unknown(f, from, to);
  }

  read(f: Frame, i: number, to: number, math: boolean, depth: number): void {
    if (depth > 40) return;
    while (i < to && this.left > 0) i = this.step(f, i, to, math, depth);
  }

  /** The same for a whole file, with pauses. */
  *reading(f: Frame, i: number, to: number): Generator<void> {
    for (let n = 1; i < to && this.left > 0; n++) {
      i = this.step(f, i, to, false, 0);
      if (n % 2000 === 0) yield;
    }
  }

  /** Reads one letter, space, command or formula, and answers where the next one starts. */
  private step(f: Frame, i: number, to: number, math: boolean, depth: number): number {
    const s = f.s;
    const c = s[i];
    if (c === '\\') return this.command(f, i, to, math, depth);
    if (c === '$') {
      const sign = s[i + 1] === '$' ? '$$' : '$';
      let e = i + sign.length;
      while (e < to && !s.startsWith(sign, e)) {
        // TeX ends a formula that isn't closed with its paragraph.
        if (s[e] === '\n' && /^\n[ \t\r]*\n/.test(s.slice(e, e + 200))) break;
        e += s[e] === '\\' ? 2 : 1;
      }
      if (sign === '$$') this.say(f, ' ', i, i);
      this.read(f, i + sign.length, Math.min(e, to), true, depth + 1);
      if (sign === '$$') this.say(f, ' ', e, e);
      return s.startsWith(sign, e) ? e + sign.length : e;
    }
    if (/\s/.test(c)) {
      let e = i + 1;
      while (e < to && /\s/.test(s[e])) e++;
      const raw = f.raw.slice(i, e);
      if (!math && /\n[ \t\r]*\n/.test(raw)) this.broken(f, i);
      // A percent sign right behind a word takes the line's end with it.
      else if (raw[0] !== '%') this.say(f, ' ', i, e);
      return e;
    }
    if (c === '#') {
      const a = f.args[Number(s[i + 1]) - 1];
      if (a) this.read(a.frame, a.from, a.to, math, depth + 1);
      return i + (/\d/.test(s[i + 1] ?? '') ? 2 : 1);
    }
    if (c === '{' || c === '}' || (math && (c === '^' || c === '_'))) {
      if (c === '}' && s[i + 1] === '{') this.say(f, ' ', i, i + 1);
      return i + 1;
    }
    const two = s.slice(i, i + 2);
    let size = String.fromCodePoint(s.codePointAt(i)!).length;
    let out = s.slice(i, i + size);
    if (c === '~' || c === '&') out = ' ';
    else if (!math && c === '-' && two === '--') [out, size] = s[i + 2] === '-' ? ['—', 3] : ['–', 2];
    else if (!math && two === '``') [out, size] = ['“', 2];
    else if (!math && two === "''") [out, size] = ['”', 2];
    else if (!math && c === '`') out = '‘';
    else if (c === "'") out = math ? '′' : '’';
    this.say(f, out, i, i + size);
    return i + size;
  }

  private command(f: Frame, i: number, to: number, math: boolean, depth: number): number {
    const { s, raw } = f;
    const m = /^\\([A-Za-z@]+)\*?/.exec(s.slice(i, i + 80));
    this.left--;
    if (!m) {
      const sign = s[i + 1] ?? '';
      if (sign === '(' || sign === '[') {
        const at = s.indexOf(sign === '(' ? '\\)' : '\\]', i + 2);
        const end = at < 0 ? to : Math.min(at, to);
        if (sign === '[') this.say(f, ' ', i, i);
        this.read(f, i + 2, end, true, depth + 1);
        if (sign === '[') this.say(f, ' ', end, end);
        return end + 2;
      }
      if (!math && ACCENTS[sign]) return this.accent(f, sign, i, i + 2, to);
      if (sign === '\\') {
        this.say(f, ' ', i, i + 2);
        return this.pass(f, s[i + 2] === '*' ? i + 3 : i + 2, 0);
      }
      if (/[%&$#_{}|]/.test(sign)) this.say(f, sign, i, i + 2);
      else if (/[\s,;:>]/.test(sign)) this.say(f, ' ', i, i + 2);
      return i + 2;
    }
    const name = m[1];
    let p = i + m[0].length;
    if (name === 'begin' || name === 'end') return this.environment(f, name === 'begin', i, p, to, math, depth);

    const macro = Object.hasOwn(this.facts.macros, name) ? this.facts.macros[name] : null;
    if (macro && depth < 20) return this.expand(f, macro, i, p, to, math, depth);
    if (!math && name.length === 1 && ACCENTS[name]) return this.accent(f, name, i, p, to);
    if (Object.hasOwn(LETTERS, name) || Object.hasOwn(SIGNS, name)) {
      const out = LETTERS[name] ?? SIGNS[name];
      if (out === '\n') this.broken(f, i);
      else this.say(f, out, i, p);
      if (/^\s$/.test(s[p] ?? '') && s[p + 1] !== '\n') return p + 1;
      return p;
    }
    if (/^(url|nolinkurl|path)$/.test(name)) {
      const end = s[p] === '{' ? closeOf(s, p) : -1;
      if (end < 0) return p;
      for (let k = p + 1; k < end - 1; k++) this.say(f, raw[k], k, k + 1);
      return end;
    }
    if (/^(verb|lstinline|mintinline)$/.test(name)) {
      if (name === 'mintinline') p = this.pass(f, p, 1);
      else if (s[p] === '[') p = this.pass(f, p, 0);
      const shut = raw[p] === '{' ? '}' : raw[p];
      const end = raw.indexOf(shut, p + 1);
      if (end < 0) return p;
      for (let k = p + 1; k < end; k++) this.say(f, raw[k], k, k + 1);
      return end + 1;
    }
    if (/^(footnote|footnotetext|thanks|sidenote|marginpar|marginnote|todo)$/.test(name)) {
      p = this.pass(f, p, 0);
      const a = this.arg(f, p, to);
      this.unknown(f, i, a?.[2] ?? p);
      if (!a) return p;
      if (this.asides.length < 5000) this.asides.push([f, a[0], a[1]]);
      return a[2];
    }
    if (name === 'footnotemark') {
      this.unknown(f, i, p);
      return this.pass(f, p, 0);
    }
    // In an exam, a part is a question and has no title.
    if (name === 'part' && /^\s+[^\s{[]/.test(s.slice(p, p + 40))) {
      this.broken(f, i);
      this.unknown(f, i, p);
      return p;
    }
    if (/^(sub)?caption(of)?$/.test(name) || (HEADERS.has(name) && !math)) {
      p = this.pass(f, p, name === 'captionof' ? 1 : 0);
      const a = this.arg(f, p, to);
      this.broken(f, i);
      this.unknown(f, i, p);
      if (!a) return p;
      this.read(f, a[0], a[1], false, depth + 1);
      this.broken(f, a[2]);
      return a[2];
    }
    if (name === 'item') {
      this.broken(f, i);
      this.unknown(f, i, p);
      if (s[p] === '<') p = s.indexOf('>', p) + 1 || p;
      let q = p;
      while (s[q] === ' ') q++;
      const end = s[q] === '[' ? closeOf(s, q) : -1;
      if (end < 0) return p;
      this.read(f, q + 1, end - 1, false, depth + 1);
      this.say(f, ' ', end, end);
      return end;
    }
    if (/^(eq|page|auto|name|c|C|v|V|sub|f|labelc)?refs?$|^[cC](page)?refrange$|^[cC]pageref$/.test(name)) {
      const a = this.arg(f, p, to);
      if (!a) return p;
      const paren = name === 'eqref' ? ['(', ')'] : ['', ''];
      this.say(f, paren[0], i, a[2], true);
      this.made(f, /page/.test(name) ? '' : s.slice(a[0], a[1]), this.facts.refs, i, a[2]);
      this.say(f, paren[1], i, a[2], true);
      return a[2];
    }
    if (/cite/i.test(name) && !/^(nocite|setcitestyle|citestyle|DeclareCite|defcite)/.test(name)) {
      const options: [number, number][] = [];
      while (s[p] === '[') {
        const end = closeOf(s, p);
        if (end < 0) break;
        options.push([p + 1, end - 1]);
        p = end;
      }
      const a = this.arg(f, p, to);
      if (!a || s[a[0] - 1] !== '{') return p;
      const before = options.length > 1 ? options[0] : null;
      const after = options.at(-1);
      const [open, shut] = /^\d/.test(this.facts.cites?.get(s.slice(a[0], a[1]).split(',')[0].trim()) ?? '') ? ['[', ']'] : ['', ''];
      this.say(f, open, i, a[2], true);
      if (before && before[1] > before[0]) (this.read(f, before[0], before[1], false, depth + 1), this.say(f, ' ', i, i));
      this.made(f, s.slice(a[0], a[1]), this.facts.cites, i, a[2]);
      if (after && after[1] > after[0]) (this.say(f, ', ', i, a[2], true), this.read(f, after[0], after[1], false, depth + 1));
      this.say(f, shut, i, a[2], true);
      this.unknown(f, i, a[2]);
      return a[2];
    }
    if (
      /^(SI|qty|SIrange|qtyrange|SIlist|si|unit|today|number|value|arabic|roman|gls|Gls|glspl|Glspl|acrshort|acrlong|acrfull|ac|acp|acs|acl|acf|cnum|numberwithin)$/.test(
        name,
      )
    ) {
      // Units, acronyms and counters come out as something else.
      p = this.pass(f, p, 0);
      const count = /range$/.test(name) ? 2 : /^(SI|qty)$/.test(name) ? 1 : 0;
      for (let k = 0; k < count; k++) {
        const a = this.arg(f, p, to);
        if (!a) return p;
        this.read(f, a[0], a[1], true, depth + 1);
        this.say(f, ' ', a[2], a[2]);
        p = a[2];
      }
      const end = name === 'today' ? p : this.pass(f, p, 1);
      this.unknown(f, i, end);
      return end;
    }
    if (/^(text|textrm|textit|textbf|mbox|hbox|intertext|shortintertext|textnormal)$/.test(name) && math) {
      const a = this.arg(f, p, to);
      if (!a) return p;
      this.read(f, a[0], a[1], false, depth + 1);
      return a[2];
    }
    if (/^(re|provide)?newcommand$|^(DeclareRobustCommand|def|gdef|edef|let)$|command$/.test(name)) {
      // The name can come without braces.
      const named = /^\s*\\[A-Za-z@]+/.exec(s.slice(p, p + 80));
      if (name === 'let')
        return p + (named?.[0].length ?? 0) + (/^\s*=?\s*(\\[A-Za-z@]+|[^\s\\])/.exec(s.slice(p + (named?.[0].length ?? 0), p + 160))?.[0].length ?? 0);
      if (!named) return this.pass(f, p, 2);
      const brace = s.indexOf('{', p + named[0].length);
      const end = brace < 0 || brace > p + 200 ? -1 : closeOf(s, brace);
      return end < 0 ? p + named[0].length : end;
    }
    if (!math && (NAMES[name] !== undefined || !/^(text[a-z]{2}|emph|underline|textnormal|mbox)$/.test(name)) && s[p] === '{') {
      // Most commands that aren't fonts stand between two words.
      if (
        !/^(textcolor|color|colorbox|ensuremath|enquote|uline|sout|hl|textsuperscript|textsubscript|MakeUppercase|MakeLowercase|uppercase|lowercase)$/.test(
          name,
        )
      )
        this.say(f, ' ', i, i);
    }
    if (/^(input|include|subfile|maketitle|tableofcontents|bibliography|printbibliography|newpage|clearpage|cleardoublepage|pagebreak)$/.test(name))
      this.broken(f, i);
    const names = Object.hasOwn(PASSED, name) ? PASSED[name] : 0;
    const spaces = /^[ \t]+/.exec(s.slice(p, p + 40))?.[0].length ?? 0;
    return names || s[p] === '['
      ? this.pass(f, p, names, !math || /^(sqrt|xrightarrow|xleftarrow|includegraphics)$/.test(name))
      : s[p + spaces] === '{'
        ? p
        : p + spaces;
  }

  private accent(f: Frame, sign: string, i: number, p: number, to: number): number {
    const a = this.arg(f, p, to);
    if (!a) return p;
    const inner = f.s.slice(a[0], a[1]).trim();
    const base = inner === '\\i' ? 'i' : inner === '\\j' ? 'j' : (inner[0] === '\\' && LETTERS[inner.slice(1)]) || inner;
    const [first, ...rest] = [...base];
    if (!first || first === '\\') return a[2];
    this.say(f, (first + ACCENTS[sign]).normalize('NFC') + rest.join(''), i, a[2]);
    return a[2];
  }

  private expand(f: Frame, macro: Macro, i: number, p: number, to: number, math: boolean, depth: number): number {
    const args: Frame['args'] = [];
    const own = (s: string): Frame => ({ s, raw: s, place: f.place ?? [i, p], args: [] });
    if (macro.first !== null) {
      const end = f.s[p] === '[' ? closeOf(f.s, p) : -1;
      if (end > 0) args.push({ frame: f, from: p + 1, to: end - 1 });
      else args.push({ frame: own(macro.first), from: 0, to: macro.first.length });
      if (end > 0) p = end;
    }
    while (args.length < macro.args) {
      const a = this.arg(f, p, to);
      if (!a) break;
      args.push({ frame: f, from: a[0], to: a[1] });
      p = a[2];
    }
    if (macro.args === 0) while (f.s[p] === ' ') p++;
    const inside = own(macro.body);
    inside.place = f.place ?? [i, p];
    inside.args = args;
    this.left -= 5;
    this.read(inside, 0, macro.body.length, math, depth + 2);
    return p;
  }

  private environment(f: Frame, begin: boolean, i: number, p: number, to: number, math: boolean, depth: number): number {
    const { s, raw } = f;
    const shut = s[p] === '{' ? closeOf(s, p, 300) : -1;
    if (shut < 0) return p;
    const full = s.slice(p + 1, shut - 1);
    const env = full.replace(/\*$/, '');
    if (!begin) {
      if (STATEMENT.test(env)) this.unknown(f, i, shut);
      if (math) this.say(f, ' ', i, i);
      else this.broken(f, i);
      return shut;
    }
    const ends = () => {
      const at = s.indexOf(`\\end{${full}}`, shut);
      return at < 0 ? to : Math.min(at, to);
    };
    const past = (end: number) => Math.min(to, end + full.length + 6);
    if (FORMULAS.has(env)) {
      const end = ends();
      this.say(f, ' ', i, i);
      this.read(f, full in TABLES ? this.pass(f, shut, TABLES[full], false) : shut, end, true, depth + 1);
      this.unknown(f, end, end);
      this.say(f, ' ', end, end);
      return past(end);
    }
    if (AS_TYPED.test(full)) {
      const end = ends();
      const start = env === 'minted' ? this.pass(f, shut, 1) : this.pass(f, shut, 0);
      this.broken(f, i);
      for (let k = start; k < end; k++) this.say(f, raw[k], k, k + 1);
      this.broken(f, end);
      return past(end);
    }
    if (DRAWN.has(env)) {
      this.unknown(f, i, past(ends()));
      return past(ends());
    }
    if (FLOATS.has(env)) {
      const end = ends();
      if (depth < 20 && this.asides.length < 5000) this.asides.push([f, this.pass(f, shut, FLOAT_ARGS[env] ?? 0), end]);
      return past(end);
    }
    if (!math) this.broken(f, i);
    if (
      STATEMENT.test(env) ||
      (s[shut] === '[' &&
        !/=/.test(s.slice(shut, shut + 60)) &&
        !/^(itemize|enumerate|description|tabular|array|minipage|multicols|frame|aligned|split|gathered)/.test(env))
    ) {
      this.unknown(f, i, shut);
      const end = s[shut] === '[' ? closeOf(s, shut) : -1;
      if (end < 0) return shut;
      this.read(f, shut + 1, end - 1, false, depth + 1);
      this.say(f, '\n', end, end);
      return end;
    }
    let at = this.pass(f, shut, TABLES[full] ?? SETTINGS[env] ?? 0);
    if (env === 'frame' && s[at] === '{') {
      const end = closeOf(s, at);
      if (end < 0) return at;
      this.read(f, at + 1, end - 1, false, depth + 1);
      this.broken(f, end);
      at = end;
    }
    return at;
  }
}

/** Runs something with pauses in one go. */
export const finish = <T>(steps: Generator<void, T>): T => {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
};

/** Reads a file the way TeX would print it. */
export const flowOf = (src: string, facts: Facts): Flow => finish(flowing(src, facts));

/** The same with pauses, since a long file takes a while. */
export function* flowing(src: string, facts: Facts): Generator<void, Flow> {
  const s = mask(src);
  const f: Frame = { s, raw: src, place: null, args: [] };
  const r = new Reader(facts);
  const begin = s.indexOf('\\begin{document}');
  const end = s.lastIndexOf('\\end{document}');
  let start = 0;
  if (begin >= 0) {
    // Of what comes before the text, the title page shows a few things.
    for (const m of s.slice(0, begin).matchAll(TITLE)) {
      const at = m.index + m[0].length;
      const shut = closeOf(s, at, 200_000);
      if (shut < 0) continue;
      r.read(f, at, shut, false, 1);
      r.read({ s: '\n\n', raw: '\n\n', place: [shut, shut], args: [] }, 0, 2, false, 1);
      r.flush();
    }
    start = begin + 16;
  }
  yield* r.reading(f, start, end > start ? end : s.length);
  r.flush();
  return { text: r.out.join(''), from: r.from, to: r.to, soft: r.soft, gap: r.gap, aside: r.aside };
}

/** The macros that these files define. */
export function macrosIn(sources: string[]): Record<string, Macro> {
  const out: Record<string, Macro> = {};
  let count = 0;
  for (const src of sources) {
    const s = mask(src);
    const defined =
      /\\(?:(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))\s*(?:\[(\d)\])?\s*(\[[^\]]{0,200}\])?\s*(?=\{)|(?:def|gdef)\s*\\([A-Za-z@]+)((?:#\d)*)\s*(?=\{)|DeclareMathOperator\*?\s*\{\s*\\([A-Za-z]+)\s*\}\s*(?=\{))/g;
    for (const m of s.matchAll(defined)) {
      if (++count > 3000) return out;
      const at = m.index + m[0].length;
      const end = closeOf(s, at);
      const name = m[1] ?? m[2] ?? m[5] ?? m[7];
      // Fonts and settings that a class changes read better as what they are.
      if (end < 0 || /^(the|maketitle|section|subsection|footnote|emph|item|label|ref|cite|caption|abstract)/.test(name)) continue;
      const args = m[5] ? m[6].length / 2 : Number(m[3] ?? 0);
      out[name] = { args, first: args && m[4] ? m[4].slice(1, -1) : null, body: s.slice(at + 1, end - 1) };
    }
  }
  return out;
}

// ---------------------------------------------------------------- comparing
const SAME: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ȷ: 'j', ħ: 'h', ϕ: 'φ', ϵ: 'ε', ς: 'σ' };
// Fonts made of dots don't say which letters they hold, and their ligatures come as these codes.
'ff fi fl ffi ffl'.split(' ').forEach((s, i) => (SAME[String.fromCharCode(0x1b + i)] = s));
const folded = new Map<string, string>();
/** The letters and digits that count when two texts are compared: no case, no accents, no ligatures, no signs, no spaces. */
function foldChar(c: string): string {
  let f = folded.get(c);
  if (f === undefined) {
    f = [...c.normalize('NFKD').toLowerCase()].map((x) => SAME[x] ?? (/[\p{L}\p{N}]/u.test(x) ? x : '')).join('');
    if (folded.size > 20_000) folded.clear();
    folded.set(c, f);
  }
  return f;
}
export const foldText = (s: string) => [...s].map(foldChar).join('');

export interface Index {
  flow: Flow;
  /** Only letters and digits. */
  key: string;
  /** For each of them the character of the flow. */
  at: number[];
  soft: Uint8Array;
  /** What unknown thing stands before it, one more than there are letters, and whether a word starts here. */
  gap: Flow['gap'];
  start: Uint8Array;
}

export const indexOf = (flow: Flow): Index => finish(indexing(flow));

/** Makes the index with pauses. */
export function* indexing(flow: Flow): Generator<void, Index> {
  const { text } = flow;
  const parts: string[] = [];
  const at: number[] = [];
  const soft: number[] = [];
  const gap: Flow['gap'] = [];
  const start: number[] = [];
  let open: Flow['gap'][number] = null;
  let fresh = true;
  for (let i = 0; i < text.length;) {
    const c = String.fromCodePoint(text.codePointAt(i)!);
    const f = foldChar(c);
    const g = flow.gap[i];
    if (g) open = open ? [Math.min(open[0], g[0]), Math.max(open[1], g[1])] : g;
    if (!f) fresh = true;
    for (let k = 0; k < f.length; k++) {
      parts.push(f[k]);
      at.push(i);
      soft.push(flow.soft[i] ? 1 : 0);
      gap.push(open);
      start.push(fresh ? 1 : 0);
      open = null;
      fresh = false;
    }
    if (i % 32768 > (i + c.length) % 32768) yield;
    i += c.length;
  }
  gap.push(open);
  return { flow, key: parts.join(''), at, soft: Uint8Array.from(soft), gap, start: Uint8Array.from(start) };
}

export interface Wanted {
  quote: string;
  before?: string;
  after?: string;
  /** About where in the source it should be. */
  near?: number | null;
  /** How far away in the source a few letters may still be the ones. */
  reach?: number;
  /** Only the very same letters. */
  same?: boolean;
}
export interface Match {
  from: number;
  to: number;
  /** 1 for the very words, less when some of them differ. */
  sure: number;
  /** Words at one end of what was selected stand somewhere else in the source, behind a figure for example. */
  part?: boolean;
  /** How many letters beside the words are the same as those beside them on the page, up to 40 on each side. */
  around: number;
  /** How far from the place it should be, as far as that is known. */
  far: number | null;
  /** Starts and ends with a whole word. */
  apart: boolean;
  /** Whether the same letters stand anywhere else in the text. */
  only: boolean;
}

const common = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};
const turned = (s: string) => [...s].reverse().join('');

/** Finds words that someone selected on the page. The words around them and the place they came from settle which ones, when they occur more than once. */
export function locate(ix: Index, want: Wanted): Match | null {
  const { key, at, flow } = ix;
  const quote = foldText(want.quote).slice(0, 20_000);
  if (!quote) return null;
  const near = want.near ?? null;
  const offset = (k: number) => flow.from[at[k]];
  let seen = 0;
  const range = (a: number, b: number, sure: number): Match => {
    let [from, to] = [Infinity, 0];
    for (let k = a; k < b; k++) {
      from = Math.min(from, flow.from[at[k]]);
      to = Math.max(to, flow.to[at[k]]);
    }
    // A bracket in front and the signs behind the last word are part of what was selected.
    const [open, shut] = [/^[\p{P}\p{S}]+/u.exec(want.quote.trim())?.[0] ?? '', /[\p{P}\p{S}]+$/u.exec(want.quote.trim())?.[0] ?? ''];
    if (key[a] === quote[0]) for (let i = at[a] - 1, k = open.length - 1; k >= 0 && flow.text[i] === open[k]; i--, k--) from = Math.min(from, flow.from[i]);
    if (key[b - 1] === quote.at(-1)) for (let i = at[b - 1] + 1, k = 0; k < shut.length && flow.text[i] === shut[k]; i++, k++) to = Math.max(to, flow.to[i]);
    // A number at either end belongs to what TeX made it from.
    const [first, last] = [ix.gap[a], ix.gap[b]];
    if (first && key[a] !== quote[0] && from - first[0] < 300) from = Math.min(from, first[0]);
    if (last && key[b - 1] !== quote.at(-1) && last[1] - to < 300) to = Math.max(to, last[1]);
    return {
      ...{ from, to, sure, around: around(a, b), far: near === null ? null : Math.abs(offset(a) - near), only: seen === 1 },
      ...{ apart: !!ix.start[a] && (b === key.length || !!ix.start[b]) },
      ...(sure < 1 && lacksEnd(quote, key.slice(a, b)) && { part: true }),
    };
  };
  const before = turned(foldText((want.before ?? '').slice(-160)));
  const after = foldText((want.after ?? '').slice(0, 160));
  const around = (a: number, b: number) =>
    Math.min(40, common(turned(key.slice(Math.max(0, a - 80), a)), before)) + Math.min(40, common(key.slice(b, b + 80), after));

  // The very same letters.
  let best = -1;
  let score = -Infinity;
  for (let k = key.indexOf(quote); k >= 0 && seen < 5000; k = key.indexOf(quote, k + 1), seen++) {
    const end = k + quote.length;
    const words = (ix.start[k] ? 15 : 0) + (end === key.length || ix.start[end] ? 15 : 0);
    const far = near === null ? 0 : Math.min(400, Math.abs(offset(k) - near));
    const mine = around(k, end) * 4 + words - far / 2;
    if (mine > score) [best, score] = [k, mine];
  }
  if (best >= 0) {
    const reach = want.reach ?? 6000;
    // A few letters stand everywhere, so far from the place they prove nothing.
    if (quote.length >= 12 || near === null || Math.abs(offset(best) - near) <= reach || (seen === 1 && quote.length >= 4))
      return range(best, best + quote.length, 1);
  }
  if (quote.length < 4 || want.same) return null;

  // Nearly the same: TeX put numbers in, or a letter in the PDF is not what it looks like.
  let [lo, hi] = [0, key.length];
  if (near !== null) {
    let mid = 0;
    let far = Infinity;
    for (let k = 0; k < key.length; k++) {
      const d = Math.abs(offset(k) - near);
      if (d < far) [mid, far] = [k, d];
    }
    const wide = Math.max(4000, quote.length * 2);
    [lo, hi] = [Math.max(0, mid - wide), Math.min(key.length, mid + wide)];
  }
  const place = (k: number) => (near === null ? 0 : Math.min(400, Math.abs(offset(Math.min(k, key.length - 1)) - near)) / 400);
  // Comparing letter by letter takes its time, so of a long text only the parts that have most in common with the words are looked at.
  const some = quote.slice(0, quote.length <= 300 ? 300 : 160);
  if ((hi - lo) * some.length > 3_000_000) {
    const part = likely(key, some, lo, hi);
    if (!part) return null;
    [lo, hi] = part;
  }
  if (quote.length <= 300) {
    const hit = align(ix, quote, lo, hi, place);
    return hit && hit.cost <= Math.max(1, quote.length * 0.25) ? range(hit.from, hit.to, 1 - hit.cost / quote.length) : null;
  }
  // Of a long passage the two ends are enough.
  const head = align(ix, quote.slice(0, 160), lo, hi, place);
  if (!head || head.cost > 40) return null;
  const tail = align(ix, quote.slice(-160), head.from, Math.min(key.length, head.from + quote.length * 2 + 400), (k) =>
    Math.min(1, Math.abs(k - head.from - quote.length) / quote.length),
  );
  const sure = 1 - (head.cost + (tail?.cost ?? 160)) / 320;
  if (!tail || tail.cost > 40 || tail.to - head.from < quote.length * 0.4) return range(head.from, Math.min(key.length, head.from + quote.length), sure);
  return range(head.from, tail.to, sure);
}

/** Whether the first or the last words are not in the text that was found, which is then clearly shorter. */
function lacksEnd(quote: string, found: string): boolean {
  if (quote.length - found.length < 12) return false;
  const size = Math.min(24, quote.length >> 1);
  const shares = (end: string) => {
    let n = 0;
    for (let i = 0; i + 4 <= end.length; i++) if (found.includes(end.slice(i, i + 4))) n++;
    return n >= (end.length - 3) / 4;
  };
  return !shares(quote.slice(0, size)) || !shares(quote.slice(-size));
}

/** The stretch between `lo` and `hi` that shares most runs of five letters with the words, with room on both sides. */
function likely(key: string, q: string, lo: number, hi: number): [number, number] | null {
  const size = 5;
  // Five letters as one number. Older ones are pushed out at the top.
  const next = (h: number, c: number) => ((h << 5) ^ c) & 0x1ffffff;
  const slot = (h: number) => Math.imul(h, 0x9e3779b1) >>> 16;
  const has = new Uint8Array(1 << 16);
  for (let i = 0, h = 0; i < q.length; i++) if (((h = next(h, q.charCodeAt(i))), i >= size - 1)) has[slot(h)] = 1;
  // Counted over a window as long as the words, which moves along letter by letter.
  const hits = new Uint8Array(hi - lo);
  let [best, most, count] = [0, 0, 0];
  for (let i = lo, h = 0; i < hi; i++) {
    h = next(h, key.charCodeAt(i));
    const k = i - lo;
    if (k >= size - 1 && has[slot(h)]) count += hits[k] = 1;
    if (k >= q.length) count -= hits[k - q.length];
    if (count > most) [best, most] = [k, count];
  }
  const room = Math.max(64, q.length);
  return most ? [Math.max(lo, lo + best - q.length - room), Math.min(hi, lo + best + room)] : null;
}

/** The part of the source between `lo` and `hi` that is most like the words, letter by letter. */
function align(ix: Index, q: string, lo: number, hi: number, place: (k: number) => number): { from: number; to: number; cost: number } | null {
  const n = hi - lo;
  if (n <= 0) return null;
  let cost = new Float32Array(n + 1);
  let next = new Float32Array(n + 1);
  let from = new Int32Array(n + 1);
  let nextFrom = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) from[j] = j;
  const { key, soft, gap } = ix;
  // What a digit costs that the page has and the source doesn't. Where TeX puts something in it is next to nothing, and a letter costs more.
  const extra = new Float32Array(n + 1);
  for (let j = 0; j <= n; j++) extra[j] = gap[lo + j] || soft[lo + j] || (j > 0 && soft[lo + j - 1]) ? 0.05 : 1;
  for (let i = 1; i <= q.length; i++) {
    const c = q.charCodeAt(i - 1);
    const letter = c > 57;
    next[0] = cost[0] + (letter ? Math.max(0.3, extra[0]) : extra[0]);
    nextFrom[0] = 0;
    for (let j = 1; j <= n; j++) {
      const k = lo + j - 1;
      let best = cost[j - 1] + (key.charCodeAt(k) === c ? 0 : 1);
      let start = from[j - 1];
      const more = cost[j] + (letter && extra[j] < 0.3 ? 0.3 : extra[j]);
      if (more < best) [best, start] = [more, from[j]];
      const skip = next[j - 1] + (soft[k] ? 0.05 : 1);
      if (skip < best) [best, start] = [skip, nextFrom[j - 1]];
      next[j] = best;
      nextFrom[j] = start;
    }
    [cost, next] = [next, cost];
    [from, nextFrom] = [nextFrom, from];
  }
  let end = -1;
  let least = Infinity;
  for (let j = 1; j <= n; j++) {
    if (from[j] >= j || cost[j] >= least) continue;
    const c = cost[j] + place(lo + from[j]) * 2;
    if (c < least) [end, least] = [j, c];
  }
  return end < 0 ? null : { from: lo + from[end], to: lo + end, cost: cost[end] };
}

// ---------------------------------------------------------------- source to words
/** Where each line of a text starts, to turn places into lines without reading all of it again. */
export class Lines {
  readonly starts: number[] = [0];
  constructor(readonly text: string) {
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) this.starts.push(i + 1);
  }
  /** The line that holds a place, counted from 1. */
  at(pos: number): number {
    return firstWhere(this.starts.length, (k) => this.starts[k] > pos) || 1;
  }
  start(line: number): number {
    return line > this.starts.length ? this.text.length : this.starts[Math.max(1, line) - 1];
  }
  end(line: number): number {
    return line < this.starts.length ? this.starts[line] - 1 : this.text.length;
  }
}

/** The first number from 0 that passes, when all after it pass too. */
function firstWhere(size: number, passes: (k: number) => boolean): number {
  let [lo, hi] = [0, size];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (passes(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The way from the source to its characters. Footnotes and floats come later than they stand, so the order there is not the order here. */
interface Ways {
  /** The characters in the order of the source, and how far the source of any up to there reaches. */
  order: Uint32Array;
  reach: Uint32Array;
  /** The furthest place in the source up to each character. */
  most: Uint32Array;
}
const ways = new WeakMap<Flow, Ways>();
/** Works them out once for each file. */
export function waysOf(flow: Flow): Ways {
  const known = ways.get(flow);
  if (known) return known;
  const n = flow.from.length;
  let size = 0;
  const most = new Uint32Array(n);
  for (let i = 0; i < n; i++) most[i] = size = Math.max(size, flow.from[i]);
  // Counted into place, since there are as many characters as letters in the file.
  const count = new Uint32Array(size + 2);
  for (let i = 0; i < n; i++) count[flow.from[i] + 1]++;
  for (let p = 0; p <= size; p++) count[p + 1] += count[p];
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[count[flow.from[i]]++] = i;
  const reach = new Uint32Array(n);
  for (let k = 0, far = 0; k < n; k++) reach[k] = far = Math.max(far, flow.to[order[k]]);
  const made = { order, reach, most };
  ways.set(flow, made);
  return made;
}

/** The characters that a piece of source made, in the order of the page. With `starting` only those whose source starts in it. */
function charsOf(flow: Flow, from: number, to: number, starting = false): number[] {
  const { order, reach } = waysOf(flow);
  const out: number[] = [];
  for (let k = firstWhere(order.length, (x) => (starting ? flow.from[order[x]] >= from : reach[x] > from)); k < order.length; k++) {
    const i = order[k];
    if (flow.from[i] >= to) break;
    if (starting || flow.to[i] > from) out.push(i);
  }
  return out.sort((a, b) => a - b);
}

/** The characters of the flow that a piece of source made, as the longest stretch without a hole. */
export function unitsIn(flow: Flow, from: number, to: number): [number, number] | null {
  let chars = charsOf(flow, from, to);
  // Of words with a footnote in the middle, the footnote isn't meant.
  const text = flow.aside && chars.some((i) => flow.aside![i]) ? chars.filter((i) => !flow.aside![i]) : [];
  if (text.some((i) => /\S/.test(flow.text[i]))) chars = text;
  let best: [number, number] | null = null;
  for (let a = 0, b = 1; a < chars.length; a = b++) {
    while (b < chars.length && chars[b] === chars[b - 1] + 1) b++;
    if (!best || b - a > best[1] - best[0]) best = [chars[a], chars[b - 1] + 1];
  }
  return best;
}
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A piece of source as it reads on the page. */
export function readable(flow: Flow, from: number, to: number): string {
  const u = unitsIn(flow, from, to);
  return u ? tidy(flow.text.slice(u[0], u[1])) : '';
}

/** The words next to a place where something was taken out, and how many of their letters stand before it. */
export function wordsAt(flow: Flow, pos: number): { words: string; before: number } {
  const { most } = waysOf(flow);
  let i = firstWhere(most.length, (k) => most[k] >= pos);
  while (i < most.length && (flow.from[i] < pos || flow.text[i] === '\n')) i++;
  const line = [flow.text.lastIndexOf('\n', i - 1) + 1, flow.text.indexOf('\n', i)];
  if (line[1] < 0) line[1] = flow.text.length;
  let [a, b] = [i, i];
  // A word on each side, and more when they are short.
  for (let n = 0; n < 6 && (n < 1 || foldText(flow.text.slice(a, b)).length < 8); n++) {
    while (a > line[0] && flow.text[a - 1] === ' ') a--;
    while (a > line[0] && flow.text[a - 1] !== ' ') a--;
    while (b < line[1] && flow.text[b] === ' ') b++;
    while (b < line[1] && flow.text[b] !== ' ') b++;
  }
  return { words: tidy(flow.text.slice(a, b)), before: foldText(flow.text.slice(a, i)).length };
}

// ---------------------------------------------------------------- places the way the PDF knows them
/** Where words start among the characters that one line of source made. */
function wordsOfLine(flow: Flow, from: number, to: number): number[] {
  const starts: number[] = [];
  let last = -2;
  for (const i of charsOf(flow, from, to, true)) {
    if (/\s/.test(flow.text[i])) continue;
    if (last !== i - 1) starts.push(i);
    last = i;
  }
  return starts;
}

/** The place in the source that a line, and how far into it by words, stand for. */
export function offsetOf(flow: Flow, lines: Lines, line: number, part = 0.5): number {
  const [from, to] = [lines.start(line), lines.end(line)];
  const words = wordsOfLine(flow, from, to);
  return words.length ? flow.from[words[Math.min(words.length - 1, Math.floor(part * words.length))]] : Math.round(from + (to - from) * part);
}

/** A place in the source as a line, and how far into it by words. */
export function spotOf(flow: Flow, lines: Lines, pos: number): Spot {
  const line = lines.at(pos);
  const words = wordsOfLine(flow, lines.start(line), lines.end(line));
  if (!words.length) return { line, part: 0, words: 0 };
  // Footnotes come after the text, so this can't stop at the first word that starts later.
  const at = words.reduce((a, i, n) => (flow.from[i] <= pos && (a < 0 || flow.from[i] >= flow.from[words[a]]) ? n : a), -1);
  return { line, part: Math.max(0, at) / words.length, words: words.length };
}
