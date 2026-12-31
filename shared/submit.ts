import { closeOf } from './latex.js';

/**
 * Looks over a finished paper before it is sent off: what arXiv turns submissions away for,
 * and what a screen reader needs from the PDF. Works on text alone, so the browser edition uses it too.
 */
export interface Finding {
  level: 'problem' | 'advice' | 'ok';
  title: string;
  detail: string;
  places?: { file: string; line: number }[];
  /** File names the finding is about, when there is no line to go to. */
  names?: string[];
  /** The anonymous package takes care of it. */
  handled?: boolean;
  /** Only about arXiv, where a paper under blind review does not go yet. */
  arxivOnly?: boolean;
  /** Where someone settles it: the check of the references, the list of notes, or the comparison of numbers. */
  goTo?: 'references' | 'notes' | 'claims';
}

export interface SubmissionInput {
  mainFile: string;
  compiler: string;
  status: string;
  entries: { severity: string; message: string; file: string | null; line: number | null }[];
  files: { path: string; size: number; text?: string }[];
  /** Project files that TeX read during the compile. */
  used: string[];
  bbl: string | null;
  /** Suggestions nobody has accepted or rejected yet. */
  undecided?: number;
  /** The date of the LaTeX that built it, such as 2025-11-01. */
  latex?: string;
}

/** Finds that date in what TeX wrote. */
export const latexDate = (log: string) => /^LaTeX2e <(\d{4}-\d\d-\d\d)>/m.exec(log)?.[1];

export interface SubmissionReport {
  status: string;
  arxiv: Finding[];
  access: Finding[];
  /** What goes in the package, and what the paper does not use. */
  used: string[];
  unused: string[];
}

const RAW = /^(verbatim\*?|Verbatim|BVerbatim|lstlisting|minted|alltt|filecontents\*?)$/;

/** Splits LaTeX into code, comments and text that TeX takes as it stands. */
function* pieces(src: string): Generator<{ kind: 'code' | 'comment' | 'raw' | 'hidden'; text: string }> {
  let i = 0;
  let from = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '%') {
      if (i > from) yield { kind: 'code', text: src.slice(from, i) };
      let end = src.indexOf('\n', i);
      if (end < 0) end = n;
      yield { kind: 'comment', text: src.slice(i, end) };
      from = i = end;
    } else if (c === '\\') {
      const rest = src.slice(i, i + 80);
      const env = /^\\begin\{(\w+\*?)\}/.exec(rest);
      const verb = /^\\(?:verb\*?|lstinline(?:\[[^\]]*\])?|mintinline(?:\[[^\]]*\])?\{\w+\})([^\sA-Za-z*{])/.exec(rest);
      const url = /^\\(?:url|nolinkurl|path|href|lstinline|mintinline\{\w+\})\s*\{/.exec(rest);
      let stop = 0;
      let kind: 'raw' | 'hidden' = 'raw';
      if (env && (RAW.test(env[1]) || env[1] === 'comment')) {
        const close = src.indexOf(`\\end{${env[1]}}`, i);
        stop = close < 0 ? n : close + env[1].length + 6;
        if (env[1] === 'comment') kind = 'hidden';
      } else if (verb) {
        const close = src.indexOf(verb[1], i + verb[0].length);
        stop = close < 0 ? 0 : close + 1;
      } else if (url) {
        let depth = 1;
        let j = i + url[0].length;
        for (; j < n && depth; j++) {
          if (src[j] === '\\') j++;
          else if (src[j] === '{') depth++;
          else if (src[j] === '}') depth--;
        }
        stop = j;
      }
      if (stop) {
        if (i > from) yield { kind: 'code', text: src.slice(from, i) };
        yield { kind, text: src.slice(i, stop) };
        from = i = stop;
      } else i += 2;
    } else i++;
  }
  if (from < n) yield { kind: 'code', text: src.slice(from) };
}

/** Takes the comments out and leaves the bare % signs, which decide where spaces go. */
export function stripComments(src: string): string {
  let out = '';
  for (const p of pieces(src)) {
    if (p.kind === 'comment') out += '%';
    else if (p.kind !== 'hidden') out += p.text;
  }
  // A comment environment stood on lines of its own.
  return src.includes('\\begin{comment}') ? dropHidden(src) : out;
}

