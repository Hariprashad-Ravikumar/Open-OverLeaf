import { HttpError } from './errors.js';
import { closeOf, mask } from './latex.js';

/** How long a paper should be. A limit is a number that it may not go over. */
export interface WordGoal {
  words: number;
  kind: 'goal' | 'limit';
}

/** A goal as someone sent it. Null means none. */
export function readGoal(sent: unknown): WordGoal | null {
  if (sent === null) return null;
  const { words, kind } = sent as WordGoal;
  if (!Number.isInteger(words) || words < 1 || words > 10_000_000) throw new HttpError(400, 'Type a number of words between 1 and 10,000,000.');
  return { words, kind: kind === 'limit' ? 'limit' : 'goal' };
}

export interface WordCount {
  /** In the text itself. */
  words: number;
  headers: number;
  /** In captions and footnotes. */
  captions: number;
  /** Formulas, which are not words. */
  math: number;
}

const list = (s: string) => new Set(s.split(' '));
export const FORMULAS = list('equation align gather multline eqnarray displaymath math alignat flalign subequations dmath');
/** Nothing in these is prose. */
export const SKIPPED = list(
  'tabular tabularx tabulary longtable array tikzpicture pgfpicture picture axis verbatim Verbatim lstlisting minted comment alltt filecontents thebibliography algorithmic algorithm2e forest CCSXML',
);
/** Of these only the caption is read. */
export const FLOATS = list('figure table wrapfigure wraptable sidewaysfigure sidewaystable SCfigure algorithm listing');
/** Environments with arguments that are settings. */
export const SETTINGS: Record<string, number> = {
  minipage: 1,
  multicols: 1,
  letter: 1,
  adjustbox: 1,
  spacing: 1,
  list: 2,
  thebibliography: 1,
  tcolorbox: 0,
  columns: 0,
  column: 1,
};
export const HEADERS = list('title subtitle part chapter section subsection subsubsection paragraph subparagraph addchap addsec frametitle framesubtitle');
const CAPTIONS = list('caption captionof subcaption footnote footnotetext thanks sidenote marginpar');
/** How many arguments of a command are names, sizes and the like. The rest of its arguments are text. */
export const NAMES: Record<string, number> = {};
for (const [n, names] of [
  [
    1,
    'label ref eqref cref Cref autoref pageref vref nameref href url nolinkurl path includegraphics input include subfile usepackage RequirePackage documentclass bibliography bibliographystyle ' +
      'addbibresource nocite pagestyle thispagestyle pagenumbering vspace hspace color textcolor colorbox selectlanguage foreignlanguage hyperref hypertarget hyperlink usetheme usecolortheme ' +
      'phantom hphantom vphantom date author affiliation affil address email institute orcid graphicspath hypersetup captionsetup setlist lstset tikzset sisetup newcounter stepcounter ' +
      'refstepcounter markright textblockcolor column columnwidth raisebox scalebox rotatebox index glsadd ccsdesc received accepted keywordsname bibitem stop pdfbookmark setcitestyle ' +
      'IEEEauthorblockN IEEEauthorblockA tableofcontents si num ang DeclareMathOperator theoremstyle hyphenation includepdf captionof',
  ],
  [
    2,
    'setcounter addtocounter setlength addtolength rule fontsize resizebox definecolor markboth newtheorem SI qty newcommand renewcommand providecommand DeclareRobustCommand addcontentsline titlespacing parbox fcolorbox import',
  ],
  [3, 'newenvironment renewenvironment multicolumn'],
] as [number, string][])
  for (const name of names.split(' ')) NAMES[name] = n;
export const LETTERS: Record<string, string> = {
  ss: 'ß',
  ae: 'æ',
  AE: 'Æ',
  oe: 'œ',
  OE: 'Œ',
  o: 'ø',
  O: 'Ø',
  l: 'ł',
  L: 'Ł',
  aa: 'å',
  AA: 'Å',
  i: 'i',
  j: 'j',
};

const WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+(?:['’\-.,:@/](?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+)*/gu;
export const wordsIn = (plain: string) => plain.match(WORD)?.length ?? 0;

type Bucket = 'words' | 'headers' | 'captions';

/** Counts the words of LaTeX source the way texcount does: no commands, comments, formulas, tables or references. */
export function countWords(src: string): WordCount {
  let s = mask(src);
  const end = s.lastIndexOf('\\end{document}');
  if (end >= 0) s = s.slice(0, end);
  // Of what comes before the text, only the title is read.
  const begin = s.indexOf('\\begin{document}');
  if (begin >= 0 && s.lastIndexOf('\\documentclass', begin) >= 0) {
    const title = /\\title\s*(?:\[[^\]]*\]\s*)?(?=\{)/.exec(s.slice(0, begin));
    const at = title ? title.index + title[0].length : -1;
    const shut = at >= 0 ? closeOf(s, at) : -1;
    s = `${shut > 0 ? `\\title${s.slice(at, shut)}` : ''} ${s.slice(begin + 16)}`;
  }
  const text: Record<Bucket, string[]> = { words: [], headers: [], captions: [] };
  let math = 0;

  const args = (p: number, n: number): number => {
    for (;;) {
      let q = p;
      while (s[q] === ' ' || s[q] === '\n') q++;
      if (s[p] === '[' || (s[q] === '{' && n > 0)) {
        if (s[p] !== '[') n--;
        const to = closeOf(s, s[p] === '[' ? p : q);
        if (to < 0) return q + 1;
        p = to;
      } else return p;
    }
  };
  const past = (close: string, p: number) => {
    const at = s.indexOf(close, p);
    return at < 0 ? s.length : at + close.length;
  };

  /** Reads from `i` to `to`. With `only`, everything but captions is passed over. */
  const read = (i: number, to: number, into: Bucket, only: boolean, depth = 0) => {
    const say = (t: string) => {
      if (!only) text[into].push(t);
    };
    while (i < to) {
      const c = s[i];
      if (c === '$') {
        const mark = s[i + 1] === '$' ? '$$' : '$';
        let e = i + mark.length;
        while (e < to && !s.startsWith(mark, e)) e += s[e] === '\\' ? 2 : 1;
        if (!only) math++;
        say(' ');
        i = e + mark.length;
      } else if (c === '{' || c === '}') {
        // Two arguments side by side are not one word.
        if (c === '}' && s[i + 1] === '{') say(' ');
        i++;
      } else if (c !== '\\') {
        let e = i + 1;
        while (e < to && !/[\\${}~]/.test(s[e])) e++;
        say(c === '~' ? ` ${s.slice(i + 1, e)}` : s.slice(i, e).replace(/--+/g, ' '));
        i = e;
      } else {
        const m = /^\\([A-Za-z@]+)\*?/.exec(s.slice(i, i + 60));
        if (!m) {
          const sign = s[i + 1];
          if (sign === '(' || sign === '[') {
            if (!only) math++;
            say(' ');
            i = past(sign === '(' ? '\\)' : '\\]', i + 2);
          } else {
            // An accent joins its letter, \- joins a word, and everything else ends one.
            if (!/["'`^=.\-/]/.test(sign ?? '')) say(' ');
            i += 2;
            if (sign === '\\' && s[i] === '[') i = args(i, 0);
          }
          continue;
        }
        const name = m[1];
        let p = i + m[0].length;
        if (name === 'begin' || name === 'end') {
          const e = closeOf(s, p);
          if (s[p] !== '{' || e < 0) {
            i = p;
            continue;
          }
          const full = s.slice(p + 1, e - 1);
          const env = full.replace(/\*$/, '');
          say(' ');
          i = e;
          if (name === 'end') continue;
          if (FORMULAS.has(env)) {
            if (!only) math++;
            i = past(`\\end{${full}}`, e);
          } else if (SKIPPED.has(env)) i = past(`\\end{${full}}`, e);
          else if (FLOATS.has(env)) {
            i = past(`\\end{${full}}`, e);
            if (depth < 20) read(e, Math.min(i, to), into, true, depth + 1);
          } else if (env === 'frame') {
            i = args(e, 0);
            if (s[i] === '{') {
              const title = closeOf(s, i);
              if (title > 0) (read(i, title, 'headers', only, depth + 1), text.headers.push(' '), (i = title));
            }
          } else i = args(e, SETTINGS[env] ?? 0);
        } else if (HEADERS.has(name) || CAPTIONS.has(name)) {
          if (name === 'captionof') p = args(p, 1);
          else p = args(p, 0);
          while (s[p] === ' ' || s[p] === '\n') p++;
          const e = s[p] === '{' && depth < 20 ? closeOf(s, p) : -1;
          const b: Bucket = HEADERS.has(name) ? 'headers' : 'captions';
          if (e > 0) (read(p, e, b, only && b === 'headers', depth + 1), text[b].push(' '));
          i = e > 0 ? e : p;
        } else if (name === 'item') {
          say(' ');
          if (s[p] === '<') p = s.indexOf('>', p) + 1 || p;
          i = p;
        } else if (LETTERS[name]) {
          say(LETTERS[name]);
          i = s[p] === ' ' ? p + 1 : p;
        } else if (/^(La|Xe|Lua|Bib|pdf)*(La)?TeX$/.test(name)) {
          say(name);
          i = p;
        } else if (/^[cvuHkrbdt]$/.test(name)) i = s[p] === ' ' ? p + 1 : p;
        else {
          // \textbf{a}b is one word, and most other commands stand between two.
          if (!/^(text[a-z]{2}|emph|underline|textnormal|mbox)$/.test(name)) say(' ');
          i = args(p, NAMES[name] ?? (/cite/i.test(name) ? 1 : 0));
        }
      }
    }
  };
  read(0, s.length, 'words', false);
  return { words: wordsIn(text.words.join('')), headers: wordsIn(text.headers.join('')), captions: wordsIn(text.captions.join('')), math };
}
