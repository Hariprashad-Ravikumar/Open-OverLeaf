/** The sentences and table rows of a paper as claims: where each one stands, what it says, and what it cites. */
import { closeOf, mask } from '../latex.js';
import { resolveInput } from '../project.js';
import { citationsIn } from '../refcheck.js';
import { finish } from '../pagetext.js';
import { macrosIn, numbersText, type Macros } from './onetext.js';
import { matchAt } from './quantities.js';
import { besideUnit, nameOf, numeric, saysUnit, UNIT_HEAD, unitFor } from './heads.js';
import { plainCells, type PlainCell } from './plain.js';

export type Where = 'abstract' | 'conclusion' | 'text' | 'caption' | 'table';
export interface Claim {
  file: string;
  /** The sentence or the row in the source. */
  from: number;
  to: number;
  /** LaTeX as one line of text with its numbers intact. */
  text: string;
  /** How much at the start of `text` only says what the numbers are about: the caption of a table. */
  lead: number;
  cites: string[];
  where: Where;
  /** Sentences of one paragraph, and rows of one table, share this. */
  part: number;
  /** From a section that is only called a discussion. It brings in numbers of its own. */
  open?: boolean;
  /** The \label of a table or a figure. */
  label?: string;
  /** As it stands in the source. */
  tex?: string;
  /** The titles that it stands under, but for the part of the paper. */
  under?: string;
  /** It has a command that isn't known here, so its text may say something else than the paper. */
  odd?: boolean;
  /** The numbers of a table row that are written in a plain way, by their places in `text`. */
  cells?: PlainCell[];
}
export interface SourceFile {
  path: string;
  src: string;
}

const MATH = /^(equation|align|gather|multline|alignat|flalign|eqnarray|displaymath|math|subequations|dmath|dgroup|IEEEeqnarray|empheq)\*?$/;
const TABLE = /^(tabular[xy]?|tabulary|longtable|supertabular|xltabular|mpsupertabular|tblr|longtblr|talltblr)\*?$/;
const FLOAT =
  /^(table|figure|sidewaystable|sidewaysfigure|wraptable|wrapfigure|SCtable|SCfigure|deluxetable|threeparttable|margintable|marginfigure|subtable|subfigure)\*?$/;
const ABSTRACT = /^(abstract|onecolabstract|abstracts|keypoints|significancestatement)\*?$/i;
/** Drawings, code and lists of other papers. */
const SKIP =
  /^(thebibliography|tikzpicture|picture|pgfpicture|axis|algorithm|algorithmic|algorithm2e|CCSXML|keyword|keywords|filecontents|feynman|circuitikz|asy)\*?$/;
const CONCLUSION = /conclu|summary|summari|discussion|outlook|closing remarks|zusammenfassung|fazit|résumé|riassunto|resumen/i;
/** A section that holds the results themselves is not one that repeats them. */
const RESULTS = /result|analys|method|data/i;
/** Titles that only name a part of a paper. Others may say which sample or which year the numbers are about. */
const PART_NAME =
  /^[\d.\s]*(?:the |main |our )?(?:abstract|introduction|results?|findings|discussions?|conclusions?|concluding remarks|summary|outlook|analysis|measurements?|experiments?|data|observations?)(?:(?:,| and|,? and the) (?:results?|discussions?|conclusions?|summary|outlook|analysis))*\.?$/i;
const LEVELS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

const STRUCTURE =
  /\n[ \t]*\n\s*|\\(?:(begin|end)\s*\{([^{}\n]{1,60})\}|(input|include|subfile)\s*\{([^{}\n]{1,300})\}|(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)|(caption(?:of\s*\{\w+\})?\*?|tablecaption|footnote|footnotetext|abstract)\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)|(title|subtitle|author|authorrunning|titlerunning|affil|affiliation|address|email|date|institute|thanks|preprint|keywords|pacs|markboth|orcid|collaboration|bibliography|addcontentsline|setlength|newcommand|renewcommand|providecommand)\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)|(startdata)|(appendix|par|item|maketitle|tableofcontents|listof[a-z]+|bibitem|printbibliography)(?![A-Za-z]))/g;

