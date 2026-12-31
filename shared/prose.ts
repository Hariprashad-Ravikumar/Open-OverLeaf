import { closeOf, mask } from './latex.js';
import { flowOf, macrosIn, type Macro } from './pagetext.js';
import { FORMULAS } from './words.js';

/** What a grammar checker should read of some LaTeX, with the place in the source behind every letter. */
export interface Prose {
  /** One paragraph, heading or list item on each line. */
  text: string;
  /** For every character of `text`, the source that made it. */
  from: number[];
  to: number[];
  /** Ranges of `text` that stand for a formula, a reference or some code. */
  holes: [number, number][];
  /** Where in `text` a citation stands. */
  cites: number[];
  /** Characters that came out of a macro or have something hidden in them, so nothing may be changed there. */
  hard: Uint8Array;
}

/** Stands for a formula, a reference or code. It reads as a singular noun, so "where $x$ is" keeps its grammar. */
export const HOLE = 'Zed';

interface Range {
  from: number;
  to: number;
  /** A word stands for it. Without one the text goes on as if it weren't there. */
  hole: boolean;
}

/**
 * Nothing in these environments is a sentence: tables, pictures, code. New packages bring new names, and most of them
 * say what they are, like "NiceTabular", "pythoncode" and "tcblisting".
 */
const NOT_PROSE =
  /^(?:\w*(?:tabu|tblr|tabbing|nicearray|nicematrix|deluxetable|longtable)\w*|\w*(?:tikz|pgf|circuitikz)[\w-]*|(?:ps)?picture|psgraph|pspicture|(?:semilogx|semilogy|loglog|polar|ternary)?axis|groupplot|\w*(?:code|listing|verbatim|minted|console)\w*|array|forest|overpic|asy|asydef|xy|scope|prooftree|fmffile|feynman|sage(?:block|silent)|py(?:block|sub)|lua|alltt|program|highlighting|shaded|kframe|knitrout|s(?:input|output|chunk)|thebibliography|algorithmic|algpseudocode|keywords?|ieeekeywords|ccsxml|filecontents|otherlanguage|comment)\*?$/i;
/** What stands in these is no LaTeX, so a "\\begin" in them begins nothing. */
const AS_TYPED = /code|listing|verbatim|minted|console|alltt|comment|filecontents/i;
/** In these only the caption is a sentence. */
const CODE_FLOAT = /^(?:algorithm|algorithm2e|procedure|listing|lstfloat|codefloat|program)\*?$/;
/** Names, addresses and settings. The text goes on behind them. */
const LEFT_OUT =
  /^(author|date|affiliation|affil|address|email|ead|inst|institute|institution|orcid|orcidlink|keywords|pacs|preprint|title(?:running)?short|(?:title|author)running|toctitle|tocauthor|IEEEauthorblock[NA]|bibitem|ccsdesc|acmConference|cortext|fntext|tnotetext|pgfplotsset|tikzset|foreignlanguage|markboth|markright|hypersetup|todo|listoftodos|newacronym|DeclareAcronym|acrodef|newglossaryentry|nomenclature|glsadd|special|epsfig|psfig|epsfbox|epsffile|[vV]erbatim[iI]nput|lstinputlisting|inputminted|input\w*code|includesvg|includestandalone|includemedia|pgfimage|fontfamily|fontseries|fontshape|colorlet|rowcolors?|cellcolor|columncolor|arrayrulecolor|pagecolor|pdfbookmark|belowpdfbookmark|currentpdfbookmark|externaldocument|externalcitedocument|DeclareUnicodeCharacter|DeclareGraphics(?:Extensions|Rule)|DeclareSIUnit|[cC]refname|newcolumntype|newtcolorbox|newtcblisting|tcbset|pgfkeys|usetikzlibrary|usepgfplotslibrary|pgfplotstable\w*|lstdefine(?:style|language)|definecolorset|declaretheorem|titleformat|geometry|import|subimport|bookmark(?:setup)?|sisetup|DTL\w+)$/;
/** Things that are read as one word: code, numbers with units, names out of a glossary. */
const ONE_WORD =
  /^(url|nolinkurl|href|path|verb|lstinline|mintinline|texttt|code|si|unit|SI|qty|num|ang|numrange|numlist|qtyrange|qtylist|SIrange|SIlist|ce|ch|ensuremath|gls|Gls|GLS|glspl|Glspl|acrshort|acrlong|acrfull|ac|Ac|acp|Acp|acs|acl|acf|today|includegraphics)$/;
