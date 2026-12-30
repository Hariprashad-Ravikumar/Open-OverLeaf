import { arxivIn, bare, doiIn, firstAuthor, identities, parseBib, plain, samePaper, tidy, toCitation, type BibEntry, type Citation } from './bibtex.js';
import { HttpError } from './errors.js';
import { codeOnly } from './submit.js';
import type { TextEdit } from './refcheck.js';

/** Adding entries to a project and to a person's library, for the server and for the browser edition. */
type Read = (rel: string) => string | null;

export interface BibFile {
  path: string;
  /** Another library fills it, so anything written there would be lost. */
  linked: boolean;
  /** The paper has a \bibliography or \addbibresource for it. */
  loaded: boolean;
}

/** The .bib files of a project, and the one a new entry goes into unless someone picks another. */
export function bibFiles(mainFile: string, files: string[], read: Read, linked: string[]): { files: BibFile[]; pick: string } {
  const names = files
    .filter((f) => /\.(tex|ltx)$/i.test(f))
    .flatMap((f) => [...codeOnly(read(f) ?? '').matchAll(/\\(?:no)?(?:bibliography|addbibresource)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g)])
    .flatMap((m) => m[1].split(','))
    .map((n) => n.trim().replace(/(\.bib)?$/i, '.bib'))
    .filter((n) => n !== '.bib' && !/[\\#]/.test(n));
  const list = files
    .filter((f) => /\.bib$/i.test(f))
    .map((path) => ({ path, linked: linked.includes(path), loaded: names.some((n) => path === n || path.endsWith(`/${n}`)) }));
  const own = list.filter((f) => !f.linked);
  const beside = mainFile.includes('/') ? mainFile.slice(0, mainFile.lastIndexOf('/') + 1) : '';
  // The paper may ask for a file that nobody has made yet.
  const wanted = names.find((n) => /^[\w./ -]+$/.test(n) && !n.includes('..') && !list.some((f) => f.path === n || f.path.endsWith(`/${n}`)));
  const free = ['references.bib', 'more-references.bib'].map((n) => beside + n).find((n) => !linked.includes(n))!;
  return { files: list, pick: (own.find((f) => f.loaded) ?? (wanted ? { path: beside + wanted } : own[0]) ?? { path: free }).path };
}

export interface Added {
  key: string;
  /** The paper was there already, under this key. */
  existing: boolean;
  file: string;
}

/** Where an entry goes, under a key that no other entry has. */
export function planAdd(bibtex: string, file: string, bibs: string[], read: Read): Added & { edit: TextEdit | null; text: string } {
  const entry = parseBib(bibtex)[0];
  if (!entry) throw new HttpError(400, 'That is not a BibTeX entry. One starts with @article{ or something like it.');
  const have = [...new Set([file, ...bibs])].flatMap((f) => parseBib(read(f) ?? '').map((e) => ({ e, f })));
  const same = have.find(({ e }) => samePaper(e, entry));
  if (same) return { key: same.e.key, existing: true, file: same.f, edit: null, text: '' };
  const taken = new Set(have.map(({ e }) => e.key.toLowerCase()));
  let key = entry.key;
  for (let n = 0; taken.has(key.toLowerCase()); n++) key = entry.key + String.fromCharCode(97 + (n % 26)).repeat(1 + Math.floor(n / 26));
  const text = `${tidy(entry, key)}\n`;
  const now = read(file) ?? '';
  const end = now.trimEnd().length;
  return { key, existing: false, file, text, edit: { from: end, to: now.length, insert: `${end ? '\n\n' : ''}${text}` } };
}

/** Whether a line of text is a DOI, an arXiv number or a link to one, and nothing else. */
export const isPaperId = (text: string) => !/\s/.test(text.trim()) && !!(doiIn(text) || arxivIn(text));

// ---------------------------------------------------------------- a person's library
export interface LibraryEntry extends Citation {
  id: string;
  bibtex: string;
}
export const LIBRARY_LIMIT = 20_000;

/** What marks a paper as the same one. Kept with each entry, so that adding doesn't read the whole library again. */
export function marksOf(e: BibEntry): string[] {
  const author = bare(firstAuthor(e.fields.author ?? e.fields.editor));
  const marks = identities(e).map((id) => (id.startsWith('title:') ? `${id}:${author}` : id));
  return marks.length ? marks : [`key:${e.type}:${e.key}`];
}

export function libraryEntry(id: string, e: BibEntry): LibraryEntry {
  const bibtex = tidy(e, e.key);
  return { ...toCitation(e, ''), id, bibtex };
}

/** The entries in a text that a library doesn't have yet. */
export function freshEntries(text: string, marks: Iterable<string>, count: number): { fresh: BibEntry[]; existing: number } {
  const have = new Set(marks);
  const list = parseBib(text).filter((e) => e.type !== 'xdata' && Object.values(e.fields).some((v) => plain(v)));
  if (!list.length) throw new HttpError(400, 'There is no BibTeX entry in that. One starts with @article{ or something like it.');
  const fresh: BibEntry[] = [];
  for (const e of list) {
    const mine = marksOf(e);
    if (mine.some((m) => have.has(m))) continue;
    for (const m of mine) have.add(m);
    fresh.push(e);
  }
  if (count + fresh.length > LIBRARY_LIMIT) throw new HttpError(400, `A library holds up to ${LIBRARY_LIMIT} entries. Remove some first.`);
  return { fresh, existing: list.length - fresh.length };
}

/** The library as one .bib file. Keys that occur twice get a letter. */
export function libraryFile(entries: string[]): string {
  const seen = new Set<string>();
  return entries
    .flatMap((text) => parseBib(text).slice(0, 1))
    .map((e) => {
      let key = e.key;
      for (let n = 2; seen.has(key.toLowerCase()); n++) key = `${e.key}-${n}`;
      seen.add(key.toLowerCase());
      return `${tidy(e, key)}\n`;
    })
    .join('\n');
}
