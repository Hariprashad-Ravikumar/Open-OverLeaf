import type { Thing } from '../../../shared/names.js';
import type { symbolsOf } from '../../../shared/project.js';
import { labelsOf, resolvePicture, type Label } from '../../../shared/project.js';

/** What there is to say about a reference, a citation, a picture or a file. */
export interface Found {
  /** "Equation 3", or the title of a paper. */
  title: string;
  /** Smaller, under the title. */
  note?: string;
  /** Text with LaTeX in it, such as a caption. */
  text?: string;
  formula?: string;
  picture?: string;
  /** A file whose first lines are worth a look. */
  lines?: string;
  /** Where it is, when that is somewhere else. */
  at?: { file: string; line?: number };
  missing?: boolean;
}

type Symbols = ReturnType<typeof symbolsOf>;

const KINDS: Record<string, string> = { listing: 'Listing', algorithm: 'Algorithm', slide: 'Slide' };
const nameOf = (l: Label) => `${KINDS[l.kind] ?? l.kind[0].toUpperCase() + l.kind.slice(1).replace(/\*$/, '')}${l.number ? ` ${l.number}` : ''}`;

/** Every label, with this file's own ones as they are at this moment. */
export function labelsNow(doc: string, path: string, symbols: Symbols | null): Label[] {
  const before = new Map(symbols?.labels.map((l) => [l.name, l]));
  const own = labelsOf(doc, path, symbols?.files ?? [], symbols?.graphics ?? []).map((l) => {
    const old = before.get(l.name);
    return old?.number ? { ...l, number: old.number, page: old.page } : l;
  });
  return [...own, ...(symbols?.labels.filter((l) => l.file !== path) ?? [])];
}

/** The project file that \input{name} or \bibliography{name} means. */
function fileFor(files: string[], name: string, path: string): string | null {
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const clean = name.replace(/^\.\//, '');
  for (const f of [clean, `${clean}.tex`, `${clean}.bib`]) for (const base of ['', folder]) if (files.includes(base + f)) return base + f;
  return files.find((f) => [clean, `${clean}.tex`, `${clean}.bib`].some((x) => f.endsWith(`/${x}`))) ?? null;
}

export function lookUp(thing: Thing, doc: string, path: string, symbols: Symbols | null): Found {
  const files = symbols?.files ?? [];
  if (thing.kind === 'label') {
    const l = labelsNow(doc, path, symbols).find((x) => x.name === thing.name);
    if (!l)
      return {
        title: `There is no label called ${thing.name}`,
        note: symbols?.unsure.labels ? 'It may be in a file that is too long to read, or made by a macro.' : undefined,
        missing: true,
      };
    const note = [l.page && `page ${l.page}`, `${l.file}, line ${l.line}`].filter(Boolean).join(' · ');
    const found: Found = { title: nameOf(l), note, at: { file: l.file, line: l.line } };
    if (l.kind === 'equation') found.formula = l.text;
    else if (l.text) found.text = l.text;
    if (l.picture) found.picture = l.picture;
    return found;
  }
  if (thing.kind === 'cite') {
    const c = symbols?.cites.find((x) => x.key === thing.name || x.ids?.includes(thing.name));
    if (!c) return { title: `No reference has the key ${thing.name}`, missing: true };
    return {
      title: c.title || c.key,
      text: c.people || c.authors || undefined,
      note: [[c.venue, c.year].filter(Boolean).join(', '), c.file].filter(Boolean).join(' · '),
      at: { file: c.file, line: c.line },
    };
  }
  if (thing.kind === 'picture') {
    const file = resolvePicture(files, thing.name, symbols?.graphics);
    return file ? { title: file, picture: file, at: { file } } : { title: `There is no picture called ${thing.name}`, missing: true };
  }
  const file = fileFor(files, thing.name, path);
  return file ? { title: file, lines: file, at: { file } } : { title: `There is no file called ${thing.name}`, missing: true };
}