const ARGS: Record<string, number> = {
  SI: 2,
  qty: 2,
  href: 2,
  numrange: 2,
  qtyrange: 3,
  SIrange: 3,
  qtylist: 2,
  SIlist: 2,
  foreignlanguage: 2,
  markboth: 2,
  newacronym: 3,
  DeclareAcronym: 2,
  acrodef: 2,
  newglossaryentry: 2,
  nomenclature: 2,
  IEEEauthorblockN: 1,
  today: 0,
  listoftodos: 0,
  inputminted: 2,
  colorlet: 2,
  rowcolors: 3,
  pdfbookmark: 2,
  belowpdfbookmark: 2,
  currentpdfbookmark: 2,
  DeclareUnicodeCharacter: 2,
  DeclareGraphicsRule: 4,
  DeclareSIUnit: 2,
  crefname: 3,
  Crefname: 3,
  newcolumntype: 2,
  newtcolorbox: 2,
  newtcblisting: 2,
  lstdefinestyle: 2,
  lstdefinelanguage: 2,
  definecolorset: 4,
  titleformat: 5,
  import: 2,
  subimport: 2,
  tikzset: 1,
};
/** A macro that has one of these in it makes a formula, code or a reference. */
const MAKES_MATH =
  /\$|\\\(|(?<!\\)[_^]|\\(ensuremath|math[a-z]+|operatorname|texttt|tt|ttfamily|url|href|path|SI|si|qty|unit|num|ce|(?:auto|eq|[cC])?ref|[a-zA-Z]*cite[a-z]*|gls)(?![A-Za-z])/;

/** The letters of a typewriter from here to the end of the group, or to other letters. */
const TYPEWRITER = /\\(?:tt|ttfamily)\s*$/;
const OTHER_LETTERS = /^\\(?:rm|rmfamily|normalfont|sf|sffamily|it|sl|sc|bf)(?![A-Za-z])/;

/** Environments for code and tables that a paper makes itself. */
export function codeIn(sources: string[]): Set<string> {
  const out = new Set<string>();
  for (const src of sources) {
    const s = mask(src);
    for (const m of s.matchAll(
      /\\(?:lstnewenvironment|newtcblisting|DeclareTCBListing|DefineVerbatimEnvironment|newverbatim)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g,
    ))
      out.add(m[1]);
    for (const m of s.matchAll(/\\newminted\s*(?:\[([^\]]+)\]\s*)?\{([^{}]+)\}/g)) out.add(m[1] ?? `${m[2]}code`);
    for (const m of s.matchAll(/\\(?:re)?newenvironment\*?\s*\{([^{}]+)\}\s*(?:\[\d\]\s*)?(?:\[[^\]]*\]\s*)?(?=\{)/g)) {
      const at = m.index + m[0].length;
      const inner = /\\begin\s*\{([^}]*)\}/.exec(s.slice(at, Math.max(at, closeOf(s, at))))?.[1];
      if (inner && NOT_PROSE.test(inner)) out.add(m[1]);
    }
  }
  return out;
}

/** An argument that is a setting, a file or a name in a program: "width=3cm", "fig_one", "plot.eps". */
const SETTING = /^\s*(?:[^\s{}]*(?:[_=]|\.[a-z]{2,4}$)[^\s{}]*|[A-Za-z][\w -]*=[^,{}]*(?:,\s*[A-Za-z][\w -]*(?:=[^,{}]*)?)*)\s*$/;

