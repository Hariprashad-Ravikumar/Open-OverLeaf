import { closeOf, mask } from './latex.js';
import { FLOATS, FORMULAS } from './words.js';

/**
 * Cuts a file into the pieces that someone reading the page would point at: paragraphs, headings,
 * list items, captions, formulas and tables. A piece never holds half of an environment.
 */
export interface Passage {
  from: number;
  to: number;
}

/** Environments that only make sense as a whole. */
const WHOLE =
  /^(tabular|tabularx|tabulary|longtable|tblr|verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|alltt|tcblisting|tikzpicture|pgfpicture|picture|axis|forest|algorithmic|algorithm2e|comment|filecontents|thebibliography|CCSXML)\*?$/;
const HEAD =
  /^(title|subtitle|author|date|affiliation|affil|address|email|institute|keywords|part|chapter|section|subsection|subsubsection|paragraph|subparagraph|addchap|addsec|frametitle|framesubtitle|caption|subcaption|captionof)$/;
/** \paragraph{Title} stands at the start of its own text. */
const RUN_IN = /^(paragraph|subparagraph)$/;
/** Commands that stand alone between two pieces. */
const ALONE =
  /^(maketitle|tableofcontents|listoffigures|listoftables|newpage|clearpage|cleardoublepage|pagebreak|appendix|frontmatter|mainmatter|backmatter|centering|raggedright|noindent|input|include|subfile|bibliography|bibliographystyle|printbibliography|printindex|documentclass|usepackage|newcommand|renewcommand|providecommand|DeclareMathOperator|newtheorem|vspace|bigskip|medskip|smallskip|label|bibitem|nocite|setcounter|setlength|hypersetup|graphicspath|addbibresource|pagestyle|thispagestyle)$/;
/** How many arguments such a command has. */
const ARGS: Record<string, number> = {
  newcommand: 2,
  renewcommand: 2,
  providecommand: 2,
  DeclareMathOperator: 2,
  newtheorem: 2,
  setcounter: 2,
  setlength: 2,
  captionof: 2,
};

/** The pieces of a file in reading order, with the formulas and the other things inside them. */
function cut(src: string): { pieces: Passage[]; inside: Passage[] } {
  const s = mask(src);
  const pieces: Passage[] = [];
  const inside: Passage[] = [];
  let start = 0;
  const close = (end: number, next = end) => {
    let [a, b] = [start, end];
    while (a < b && /\s/.test(s[a])) a++;
    while (b > a && /\s/.test(s[b - 1])) b--;
    if (b > a) pieces.push({ from: a, to: b });
    start = Math.max(start, next);
  };
  const args = (p: number, n: number) => {
    for (;;) {
      let q = p;
      while (s[q] === ' ') q++;
      if (s[q] !== '[' && !(s[q] === '{' && n > 0)) return p;
      if (s[q] === '{') n--;
      const end = closeOf(s, q, 200_000);
      if (end < 0) return p;
      p = end;
    }
  };
  const missing = new Set<string>();
  const find = (what: string, from: number) => {
    const at = missing.has(what) ? -1 : s.indexOf(what, from);
    if (at < 0) missing.add(what);
    return at;
  };
  const token = /\n[ \t\r]*\n|\\\[|\$\$|\{|\\([A-Za-z@]+)\*?|\\[^]/g;
  for (let m = token.exec(s); m; m = token.exec(s)) {
    const i = m.index;
    const name = m[1];
    let p = i + m[0].length;
    if (m[0][0] === '\n') {
      // A line that holds only a comment is no end of a paragraph.
      if (/\n[ \t\r]*\n/.test(src.slice(i, p))) close(i, p);
      token.lastIndex = p - 1;
      continue;
    }
    if (m[0] === '{') {
      // What stands in braces, a footnote for example, belongs to the paragraph with all its lines.
      const end = closeOf(s, i, 20_000);
      if (end > 0) token.lastIndex = end;
      continue;
    }
    if (m[0] === '\\[' || m[0] === '$$') {
      const end = find(m[0] === '$$' ? '$$' : '\\]', p);
      if (end < 0) continue;
      inside.push({ from: i, to: end + 2 });
      token.lastIndex = end + 2;
      continue;
    }
    if (!name) continue;
    if (name === 'begin' || name === 'end') {
      const shut = s[p] === '{' ? closeOf(s, p, 300) : -1;
      if (shut < 0) continue;
      const env = s.slice(p + 1, shut - 1);
      const end = name === 'begin' && (WHOLE.test(env) || FORMULAS.has(env.replace(/\*$/, ''))) ? find(`\\end{${env}}`, shut) : -1;
      if (end >= 0) {
        const to = end + env.length + 6;
        if (WHOLE.test(env)) {
          close(i);
          start = i;
          close(to);
        } else inside.push({ from: i, to });
        token.lastIndex = to;
        continue;
      }
      if (FORMULAS.has(env.replace(/\*$/, ''))) continue;
      close(i);
      p = shut;
      // [t] of a figure, {lr} of columns, [Name] of a theorem.
      if (name === 'begin') while ((s[p] === '[' || s[p] === '{') && closeOf(s, p, 2000) > 0 && (s[p] === '[' || !FLOATS.has(env))) p = closeOf(s, p, 2000);
      start = token.lastIndex = p;
    } else if (name === 'item') {
      close(i);
      start = i;
    } else if (HEAD.test(name)) {
      const end = args(p, ARGS[name] ?? 1);
      if (end === p) continue;
      close(i);
      start = i;
      if (!RUN_IN.test(name)) close(end);
      token.lastIndex = end;
    } else if (ALONE.test(name)) {
      const end = args(p, ARGS[name] ?? 1);
      // A label inside a paragraph is part of it.
      if (name === 'label' && s.slice(start, i).trim()) continue;
      close(i);
      start = token.lastIndex = end;
    }
  }
  close(s.length);
  return { pieces, inside };
}

/** The piece that a place is in, or the nearest one when it stands between two. */
export function passageAt(src: string, pos: number): Passage | null {
  const { pieces, inside } = cut(src);
  const held = inside.find((f) => pos >= f.from && pos < f.to);
  if (held) return held;
  let best: Passage | null = null;
  let least = Infinity;
  for (const p of pieces) {
    // On the same distance the one before wins, since TeX sets a paragraph when it ends.
    if (pos >= p.from && pos < p.to) return p;
    const far = pos < p.from ? p.from - pos : pos - p.to;
    if (far < least) [best, least] = [p, far];
  }
  return best;
}

/** Where some text stands now, as near as possible to where it was. Minus one when it is gone. */
export function closest(src: string, text: string, near: number): number {
  if (!text) return -1;
  if (src.startsWith(text, near)) return near;
  const after = src.indexOf(text, Math.max(0, near));
  const before = near > 0 ? src.lastIndexOf(text, near) : -1;
  if (before < 0 || after < 0) return Math.max(before, after);
  return near - before <= after - near ? before : after;
}
