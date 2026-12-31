import { arxivIn, arxivOf, balanced, bare, doiIn, firstAuthor, fold, identities, parseBib, plain, samePaper, yearOf, type BibEntry } from './bibtex.js';
import { codeOnly } from './submit.js';

/**
 * Looks over a project's bibliography. It works on text alone, so the browser edition uses it too.
 * What Crossref says about an entry comes in as `records`, when someone asked for it.
 */
export type RefKind = 'missing' | 'retracted' | 'duplicate' | 'fields' | 'identifier' | 'names' | 'record' | 'capitals' | 'unused';

export interface RefFinding {
  /** Stays the same as long as the finding does, so that a fix can name it. */
  id: string;
  kind: RefKind;
  level: 'problem' | 'advice' | 'hint';
  key: string;
  title: string;
  file: string;
  line: number;
  text: string;
  /** What the button that fixes it says. */
  fix?: string;
  /** The DOI of a notice or a published version, to read more. */
  doi?: string;
  /** The entry is printed, because something cites it. */
  cited?: boolean;
  /** What an entry of its kind needs and this one hasn't got, such as "journal". */
  lacks?: string[];
}

export interface RefReport {
  entries: number;
  cited: number;
  /** The .bib files that were checked, and those the paper does not load. */
  files: string[];
  skipped: string[];
  findings: RefFinding[];
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}
export type FileEdits = Map<string, TextEdit[]>;

/** What Crossref has about an entry, cut down to what the check needs. */
export interface CrossrefRecord {
  doi: string;
  title: string;
  /** Every year Crossref gives: online, in print, in the issue. */
  years: number[];
  /** Family names. */
  authors: string[];
  type: string;
  venue: string;
  /** Notices about this paper. */
  notices: { type: string; doi: string }[];
  /** The paper this one is a notice about. */
  noticeOf: string | null;
  published: string | null;
}
export interface LookedUp {
  by: 'doi' | 'title';
  /** Null when Crossref has nothing. */
  record: CrossrefRecord | null;
}

/** How far the look-up at Crossref is. */
export interface LookupProgress {
  running: boolean;
  done: number;
  total: number;
  error: string | null;
  /** When Crossref was last asked. */
  at: number | null;
}

export interface CheckInput {
  files: { path: string; text: string }[];
  /** .bib files that another library fills. A change there would be lost, so it isn't offered. */
  linked?: string[];
  record?: (e: BibEntry) => LookedUp | undefined;
}

interface Placed extends BibEntry {
  file: string;
  /** Which one it is among entries with this key in this file. */
  nth: number;
}
interface Cited {
  key: string;
  file: string;
  line: number;
  from: number;
  to: number;
}
/** One citation command, with all the keys in it. */
type CiteGroup = Cited[];

const SOURCE = /\.(tex|ltx|tikz|sty|cls|rnw|rtex)$/i;
export const readsRefs = (path: string) => SOURCE.test(path) || /\.bib$/i.test(path);

// ---------------------------------------------------------------- citations
const NOT_CITES = /^(citestyle|setcitestyle|citetext|newcites|citereset\w*|DeclareCite\w*|defbibcite)$/i;

/** Every \cite in a file. Works for natbib, biblatex and any command with "cite" in its name. */
export function citationsIn(file: string, text: string): CiteGroup[] {
  const code = codeOnly(text);
  const out: CiteGroup[] = [];
  let [line, counted] = [1, 0];
  for (const m of code.matchAll(/\\([A-Za-z]*cite[A-Za-z]*)\*?/gi)) {
    if (NOT_CITES.test(m[1])) continue;
    const many = /cites$/i.test(m[1]);
    // \volcite{2}{key}: the first pair of braces holds the volume.
    let skip = /volcite$/i.test(m[1]) ? 1 : 0;
    let i = m.index + m[0].length;
    for (let first = true; first || many || skip >= 0; first = false) {
      const next = /^(?:\s*(?:\[[^\]]*\]|<[^>]*>|\([^)]*\)))*\s*\{([^{}]*)\}/.exec(code.slice(i, i + 5000));
      if (!next) break;
      const start = i + next[0].length - 1 - next[1].length;
      i += next[0].length;
      if (skip-- > 0) continue;
      const group: CiteGroup = [];
      for (const part of next[1].matchAll(/[^,]+/g)) {
        const key = part[0].trim();
        // \newcommand{\see}[1]{\cite{#1}} names no paper.
        if (!key || /[#\\]/.test(key)) continue;
        const from = start + part.index + part[0].indexOf(key);
        for (; counted < from; counted++) if (code[counted] === '\n') line++;
        group.push({ key, file, line, from, to: from + key.length });
      }
      if (group.length) out.push(group);
      if (!many) break;
    }
  }
  return out;
}