function dropHidden(src: string): string {
  let out = '';
  let skipNewline = false;
  for (const p of pieces(src)) {
    let text = p.kind === 'comment' ? '%' : p.kind === 'hidden' ? '' : p.text;
    if (skipNewline) text = text.replace(/^[ \t]*\n/, '');
    skipNewline = p.kind === 'hidden' && /(^|\n)[ \t]*$/.test(out);
    out += text;
  }
  return out;
}

/** The same text with comments and verbatim passages blanked, so searches keep their line numbers. */
export function codeOnly(src: string): string {
  let out = '';
  for (const p of pieces(src)) out += p.kind === 'code' || (p.kind === 'raw' && /^\\(url|href)/.test(p.text)) ? p.text : p.text.replace(/[^\n]/g, ' ');
  return out;
}

const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The same text without what commands are defined as. */
function withoutDefinitions(code: string): string {
  let out = '';
  let at = 0;
  for (const m of code.matchAll(
    /\\(?:(?:(?:re)?new|provide)command|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand)\*?\s*(?:\{\s*\\[A-Za-z@]+\s*\}|\\[A-Za-z@]+)\s*(?:\[[^\]\n]*\]\s*){0,2}|\\[egx]?def\s*\\[A-Za-z@]+[^{}\n]{0,40}/g,
  )) {
    if (m.index < at) continue;
    let end = m.index + m[0].length;
    if (code[end] !== '{') continue;
    // One that says what arguments it takes has two groups.
    for (let n = m[0].includes('DocumentCommand') ? 2 : 1; n && end > 0; n--) end = closeOf(code, end + /^\s*/.exec(code.slice(end, end + 200))![0].length);
    if (end < 0) continue;
    out += code.slice(at, m.index) + code.slice(m.index, end).replace(/[^\n]/g, ' ');
    at = end;
  }
  return out + code.slice(at);
}

/** Notes that authors leave for each other and that TeX prints. */
function leftNotes(texts: { path: string; code: string }[]): { file: string; line: number }[] {
  // The option that hides them all.
  if (texts.some((t) => /\\usepackage\s*\[[^\]]*\b(?:disable|final)\b[^\]]*\]\s*\{(?:todonotes|fixme|changes)\}/.test(t.code))) return [];
  const out: { file: string; line: number }[] = [];
  for (const { path, code: whole } of texts) {
    const code = withoutDefinitions(whole);
    const lines = new Set<number>();
    for (const m of code.matchAll(
      /\\(?:todo|TODO|fixme|FIXME|missingfigure|listoftodos|fx(?:note|warning|error|fatal))\b|(?<![\\\w])(?:TODO|FIXME|XXX)(?!\w)/g,
    )) {
      // Where the command is made, or named as something to load.
      if (
        /\\(?:(?:re)?new|provide)command\*?\s*\{?\s*$|\\(?:let|def)\s*$|\\(?:usepackage|label|ref|input|include)\s*(?:\[[^\]]*\])?\{[^}]*$/.test(
          code.slice(Math.max(0, m.index - 80), m.index),
        )
      )
        continue;
      lines.add(code.slice(0, m.index).split('\n').length);
    }
    out.push(...[...lines].map((line) => ({ file: path, line })));
  }
  return out;
}