const bareEnv = (name: string) => name.replace(/\*$/, '');
/** For each \\begin, by the place just behind it: where the body of its environment ends, and where its \\end does. */
type Ends = Map<number, [body: number, past: number]>;
/** Looks for all of them at once. Going to the end of a broken file for each \\begin would take forever. */
function endsIn(src: string): Ends {
  const out: Ends = new Map();
  const open = new Map<string, number[]>();
  for (const m of src.matchAll(/\\(begin|end)\s{0,20}\{([^{}\n]{1,60})\}/g)) {
    const past = m.index + m[0].length;
    if (m[1] === 'begin') open.set(m[2], [...(open.get(m[2]) ?? []).slice(-50), past]);
    else {
      const at = open.get(m[2])?.pop();
      if (at !== undefined) out.set(at, [m.index, past]);
    }
  }
  return out;
}

const ABBREV =
  /(?:^|[^\p{L}])(?:Refs?|Eqs?|Eqns?|Figs?|Secs?|Sects?|Tabs?|Chap|Ch|Vol|e\.g|i\.e|et al|vs|cf|resp|approx|ca|Dr|Prof|Mr|Mrs|Ms|St|Nos?|App|[A-Z])\.$/u;
const TRAILING = /(?:\s*~?\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]{0,300}\])*\{[^{}]{0,2000}\}|\s*\\label\{[^{}]{0,200}\}|\\footnotemark(?:\[\d+\])?)+/y;
const STARTS = /(?:\p{Lu}|[($[“"«`]|\\(?![,;:!. ]|[A-Za-z]*cite|ref|eqref))/uy;

/** Where the sentences of a stretch of source begin and end. A full stop inside braces or a formula ends none. */
export function sentenceSpans(src: string, from: number, to: number, ends = endsIn(src)): [number, number][] {
  const out: [number, number][] = [];
  let start = from;
  let depth = 0;
  let math = false;
  const push = (end: number) => {
    let [a, b] = [start, end];
    a += /^(?:[\s~]|\\label\s*\{[^{}]*\}|\\(?:noindent|centering|indent|small|footnotesize)(?![A-Za-z]))*/.exec(src.slice(a, b))![0].length;
    while (b > a && /\s/.test(src[b - 1])) b--;
    if (a < b) out.push([a, b]);
    start = end;
  };
  /** Whether a new sentence can start at `at`, after white space. */
  const opens = (at: number) => {
    let k = at;
    while (k < to && /\s/.test(src[k])) k++;
    return k >= to || (k > at && !!matchAt(STARTS, src, k));
  };
  /** A displayed formula that ends with a full stop ends its sentence. */
  const shown = (a: number, b: number, past: number) => {
    const text = src.slice(Math.max(a, b - 300), b).replace(/\\(label|tag)\s*\{[^{}]*\}|\\(nonumber|notag|quad|qquad|[,;:! ])|[\s~}]/g, '');
    if (text.endsWith('.') && !depth && opens(past)) push(past);
  };
  let formula = from;
  for (let i = from; i < to; i++) {
    const c = src[i];
    if (c === '\\') {
      const next = src[i + 1];
      const env = next === 'b' ? /^\\begin\s*\{([^{}\n]{1,60})\}/.exec(src.slice(i, i + 80)) : null;
      if (env && MATH.test(env[1])) {
        const [body, past] = ends.get(i + env[0].length) ?? [i, i + env[0].length];
        shown(i, body, Math.min(past, to));
        i = Math.max(i, past - 1);
      } else if (next === '(' || next === '[') [math, formula, i] = [true, i, i + 1];
      else if (next === ')' || next === ']') {
        math = false;
        if (next === ']') shown(formula, i, i + 2);
        i++;
      } else i++;
    } else if (c === '$') {
      const two = src[i + 1] === '$';
      if (!math) formula = i;
      else if (two) shown(formula, i, i + 2);
      math = !math;
      if (two) i++;
    } else if (math) continue;
    else if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (c === '.' || c === '?' || c === '!') {
      // \emph{A whole sentence.} ends behind its brace.
      if (depth && src.slice(i + 1, i + 1 + depth) !== '}'.repeat(depth)) continue;
      let end = i + 1 + depth;
      while (end < to && /['"”’)\]]/.test(src[end])) end++;
      const more = matchAt(TRAILING, src, end);
      if (more && end + more[0].length <= to && opens(end + more[0].length)) end += more[0].length;
      else if (!opens(end)) continue;
      // 300 K. is no initial.
      if (c === '.' && ABBREV.test(src.slice(Math.max(from, i - 14), i + 1)) && !/\d[\d)\s~\\,$]{0,6}[A-Z]\.$/.test(src.slice(Math.max(from, i - 14), i + 1)))
        continue;
      push(end);
      depth = 0;
      i = end - 1;
    }
  }
  push(to);
  return out;
}

// ---------------------------------------------------------------- tables
interface Cell {
  from: number;
  to: number;
  text: string;
  odd?: boolean;
  /** It goes across several columns or rows. */
  wide?: boolean;
}
const RULES =
  /^(?:\s|\\(?:hline|toprule|midrule|bottomrule|endhead|endfirsthead|endfoot|endlastfoot|nobreak)(?:\[[^\]]*\])?(?![A-Za-z])|\\(?:cline|cmidrule|addlinespace|rowcolor|noalign|specialrule)(?:\[[^\]]*\]|\([^)]*\)|\{[^{}]*\})*)+/;

/** The rows of a table as stretches of source, each cut into cells. */
function rowsOf(src: string, from: number, to: number, ends: Ends): [number, number][][] {
  const rows: [number, number][][] = [];
  let row: [number, number][] = [];
  let start = from;
  let depth = 0;
  const cell = (end: number, next: number) => (row.push([start, end]), (start = next));
  for (let i = from; i < to && rows.length < 3000; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '&' && !depth) cell(i, i + 1);
    else if (c === '\\') {
      const newline = src[i + 1] === '\\' ? 2 : src.startsWith('\\tabularnewline', i) ? 15 : 0;
      const env = newline ? null : /^\\begin\s*\{([^{}\n]{1,60})\}/.exec(src.slice(i, i + 80));
      if (env) i = (ends.get(i + env[0].length)?.[1] ?? i + env[0].length) - 1;
      else if (newline && !depth) {
        const after = /^\*?(?:\s*\[[^\]]{0,40}\])?/.exec(src.slice(i + newline, i + newline + 60))![0].length;
        cell(i, i + newline + after);
        rows.push(row);
        row = [];
        i = start - 1;
      } else i++;
    }
  }
  cell(to, to);
  rows.push(row);
  return rows;
}