/** The parts of a source that are not prose, in order: formulas, tables, code, names of authors, the preamble. */
export function notProse(src: string, macros: Record<string, Macro> = {}, code: ReadonlySet<string> = new Set()): Range[] {
  const s = mask(src);
  const out: Range[] = [];
  const end = s.lastIndexOf('\\end{document}');
  const stop = end < 0 ? s.length : end;
  let i = 0;
  const body = s.indexOf('\\begin{document}');
  if (body >= 0 && body < stop) out.push({ from: 0, to: (i = body + 16), hole: false });
  const add = (from: number, to: number, hole: boolean) => {
    i = Math.min(Math.max(from + 1, to), s.length);
    out.push({ from, to: i, hole });
  };
  const past = (close: string, from: number) => {
    const at = s.indexOf(close, from);
    return at < 0 ? s.length : at + close.length;
  };
  /** Behind the end of an environment. A table can have tables in its cells. */
  const pastEnd = (env: string, from: number) => {
    let inner = 0;
    for (const m of s.slice(from).matchAll(/\\(begin|end)\s*\{([^{}]*)\}/g)) {
      if (m[2] !== env) continue;
      if (m[1] === 'begin') inner++;
      else if (inner-- === 0) return from + m.index + m[0].length;
    }
    return past(`\\end{${env}}`, from);
  };
  /** Behind `n` arguments in braces, and what stands in square brackets between them. */
  const pass = (p: number, n: number) => {
    for (;;) {
      let q = p;
      while (/\s/.test(s[q] ?? '') && q < p + 200) q++;
      const option = s[p] === '[';
      if (!option && !(s[q] === '{' && n > 0)) return p;
      const shut = closeOf(s, option ? p : q);
      if (shut < 0) return p;
      if (!option) n--;
      p = shut;
    }
  };
  /** Where the group around a place ends, or its letters change. Nothing for one that never ends. */
  const groupEnd = (from: number) => {
    let open = 0;
    for (let k = from; k < stop; k++) {
      if (s[k] === '{') open++;
      else if (s[k] === '}' && open-- === 0) return k;
      else if (s[k] === '\\') {
        const word = s.slice(k, k + 12);
        if (open === 0 && OTHER_LETTERS.test(word)) return k;
        if (/^\\begin(?![A-Za-z])/.test(word)) open++;
        else if (/^\\end(?![A-Za-z])/.test(word) && open-- === 0) return k;
        k++;
      }
    }
    return null;
  };
  while (i < stop) {
    const c = s[i];
    if (c === '$') {
      const sign = s[i + 1] === '$' ? '$$' : '$';
      let e = i + sign.length;
      while (e < s.length && !s.startsWith(sign, e)) {
        // A formula in a line ends with its paragraph, or one dollar sign that is forgotten would hide the rest of the paper.
        if (s[e] === '\n' && /^\n[ \t\r]*\n/.test(s.slice(e, e + 200))) break;
        e += s[e] === '\\' ? 2 : 1;
      }
      add(i, s.startsWith(sign, e) ? e + sign.length : e, true);
      continue;
    }
    if (c !== '\\') {
      i++;
      continue;
    }
    const next = s[i + 1];
    if (next === '(' || next === '[') {
      add(i, past(next === '(' ? '\\)' : '\\]', i + 2), true);
      continue;
    }
    const m = /^\\([A-Za-z@]+)\*?/.exec(s.slice(i, i + 80));
    if (!m) {
      i += 2;
      continue;
    }
    const name = m[1];
    const p = i + m[0].length;
    if (name === 'begin') {
      const env = /^\s*\{([^}]*)\}/.exec(s.slice(p, p + 80))?.[1] ?? '';
      const math = FORMULAS.has(env.replace(/\*$/, ''));
      if (CODE_FLOAT.test(env)) {
        // A listing in a figure of its own: its caption is read, and what stands around it isn't.
        const shut = past(`\\end{${env}}`, p);
        let from = i;
        for (const m of s.slice(p, shut).matchAll(/\\caption\*?\s*(?:\[[^\]]*\]\s*)?(?=\{)/g)) {
          const open = p + m.index + m[0].length;
          const close = closeOf(s, open);
          if (close < 0 || open < from) continue;
          out.push({ from, to: open + 1, hole: false });
          from = close - 1;
        }
        add(from, shut, false);
      } else if (math || NOT_PROSE.test(env) || code.has(env)) add(i, AS_TYPED.test(env) ? past(`\\end{${env}}`, p) : pastEnd(env, p), math);
      else i = p;
    } else if (/^(verb|lstinline|mintinline)$/.test(name)) {
      let q = name === 'mintinline' ? pass(p, 1) : pass(p, 0);
      const shut = src[q] === '{' ? '}' : src[q];
      const at = shut ? src.indexOf(shut, q + 1) : -1;
      q = at < 0 || src.slice(q, at).includes('\n') ? q : at + 1;
      add(i, q, true);
    } else if (TYPEWRITER.test(Object.hasOwn(macros, name) ? macros[name].body : m[0])) {
      const e = groupEnd(p);
      if (e === null) i = p;
      else add(i, e, true);
    } else if (Object.hasOwn(macros, name)) {
      const macro = macros[name];
      if (MAKES_MATH.test(macro.body)) add(i, pass(p, macro.args - (macro.first === null ? 0 : 1)), true);
      else i = p;
    } else if (ONE_WORD.test(name)) add(i, pass(p, ARGS[name] ?? 1), name !== 'includegraphics');
    else if (LEFT_OUT.test(name)) add(i, pass(p, ARGS[name] ?? 1), false);
    else if (name === 'beginpicture') add(i, past('\\endpicture', p), false);
    else if (s[p] === '{' && SETTING.test(s.slice(p + 1, Math.min(p + 400, Math.max(p + 1, closeOf(s, p) - 1))))) add(p, closeOf(s, p), true);
    else i = p;
  }
  if (end >= 0) out.push({ from: end, to: s.length, hole: false });
  return out;
}