/** The .bib files that some \\bibliography or \\addbibresource names. */
export const bibNames = (sources: string[]): string[] =>
  sources
    .flatMap((text) => [...codeOnly(text).matchAll(/\\(?:no)?(?:bibliography|addbibresource)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g)])
    .flatMap((m) => m[1].split(','))
    .map((n) => n.trim().replace(/(\.bib)?$/i, '.bib'))
    .filter((n) => n !== '.bib' && !/[\\#]/.test(n));
export const isLoaded = (path: string, names: string[]) => names.some((n) => path === n || path.endsWith(`/${n.replace(/^(\.\.?\/)+/, '')}`));

interface Read {
  entries: Placed[];
  /** Entries in .bib files that the paper does not load, when it does load others. */
  aside: Placed[];
  skipped: string[];
  cited: Map<string, Cited>;
  /** The entry is cited, or a cited one leans on it. */
  used: (e: BibEntry) => boolean;
  groups: CiteGroup[];
  texts: Map<string, string>;
}

function readAll(files: CheckInput['files']): Read {
  const entries: Placed[] = [];
  const groups: CiteGroup[] = [];
  for (const { path, text } of files) {
    if (/\.bib$/i.test(path)) {
      const seen = new Map<string, number>();
      for (const e of parseBib(text)) {
        const nth = seen.get(e.key) ?? 0;
        seen.set(e.key, nth + 1);
        entries.push({ ...e, file: path, nth });
      }
    } else if (SOURCE.test(path)) groups.push(...citationsIn(path, text));
  }
  const paths = files.map((f) => f.path).filter((p) => /\.bib$/i.test(p));
  const names = bibNames(files.filter((f) => SOURCE.test(f.path)).map((f) => f.text));
  // When none of them is found, the paper loads its bibliography in a way that can't be read from here.
  const skipped = paths.some((p) => isLoaded(p, names)) ? paths.filter((p) => !isLoaded(p, names)) : [];
  const [kept, aside] = [entries.filter((e) => !skipped.includes(e.file)), entries.filter((e) => skipped.includes(e.file))];
  const cited = new Map<string, Cited>();
  for (const c of groups.flat()) if (!cited.has(c.key)) cited.set(c.key, c);
  return { entries: kept, aside, skipped, cited, used: usedIn(kept, cited), groups, texts: new Map(files.map((f) => [f.path, f.text])) };
}

function usedIn(entries: Placed[], cited: Map<string, Cited>): (e: BibEntry) => boolean {
  if (cited.has('*')) return () => true;
  const used = new Set(cited.keys());
  // An entry can be there for another one: its proceedings, or a set.
  for (let grew = true; grew;) {
    grew = false;
    for (const e of entries)
      if (used.has(e.key) || listed(e.fields.ids).some((k) => used.has(k)))
        for (const k of [e.key, ...POINTERS.flatMap((p) => listed(e.fields[p]))]) if (!used.has(k)) grew = !!used.add(k);
  }
  return (e) => used.has(e.key);
}

/** The entries worth asking Crossref about: the cited ones, or all of them before anything is cited. */
export function citedEntries(input: CheckInput): BibEntry[] {
  const { entries, used } = readAll(input.files);
  const list = entries.filter(used);
  return list.length ? list : entries;
}

/** Fields that name other entries. */
const POINTERS = ['crossref', 'xdata', 'related', 'entryset', 'xref'];
const listed = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);

// ---------------------------------------------------------------- the check
const NEEDS: Record<string, string[]> = {
  article: ['author', 'title', 'journal|journaltitle|eprint', 'year|date'],
  book: ['author|editor', 'title', 'publisher', 'year|date'],
  inbook: ['author|editor', 'title', 'publisher', 'year|date'],
  incollection: ['author', 'title', 'booktitle', 'publisher', 'year|date'],
  inproceedings: ['author', 'title', 'booktitle', 'year|date'],
  conference: ['author', 'title', 'booktitle', 'year|date'],
  proceedings: ['title', 'year|date'],
  phdthesis: ['author', 'title', 'school|institution', 'year|date'],
  mastersthesis: ['author', 'title', 'school|institution', 'year|date'],
  thesis: ['author', 'title', 'school|institution', 'year|date'],
  techreport: ['author', 'title', 'institution', 'year|date'],
  report: ['author', 'title', 'institution', 'year|date'],
  unpublished: ['author', 'title'],
  online: ['title', 'url|doi|eprint'],
  manual: ['title'],
  misc: ['title|howpublished|note'],
};
/** What to call the field in a sentence. */
const CALLED: Record<string, string> = {
  'author|editor': 'author or editor',
  'school|institution': 'school',
  'url|doi|eprint': 'web address',
  howpublished: 'title',
};
const called = (need: string) => CALLED[need] ?? need.split('|')[0];
const and = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** Splits an author list the way BibTeX does: at "and" outside braces. */
function names(field: string): string[] {
  const out = [''];
  let depth = 0;
  for (const part of field.split(/(\s+and\s+|[{}])/i)) {
    if (part === '{') depth++;
    else if (part === '}') depth--;
    if (depth === 0 && /^\s+and\s+$/i.test(part)) out.push('');
    else out[out.length - 1] += part;
  }
  return out.map((n) => n.trim()).filter(Boolean);
}

const upper = (w: string) => /^\p{Lu}[\p{Lu}'’-]{2,}$/u.test(w);
/** SMITH, JOHN. A group in braces, such as {CERN}, is meant to be like that. */
const shouted = (name: string) => {
  const words = name.split(/[\s,]+/).filter(Boolean);
  const last = name.includes(',') ? (name.split(',')[0].trim().split(/\s+/).pop() ?? '') : (words.at(-1) ?? '');
  return !/[{}\\]/.test(name) && words.length > 1 && upper(last);
};
const quieter = (name: string) => {
  const calm = (part: string, from: number) => part.replace(new RegExp(`\\p{Lu}{${from},}`, 'gu'), (w) => w[0] + w.slice(1).toLowerCase());
  // Two capitals are a family name such as WU, or the initials of a first name.
  const cut = name.includes(',') ? name.indexOf(',') : -1;
  if (cut >= 0) return calm(name.slice(0, cut), 2) + calm(name.slice(cut), 3);
  return name.replace(/^(.*\s)?(\S+)$/, (_m, given: string | undefined, family: string) => calm(given ?? '', 3) + calm(family, 2));
};

const ET_AL = /(?:,?\s*(?:and\s+)?|\s+)\bet\.?\s*al\b\.?,?/i;

/** Words that a style in sentence case would print in small letters: QCD, mRNA, arXiv. */
const loose = (title: string): string[] => {
  let depth = 0;
  let open = '';
  for (let i = 0; i < title.length; i++) {
    if (title[i] === '\\' || title[i] === '$') return [];
    if (title[i] === '{') depth++;
    if (!depth) open += title[i];
    else open += ' ';
    if (title[i] === '}') depth--;
  }
  const found = open.match(/[\p{L}\p{N}]+/gu)?.filter((w) => /\p{L}.*\p{Lu}/u.test(w)) ?? [];
  // A title in capitals throughout is a different matter.
  return !/\p{Ll}/u.test(open) ? [] : [...new Set(found)];
};
const protect = (title: string) => {
  const words = new Set(loose(title));
  return title.replace(/\{[^}]*\}|[\p{L}\p{N}]+/gu, (w) => (words.has(w) ? `{${w}}` : w));
};

interface Fixable extends RefFinding {
  /** Works out the change. Null when there is nothing left to do. */
  edits?: () => FileEdits | null;
}

const LEVEL = { problem: 0, advice: 1, hint: 2 };
const ORDER: RefKind[] = ['retracted', 'missing', 'duplicate', 'identifier', 'record', 'fields', 'names', 'unused', 'capitals'];

function look(input: CheckInput): { report: RefReport; findings: Fixable[] } {
  const read = readAll(input.files);
  const { entries: all, aside, skipped, groups, texts, used } = read;
  const linked = new Set(input.linked ?? []);
  const cited = new Map(read.cited);
  cited.delete('*');
  // A linked library can hold thousands of papers that this one has no use for.
  const entries = all.filter((e) => !linked.has(e.file) || used(e));
  const findings: Fixable[] = [];

  const add = (kind: RefKind, level: RefFinding['level'], e: Placed, text: string, more: Partial<Fixable> & { tag?: string } = {}) => {
    const { tag, ...rest } = more;
    findings.push({
      id: [kind, e.file, e.key, e.nth, tag].filter((x) => x !== undefined).join('|'),
      kind,
      level,
      key: e.key,
      title: plain(e.fields.title),
      file: e.file,
      line: e.line,
      text,
      cited: used(e),
      ...(rest.fix && !rest.edits ? {} : rest),
    });
  };
  /** The button for changing one field. It is missing when the change could not be kept or made safely. */
  const change = (fix: string, e: Placed, field: string, value: string): Partial<Fixable> => {
    const edit = !linked.has(e.file) && setField(e, field, value, texts.get(e.file)!);
    return edit ? { fix, edits: () => new Map([[e.file, [edit]]]) } : {};
  };

  // Cited and not there.
  const known = new Set(all.flatMap((e) => [e.key, ...listed(e.fields.ids)]));
  for (const { text } of input.files)
    if (text.includes('\\bibitem')) for (const m of text.matchAll(/\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) known.add(m[1].trim());
  const nearly = new Map(all.map((e) => [bare(e.key), e.key]));
  const elsewhere = new Map(aside.map((e) => [e.key, e.file]));
  for (const [key, at] of cited) {
    if (known.has(key)) continue;
    const near = nearly.get(bare(key));
    findings.push({
      id: `missing|${key}`,
      kind: 'missing',
      level: 'problem',
      key,
      title: '',
      cited: true,
      file: at.file,
      line: at.line,
      text: elsewhere.has(key)
        ? `Its entry is in ${elsewhere.get(key)}, and the paper does not load that file.`
        : near
          ? `No .bib file has this key. There is one called ${near}.`
          : 'No .bib file has this key, so it prints as a question mark.',
      ...(near ? { fix: `Cite ${near}`, edits: () => renameCites(groups, key, near) } : {}),
    });
  }

  // The same paper or the same key twice.
  const first = new Map<string, Placed>();
  const doubled = new Set<Placed>();
  for (const e of entries) {
    const twin = first.get(`key:${e.key}`);
    if (twin) {
      doubled.add(e);
      const same = samePaper(e, twin);
      const where = twin.file === e.file ? `line ${twin.line}` : `${twin.file}, line ${twin.line}`;
      add(
        'duplicate',
        'problem',
        e,
        `The key ${e.key} is already used in ${where}.${same ? '' : ' That is a different paper, so give this one another key.'}`,
        {
          ...(same && !linked.has(e.file) && e.closed ? { fix: 'Remove this copy', edits: () => new Map([[e.file, [removal(e, texts.get(e.file)!)]]]) } : {}),
        },
      );
    } else first.set(`key:${e.key}`, e);
  }
  for (const e of entries) {
    if (doubled.has(e)) continue;
    const ids = identities(e);
    const twin = ids.map((id) => first.get(id)).find((t) => t && t.key !== e.key && samePaper(t, e));
    for (const id of ids) if (!first.has(id)) first.set(id, e);
    if (!twin) continue;
    const [keep, drop] = better(twin, e, linked, cited);
    const shared = identities(keep).find((id) => identities(drop).includes(id))!;
    const why = shared.startsWith('doi:') ? 'the same DOI' : shared.startsWith('arxiv:') ? 'the same arXiv number' : 'the same title and year';
    const possible = !linked.has(drop.file) && drop.closed;
    add('duplicate', 'advice', drop, `It has ${why} as ${keep.key}, so the paper would be listed twice.`, {
      tag: keep.key,
      ...(possible ? { fix: `Remove it and cite ${keep.key}`, edits: () => merge(read, keep, drop) } : {}),
    });
  }

  for (const e of entries)
    if (!used(e) && !doubled.has(e))
      add('unused', 'hint', e, 'Nothing in this project cites it.', {
        ...(e.closed ? { fix: 'Remove this entry', edits: () => new Map([[e.file, [removal(e, texts.get(e.file)!)]]]) } : {}),
      });

  for (const e of entries) {
    const f = e.fields;
    if (!e.closed) {
      add('fields', 'problem', e, 'This entry has no closing brace, or a field in it is broken. BibTeX may skip it and the ones after it.', { tag: 'open' });
      continue;
    }
    // Inherits what it lacks from another entry.
    const lacks = f.crossref || f.xdata ? [] : (NEEDS[e.type] ?? []).filter((need) => !need.split('|').some((n) => plain(f[n])));
    if (lacks.length)
      add('fields', 'advice', e, `An @${e.type} needs ${lacks.length > 1 ? 'these fields' : 'this field'}: ${and(lacks.map(called))}.`, {
        lacks: lacks.map(called),
      });

    if (f.doi?.trim()) {
      const doi = doiIn(f.doi);
      const typed = f.doi.trim().replace(/\\([_%&#])/g, '$1');
      if (!doi) add('identifier', 'problem', e, `${short(f.doi)} is not a DOI. A DOI starts with 10. and has a slash in it.`);
      else if (doi !== typed) {
        add('identifier', 'advice', e, 'The DOI field should hold only the part from 10. on. Styles put https://doi.org/ in front of it themselves.', {
          tag: 'doi',
          ...change(`Change it to ${doi}`, e, 'doi', doi),
        });
      }
    }
    const says = f.archiveprefix ?? f.eprinttype;
    if (f.eprint?.trim() && says && /arxiv/i.test(says)) {
      const number = arxivIn(f.eprint);
      const month = Number(/^\d\d(\d\d)\./.exec(number ?? '')?.[1] ?? 1);
      if (!number || month < 1 || month > 12)
        add('identifier', 'problem', e, `${short(f.eprint)} is not an arXiv number. They look like 1706.03762 or hep-th/9711200.`, { tag: 'arxiv' });
      else if (!/^[\w.-]+(\/\d+)?$/.test(f.eprint.trim()))
        add('identifier', 'advice', e, 'The eprint field should hold only the arXiv number.', {
          tag: 'arxiv',
          ...change(`Change it to ${number}`, e, 'eprint', number),
        });
    }

    for (const field of ['author', 'editor']) {
      const value = f[field];
      if (!value) continue;
      if (ET_AL.test(value)) {
        const next = value.replace(ET_AL, ' and others').trim();
        add('names', 'advice', e, `The ${field} list has "et al." in it, and BibTeX takes that for a name. Name everyone, or write "and others".`, {
          tag: `${field}-etal`,
          ...change('Write "and others"', e, field, next),
        });
      }
      const list = names(value);
      const loud = list.filter(shouted);
      if (loud.length)
        add('names', 'advice', e, `${loud.length === 1 ? 'A name is' : `${loud.length} names are`} in capitals: ${short(loud[0])}.`, {
          tag: `${field}-capitals`,
          // MCDONALD can't be turned back without knowing the person.
          ...(loud.some((n) => /\bMA?C\p{Lu}{3}|['’]/u.test(n))
            ? {}
            : change(`Write ${quieter(loud[0])}`, e, field, list.map((n) => (shouted(n) ? quieter(n) : n)).join(' and '))),
        });
      const run = list.find((n) => (n.replace(/\{[^}]*\}/g, '').match(/,/g) ?? []).length > 2);
      if (run)
        add('names', 'advice', e, `BibTeX reads "${short(run)}" as one name. Put "and" between the people in place of commas.`, { tag: `${field}-commas` });
    }

    const words = loose(f.title ?? '');
    if (words.length)
      add('capitals', 'hint', e, `Some styles print the title in small letters. Put braces around ${and(words)} to keep the capitals.`, {
        ...change('Add the braces', e, 'title', protect(f.title)),
      });

    const online = input.record?.(e);
    if (online)
      for (const o of onlineFindings(e, online))
        add(o.kind, o.level, e, o.text, { tag: o.tag, doi: o.doi, ...(o.set ? change(o.set.label, e, o.set.field, o.set.value) : {}) });
  }

  findings.sort((a, b) => LEVEL[a.level] - LEVEL[b.level] || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.file.localeCompare(b.file) || a.line - b.line);
  return {
    findings,
    report: {
      entries: all.length,
      cited: cited.size,
      files: input.files.map((f) => f.path).filter((p) => /\.bib$/i.test(p) && !skipped.includes(p)),
      skipped,
      findings: findings.map(({ edits: _edits, ...f }) => f),
    },
  };
}

export const checkReferences = (input: CheckInput): RefReport => look(input).report;

/** The changes that settle these findings, worked out again from the text as it is now. */
export function fixReferences(input: CheckInput, ids: string[]): { edits: FileEdits; fixed: string[] } {
  const wanted = new Set(ids);
  const all: FileEdits = new Map();
  const fixed: string[] = [];
  for (const f of look(input).findings) {
    if (!wanted.has(f.id)) continue;
    const mine = f.edits?.();
    if (!mine) continue;
    // Two fixes in the same place wait for the next round.
    const free = [...mine].every(([file, list]) => list.every((e) => !(all.get(file) ?? []).some((o) => e.from < o.to && o.from < e.to)));
    if (!free) continue;
    for (const [file, list] of mine) all.set(file, [...(all.get(file) ?? []), ...list]);
    fixed.push(f.id);
  }
  for (const [file, list] of all) {
    if (list.length) list.sort((a, b) => a.from - b.from);
    else all.delete(file);
  }
  return { edits: all, fixed };
}

const short = (s: string) => {
  const p = plain(s);
  return p.length > 60 ? `${p.slice(0, 57).trimEnd()}…` : p;
};

// ---------------------------------------------------------------- changes
function setField(e: Placed, field: string, value: string, text: string): TextEdit | null {
  if (!e.closed || !balanced(value)) return null;
  const at = e.spans[field];
  if (at) return at.whole ? { from: at.from, to: at.to, insert: `{${value}}` } : null;
  // After the last field, on a line like the ones above it.
  const last = Object.values(e.spans).sort((a, b) => b.to - a.to)[0];
  if (!last) return null;
  const row = /\n([ \t]*)[\w-]+[ \t]*=[^\n]*$/.exec(text.slice(e.at, last.from));
  return { from: last.to, to: last.to, insert: `,${row ? `\n${row[1]}` : ' '}${field} = {${value}}` };
}

/** Takes an entry out, and the empty line that would stay behind. */
function removal(e: Placed, text: string): TextEdit {
  const end = e.at + e.raw.length;
  const after = /^[ \t]*(\n[ \t]*(?=\n))*\n?/.exec(text.slice(end))![0].length;
  const lineStart = /(^|\n)[ \t]*$/.test(text.slice(0, e.at));
  return { from: e.at, to: lineStart ? end + after : end, insert: '' };
}

/** Which of two entries for one paper stays: the one that can't be changed, then the one with a DOI, then the one that says more. */
function better(a: Placed, b: Placed, linked: Set<string>, cited: Map<string, Cited>): [keep: Placed, drop: Placed] {
  const worth = (e: Placed) => [
    linked.has(e.file) ? 1 : 0,
    doiIn(e.fields.doi) ? 1 : 0,
    cited.has(e.key) ? 1 : 0,
    Object.values(e.fields).filter(Boolean).length,
  ];
  const [x, y] = [worth(a), worth(b)];
  const i = x.findIndex((v, n) => v !== y[n]);
  return i >= 0 && y[i] > x[i] ? [b, a] : [a, b];
}

/** Cites `to` wherever `from` was cited. A key that is already in the same command isn't put there twice. */
function renameCites(groups: CiteGroup[], from: string, to: string): FileEdits {
  const out: FileEdits = new Map();
  for (const group of groups) {
    let there = group.some((c) => c.key === to);
    for (const [i, c] of group.entries()) {
      if (c.key !== from) continue;
      const list = out.get(c.file) ?? [];
      out.set(c.file, list);
      if (!there) list.push({ from: c.from, to: c.to, insert: to });
      else if (i > 0) list.push({ from: group[i - 1].to, to: c.to, insert: '' });
      else list.push({ from: c.from, to: group[1].from, insert: '' });
      there = true;
    }
  }
  return out;
}

function merge({ entries, groups, texts }: Read, keep: Placed, drop: Placed): FileEdits {
  const out = renameCites(groups, drop.key, keep.key);
  const put = (file: string, edit: TextEdit) => out.set(file, [...(out.get(file) ?? []), edit]);
  put(drop.file, removal(drop, texts.get(drop.file)!));
  // Entries that lean on the one that goes.
  for (const e of entries)
    for (const p of e === drop ? [] : POINTERS) {
      if (!listed(e.fields[p]).includes(drop.key)) continue;
      const value = [...new Set(listed(e.fields[p]).map((k) => (k === drop.key ? keep.key : k)))].join(',');
      const edit = setField(e, p, value, texts.get(e.file)!);
      if (edit) put(e.file, edit);
    }
  return out;
}

// ---------------------------------------------------------------- what Crossref says
interface Online {
  kind: RefKind;
  level: RefFinding['level'];
  text: string;
  tag: string;
  doi?: string;
  set?: { label: string; field: string; value: string };
}

const words = (s: string) => fold(plain(s)).match(/[\p{L}\p{N}]+/gu) ?? [];

/** How much two titles have in common, from 0 to 1. A missing subtitle doesn't count against them. */
export function likeness(a: string, b: string): number {
  const [x, y] = [words(a), words(b)];
  if (!x.length || !y.length) return 0;
  const [p, q] = [x.join(''), y.join('')];
  const [less, more] = p.length < q.length ? [p, q] : [q, p];
  if (less === more || (less.length >= 15 && more.startsWith(less))) return 1;
  const left = [...y];
  let shared = 0;
  for (const w of x) {
    const i = left.indexOf(w);
    if (i >= 0) (shared++, left.splice(i, 1));
  }
  return (2 * shared) / (x.length + y.length);
}

/** Publishers put this in front of the title of a retracted paper. */
const RETRACTED = /^\s*\[?(retracted|withdrawn)( article| paper| chapter)?\]?\s*[:.-]\s*/i;

/** The record among search results that is this very paper, or null. */
export function pickRecord(e: BibEntry, found: CrossrefRecord[]): CrossrefRecord | null {
  const title = e.fields.title ?? '';
  const year = Number(yearOf(e));
  const author = bare(firstAuthor(e.fields.author ?? e.fields.editor));
  const fits = found.filter((r) => {
    if (likeness(title, r.title.replace(RETRACTED, '')) < 0.9) return false;
    // Reviews of a book often carry the book's title. Their authors are others.
    if (author && r.authors.length) return r.authors.some((a) => bare(a) === author || bare(a).endsWith(author) || author.endsWith(bare(a)));
    return r.years.includes(year);
  });
  const worth = (r: CrossrefRecord) =>
    (r.years.includes(year) ? 2 : r.years.some((y) => Math.abs(y - year) <= 1) ? 1 : 0) + (r.type === 'posted-content' ? 0 : 0.5);
  return fits.sort((a, b) => worth(b) - worth(a))[0] ?? null;
}

const NOTICE: [RegExp, RefKind, RefFinding['level'], string][] = [
  [/retract/, 'retracted', 'problem', 'This paper has been retracted. Read the notice before you cite it.'],
  [/withdraw|removal/, 'retracted', 'problem', 'This paper has been withdrawn. Read the notice before you cite it.'],
  [/concern/, 'retracted', 'problem', 'The journal has published an expression of concern about this paper.'],
  [/corr|errat|addend|clarif/, 'record', 'advice', 'A correction to this paper has been published. Check that what you cite still holds.'],
];

export function onlineFindings(e: BibEntry, { by, record: r }: LookedUp): Online[] {
  const out: Online[] = [];
  if (!r) {
    const often = arxivOf(e)
      ? ' Papers that are only on arXiv are not listed there.'
      : /book|thesis|report|manual|misc|online|unpublished|collection/.test(e.type)
        ? ' Books, theses and reports are often missing there.'
        : ' Check the title and the authors. Small journals and older papers can be missing there.';
    if (by === 'doi')
      out.push({
        kind: 'record',
        level: 'problem',
        tag: 'none',
        text: 'Crossref has no record of this DOI. Check it for a typing mistake. Some data sets and theses have a DOI from another agency.',
      });
    else
      out.push({
        kind: 'record',
        level: /article|proceedings|conference/.test(e.type) && !arxivOf(e) ? 'advice' : 'hint',
        tag: 'none',
        text: `Crossref has no record of this title.${often}`,
      });
    return out;
  }
  const said = new Set<string>();
  for (const n of r.notices) {
    const kind = NOTICE.find(([re]) => re.test(n.type.toLowerCase()));
    if (!kind || said.has(kind[3])) continue;
    said.add(kind[3]);
    out.push({ kind: kind[1], level: kind[2], text: kind[3], tag: n.type, doi: n.doi });
  }
  if (RETRACTED.test(r.title) && !out.some((o) => o.kind === 'retracted'))
    out.push({ kind: 'retracted', level: 'problem', tag: 'title', text: `The publisher now lists it as "${short(r.title)}".`, doi: r.doi });
  if (r.noticeOf)
    out.push({
      kind: 'record',
      level: 'advice',
      tag: 'notice',
      text: 'This DOI is a notice about another paper. Check that you mean to cite the notice.',
      doi: r.noticeOf,
    });

  if (by === 'doi' && e.fields.title && r.title && likeness(e.fields.title, r.title.replace(RETRACTED, '')) < 0.6) {
    out.push({
      kind: 'record',
      level: 'problem',
      tag: 'title',
      text: `This DOI belongs to another title: "${short(r.title)}"${r.years.length ? ` (${r.years[0]})` : ''}.`,
      doi: r.doi,
    });
    return out;
  }
  const year = Number(plain(yearOf(e)));
  if (year && r.years.length && !r.years.includes(year))
    out.push({
      kind: 'record',
      level: 'advice',
      tag: `year-${r.years[0]}`,
      text: `Crossref gives the year ${r.years[0]}, and the entry says ${year}.`,
      doi: r.doi,
      ...(e.fields.year ? { set: { label: `Change it to ${r.years[0]}`, field: 'year', value: String(r.years[0]) } } : {}),
    });
  if (by === 'title')
    out.push({
      kind: 'record',
      level: 'hint',
      tag: `doi-${r.doi}`,
      text: `Crossref has this paper${r.venue ? ` in ${short(r.venue)}` : ''}, and the entry has no DOI.`,
      doi: r.doi,
      set: { label: `Add the DOI ${r.doi}`, field: 'doi', value: r.doi },
    });
  if (r.published)
    out.push({
      kind: 'record',
      level: 'advice',
      tag: 'published',
      text: 'This is a preprint, and the paper has been published since. Cite the published version if it says the same.',
      doi: r.published,
    });
  return out;
}

// ---------------------------------------------------------------- as text
export const KINDS: Record<RefKind, string> = {
  retracted: 'Retracted or in doubt',
  missing: 'Cited, with no entry',
  duplicate: 'Listed twice',
  identifier: 'Broken DOI or arXiv number',
  record: 'Differs from Crossref',
  fields: 'Something is missing',
  names: 'Author names',
  unused: 'Never cited',
  capitals: 'Capitals in titles',
};

/** The findings under their headings, in the order they are shown. */
export function grouped<T extends { kind: RefKind; level: RefFinding['level'] }>(findings: T[]): [RefKind, T[]][] {
  return ORDER.map((k) => [k, findings.filter((f) => f.kind === k)] as [RefKind, T[]]).filter(([, l]) => l.length);
}

export function reportText(report: RefReport): string {
  const out = [`References: ${report.entries} ${report.entries === 1 ? 'entry' : 'entries'}, ${report.cited} cited`];
  if (report.skipped.length) out.push(`Left out, because the paper does not load it: ${report.skipped.join(', ')}`);
  for (const [kind, list] of grouped(report.findings)) {
    out.push('', `${KINDS[kind]} (${list.length})`);
    for (const f of list) out.push(`- ${f.key} (${f.file}, line ${f.line}): ${f.text}${f.doi ? ` https://doi.org/${f.doi}` : ''}`);
  }
  if (!report.findings.length) out.push('', 'Nothing to fix.');
  return `${out.join('\n')}\n`;
}