/** Which rows say what the columns are: all before the first that has numbers in it. `(10^19 cm^-3)` is no number. */
function headerRows(grid: Cell[][]): number {
  for (let i = 0; i < grid.length; i++) {
    const filled = grid[i].slice(1).filter((c) => c.text);
    if (i && filled.length && filled.every((c) => saysUnit(c.text) && (!grid[i][0].text || /^[([]/.test(c.text)))) continue;
    // 10^{-19} n is the name of a column.
    const number = (c: Cell) => numeric(c.text) && (i || !/^10\^\{?[-−]?\d+\}? ?[\p{L}|⟨]/u.test(c.text));
    if (filled.length && filled.filter(number).length >= Math.max(1, filled.length / 3)) return i;
  }
  return Math.min(1, grid.length);
}

const withUnit = (cell: string, head: string, row: string, beside = '') => {
  const unit = numeric(cell) && !/[A-Za-z%°µμΩÅ]\S*$/.test(cell.replace(/_\{?\w+\}?|\((?:stat|sys|syst)\.?\)/g, '')) ? unitFor(head, row, beside).text : '';
  return unit ? `${/[±]/.test(cell) && !/^\(.*\)$|10[\^⁻¹²³⁴-⁹]/.test(cell) ? `(${cell})` : cell} ${unit}` : cell;
};
const clip = (s: string, most: number) => (s.length > most ? `${s.slice(0, most).replace(/\s\S*$/, '')} ...` : s);

/** `>{$-$}l` writes something into each cell of a column, and `r@{.}l` makes one number of two. */
const HARMLESS_COLUMN =
  /\\(?:centering|raggedright|raggedleft|arraybackslash|bfseries|itshape|small|footnotesize|scriptsize|quad|extracolsep|hspace|hskip|columncolor|fill)\*?(?![A-Za-z])(?:\s*\{[^{}]*\})?/g;
const addsToCells = (columns: string) =>
  [...columns.matchAll(/[<>@!]\s*(?=\{)/g)].some((m) => {
    const at = m.index + m[0].length;
    const end = closeOf(columns, at);
    return end < 0 || /[^\s$~{}]/.test(columns.slice(at + 1, end - 1).replace(HARMLESS_COLUMN, ''));
  });

/** Whether what stands above a table in its float only places and dresses it. A caption has been read for itself. */
function onlyLayout(above: string): boolean {
  let rest = above;
  for (
    let m = /\\(?:caption|tablecaption)\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)/.exec(rest);
    m;
    m = /\\(?:caption|tablecaption)\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)/.exec(rest)
  ) {
    const past = closeOf(rest, m.index + m[0].length, 100_000);
    if (past < 0) return false;
    rest = rest.slice(0, m.index) + rest.slice(past);
  }
  return /^[\s{}]*$/.test(
    rest
      .slice(0, 20_000)
      .replace(/\\(?:setlength|renewcommand|addtolength)\s*(?:\{[^{}]*\}|\\[A-Za-z]+)\s*\{[^{}]*\}/g, ' ')
      .replace(/\\(?:label|vspace|hspace|captionsetup)\*?\s*\{[^{}]*\}/g, ' ')
      .replace(/\\(?:begin|end)\s*\{(?:center|adjustbox|minipage|threeparttable|ruledtabular|small|footnotesize)\}(?:\s*(?:\{[^{}]*\}|\[[^\]]*\]))*/g, ' ')
      .replace(/\\(?:resizebox|scalebox)\*?\s*\{[^{}]*\}(?:\s*\{[^{}]*\})?/g, ' ')
      .replace(/^\s*\[[htbpH!]+\]/, ' ')
      .replace(/\\(?:centering|small|footnotesize|scriptsize|normalsize|sffamily|noindent|raggedright)(?![A-Za-z])/g, ' '),
  );
}