/** A citation in front of which one of these stands is a part of the sentence. */
const LEADS = /(?:^|[^\p{L}])(in|by|of|from|also|and|with|to|than|as|following|both|e\.g\.|i\.e\.|cf\.|Refs?\.|references?)[\s(]*$/iu;
const TEXTUAL = /^\\(?:[Cc]itet|[Cc]itealt|[Cc]iteauthor|[Tt]extcites?|textcquote)/;
/** No space comes before these. */
const PAUSE = new Set('.,;:!?)');
const SPACE = /^(?:\s+|~|\\[ ,;]|\\(?:quad|qquad|space|enspace|thinspace)\s?)$/;
/** Anything will do: only the place counts, not the number. */
const some = { get: () => '1' } as unknown as ReadonlyMap<string, string>;

/** Reads LaTeX as prose. `macros` are those of the whole project. */
export function proseOf(src: string, macros: Record<string, Macro> = macrosIn([src]), code: ReadonlySet<string> = codeIn([src])): Prose {
  const flow = flowOf(src, { macros, refs: some, cites: some });
  const gone = notProse(src, macros, code);
  const text: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  const hard: number[] = [];
  const holes: [number, number][] = [];
  const cites: number[] = [];
  const drop = () => (text.pop(), from.pop(), to.pop(), hard.pop());
  const say = (c: string, a: number, b: number, fixed: boolean) => {
    const last = text[text.length - 1];
    if ((c === ' ' || c === '\n') && (last === undefined || last === '\n')) return;
    if (c === ' ' && last === ' ') return;
    // "work \cite{a}." reads as "work." for the checker.
    if (last === ' ' && (c === '\n' || (PAUSE.has(c) && to[to.length - 1] !== a))) drop();
    text.push(c);
    from.push(a);
    to.push(b);
    hard.push(fixed ? 1 : 0);
  };
  const hole = (a: number, b: number) => {
    if (/[\p{L}\p{N}]/u.test(text[text.length - 1] ?? '') && /\s/.test(src[a - 1] ?? '')) say(' ', a, a, true);
    const at = text.length;
    for (const c of HOLE) say(c, a, b, true);
    holes.push([at, text.length]);
  };
  /** A formula on a line of its own, and the full stop that some have at their end. */
  const shown = (r: Range) => {
    say(' ', r.from, r.from, true);
    hole(r.from, r.to);
    const inner = src.slice(Math.max(r.from, r.to - 400), r.to).replace(/(\\end\{[^}]*\}|\\\]|\$\$|\\label\{[^}]*\}|\\(?:nonumber|notag|,|;|\s)|[\s&])+$/g, '');
    if (/[.;]$/.test(inner)) say(inner.at(-1)!, r.to, r.to, true);
    say(' ', r.to, r.to, true);
  };
  const isShown = (r: Range) => /^(\\begin|\\\[|\$\$)/.test(src.slice(r.from, r.from + 6));

  let g = 0;
  /** The range that a place lies in. Places mostly go up, and only notes and floats come later. */
  const rangeAt = (pos: number): Range | null => {
    while (g > 0 && (g === gone.length || gone[g].from > pos)) g--;
    while (g < gone.length && gone[g].to <= pos) g++;
    return g < gone.length && gone[g].from <= pos ? gone[g] : null;
  };
  let done = -1;
  let cited = -1;
  for (let k = 0; k < flow.text.length; k++) {
    const c = flow.text[k];
    const a = flow.from[k];
    const b = flow.to[k];
    // Something that prints what nobody can tell from the source, like \gls{qcd}, stands before this letter.
    const gap = flow.gap[k];
    if (gap && !flow.soft[k])
      for (let r = rangeAt(gap[0]); r && r.from < gap[1]; r = gone[++g] ?? null)
        if (r.hole && r.from !== done && r.to <= a && !/\n\s*\n/.test(src.slice(r.to, Math.min(a, r.to + 2000)))) {
          hole((done = r.from), r.to);
          if (/\s/.test(src[r.to] ?? '')) say(' ', r.to, r.to, true);
        }
    const r = rangeAt(a);
    if (r) {
      if (r.hole && r.from !== done) {
        done = r.from;
        if (isShown(r)) shown(r);
        else {
          hole(r.from, r.to);
          if (/\s/.test(src[r.to] ?? '')) say(' ', r.to, r.to, true);
        }
      }
      if (c === '\n') say('\n', a, b, true);
      continue;
    }
    if (flow.soft[k]) {
      if (a === cited || a === done) continue;
      const source = src.slice(a, Math.min(b, a + 40));
      if (/^\\[A-Za-z]*cite/i.test(source)) {
        cited = a;
        cites.push(text.at(-1) === ' ' ? text.length - 1 : text.length);
        const before = text.slice(-14).join('');
        const starts = /(^|[.!?\n]\s*)$/.test(before) && /^\s*[\p{Ll}(]/u.test(src.slice(b, b + 20));
        if (TEXTUAL.test(source) || starts || LEADS.test(before)) hole(a, b);
      } else hole((done = a), b);
      continue;
    }
    // Nearly every letter stands for itself.
    if (b === a + 1 && src[a] === c && c !== ' ' && c !== '\n' && !PAUSE.has(c)) {
      text.push(c);
      from.push(a);
      to.push(b);
      hard.push(0);
      continue;
    }
    const source = src.slice(a, b);
    // The arguments of one command, like the title of a block and its text, are no sentence together.
    if (c === ' ' && source === '}' && src[b] === '{') {
      say('\n', a, b, true);
      continue;
    }
    const same = (n: number) => flow.from[n] === a && flow.to[n] === b;
    const plain =
      source === c ||
      (c === ' ' ? SPACE.test(source) : b - a <= 12 && !same(k - 1) && !same(k + 1) && !Object.hasOwn(macros, /^\\([A-Za-z@]+)/.exec(source)?.[1] ?? ''));
    say(c, a, b, !plain);
  }
  return { text: text.join(''), from, to, holes, cites, hard: Uint8Array.from(hard) };
}

const LETTER = /[\p{L}\p{N}]/u;
/** The first hole that ends behind a place. */
function holeAfter(p: Prose, pos: number): [number, number] | undefined {
  let [lo, hi] = [0, p.holes.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (p.holes[mid][1] > pos) hi = mid;
    else lo = mid + 1;
  }
  return p.holes[lo];
}

/**
 * Whether a mark on `text` from `a` to `b` may be shown. It must lie in one piece of source and hold no formula.
 * `near` is how many characters away a formula has to be: "an" in "an $n$-body" can't be judged without it.
 */
export function sound(p: Prose, a: number, b: number, near = 2): boolean {
  if (b <= a || a < 0 || b > p.text.length || !LETTER.test(p.text.slice(a, b))) return false;
  const h = holeAfter(p, a - near);
  if (h && h[0] < b + near) return false;
  for (let k = a + 1; k < b; k++) if (p.from[k] < p.from[k - 1]) return false;
  return true;
}

/** Whether the words from `a` to `b` can be replaced in the source without taking anything along that the reader of a mark can't see. */
export function changeable(p: Prose, a: number, b: number): boolean {
  for (let k = a; k < b; k++) if (p.hard[k] || (k > a && p.from[k] !== p.to[k - 1])) return false;
  return b > a;
}

/** The place in the source of a piece of `text`. */
export const placeOf = (p: Prose, a: number, b: number) => ({ from: p.from[a], to: p.to[b - 1] });
