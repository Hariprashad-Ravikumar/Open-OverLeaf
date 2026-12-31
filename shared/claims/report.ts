/** What the part "Claims" shows, made the same way on a server and in the browser. */
import { arxivIn, arxivOf, parseBib, plain, shortAuthors, yearOf } from '../bibtex.js';
import type { Finding } from '../submit.js';
import { macrosIn } from './onetext.js';
import { checkingCited, checkingOwn, LeftOut, readLibrary, readNumbers, type Found, type Level, type Library } from './own.js';
import { readingClaims, type Claim, type Passage, type Where } from './sentences.js';

/** The text of a cited paper, as it is kept beside a project. Never one of its files. */
export interface PaperText {
  from: 'arXiv' | 'PDF';
  at: number;
  passages: Passage[];
}

export interface CitedState {
  key: string;
  title: string;
  /** "Gupta et al. (2018)" */
  name: string;
  arxiv: string | null;
  /** How many numbers with an error or a unit stand in sentences that cite it. */
  numbers: number;
  state: 'read' | 'can fetch' | 'needs a PDF';
  from?: 'arXiv' | 'PDF';
}

export interface Spot {
  file: string;
  line: number;
  where: Where;
  text: string;
  number: string;
}
export interface ClaimRow {
  id: string;
  level: Level;
  message: string;
  here: Spot;
  there?: Spot;
  /** Both look the same, as far as they could be read. */
  alike?: boolean;
  /** What a cited paper says. */
  source?: NonNullable<Found['source']> & { name: string; page?: number };
}

export interface ClaimsReport {
  /** Numbers with an error or a unit in the abstract and the conclusion, and how many of them agree with the rest. */
  own: { compared: number; agree: number; rows: ClaimRow[] };
  /** The same for numbers beside a citation of a paper that was read. */
  cited: { compared: number; agree: number; rows: ClaimRow[] };
  /** Numbers that were not compared. */
  left: LeftOut;
  papers: CitedState[];
  /** Sentences without a measured number that cite a paper whose text is there. A model could look at these. */
  questions: number;
  /** Suggestions that nobody has decided yet. Their numbers are read as if they were accepted. */
  suggestions: number;
  /** Whether the paper has an abstract at all. */
  abstract: boolean;
}

export interface ClaimsInput {
  /** The main document. */
  main: string;
  /** The text files of the project. */
  files: { path: string; text: string }[];
  /** What is kept of a cited paper. */
  paper: (key: string, arxiv: string | null) => PaperText | null;
  /** Whether papers can be asked for at arXiv from here. */
  canFetch: boolean;
  /** How many suggestions wait for a decision. The files have them all in them, as if they were accepted. */
  suggestions?: number;
  /** The number that a label got in the last compile. */
  label?: (label: string) => string | undefined;
  /** Numbers of cited papers that were read before. */
  cache?: Pick<WeakMap<PaperText, Library>, 'get' | 'set'>;
}

const TEX = /\.(tex|ltx|rnw|rtex)$/i;
const MOST_ROWS = 400;

export interface Entry {
  title: string;
  name: string;
  arxiv: string | null;
}
/** What the bibliography says about each key, from .bib files and from lists written by hand. */
export function entriesOf(files: ClaimsInput['files']): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const { path, text } of files) {
    if (/\.bib$/i.test(path))
      for (const e of parseBib(text)) {
        const [who, year] = [shortAuthors(e.fields.author ?? e.fields.editor), plain(yearOf(e))];
        const entry = {
          title: plain(e.fields.title),
          name: who ? `${who}${year ? ` (${year})` : ''}` : e.key,
          arxiv: arxivOf(e) ?? [e.fields.url, e.fields.doi, e.fields.note, e.fields.howpublished].map(arxivIn).find(Boolean) ?? null,
        };
        for (const key of [e.key, ...(e.fields.ids ?? '').split(',').map((k) => k.trim())]) if (key && !out.has(key)) out.set(key, entry);
      }
    else if (TEX.test(path) || /\.bbl$/i.test(path))
      for (const m of text.matchAll(/\\bibitem\s*(?:\[[^\]]{0,500}\])?\s*\{([^{}]{1,200})\}([^]{0,1500})/g)) {
        const body = m[2].split(/\\bibitem|\\end\s*\{/)[0];
        const key = m[1].trim();
        if (!out.has(key))
          out.set(key, { title: plain(body.replace(/\\newblock/g, ' ')).slice(0, 200), name: key, arxiv: arxivIn(/arxiv[:./][^\s{}]*/i.exec(body)?.[0]) });
      }
  }
  return out;
}

/** The line of a place, for places in any order. */
function linesOf(text: string): (pos: number) => number {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (pos) => {
    let [a, b] = [0, starts.length];
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      if (starts[mid] <= pos) a = mid;
      else b = mid;
    }
    return a + 1;
  };
}

/** The main document first, then every other file that TeX could read. */
export const sourcesOf = ({ main, files }: Pick<ClaimsInput, 'main' | 'files'>) => {
  const tex = files.filter((f) => /\.(tex|ltx|rnw|rtex|bbl|tikz|inc)$/i.test(f.path) && f.path !== main);
  const first = files.find((f) => f.path === main);
  return first ? [first, ...tex].map((f) => ({ path: f.path, src: f.text })) : [];
};
export const readClaims = (input: Pick<ClaimsInput, 'main' | 'files'>) =>
  readingClaims(sourcesOf(input), { macros: macrosIn(input.files.filter((f) => /\.(tex|ltx|sty|cls|def|rnw|rtex)$/i.test(f.path)).map((f) => f.text)) });