/** What a float says beside its caption and its table: notes, which may speak about all the numbers. */
const notesIn = (body: string) =>
  (
    /\\(?:tablecomments|tablenotetext|tablefoot|tablefoottext)[^]*|\\begin\s*\{(?:tablenotes|tabnote|minipage|flushleft)\}[^]*/.exec(body)?.[0] ??
    body
      .slice(body.search(/\\end\s*\{(?:tabular|tblr|longtable)/) + 1)
      .replace(/\\(?:caption|label|end|vspace|begin)\b[^]*?\}/g, ' ')
      .replace(/\\[A-Za-z]+/g, ' ')
  ).replace(/\s+/g, ' ');

interface Row {
  from: number;
  to: number;
  text: string;
  cells: PlainCell[];
}
type Read = ((tex: string) => string) & { odd?: boolean };
const WIDE = 100;
/** One line for each row of a table. Every cell repeats the head of its column, because `0.1184(10)` alone says nothing. */
function tableRows(src: string, from: number, to: number, ends: Ends, read: Read, caption: string | null): { rows: Row[]; notes: string } {
  const grid: Cell[][] = [];
  const spill = new Map<number, { left: number; cell: Cell }>();
  for (const cells of rowsOf(src, from, to, ends)) {
    const row: Cell[] = [];
    for (const [a, b] of cells) {
      const skip = RULES.exec(src.slice(a, b))?.[0].length ?? 0;
      const raw = src.slice(a + skip, b);
      const cell: Cell = { from: a + skip, to: b, text: /\\caption/.test(raw) ? '' : read(raw) };
      cell.odd = !!read.odd;
      cell.wide = /\\multi(?:column|row)|\\c(?:line|midrule)/.test(src.slice(a, b));
      const wide = Number(/^\s*\\multicolumn\s*\{\s*(\d{1,2})\s*\}/.exec(raw)?.[1] ?? 1);
      const tall = Number(/\\multirow\s*(?:\[\w\])?\{\s*(\d{1,2})\s*\}/.exec(raw)?.[1] ?? 1);
      for (let k = 0; k < wide; k++) {
        const above = spill.get(row.length);
        if (above && above.left-- > 0 && !cell.text) row.push({ ...cell, text: above.cell.text });
        else {
          if (tall > 1) spill.set(row.length, { left: tall - 1, cell });
          row.push(cell);
        }
      }
    }
    if (row.some((c) => c.text)) grid.push(row);
  }
  const top = headerRows(grid);
  const heads: string[] = [];
  // A second line that only holds units may have them without brackets.
  const bracketed = (c: Cell) => (c.text && !/^[([]/.test(c.text) && saysUnit(c.text) ? { ...c, text: `(${c.text})` } : c);
  for (const row of grid.slice(0, top).map((cells, i) => (i && !cells[0].text ? cells.map(bracketed) : cells)))
    row.forEach((c, i) => c.text && !heads[i]?.includes(c.text) && (heads[i] = heads[i] ? `${heads[i]} ${c.text}` : c.text));
  const units = heads.findIndex((h) => UNIT_HEAD.test(h ?? ''));
  // "Densities in units of 10^19 cm^-3" across the last line speaks about the whole table, like its caption.
  const isNote = (row: Cell[]) =>
    new Set(row.map((c) => c.text).filter(Boolean)).size === 1 && /\p{L}{2,}[^]*\p{L}{2,}/u.test(row[0].text) && /10\^|\bin\b|\bunits?\b/i.test(row[0].text);
  const notes = grid
    .slice(top)
    .filter(isNote)
    .map((row) => `${row[0].text.replace(/^\^(?:\{[^{}]*\}|\S) ?/, '').replace(/\.$/, '')}.`);
  const simple = caption === null ? null : plainCells(grid, `${caption} ${notes.join(' ')}`);
  const rows = grid.slice(top).flatMap((row, r) => {
    const cells = row
      .map((c, i) => [
        heads[i],
        i
          ? withUnit(
              c.text,
              heads[i] ?? '',
              nameOf(row.slice(0, Math.min(i, 6)).map((c, k) => (k === units ? '' : c.text))),
              units >= 0 ? (i !== units && row[units]?.text) || '' : heads[i + 1] ? '' : besideUnit(row[i + 1]?.text ?? ''),
            )
          : c.text,
      ])
      .map(([head, text], i) => ({
        ...row[i],
        text: text && (head ? `${head}: ${text}` : text),
        label: top === 1 ? (simple?.[r]?.[i] ?? null) : null,
        at: head ? head.length + 2 : 0,
        length: row[i].text.length,
      }));
    // A table that is wider than any page is read in parts, each with the name of the row.
    const parts: Row[] = [];
    for (let k = 0; k < cells.length; k += WIDE) {
      const part = cells.slice(k, k + WIDE);
      const said = k ? [cells[0].text].filter(Boolean) : [];
      const plain: PlainCell[] = [];
      let at = said.reduce((n, t) => n + t.length + 2, 0);
      for (const c of part) {
        if (!c.text) continue;
        if (c.label) plain.push({ from: at + c.at, to: at + c.at + c.length, names: c.label.name, unit: c.label.unit, ten: c.label.ten });
        said.push(c.text);
        at += c.text.length + 2;
      }
      if (said.length) parts.push({ from: part[0].from, to: part.at(-1)!.to, text: `${said.join('; ')}.`, cells: plain });
    }
    return parts;
  });
  return { rows, notes: notes.join(' ') };
}

// ---------------------------------------------------------------- the paper

export interface ReadOptions {
  macros?: Macros;
  /** Leave out who is cited, for a paper that is only looked up. */
  noCites?: boolean;
}
/** A sentence or a cell longer than this is a file that is no paper. */
const LONGEST = 12_000;

/** The claims of a paper, in the order in which TeX reads its files. The main document comes first. It stops now and then, so that a page can breathe. */
export function* readingClaims(files: SourceFile[], { macros = macrosIn(files.map((f) => f.src)), noCites }: ReadOptions = {}): Generator<void, Claim[]> {
  const out: Claim[] = [];
  if (!files.length) return out;
  const texts = new Map(files.map((f) => [f.path, f]));
  const main = files[0].path;
  const seen = new Set<string>();
  const budget: { steps: number; odd?: boolean } = { steps: 1_000_000 + 20 * files.reduce((n, f) => n + f.src.length, 0) };
  const read: Read = (tex) => {
    const text = numbersText(tex.slice(0, LONGEST), macros, budget);
    read.odd = budget.odd || tex.length > LONGEST;
    return text;
  };
  let part = 0;
  /** Where the text stands now. A chapter in a file of its own goes on where the main document was. */
  let where: 'abstract' | 'conclusion' | 'text' = 'text';
  let level = 0;
  let open = false;
  const titles: string[] = [];
  let under = '';
  let float: { caption: string; label?: string; odd?: boolean; notes?: string; at: number } | null = null;

  const visit = function* (path: string): Generator<void, void> {
    if (seen.has(path) || seen.size > 500) return;
    seen.add(path);
    const whole = texts.get(path)!.src;
    const src = mask(whole);
    const cited = noCites ? [] : citationsIn(path, whole).flat();
    const ends = endsIn(src);
    /** Broken braces are looked for a few times and then no more. */
    let failed = 0;
    const citesIn = (from: number, to: number) => [...new Set(cited.filter((c) => c.from >= from && c.to <= to).map((c) => c.key))];
    const add = (from: number, to: number, place: Where, text: string, lead = 0, more: Pick<Claim, 'odd' | 'cells'> = {}) =>
      text &&
      out.push({
        file: path,
        from,
        to,
        text,
        lead,
        cites: citesIn(from, to),
        where: place,
        part,
        ...(place === 'conclusion' && open && { open }),
        ...(float?.label && place !== 'text' && { label: float.label }),
        tex: src.slice(from, to),
        ...(under && { under }),
        ...(more.odd && { odd: true }),
        ...(more.cells?.length && { cells: more.cells }),
      });
    const paragraph = (from: number, to: number, place: Where = where) => {
      if (!/\S/.test(src.slice(from, to))) return;
      part++;
      for (const [a, b] of sentenceSpans(src, from, to, ends)) {
        const text = read(src.slice(a, b));
        const { odd } = read;
        // Beside its caption, a float holds settings, pictures and sometimes a note.
        if (!float || place === 'caption' || /(?:\p{L}{2,}[^\p{L}]+){4}/u.test(text)) add(a, b, place, text, 0, { odd });
      }
    };
    /** The text of the braces at `at`, as [start, end] without them, and where it goes on. */
    const braces = (at: number): [number, number, number] => {
      const past = failed < 50 ? closeOf(src, at, 100_000) : -1;
      if (past < 0) failed++;
      return past < 0 ? [at + 1, at + 1, at + 1] : [at + 1, past - 1, past];
    };
    const table = (from: number, to: number, simple: boolean) => {
      const around = float;
      const own = /\\caption\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)/.exec(src.slice(from, to));
      if (own) {
        const [a, b] = braces(from + own.index + own[0].length);
        const caption = read(src.slice(a, b));
        float = { caption, odd: read.odd, label: float?.label ?? /\\label\s*\{([^{}]{1,200})\}/.exec(src.slice(from, to))?.[1], at: around?.at ?? from };
        paragraph(a, b, 'caption');
      }
      // Plain only under a caption of its own, or in a float that says nothing above the table.
      const captioned = !!own || (!!float?.caption && onlyLayout(src.slice(float.at, src.lastIndexOf('\\begin', from))));
      part++;
      const { rows, notes } = tableRows(
        src,
        from,
        to,
        ends,
        read,
        float?.odd || !simple || !captioned ? null : [float?.caption, around?.notes].filter(Boolean).join(' '),
      );
      const lead = [float?.caption, notes].flatMap((said) => (said ? `${clip(said, 420)} ` : [])).join('');
      for (const row of rows) {
        let [a, b] = [row.from, row.to];
        while (a < b && /\s/.test(src[a])) a++;
        while (b > a && /\s/.test(src[b - 1])) b--;
        add(a, b, 'table', lead + row.text, lead.length, {
          cells: row.cells.map((c) => ({ ...c, from: c.from + lead.length, to: c.to + lead.length, names: `${lead}${c.names}` })),
        });
      }
      float = around;
    };

    const begin = src.indexOf('\\begin{document}');
    const last = src.lastIndexOf('\\end{document}');
    const to = last > begin ? last : src.length;
    let at = begin >= 0 ? begin + 16 : 0;
    // Some classes want the abstract before the document.
    const early = begin >= 0 ? /\\abstract\s*(?=\{)/.exec(src.slice(0, begin)) : null;
    if (early) {
      const [a, b] = braces(early.index + early[0].length);
      paragraph(a, b, 'abstract');
    }
    let start = at;
    const flush = (end: number, next: number) => (paragraph(start, end), (start = at = next));
    const back: { env: string; undo: () => void }[] = [];
    let turns = 0;
    while (at < to) {
      if (!(++turns % 40)) yield;
      const m = matchFrom(src, at);
      if (!m || m.index >= to) break;
      const [all, side, env, input, name, heading, holder, aside, data, single] = m;
      const past = m.index + all.length;
      if (side === 'end') {
        const k = back.findLastIndex((b) => b.env === env);
        flush(m.index, past);
        if (k >= 0) for (const b of back.splice(k).reverse()) b.undo();
      } else if (side) {
        const bare = bareEnv(env);
        if (MATH.test(env)) at = ends.get(past)?.[1] ?? past;
        else if (SKIP.test(env)) flush(m.index, ends.get(past)?.[1] ?? past);
        else if (TABLE.test(env)) {
          const [body, over] = ends.get(past) ?? [past, past];
          flush(m.index, over);
          let a = past;
          const groups = /^(tabular[xy]|tabulary|xltabular)$/.test(bare) || env === 'tabular*' ? 2 : 1;
          const option = /^\s*(?:\[[^\]]{0,500}\]\s*)?/;
          let columns = '';
          for (let k = 0; k < groups; k++) {
            a += option.exec(src.slice(a, a + 600))![0].length;
            const from = a;
            if (src[a] === '{') a = braces(a)[2];
            columns = src.slice(from, a);
          }
          table(a, body, !addsToCells(columns));
        } else {
          flush(m.index, past + /^(?:[ \t]*\[[^\]\n]{0,300}\])?/.exec(src.slice(past, past + 310))![0].length);
          if (ABSTRACT.test(env)) {
            const was = where;
            where = 'abstract';
            back.push({ env, undo: () => void (where = was) });
          } else if (FLOAT.test(env) && back.length < 20) {
            const was = float;
            const body = src.slice(past, Math.min(ends.get(past)?.[0] ?? past, past + 300_000));
            const cap = /\\(?:caption|tablecaption)\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)/.exec(body);
            const [a, b] = cap ? braces(past + cap.index + cap[0].length) : [0, 0];
            const caption = cap ? read(src.slice(a, b)) : null;
            float = {
              at: past,
              caption: caption ?? was?.caption ?? '',
              odd: caption === null ? was?.odd : read.odd,
              notes: /table/i.test(env) ? notesIn(body) : '',
              label: /\\label\s*\{([^{}]{1,200})\}/.exec(body)?.[1] ?? was?.label,
            };
            back.push({ env, undo: () => void (float = was) });
          }
        }
      } else if (input) {
        flush(m.index, past);
        const next = resolveInput(main, name.trim(), (p) => texts.has(p));
        if (next) yield* visit(next);
      } else if (heading) {
        const [a, b, over] = braces(past);
        flush(m.index, over);
        const now = LEVELS.indexOf(heading);
        titles.splice(now);
        titles[now] = read(src.slice(a, b));
        under = titles.filter((t) => t && !PART_NAME.test(t)).join('. ');
        if (where === 'text' || now <= level) {
          const title = src.slice(a, b);
          where = /^\s*abstract\s*$/i.test(title) ? 'abstract' : CONCLUSION.test(title) && !RESULTS.test(title) ? 'conclusion' : 'text';
          open = !/conclu|summar|outlook|zusammen|fazit|résum|riassunto|resumen/i.test(title);
          level = now;
        }
      } else if (holder) {
        const [a, b, over] = braces(past);
        if (holder.startsWith('footnote')) {
          // The sentence goes on behind the note.
          at = over;
          const [was, went] = [start, at];
          paragraph(a, b);
          [start, at] = [was, went];
        } else {
          flush(m.index, over);
          paragraph(a, b, holder === 'abstract' ? 'abstract' : 'caption');
        }
      } else if (aside) {
        const over = braces(past)[2];
        flush(m.index, over);
      } else if (data) {
        const stop = src.indexOf('\\enddata', past);
        const head = /\\tablehead\s*(?=\{)[^]{0,5000}$/.exec(src.slice(Math.max(0, m.index - 5000), m.index));
        flush(m.index, stop < 0 ? past : stop + 8);
        if (stop >= 0) deluxe(head ? m.index - head[0].length + /^\\tablehead\s*/.exec(head[0])![0].length : -1, past, stop);
      } else {
        flush(m.index, past);
        if (single === 'appendix') [where, level] = ['text', 0];
      }
    }
    flush(to, to);

    /** The tables of the AASTeX class keep their heads apart from their rows. */
    function deluxe(head: number, from: number, end: number) {
      const first = head >= 0 ? braces(head) : null;
      part++;
      const heads: string[] = [];
      for (const line of first ? rowsOf(src, first[0], first[1], ends) : [])
        line.forEach(([a, b], i) => (heads[i] = [heads[i], read(src.slice(a, b))].filter(Boolean).join(' ')));
      const lead = float?.caption ? `${clip(float.caption, 420)} ` : '';
      for (const cells of rowsOf(src, from, end, ends)) {
        const texts = cells.map(([a, b]) => read(src.slice(a, b)));
        const text = texts
          .map((t, i) => t && (heads[i] ? `${heads[i]}: ${withUnit(t, heads[i], nameOf(texts.slice(0, Math.min(i, 6))))}` : t))
          .filter(Boolean)
          .join('; ');
        if (text) add(cells[0][0], cells.at(-1)![1], 'table', `${lead}${text}.`, lead.length);
      }
    }
  };
  yield* visit(main);
  return out;
}

