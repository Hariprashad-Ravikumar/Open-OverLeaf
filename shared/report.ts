import { blindBbl, blindCopy, checkBlind, hidePdfAuthor, pdfAuthors, type BlindReport } from './blind.js';
import { HttpError } from './errors.js';
import { abstractWords, layoutFindings, pictureSize, printedPictures, referencesStart, type FontInfo, type ImageInfo, type Measures } from './limits.js';
import { flatten } from './project.js';
import type { RefKind, RefReport } from './refcheck.js';
import { checkSubmission, stripComments, type Finding, type SubmissionInput, type SubmissionReport } from './submit.js';

/** Everything the window "Check before you submit" shows. */
export interface FullReport extends SubmissionReport {
  /** How the finished pages look. */
  layout: Finding[];
  measures: Measures;
  blind: BlindReport;
  /** Whether the numbers of the paper agree with each other. */
  claims?: Finding[];
  /** What waits in the project, as it is now. */
  work?: Finding[];
  /** The copy without the authors, compiled. Only made when someone asks for it. */
  anonymous?: AnonymousReport;
}

/** What waits in the project itself: the references that the check has something to say about, and comments nobody settled. */
export function openWork(refs: RefReport, comments: number): Finding[] {
  const out: Finding[] = [];
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const about = refs.findings.filter((f) => f.cited);
  const of = (kind: RefKind) => about.filter((f) => f.kind === kind);
  // Entries that lack the same thing are named together, and the first thing an entry lacks speaks for it.
  const lacks = new Map<string, number>();
  for (const f of of('fields')) lacks.set(f.lacks?.[0] ?? '', (lacks.get(f.lacks?.[0] ?? '') ?? 0) + 1);
  const [broken, lacking] = [lacks.get('') ?? 0, [...lacks].filter(([what]) => what).sort((a, b) => b[1] - a[1])];
  const parts = [
    [of('retracted').length, 'paper that was retracted or is in doubt', 'papers that were retracted or are in doubt'] as const,
    [of('missing').length, 'citation without an entry', 'citations without an entry'] as const,
    [of('duplicate').length, 'duplicate', 'duplicates'] as const,
    [broken, 'broken entry', 'broken entries'] as const,
    ...(lacking.length > 3
      ? [[lacking.reduce((n, [, k]) => n + k, 0), 'entry that lacks something', 'entries that lack something'] as const]
      : lacking.map(([what, n]) => {
          const a = /^[aeiou]/.test(what) ? 'an' : 'a';
          return [n, `entry without ${a} ${what}`, `entries without ${a} ${what}`] as const;
        })),
    [of('identifier').length, 'broken DOI or arXiv number', 'broken DOIs or arXiv numbers'] as const,
    [of('record').length, 'entry that differs from Crossref', 'entries that differ from Crossref'] as const,
  ].filter(([n]) => n);
  if (parts.length)
    out.push({
      level: about.some((f) => f.level === 'problem' && f.kind !== 'missing') ? 'problem' : 'advice',
      title: `References: ${parts.map(([n, one, many]) => count(n, one, many)).join(', ')}`,
      detail: 'The check of the references names them and offers to settle most of them.',
      goTo: 'references',
    });
  else if (refs.cited) out.push({ level: 'ok', title: 'References: nothing to fix', detail: '' });
  if (comments)
    out.push({
      level: 'advice',
      title: `${count(comments, 'comment is', 'comments are')} still open`,
      detail: 'Comments are not printed, but someone may have asked for a change that is not made yet.',
      goTo: 'notes',
    });
  return out;
}

export interface AnonymousReport {
  status: string;
  /** Why there is no PDF, or what went wrong in it. */
  error?: string;
  pdf: boolean;
  measures: Measures;
  /** Authors, and people of the project, whose full name still stands on the first page. */
  names: string[];
}

/** What the finished copy is like. `texts` are its pages in words and `first` the first one, where something here can read them. */
export function anonymousReport(
  report: FullReport,
  built: { status: string; entries: SubmissionInput['entries']; pages?: number; pdf: boolean; log: string; toc: string; texts?: string[]; first?: string },
  people: string[] = [],
): AnonymousReport {
  const first = (built.texts?.[0] ?? built.first ?? '').replace(/\s+/g, ' ');
  return {
    status: built.status,
    error: built.status === 'success' ? undefined : (built.entries.find((e) => e.severity === 'error')?.message ?? 'TeX stopped before it was done.'),
    pdf: built.pdf,
    measures: {
      pages: built.pages ?? null,
      refs: built.pages ? referencesStart(built.texts ?? null, built.toc, built.log) : null,
      abstract: report.measures.abstract,
    },
    // One word can be anything. A first and a last name are a person.
    names: [...new Set([...report.blind.names, ...people.filter((n) => /\S\s+\S/.test(n.trim()))])].filter((n) => first.includes(n)),
  };
}