/** One line for the check of the whole paper. */
export function claimsWork({ own }: ClaimsReport): Finding[] {
  const n = own.rows.filter((r) => r.level === 'differs').length;
  if (n)
    return [
      {
        level: 'advice',
        title: `${n} ${n === 1 ? 'number differs' : 'numbers differ'} between two places of the paper`,
        detail: own.rows[0].message,
        goTo: 'claims',
      },
    ];
  const look = own.rows.length;
  if (look)
    return [
      {
        // When all of them seem to say the same, there is nothing to hurry about.
        level: own.rows.every((r) => r.alike) ? 'ok' : 'advice',
        title: `${look} ${look === 1 ? 'number is' : 'numbers are'} worth a look in Claims`,
        detail: own.rows[0].message,
        goTo: 'claims',
      },
    ];
  // It says nothing when there was nothing to compare.
  return own.compared ? [{ level: 'ok', title: `The numbers in the abstract and the conclusion: no differences found`, detail: '' }] : [];
}

/** A whole sentence that says something about a cited paper. */
export const isQuestion = (c: Claim) => c.cites.length > 0 && c.where !== 'table' && c.where !== 'caption' && c.text.length >= 40;

export function* checkingClaims(input: ClaimsInput): Generator<void, ClaimsReport> {
  const claims = yield* readClaims(input);
  const numbers = yield* readNumbers(claims);
  const entries = entriesOf(input.files);
  const names = { label: input.label, paper: (key: string) => entries.get(key)?.name ?? key };

  const papers = new Map<string, CitedState>();
  const texts = new Map<string, PaperText>();
  for (const c of claims)
    for (const key of c.cites) {
      if (papers.has(key) || key === '*') continue;
      const e = entries.get(key);
      const text = input.paper(key, e?.arxiv ?? null);
      if (text) texts.set(key, text);
      papers.set(key, {
        key,
        title: e?.title || key,
        name: e?.name ?? key,
        arxiv: e?.arxiv ?? null,
        numbers: 0,
        state: text ? 'read' : input.canFetch && e?.arxiv ? 'can fetch' : 'needs a PDF',
        ...(text && { from: text.from }),
      });
    }
  for (const n of numbers.of) if (n.q.errors.length || n.q.unit) for (const key of n.at.claim!.cites) if (papers.has(key)) papers.get(key)!.numbers++;

  const library: Library = new Map();
  for (const [key, text] of texts) {
    if (!papers.get(key)!.numbers) continue;
    let known = input.cache?.get(text);
    if (!known) {
      known = yield* readLibrary([{ key, pdf: text.from === 'PDF', passages: text.passages }]);
      input.cache?.set(text, known);
    }
    // The same text can stand behind another key by now.
    for (const list of known.values()) library.set(key, list);
  }

  const left = new LeftOut();
  const own = yield* checkingOwn(numbers, names, left);
  const cited = yield* checkingCited(numbers, library, names, left);

  const line = new Map<string, (pos: number) => number>();
  /** `quoted` is there when the number wasn't read for sure. Then the source is shown as it stands. */
  const spot = (c: Claim, number: string, quoted?: string): Spot => {
    if (!line.has(c.file)) line.set(c.file, linesOf(input.files.find((f) => f.path === c.file)!.text));
    const text = quoted !== undefined && c.tex !== undefined ? c.tex.replace(/\s+/g, ' ').trim() : c.text.slice(c.where === 'table' ? c.lead : 0);
    return { file: c.file, line: line.get(c.file)!(c.from), where: c.where, text: text.slice(0, 1200), number: quoted ?? number };
  };
  const row = (f: Found): ClaimRow => ({
    id: f.id,
    level: f.level,
    message: f.message,
    here: spot(f.claim, f.number, f.quoted),
    ...(f.other && { there: spot(f.other.claim, f.other.number, f.other.quoted) }),
    ...(f.alike && { alike: true }),
    ...(f.source && {
      source: { ...f.source, name: names.paper(f.source.key), page: texts.get(f.source.key)?.passages.find((p) => p.id === f.source!.passage)?.page },
    }),
  });
  const order = (f: Found) => (f.level === 'differs' ? 0 : f.alike ? 2 : 1);
  const part = (list: Found[], counts: (f: Found) => boolean) => {
    const loud = list.filter((f) => f.level !== 'fine').sort((a, b) => order(a) - order(b));
    const counted = list.filter(counts);
    return { compared: counted.length, agree: counted.filter((f) => f.level === 'fine').length, rows: loud.slice(0, MOST_ROWS).map(row) };
  };
  const measured = new Set(numbers.of.filter((n) => n.q.errors.length || n.q.unit).map((n) => n.at.claim));
  return {
    questions: claims.reduce((n, c) => n + (isQuestion(c) && !measured.has(c) ? c.cites.filter((k) => texts.has(k)).length : 0), 0),
    own: part(own, (f) => f.claim.where === 'abstract' || f.claim.where === 'conclusion'),
    cited: part(cited, () => true),
    left,
    suggestions: input.suggestions ?? 0,
    papers: [...papers.values()].sort((a, b) => b.numbers - a.numbers),
    abstract: claims.some((c) => c.where === 'abstract'),
  };
}