export function checkSubmission(input: SubmissionInput): SubmissionReport {
  const { files, mainFile } = input;
  const used = new Set(input.used);
  const texts = files
    .filter((f) => f.text !== undefined && /\.(tex|ltx|sty|cls|tikz)$/i.test(f.path) && used.has(f.path))
    .map((f) => ({ path: f.path, code: codeOnly(f.text!) }));
  const all = texts.map((t) => t.code).join('\n');
  const main = texts.find((t) => t.path === mainFile)?.code ?? '';
  const places = (re: RegExp, keep: (m: RegExpMatchArray) => boolean = () => true) =>
    texts.flatMap(({ path, code }) => [...code.matchAll(re)].filter(keep).map((m) => ({ file: path, line: code.slice(0, m.index).split('\n').length })));
  // BibTeX reads these itself, so TeX's own list of files does not have them.
  for (const m of all.matchAll(/\\(?:bibliography|addbibresource(?:\[[^\]]*\])?)\s*\{([^}]+)\}/g))
    for (const name of m[1].split(',')) {
      const bib = files.find((f) => f.path === name.trim() || f.path === `${name.trim()}.bib` || f.path.endsWith(`/${name.trim()}.bib`));
      if (bib) used.add(bib.path);
    }
  const inside = files.map((f) => f.path).filter((p) => used.has(p));
  const unused = files.map((f) => f.path).filter((p) => !used.has(p) && !/(^|\/)\.gitkeep$/.test(p));

  const arxiv: Finding[] = [];
  const add = (list: Finding[], level: Finding['level'], title: string, detail: string, more: Partial<Finding> = {}) =>
    list.push({ level, title, detail, ...more });

  const errors = input.entries.filter((e) => e.severity === 'error');
  if (input.status === 'success') add(arxiv, 'ok', 'It compiles from scratch', 'Built in an empty folder, the way arXiv builds it.');
  else
    add(
      arxiv,
      'problem',
      input.status === 'error' || input.status === 'timeout' ? 'It does not compile from scratch' : `It compiles with ${s(errors.length, 'error')}`,
      errors[0]?.message ?? 'arXiv builds the paper from your source, so it has to compile without errors.',
      { places: errors.filter((e) => e.file && e.line).map((e) => ({ file: e.file!, line: e.line! })) },
    );

  if (input.undecided)
    add(
      arxiv,
      'advice',
      `${s(input.undecided, 'suggestion is', 'suggestions are')} not decided`,
      'The PDF and the package read as if all of them were accepted. Decide about them first.',
      { goTo: 'notes' },
    );

  const left = leftNotes(texts.filter((t) => /\.(tex|ltx|tikz)$/i.test(t.path)));
  if (left.length)
    add(
      arxiv,
      'problem',
      `${s(left.length, 'note to yourselves is', 'notes to yourselves are')} still in the text`,
      'Commands such as \\todo and words such as TODO are printed in the paper. Settle them and take them out.',
      { places: left },
    );

  const odd = inside.filter((p) => !/^[\w+\-.,=/]+$/.test(p));
  if (odd.length)
    add(
      arxiv,
      'problem',
      `${s(odd.length, 'file name')} arXiv does not accept`,
      'Use only letters, digits and _ + - . , = in file names. Rename them in the file list and update the lines that load them.',
      { names: odd },
    );

  if (/\\(bibliography|printbibliography|addbibresource)\b/.test(all)) {
    if (input.bbl && /\\bibitem|\\entry\{/.test(input.bbl))
      add(arxiv, 'ok', 'The bibliography is included', 'The package carries the finished .bbl file, and arXiv uses it.');
    else
      add(
        arxiv,
        'advice',
        'The bibliography has not been built',
        'Cite at least one entry and compile again. Without a .bbl file, arXiv builds the list from your .bib file.',
      );
  }

  const lost = input.entries.filter((e) => /(Reference|Citation) [`'].*undefined/.test(e.message));
  if (lost.length)
    add(
      arxiv,
      'problem',
      `${s(lost.length, 'reference points', 'references point')} nowhere`,
      'They print as question marks. Check the spelling of the labels and keys.',
      {
        places: lost.filter((e) => e.file && e.line).map((e) => ({ file: e.file!, line: e.line! })),
      },
    );
  else if (input.status !== 'error') add(arxiv, 'ok', 'Every reference and citation is found', 'No question marks in the text.');

  const shell = places(/\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(minted|pythontex|svg)\b[^}]*\}/g);
  if (shell.length) {
    const name = /\b(minted|pythontex|svg)\b/.exec(all.match(/\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(?:minted|pythontex|svg)\b[^}]*\}/)![0])![1];
    add(
      arxiv,
      'problem',
      `${name} runs other programs`,
      'arXiv does not let TeX run other programs. Include the saved output, or use a package that needs none, such as listings for code.',
      { places: shell },
    );
  }

  if (input.compiler === 'lualatex')
    add(arxiv, 'problem', 'arXiv does not take LuaLaTeX', 'Choose another compiler in Settings, or send arXiv the PDF. Journals have their own rules.');

  const today = places(/\\today\b/g);
  if (today.length || (/\\maketitle/.test(main) && !/\\date\b/.test(all) && /\\documentclass(\[[^\]]*\])?\{(article|report|amsart)\}/.test(main)))
    add(arxiv, 'advice', 'The date will change', 'arXiv rebuilds papers now and then, and \\today changes with it. Write the date in \\date{...}.', {
      places: today,
      arxivOnly: true,
    });

  const eps = input.compiler === 'pdflatex' ? inside.filter((p) => /\.e?ps$/i.test(p)) : [];
  if (eps.length)
    add(arxiv, 'problem', `${s(eps.length, 'EPS picture')} with pdfLaTeX`, 'arXiv does not convert EPS for pdfLaTeX. Save them as PDF.', { names: eps });

  const wide = places(/\\(doublespacing|linenumbers)\b|\\usepackage(?:\[[^\]]*\])?\{(?:lineno|setspace)\}\s*\\(?:linenumbers|doublespacing)/g);
  if (wide.length)
    add(arxiv, 'advice', 'Set up for referees', 'Double spacing and line numbers are for referees. Take them out for arXiv.', {
      places: wide,
      arxivOnly: true,
    });

  const size = files.filter((f) => used.has(f.path)).reduce((n, f) => n + f.size, 0);
  if (size > 50e6)
    add(
      arxiv,
      'advice',
      `The source is ${Math.round(size / 1e6)} MB`,
      'arXiv can refuse large sources. Shrink big pictures, and save plots with very many points as PNG.',
    );

  // ---------------------------------------------------------------- accessibility
  const access: Finding[] = [];
  const tagged = /\\DocumentMetadata\s*\{[^}]*(tagging|testphase)/.test(main);
  if (tagged) add(access, 'ok', 'The PDF is tagged', 'Screen readers can tell headings, lists and paragraphs apart.');
  else
    add(
      access,
      'advice',
      'The PDF is not tagged',
      `Without tags a screen reader meets one long run of text. ${
        input.latex && input.latex < '2025-11'
          ? `Tagging needs LaTeX from November 2025 or later, and the one here is from ${input.latex}.`
          : 'Put \\DocumentMetadata{lang=en, tagging=on} before \\documentclass. It needs LaTeX from November 2025 or later, and some journal classes do not support it.'
      }`,
      { places: [{ file: mainFile, line: 1 }] },
    );

  const pictures = places(/\\includegraphics\s*(\[[^\]]*\])?\s*\{/g, (m) => !/\balt\s*=/.test(m[1] ?? '') && !/\bartifact\b/.test(m[1] ?? ''));
  const count = places(/\\includegraphics\s*(\[[^\]]*\])?\s*\{/g).length;
  if (pictures.length)
    add(
      access,
      'advice',
      `${s(pictures.length, 'picture has', 'pictures have')} no description`,
      'Say in a sentence what the picture shows: \\includegraphics[alt={Two curves that cross at 40 degrees}]{plot}.',
      { places: pictures },
    );
  else if (count) add(access, 'ok', 'Every picture has a description', 'Found alt text on all of them.');

  if (/\\DocumentMetadata\s*\{[^}]*\blang\s*=/.test(main) || /pdflang\s*=/.test(all))
    add(access, 'ok', 'The language is set', 'Screen readers pick the right voice.');
  else add(access, 'advice', 'The language is not set', 'Load hyperref and add \\hypersetup{pdflang=en}, so the right voice reads the text.');

  if (/pdftitle\s*=/.test(all)) add(access, 'ok', 'The PDF has a title', 'It shows in the window and in search results in place of the file name.');
  else
    add(access, 'advice', 'The PDF has no title of its own', 'Load hyperref and add \\hypersetup{pdftitle={Your title}}. Without it people see the file name.');

  const LEVEL: Record<string, number> = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4 };
  const jumps: { file: string; line: number }[] = [];
  for (const { path, code } of texts) {
    let last = 0;
    for (const m of code.matchAll(/\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\{/g)) {
      const level = LEVEL[m[1]];
      if (last && level > last + 1) jumps.push({ file: path, line: code.slice(0, m.index).split('\n').length });
      last = level;
    }
  }
  if (jumps.length)
    add(
      access,
      'advice',
      `${s(jumps.length, 'heading skips', 'headings skip')} a level`,
      'People who move through a document by its headings lose the thread when a level is missing.',
      { places: jumps },
    );

  const order = { problem: 0, advice: 1, ok: 2 };
  const sort = (l: Finding[]) => l.sort((a, b) => order[a.level] - order[b.level]);
  return { status: input.status, arxiv: sort(arxiv), access: sort(access), used: inside, unused };
}
