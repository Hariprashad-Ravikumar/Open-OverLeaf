import { plain } from './bibtex.js';
import { args, dropCommands } from './blind.js';
import { citesOf } from './notes.js';
import { macrosOf, pointName, relocate, type PointLink, type ReplyPoint } from './reply.js';
import { codeOnly } from './submit.js';

/** The answers to the reviewers as a letter: LaTeX that compiles by itself, or Markdown. */

export interface LetterInput {
  /** The title of the paper. */
  title: string;
  /** Definitions of the paper's own commands, by name. */
  macros?: Map<string, string>;
  /** What the last compile printed for each citation key, such as "3" or "Lee, 2021". */
  cites?: Map<string, string>;
  /** The number and the page of each label. */
  labels?: Map<string, { number: string; page: string }>;
}

const GREEK = 'alpha beta gamma delta varepsilon zeta eta theta iota kappa lambda mu nu xi o pi rho varsigma sigma tau upsilon varphi chi psi omega'.split(' ');
const UPPER: Record<string, string> = {
  Γ: 'Gamma',
  Δ: 'Delta',
  Θ: 'Theta',
  Λ: 'Lambda',
  Ξ: 'Xi',
  Π: 'Pi',
  Σ: 'Sigma',
  Υ: 'Upsilon',
  Φ: 'Phi',
  Ψ: 'Psi',
  Ω: 'Omega',
};
const MATH: Record<string, string> = {
  '±': 'pm',
  '×': 'times',
  '÷': 'div',
  '·': 'cdot',
  '−': '-',
  '∗': 'ast',
  '∘': 'circ',
  '√': 'surd',
  '∞': 'infty',
  '∂': 'partial',
  '∇': 'nabla',
  '∑': 'sum',
  '∏': 'prod',
  '∫': 'int',
  '≤': 'leq',
  '≥': 'geq',
  '≠': 'neq',
  '≈': 'approx',
  '≃': 'simeq',
  '∼': 'sim',
  '≡': 'equiv',
  '∝': 'propto',
  '≪': 'll',
  '≫': 'gg',
  '∈': 'in',
  '∉': 'notin',
  '⊂': 'subset',
  '⊆': 'subseteq',
  '∪': 'cup',
  '∩': 'cap',
  '∅': 'emptyset',
  '∀': 'forall',
  '∃': 'exists',
  '∧': 'wedge',
  '∨': 'vee',
  '¬': 'neg',
  '⊗': 'otimes',
  '⊕': 'oplus',
  '†': 'dagger',
  '‡': 'ddagger',
  '′': 'prime',
  '→': 'to',
  '←': 'leftarrow',
  '↔': 'leftrightarrow',
  '⇒': 'Rightarrow',
  '⇔': 'Leftrightarrow',
  '↦': 'mapsto',
  '↑': 'uparrow',
  '↓': 'downarrow',
  '⟨': 'langle',
  '⟩': 'rangle',
  ℓ: 'ell',
  ℏ: 'hbar',
  ϵ: 'epsilon',
  ϕ: 'phi',
  ϑ: 'vartheta',
  '°': '^{\\circ}',
  '²': '^{2}',
  '³': '^{3}',
  '¹': '^{1}',
  µ: 'mu',
  '•': 'bullet',
  '★': 'star',
  '✓': 'surd',
};
const TEXT: Record<string, string> = {
  '“': '``',
  '”': "''",
  '„': '\\quotedblbase{}',
  '‘': '`',
  '’': "'",
  '–': '--',
  '—': '---',
  '‐': '-',
  '‑': '-',
  '…': '\\ldots{}',
  '\u00a0': '~',
  '\u2009': ' ',
  '\u202f': ' ',
  '€': 'EUR',
  '™': '(TM)',
  '®': '(R)',
  '\u00ad': '',
  '\u200b': '',
  '\ufeff': '',
  '\t': ' ',
};