export interface FullInput extends SubmissionInput {
  log: string;
  toc: string;
  pages?: number;
  /** The bytes of a project file. */
  data: (path: string) => Uint8Array;
  /** What the tools for PDFs say, where there are any. */
  pdf?: { fonts?: FontInfo[]; images?: ImageInfo[]; texts?: string[] };
}

export function fullReport(input: FullInput): FullReport {
  const base = checkSubmission(input);
  const read = (rel: string) => input.files.find((f) => f.path === rel)?.text ?? null;
  const authors = new Map<string, string[]>();
  const sizes = new Map<string, { width: number; height: number }>();
  for (const p of base.used) {
    if (!/\.(pdf|png|jpe?g)$/i.test(p)) continue;
    const bytes = input.data(p);
    if (/\.pdf$/i.test(p)) {
      const names = bytes.length < 20e6 ? pdfAuthors(bytes) : [];
      if (names.length) authors.set(p, names);
    } else {
      const size = pictureSize(bytes);
      if (size) sizes.set(p, size);
    }
  }
  let whole = '';
  try {
    whole = flatten(input.mainFile, read);
  } catch {
    // Chapters that hold each other. The compile has already said so.
  }
  const printed = printedPictures(input.log).map((p) => ({ ...p, name: base.used.find((u) => u === p.name || u.endsWith(`/${p.name}`)) ?? p.name }));
  return {
    ...base,
    layout: input.status === 'error' ? [] : layoutFindings({ entries: input.entries, fonts: input.pdf?.fonts, images: input.pdf?.images, printed, sizes }),
    measures: {
      pages: input.pages ?? null,
      refs: input.pages ? referencesStart(input.pdf?.texts ?? null, input.toc, input.log) : null,
      abstract: abstractWords(whole),
    },
    blind: checkBlind({
      mainFile: input.mainFile,
      files: input.files.map((f) => ({ path: f.path, text: f.text, authors: authors.get(f.path) })),
      used: base.used,
    }),
  };
}

export interface PackOptions {
  comments?: boolean;
  all?: boolean;
  /** Without the authors. Then comments and unused files stay out too, since anything could be in them. */
  blind?: boolean;
}

/** Text in an old encoding is kept as bytes, one letter for each, so that it comes back out the same. */
function asLetters(b: Uint8Array): { text: string; back: (s: string) => Uint8Array; old?: boolean } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b), back: (s) => new TextEncoder().encode(s) };
  } catch {
    let text = '';
    for (let i = 0; i < b.length; i += 0x8000) text += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return { text, back: (s) => Uint8Array.from(s, (c) => c.charCodeAt(0)), old: true };
  }
}

/** The files of the package for a journal. */
export function packFiles(
  report: SubmissionReport,
  mainFile: string,
  bbl: { name: string; data: Uint8Array } | null,
  data: (path: string) => Uint8Array,
  opts: PackOptions,
): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const f of opts.all && !opts.blind ? [...report.used, ...report.unused] : report.used) out[f] = data(f);
  if (opts.blind) {
    const texts = new Map<string, ReturnType<typeof asLetters>>();
    for (const [p, b] of Object.entries(out)) if (/\.(tex|ltx|sty|cls|bib)$/i.test(p)) texts.set(p, asLetters(b));
    const copy = blindCopy(new Map([...texts].map(([p, t]) => [p, t.text])), mainFile, report.used);
    for (const [p, text] of copy.files) out[p] = texts.get(p)!.back(text);
    for (const p of copy.drop) delete out[p];
    for (const p of Object.keys(out)) if (/\.pdf$/i.test(p)) out[p] = hidePdfAuthor(out[p]) ?? out[p];
  } else if (!opts.comments)
    for (const [p, b] of Object.entries(out)) {
      if (!/\.(tex|ltx|tikz)$/i.test(p)) continue;
      const { text, back, old } = asLetters(b);
      const next = old ? text : stripComments(text);
      if (next !== text) out[p] = back(next);
    }
  if (bbl) {
    const { text, back } = asLetters(bbl.data);
    out[bbl.name] = opts.blind ? back(blindBbl(text)) : bbl.data;
  }
  if (!Object.keys(out).length) throw new HttpError(400, 'The paper has to compile before it can be packed');
  return out;
}