function matchFrom(src: string, at: number) {
  STRUCTURE.lastIndex = at;
  return STRUCTURE.exec(src);
}

export const claimsOf = (files: SourceFile[], options?: ReadOptions): Claim[] => finish(readingClaims(files, options));

/** A stretch of a cited paper to look a number up in. */
export interface Passage {
  id: string;
  text: string;
  kind: 'text' | 'table' | 'caption';
  /** In a PDF. */
  page?: number;
  /** Where the row of a table begins, behind its caption. */
  lead?: number;
  /** Stretches of the text with commands that aren't known here. */
  odd?: [number, number][];
  cells?: PlainCell[];
  /** The row of a table as it stands in the source. */
  row?: string;
}
/** More than a long thesis has. */
const MOST_PASSAGES = 6000;
/** The paragraphs, captions and table rows of a paper from its source. */
export function* readingPassages(files: SourceFile[]): Generator<void, Passage[]> {
  const out: (Passage & { part: number })[] = [];
  for (const c of yield* readingClaims(files, { noCites: true })) {
    const kind = c.where === 'table' || c.where === 'caption' ? c.where : 'text';
    const last = out.at(-1);
    const joined = kind !== 'table' && last?.part === c.part && last.text.length < 2500;
    if (joined) last.text += ` ${c.text}`;
    else if (out.length < MOST_PASSAGES)
      out.push({
        id: `p${out.length + 1}`,
        text: c.text.slice(0, 4000),
        kind,
        part: c.part,
        ...(kind === 'table' && c.lead && { lead: c.lead }),
        ...(c.cells && { cells: c.cells }),
        ...(kind === 'table' && { row: c.tex!.replace(/\s+/g, ' ').trim().slice(0, 600) }),
      });
    if (c.odd && (joined || out.length < MOST_PASSAGES)) {
      const now = out.at(-1)!;
      (now.odd ??= []).push([now.text.length - Math.min(c.text.length, now.text.length), now.text.length]);
    }
  }
  return out.map(({ part: _, ...p }) => p);
}
export const passagesOf = (files: SourceFile[]): Passage[] => finish(readingPassages(files));