/** One character that TeX's 8-bit fonts may not have, as something they do. */
function letter(c: string): string {
  if (c in TEXT) return TEXT[c];
  const math = (name: string) => `\\ensuremath{${/^[\^-]/.test(name) ? name : name.length > 1 ? `\\${name}` : name}}`;
  const greek = c.charCodeAt(0) - 0x3b1;
  if (greek >= 0 && greek < GREEK.length) return math(GREEK[greek]);
  if (UPPER[c]) return math(UPPER[c]);
  if (MATH[c]) return math(MATH[c]);
  // The letters of European languages are in every font.
  if (/[\u00a1-\u017f]/.test(c) && !/[\u0126\u0127\u0138\u0149\u0166\u0167]/.test(c)) return c;
  const plain = c.normalize('NFKD').replace(/\p{M}/gu, '');
  if (plain !== c && /^[\x20-\x7e]+$/.test(plain)) return plain.replace(/[\\{}$&#^_%~]/g, '');
  return `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
}
const unicode = (s: string) => s.normalize('NFC').replace(/[^\n\x20-\x7e]/gu, letter);

const SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
  '"': '\\textquotedbl{}',
};
/** Text that means nothing to TeX. */
export const plainTex = (s: string) =>
  [...s.normalize('NFC')].map((c) => SPECIAL[c] ?? (/[{}$&#_%]/.test(c) ? `\\${c}` : c === '\n' || (c >= ' ' && c <= '~') ? c : letter(c))).join('');

const TABLE = /^(?:tabular\*?|array|align\*?|aligned|alignat\*?|matrix|[bpvBV]matrix|cases|split|eqnarray\*?|longtable)$/;
const MATHS = /^(?:equation|align|gather|multline|eqnarray|alignat|displaymath|math)\*?$/;
const OTHERS = /^(?:itemize|enumerate|description|quote|quotation|center|minipage)$/;

/** Whether every brace, dollar sign and environment that opens also closes, and is one that any document knows. */
function whole(s: string): boolean {
  const envs: string[] = [];
  let [depth, dollars] = [0, 0];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const env = /^\\(begin|end)\s*\{([^}]*)\}/.exec(s.slice(i, i + 60));
      if (env) {
        if (![TABLE, MATHS, OTHERS].some((re) => re.test(env[2]))) return false;
        if (env[1] === 'begin') envs.push(`${env[2]}${depth}`);
        else if (envs.pop() !== `${env[2]}${depth}`) return false;
        i += env[0].length - 1;
      } else i++;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
    else if (c === '$') {
      if (s[i + 1] === '$') i++;
      dollars++;
    }
  }
  const pairs = (a: RegExp, b: RegExp) => (s.match(a) ?? []).length === (s.match(b) ?? []).length;
  return (
    !depth &&
    !envs.length &&
    dollars % 2 === 0 &&
    pairs(/\\\[/g, /\\\]/g) &&
    pairs(/\\\(/g, /\\\)/g) &&
    !/\\(?:documentclass|usepackage|input|include|verb|catcode)\b/.test(s)
  );
}

/** The same with its lists and line breaks. */
const plainText = (s: string) =>
  lists(plainTex(s))
    .split(/\n\n+/)
    .map((p) => (p.includes('\\item ') ? p : p.replace(/\n/g, '\\\\{}\n')))
    .join('\n\n');

type Printed = Pick<LetterInput, 'cites' | 'labels'>;

/** Citations and references as the paper prints them. The keys stand in for ones that the last compile did not know. */
function printed(s: string, { cites, labels }: Printed, say: (known: string | undefined, key: string) => string): string {
  return s
    .replace(/\\(?!no)\w*cite\w*\*?\s*((?:\[[^\]]*\]\s*)*)\{([^}]*)\}/g, (_, notes: string, keys: string) => {
      const list = [...notes.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].trim());
      // With two notes, the first stands in front.
      const [before, after] = list.length > 1 ? list : ['', list[0] ?? ''];
      const inner = keys.split(',').map((k) => say(cites?.get(k.trim()), k));
      return `[${before ? `${before} ` : ''}${[...inner, after].filter(Boolean).join(', ')}]`;
    })
    .replace(/\\(eq|page|auto|c|C|name|v)?ref\*?\s*\{([^}]*)\}/g, (_, kind: string | undefined, key: string) => {
      const at = labels?.get(key.trim());
      const shown = kind === 'page' ? at?.page : at?.number;
      return shown && kind !== 'eq' ? say(shown, key) : `(${say(shown, key)})`;
    });
}
const loose = (s: string, paper: Printed = {}) => printed(s, paper, (known, key) => (known === undefined ? plainKey(key) : plainTex(known)));

/** An answer as people type it: LaTeX where they mean it, and a % or an & where they mean that. */
export function looseTex(s: string): string {
  if (!whole(s)) return plainText(s);
  let out = '';
  let math = false;
  const envs: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const inMath = math || envs.some((e) => MATHS.test(e));
    if (c === '\\') {
      const env = /^\\(begin|end)\s*\{([^}]*)\}/.exec(s.slice(i, i + 60));
      if (env) {
        env[1] === 'begin' ? envs.push(env[2]) : envs.pop();
        out += env[0];
        i += env[0].length - 1;
        continue;
      }
      const two = s.slice(i, i + 2);
      if (two === '\\(' || two === '\\[') math = true;
      else if (two === '\\)' || two === '\\]') math = false;
      const word = /^\\[A-Za-z]+\*?/.exec(s.slice(i, i + 60))?.[0] ?? two;
      out += word;
      i += word.length - 1;
    } else if (c === '$') {
      const two = s[i + 1] === '$';
      math = !math;
      out += two ? '$$' : '$';
      if (two) i++;
    } else if (c === '%' || c === '#') out += `\\${c}`;
    else if (c === '&') out += envs.some((e) => TABLE.test(e)) ? '&' : '\\&';
    else if ((c === '_' || c === '^') && !inMath) out += c === '_' ? '\\_' : '\\textasciicircum{}';
    else out += c;
  }
  return lists(unicode(out));
}

/** Lines that start with a dash or a star are a list. */
function lists(s: string): string {
  return s
    .split(/\n[ \t]*\n/)
    .map((p) => {
      const lines = p.split('\n');
      const first = lines.findIndex((l) => /^\s*[-*]\s+\S/.test(l));
      if (first < 0 || lines.slice(first).filter((l) => /^\s*[-*]\s+\S/.test(l)).length < 2) return p;
      const items = lines.slice(first).map((l) => l.replace(/^\s*[-*]\s+/, '\\item '));
      return [...lines.slice(0, first), '\\begin{itemize}', ...items, '\\end{itemize}'].join('\n');
    })
    .join('\n\n');
}

/** A passage of the paper, without what only means something inside the paper. */
function passageTex(quote: string, paper: Printed): string {
  // Comments are blanked and keep their length, so a line that held only one goes.
  const s = loose(codeOnly(quote), paper)
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\\label\s*\{[^}]*\}/g, '')
    .replace(/\\(?:part|chapter|(?:sub){0,2}section|paragraph)\*?\s*(?:\[[^\]]*\])?\{/g, '\\textbf{')
    .replace(/\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g, (_, f: string) => `[${plainKey(f)}]`)
    .replace(
      /\\(?:begin|end)\s*\{(?:figure|table|wrapfigure|center|abstract|frame|theorem|lemma|proof|definition|remark)\*?\}(?:\[[^\]]*\])?(?:\{[^}]*\})?/g,
      '',
    )
    .replace(/\\caption\s*(?:\[[^\]]*\])?\{/g, '{')
    .replace(/\\(?:centering|maketitle|clearpage|newpage|noindent|toprule|midrule|bottomrule)\b/g, (c) => (/rule/.test(c) ? '\\hline' : ''))
    .trim();
  return whole(s) ? looseTex(s) : `{\\ttfamily ${plainText(quote.trim())}}`;
}
const plainKey = (k: string) =>
  k
    .trim()
    .replace(/[\\{}$&#^%~]/g, '')
    .replace(/_/g, '\\_');

/** Commands every LaTeX has, or that the letter loads. All others are defined on top, so that none can stop it. */
const KNOWN = new Set(
  'newcommand renewcommand providecommand DeclareRobustCommand DeclareMathOperator def let point begin end item textbf textit emph texttt textsc underline textsuperscript textsubscript footnote par ldots dots quad qquad section frac sqrt sum int prod lim left right alpha beta gamma delta epsilon varepsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega times cdot pm leq geq le ge neq approx sim equiv infty partial nabla in to rightarrow leftarrow Rightarrow mathrm mathbf mathcal mathbb mathit text hat bar vec tilde dot ddot langle rangle sin cos tan log ln exp min max hline ensuremath textbackslash textasciitilde textasciicircum textless textgreater textbar textquotedbl quotedblbase itshape ttfamily'.split(
    ' ',
  ),
);

/** Definitions for the commands in the letter that only the paper knows, and stand-ins for ones that nobody defines here. */
function definitions(body: string, macros: Map<string, string>): string[] {
  const out = new Map<string, string>();
  const visit = (text: string, depth: number) => {
    for (const [, name] of text.matchAll(/\\([A-Za-z]+)/g)) {
      if (KNOWN.has(name) || out.has(name)) continue;
      const own = macros.get(name);
      out.set(name, own ?? `\\providecommand{\\${name}}{\\ensuremath{\\mathtt{${name}}}}`);
      if (own && depth < 8) visit(own, depth + 1);
    }
  };
  visit(body, 0);
  return [...out.values()].map((d) => unicode(d));
}

const where = (l: PointLink) => `${l.file}${l.line ? `, line ${l.line}` : ''}`;
/** Points of one reviewer together, in the order of the letter. */
function byReviewer(points: ReplyPoint[]): [string, ReplyPoint[]][] {
  const out = new Map<string, ReplyPoint[]>();
  for (const p of points) out.set(p.reviewer, [...(out.get(p.reviewer) ?? []), p]);
  return [...out];
}

/** Whether a file is such a letter. One written earlier quotes the same passages and defines commands of its own. */
export const isLetter = (text: string) => text.includes('\\newenvironment{reviewer}');

export function letterTex(points: ReplyPoint[], input: LetterInput): string {
  const body: string[] = [];
  for (const [reviewer, list] of byReviewer(points)) {
    body.push(`\\section*{${plainTex(reviewer)}}`);
    for (const p of list) {
      body.push(`\\point{${plainTex(pointName(p))}}`, `\\begin{reviewer}\n${plainText(p.text)}\n\\end{reviewer}`);
      body.push(p.answer.trim() ? looseTex(loose(p.answer.trim(), input)) : '\\textbf{[There is no answer yet.]}');
      for (const l of p.links) {
        if (l.was?.trim() && !l.quote.trim()) body.push(`\\begin{changed}{Taken out (${plainTex(where(l))})}\n${passageTex(l.was, input)}\n\\end{changed}`);
        else
          body.push(
            `\\begin{changed}{${l.kind === 'place' ? 'In the paper' : 'New text'} (${plainTex(where(l))})}\n${passageTex(l.quote, input)}\n\\end{changed}`,
          );
      }
    }
  }
  const text = body.join('\n\n');
  return `\\documentclass[11pt]{article}
\\usepackage[T1]{fontenc}
\\usepackage[utf8]{inputenc}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{xcolor}
\\setlength{\\parindent}{0pt}
\\setlength{\\parskip}{6pt}
% The reviewers' words are in italics, the answers in upright type, and passages of the paper stand in blue.
\\newcommand{\\point}[1]{\\pagebreak[1]\\bigskip\\textbf{#1}}
\\newenvironment{reviewer}{\\begin{quote}\\itshape}{\\end{quote}}
\\newenvironment{changed}[1]{\\begin{quote}\\small\\textbf{#1}\\par\\color{blue!50!black}}{\\end{quote}}
${definitions(text, input.macros ?? new Map())
  .map((d) => `${d}\n`)
  .join('')}
\\begin{document}
\\begin{center}
{\\Large\\bfseries Response to the reviewers}\\\\[4pt]
${plainTex(input.title)}
\\end{center}

We thank the editor and the reviewers for reading the manuscript closely. Each comment is followed by our answer.

${text}

\\end{document}
`;
}

export function letterMarkdown(points: ReplyPoint[], input: LetterInput): string {
  const quote = (s: string) =>
    s
      .split('\n')
      .map((l) => (l.trim() ? `> ${l}` : '>'))
      .join('\n');
  // A fence that the text itself does not hold.
  const code = (s: string) => {
    const fence = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    return `${fence}latex\n${s.trim()}\n${fence}`;
  };
  const out = ['# Response to the reviewers', input.title];
  for (const [reviewer, list] of byReviewer(points)) {
    out.push(`## ${reviewer}`);
    for (const p of list) {
      out.push(`### ${pointName(p)}`, quote(p.text), printed(p.answer.trim(), input, (known, key) => known ?? key.trim()) || '**There is no answer yet.**');
      for (const l of p.links) {
        const gone = !l.quote.trim() && !!l.was;
        out.push(`**${gone ? 'Taken out' : l.kind === 'place' ? 'In the paper' : 'New text'}** (${where(l)})`, code(gone ? l.was! : l.quote));
      }
    }
  }
  return `${out.join('\n\n')}\n`;
}

// ---------------------------------------------------------------- what the paper adds
/** The title of the paper as plain text, and its own commands. `texts` are its .tex and .sty files. */
export function letterInput(name: string, main: string, texts: string[], made?: { aux: string[]; bbl: string | null }): LetterInput {
  const s = codeOnly(main);
  const at = /\\title\b\*?/.exec(s);
  const title = at && args(s, at.index + at[0].length)?.list[0];
  const text = title
    ? plain(
        dropCommands(s.slice(title.from, title.to), /\\(?:thanks|footnote|vspace)\b\*?/g).replace(
          /\\\\(?:\[[^\]]*\])?|\\(?:large|Large|LARGE|bf|bfseries|rm)\b/g,
          ' ',
        ),
      )
    : '';
  return { title: text.replace(/\s+/g, ' ').trim() || name, macros: macrosOf(texts), cites: citesIn(made, texts), labels: labelsIn(made?.aux ?? []) };
}

/** What each citation looks like in the finished paper. BibTeX leaves it in the .aux files, biblatex in the .bbl. */
function citesIn(made: { aux: string[]; bbl: string | null } | undefined, texts: string[]): Map<string, string> {
  if (!made) return new Map();
  const bbl = made.bbl ?? '';
  if (!/\\entry\{/.test(bbl)) return citesOf(made.aux, Object.fromEntries(texts.map((t, i) => [String(i), t])));
  const options = texts.map((t) => /\\usepackage\s*\[([^\]]*)\]\s*\{biblatex\}/.exec(codeOnly(t))?.[1]).find((o) => o !== undefined) ?? '';
  const style = /\b(?:cite)?style\s*=\s*\{?([\w-]+)/.exec(options)?.[1] ?? 'numeric';
  const out = new Map<string, string>();
  // The list for the first section, in the order in which it is printed.
  const list = /\\datalist\b[^\n]*\n([^]*?)\\enddatalist/.exec(bbl)?.[1] ?? bbl;
  let n = 0;
  for (const m of list.matchAll(/\\entry\{([^{}]+)\}[^\n]*\n([^]*?)\\endentry/g)) {
    n++;
    const field = (name: string) => new RegExp(`\\\\field\\{${name}\\}\\{([^{}]*)\\}`).exec(m[2])?.[1];
    const alpha = field('labelalpha');
    if (/^alphabetic/.test(style) && alpha) out.set(m[1], `${alpha}${field('extraalpha') ?? ''}`);
    else if (/^(?:author|apa|chicago|mla|harvard|bath|oxyear|windycity)/.test(style)) {
      const people = /\\name\{(?:labelname|author|editor)\}[^]*?\n {4}\}/.exec(m[2])?.[0] ?? '';
      const names = [...people.matchAll(/\bfamily=\{([^\n]*)\},?$/gm)].map((x) => plain(x[1]));
      const who = names.length > 2 ? `${names[0]} et al.` : names.join(' and ');
      out.set(m[1], [who || plain(field('title')), /^(?:authortitle|mla)/.test(style) ? '' : field('year')].filter(Boolean).join(', '));
    } else out.set(m[1], String(n));
  }
  return out;
}

function labelsIn(aux: string[]): NonNullable<LetterInput['labels']> {
  const out: NonNullable<LetterInput['labels']> = new Map();
  for (const text of aux)
    for (const m of text.matchAll(/^\\newlabel\{([^{}\n]+)\}\{\{((?:[^{}\n]|\{[^{}\n]*\})*)\}\{([^{}\n]*)\}/gm)) {
      const number = plain(m[2]);
      if (number && !m[1].includes('@')) out.set(m[1], { number, page: plain(m[3]) });
    }
  return out;
}

/** Points with their passages looked up in the paper as it is now, and the names of the ones whose passage has changed since. */
export function refreshLinks(points: ReplyPoint[], files: string[], read: (path: string) => string | null): { points: ReplyPoint[]; stale: string[] } {
  const stale: string[] = [];
  const now = points.map((p) => ({
    ...p,
    links: p.links.map((l) => {
      for (const file of [l.file, ...files.filter((f) => f !== l.file)]) {
        const text = read(file);
        const at = text === null || isLetter(text) ? null : relocate(l, text);
        if (at?.there) return { ...l, file, line: at.line };
      }
      const name = `${p.reviewer}, ${pointName(p).toLowerCase()}`;
      if (!stale.includes(name)) stale.push(name);
      return l;
    }),
  }));
  return { points: now, stale };
}
