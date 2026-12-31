import {
  finish,
  flowing,
  flowOf,
  indexing,
  indexOf,
  Lines,
  locate,
  macrosIn,
  offsetOf,
  readable,
  spotOf,
  waysOf,
  wordsAt,
  foldText,
  type Facts,
  type Flow,
  type Index,
  type Match,
} from './pagetext.js';
import { bibEntry, bibEntryAt, entriesIn, entryOf, wordsInEntry, type Listed } from './listed.js';
import { outlineOf, type OutlineEntry } from './outline.js';
import { passageAt, type Passage } from './passage.js';
import { cleanRelPath } from './paths.js';
import { HttpError } from './errors.js';
import { numbersOf } from './project.js';
import { guessWords, linesAt, pageOfLine, pagesOfLine, passageToPdf, pdfToSource, type PdfBox, type Sync } from './synctex.js';
import { placeMap } from './textdiff.js';
import type { Change } from './tracking.js';
import { parseBib, plain } from './bibtex.js';
import { closeOf, mask } from './latex.js';
import { typedText } from './typed.js';

/** Comments and suggested changes, wherever they show: beside the source, on the page, in the PDF and in a list. */
export interface NoteUser {
  id: string;
  name: string;
  color: string;
}
export interface NoteReply {
  id: string;
  user: NoteUser;
  at: number;
  body: string;
  names?: Record<string, string>;
}
export interface Note {
  /** The thread of a comment, or the ids of a suggestion joined by commas. */
  id: string;
  kind: 'comment' | 'suggestion';
  /** Null for a comment on the whole paper. */
  file: string | null;
  line: number | null;
  column: number | null;
  user: NoteUser;
  at: number;
  /** The passage, the way the page shows it. */
  quote: string;
  body?: string;
  names?: Record<string, string>;
  replies?: NoteReply[];
  resolved: boolean;
  inserted?: string;
  deleted?: string;
  ids?: string[];
  /** The lines of the page that hold it, from the last compile of the whole document. */
  boxes: PdfBox[];
  /** What to look for in the text of the page, to mark these words and no others. */
  words: string;
  /** Set when something was taken out between `words`: how many of their letters and digits stand before that spot. */
  gap?: number;
  /** The point on the page that someone chose where there are no words, such as one in a figure. */
  spot?: Spot;
  /** The text here has changed, and no longer has the words that the comment is about. They are what `quote` says. */
  moved?: boolean;
  /** The words were not found in the source when the comment was made, so it stands at their paragraph. They are what `quote` says. */
  near?: boolean;
  /** Came after the person who asks last said they had read the paper. */
  since?: boolean;
}
export interface Spot {
  page: number;
  x: number;
  y: number;
}
/** How much source is kept with a comment, to tell later whether it changed. */
const KEPT = 2000;
export const kept = (source: string) => source.replace(/\s+/g, ' ').trim().slice(0, KEPT);
/** In front of that source when it doesn't have the words that someone selected. */
const WITHOUT = '\u0001';
/** The same in front of nothing says that the words were gone from the source already. */
export const keptFor = (found: Found, source: string, quote: string) => (found.exact || !quote ? kept(source) : found.gone ? WITHOUT : WITHOUT + kept(source));

export interface NotesAnswer {
  /** The compile that `boxes` belong to. */
  build: string | null;
  notes: Note[];
}

/** What someone points at: a place on a page with the words they selected, or a place in a file. */
export interface Pointed {
  page?: number;
  x?: number;
  y?: number;
  file?: string;
  line?: number;
  quote?: string;
  before?: string;
  after?: string;
}
export interface Found {
  file: string;
  from: number;
  to: number;
  /** Whether these are the very words, and not only their paragraph. */
  exact: boolean;
  /** Only some of the words are here, and the others stand further away. */
  part?: boolean;
  /** A whole entry of a .bib file, for words of the list of references that are written in another way there. */
  whole?: boolean;
  /** The words were here when the pages were made, and somebody has changed them since. */
  gone?: boolean;
}

const number = (v: unknown): number | undefined => (typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : undefined);
const words = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : undefined);

/** What someone points at, as a request says it. Null when it names no place. */
export function pointed(q: Record<string, unknown>): Pointed | null {
  const said = { quote: words(q.quote, 20_000), before: words(q.before, 500), after: words(q.after, 500) };
  if (typeof q.file === 'string' && q.file) {
    const line = number(q.line) ?? 1;
    if (!Number.isInteger(line) || line < 1) throw new HttpError(400, 'The line has to be a number');
    return { file: cleanRelPath(q.file), line, ...said };
  }
  if (q.page === undefined || q.page === null || q.page === '') return null;
  const [page, x, y] = [number(q.page), number(q.x), number(q.y)];
  if (![page, x, y].every((n) => Number.isFinite(n))) throw new HttpError(400, 'The place on the page has to be numbers');
  return { page, x, y, ...said };
}

/**
 * Where the text of a paragraph that somebody rewrote stands now. `place` finds the anchor that came with
 * it, which stays on its paragraph while others type. The same words somewhere else are another paragraph.
 */
export function placeOld(
  now: string | null,
  file: string,
  body: Record<string, unknown>,
  version: (text: string) => string,
  place: (anchor: string) => { from: number } | null,
): number {
  const { old, text } = body;
  if (typeof old !== 'string' || !old || typeof text !== 'string') throw new HttpError(400, 'The old or the new text is missing');
  if (Math.max(old.length, text.length) > 200_000) throw new HttpError(413, 'That is too long for one paragraph. Change it in Write.');
  if (now === null) throw new HttpError(404, `There is no ${file} in this project any more`);
  const held = typeof body.anchor === 'string' && body.anchor.length < 4000 ? place(body.anchor) : null;
  // Without an anchor only a file that nobody touched, or the very same place in it, will do.
  const same = held || body.version === undefined || body.version === version(now);
  const at = held?.from ?? number(body.from) ?? 0;
  if (!same || !(at >= 0) || !now.startsWith(old, at))
    throw new HttpError(409, 'Someone changed this paragraph while you were writing. Copy your text, open the paragraph again and put your change in.');
  return at;
}

/** What to put in place of `old`. What a person typed who doesn't write LaTeX counts as words, whatever signs are in it. */
export function newText({ old, text, latex }: Record<string, unknown>, guest = false): string {
  if (typeof old !== 'string' || typeof text !== 'string' || !(latex === false || (guest && latex !== true))) return String(text);
  const typed = typedText(old, text);
  if (typed.broken) throw new HttpError(400, typed.broken);
  return typed.text;
}

/** How far a point is from the lines that a comment holds on to. A figure moves with its caption, and the point with both. Null for words. */
export function keptSpot(at: Pointed | null, boxes: PdfBox[]): string | null {
  const b = boxes[0];
  if (!b || !at?.page || at.quote?.trim() || b.page !== at.page) return null;
  return JSON.stringify([Math.round((at.x ?? 0) - b.h), Math.round((at.y ?? 0) - b.v + b.height)]);
}
function spotNow(kept: string | null | undefined, boxes: PdfBox[]): Spot | null {
  const b = boxes[0];
  if (!b || !kept) return null;
  const [x, y] = JSON.parse(kept) as [number, number];
  return { page: b.page, x: Math.max(0, b.h + x), y: Math.max(0, b.v - b.height + y) };
}

/** When the pages were made, and whether the text has changed since TeX read it. */
export interface PagesAge {
  at: number | null;
  old: boolean;
}
/**
 * Whether the text is another one than TeX read. `read` names the files that TeX opened, as far as that is known. `since` is
 * when the last compile began, for pictures and other files that are only known by the time they changed.
 */
export function pagesOld(
  texts: Record<string, string>,
  read: Set<string>,
  now: (file: string) => string | null,
  files: { path: string; mtime: number }[],
  since: number,
): boolean {
  const same = (s: string | null) => s?.replace(/\r\n?/g, '\n');
  if (Object.entries(texts).some(([f, was]) => (!read.size || read.has(f)) && same(now(f)) !== same(was))) return true;
  return files.some((f) => texts[f.path] === undefined && f.mtime > since && (read.has(f.path) || /\.(bib|bst)$/i.test(f.path)));
}

/** One compile of the whole document: where everything went, and the source as it was then. */
export interface PaperBuild {
  id: string;
  sync: Sync | null;
  texts: Record<string, string>;
  aux: string[];
  /** The lists of references as BibTeX or Biber left them, by the name of their .bbl file. */
  bbl?: Record<string, string>;
}

/** Words that were found, with what speaks for them. */
type Hit = Found & Pick<Match, 'sure' | 'around' | 'far' | 'apart' | 'only'> & { part?: boolean };

interface Read {
  text: string;
  lines: Lines;
  flow: Flow;
  index: Index | null;
}

const bare = (s: string) =>
  s
    .split(/[^\p{L}\p{N}]+/u)
    .map(foldText)
    .filter((w) => w.length > 1);
/** Whether more than half of the words are still there. */
function alike(was: string, is: string): boolean {
  const [had, has] = [bare(was), new Set(bare(is))];
  return had.filter((w) => has.has(w)).length > had.length / 2;
}

/** A text at the last compile and now, with the way from now to then and from then to now. Each is worked out when somebody goes it. */
interface Moves {
  was: string;
  is: string;
  back: (pos: number) => number;
  on: (pos: number) => number;
}

const isTex = (f: string) => /\.(tex|ltx)$/i.test(f);
const isBib = (f: string) => /\.bib$/i.test(f);
const PRINTS = /\\(?:printbibliography|printbiblist|bibbysection|bibbysegment|bibbycategory|bibbyheading|bibliography|putbib)(?![A-Za-z])/g;
/** Fewer letters than this stand in many places. */
const FEW = 12;

/** Joins the source as it is now with the pages of the last compile. It remembers what it worked out until one of them changes. */
export class Paper {
  build: PaperBuild | null = null;
  private facts: { of: string; is: Facts } = { of: '', is: { macros: {} } };
  private macros = new Map<string, { text: string; is: Facts['macros'] }>();
  private now = new Map<string, Read>();
  private then = new Map<string, Read>();
  private maps = new Map<string, Moves>();
  private lists = new Map<string, Listed[]>();
  private places = new Map<string, { of: Read | null; build: string | null; boxes: PdfBox[]; words: string; gap?: number; quote: string }>();

  constructor(
    private read: (rel: string) => string | null,
    /** Every file of the project. */
    private files: () => string[],
  ) {}

  /** Takes a new compile. */
  use(build: PaperBuild | null) {
    if (build?.id === this.build?.id) return;
    this.build = build;
    this.then.clear();
    this.maps.clear();
    this.lists.clear();
    this.facts.of = '';
  }

  /** Looks at the macros of all files again. Everything that asks about places starts with this. */
  refresh() {
    const files = this.files().filter((f) => /\.(tex|ltx|sty|cls)$/i.test(f));
    for (const f of [...this.now.keys()]) if (!files.includes(f)) this.now.delete(f);
    const macros: Facts['macros'] = {};
    for (const f of files) {
      const text = this.read(f) ?? '';
      let m = this.macros.get(f);
      if (m?.text !== text) this.macros.set(f, (m = { text, is: macrosIn([text]) }));
      Object.assign(macros, m.is);
    }
    const of = `${this.build?.id}\n${JSON.stringify(macros)}`;
    if (of === this.facts.of) return;
    const refs = new Map([...numbersOf(this.build?.aux ?? [])].map(([k, v]) => [k, v.number]));
    this.facts = { of, is: { macros, refs, cites: citesOf(this.build?.aux ?? [], this.build?.texts ?? {}) } };
    this.now.clear();
    this.then.clear();
    this.places.clear();
  }

  /** What is known of a text already. Right after a compile the file is still the one that TeX read. */
  private known(kept: Map<string, Read>, file: string, text: string): Read | undefined {
    const own = kept.get(file);
    if (own?.text === text) return own;
    const other = (kept === this.now ? this.then : this.now).get(file);
    if (other?.text !== text) return undefined;
    kept.set(file, other);
    return other;
  }
  private reading(kept: Map<string, Read>, file: string, text: string): Read {
    let r = this.known(kept, file, text);
    if (!r) kept.set(file, (r = { text, lines: new Lines(text), flow: flowOf(text, this.facts.is), index: null }));
    return r;
  }
  flow(file: string): Read | null {
    const text = this.read(file);
    return text === null ? null : this.reading(this.now, file, text);
  }

  /** Reads files ahead, with pauses, so that a question about them is answered at once. `toFind` is for looking up words. */
  *prepare(files: string[], toFind = false): Generator<void> {
    const { is } = this.facts;
    for (const file of files)
      for (const [kept, text] of [[this.now, this.read(file)] as const, [this.then, this.build?.texts[file] ?? null] as const]) {
        if (text === null) continue;
        let r = this.known(kept, file, text);
        if (!r) kept.set(file, (r = { text, lines: new Lines(text), flow: yield* flowing(text, is), index: null }));
        yield void waysOf(r.flow);
        if (toFind) r.index ??= yield* indexing(r.flow);
        yield void this.built(file)?.back(0);
      }
  }
  /** Whether nothing changed since then. */
  prepared = (files: string[]) => files.every((f) => this.read(f) === null || !!this.known(this.now, f, this.read(f)!));
  /** The files that words are looked for in. */
  texts = () => this.files().filter(isTex);

  /** The file as it was at the last compile, with the way there and back. */
  private built(file: string): Moves | null {
    const was = this.build?.texts[file];
    if (was === undefined) return null;
    const is = this.read(file) ?? '';
    let m = this.maps.get(file);
    if (m?.was !== was || m.is !== is) {
      let [back, on]: (((pos: number) => number) | null)[] = [null, null];
      this.maps.set(file, (m = { was, is, back: (pos) => (back ??= placeMap(is, was))(pos), on: (pos) => (on ??= placeMap(was, is))(pos) }));
    }
    return m;
  }

  // ---------------------------------------------------------------- source to page
  /** The lines of the page that hold a passage of the source. */
  boxes(file: string, from: number, to: number, close = false): PdfBox[] {
    if (isBib(file)) return this.boxesOfEntry(file, from);
    const b = this.built(file);
    if (!b || !this.build?.sync) return [];
    const { lines, flow } = this.reading(this.then, file, b.was);
    const [a, z] = [b.back(from), b.back(to)];
    const last = Math.max(a, z - 1);
    return (close ? guessWords : passageToPdf)(this.build.sync, file, spotOf(flow, lines, a), spotOf(flow, lines, last));
  }

  /** The lines of the list of references that hold an entry of a .bib file. Biber's list says nothing about where its entries went. */
  private boxesOfEntry(file: string, at: number): PdfBox[] {
    const { sync, bbl = {} } = this.build ?? {};
    const key = sync && bibEntryAt(this.read(file) ?? '', at)?.key;
    if (!key) return [];
    for (const [name, text] of Object.entries(bbl)) {
      const e = /\\bibitem/.test(text) && this.listed(name).find((x) => x.key === key);
      const written = e && [...sync.files.values()].find((f) => f === name || f.endsWith(`/${name}`));
      if (!e || !written) continue;
      const lines = new Lines(text);
      const last = lines.at(e.from + text.slice(e.from, e.to).trimEnd().length);
      const [a, z] = [lines.at(e.from), last].map((line) => ({ line, part: 0, words: 0 }));
      return passageToPdf(sync, written, a, z);
    }
    return [];
  }
  private listed(name: string): Listed[] {
    let list = this.lists.get(name);
    if (!list) this.lists.set(name, (list = entriesIn(this.build?.bbl?.[name] ?? '')));
    return list;
  }
  /** An entry as the finished paper prints it, or its title. */
  private printed(file: string, from: number, to: number): string | null {
    const e = isBib(file) ? bibEntryAt(this.read(file) ?? '', from) : null;
    if (!e || to - from < e.raw.length) return null;
    const list = Object.keys(this.build?.bbl ?? {}).flatMap((name) => this.listed(name));
    return (list.find((x) => x.key === e.key)?.text ?? plain(e.fields.title ?? e.key)).slice(0, 600);
  }

  /** What to look for on the page to mark a passage. Of a hole it is the words beside it. */
  words(file: string, from: number, to: number): { words: string; gap?: number } {
    const flow = this.flow(file)?.flow;
    if (!flow) return { words: '' };
    const own = to > from ? readable(flow, from, to) : '';
    // One or two letters stand on a page many times, so those who mark them look only in their line.
    if (foldText(own)) return { words: own.slice(0, 3000) };
    const { words, before } = wordsAt(flow, from);
    return { words: (words || own).slice(0, 3000), ...(to === from && words && { gap: before }) };
  }

  /** Boxes and words of a passage, remembered for as long as nothing in the file or the PDF changes. */
  place(file: string, from: number, to: number) {
    const read = this.flow(file);
    const key = `${file}\n${from}\n${to}`;
    let p = this.places.get(key);
    if (!p || p.of !== read || p.build !== (this.build?.id ?? null)) {
      if (this.places.size > 5000) this.places.clear();
      const entry = this.printed(file, from, to);
      const quote = entry ?? (read && to > from ? readable(read.flow, from, to) : '');
      const words = entry === null ? this.words(file, from, to) : { words: entry };
      this.places.set(key, (p = { of: read, build: this.build?.id ?? null, boxes: this.boxes(file, from, to), ...words, quote }));
    }
    const line = read?.lines.at(from) ?? 1;
    return { line, column: from - (read?.lines.start(line) ?? 0) + 1, boxes: p.boxes, words: p.words, gap: p.gap, quote: p.quote };
  }

  /** A passage as it is typed. */
  source = (file: string, from: number, to: number) => (this.read(file) ?? '').slice(from, to);

  /** The contents of the whole paper, with the numbers and pages of the last compile. */
  outline(main: string): OutlineEntry[] {
    const lines = new Map<string, Lines>();
    const linesIn = (file: string, text: string) => lines.get(file) ?? lines.set(file, new Lines(text)).get(file)!;
    const place =
      <T>(find: (sync: Sync, file: string, line: number) => T, none: T) =>
      (file: string, pos: number): T => {
        const was = this.build?.texts[file];
        const b = was === undefined ? null : this.built(file);
        return b && this.build?.sync ? find(this.build.sync, file, linesIn(file, was!).at(b.back(pos))) : none;
      };
    return outlineOf({
      main,
      read: this.read,
      macros: this.facts.is.macros,
      aux: this.build ? this.build.aux.join('\n') : null,
      page: place<number | null>(pageOfLine, null),
      pages: place<number[]>(pagesOfLine, []),
    });
  }

  // ---------------------------------------------------------------- page to source
  /** The place in the source of what someone points at. Null when that can't be told, which is better than a place that is wrong. */
  find(at: Pointed): Found | null {
    const quote = at.quote?.trim() ?? '';
    const list = this.inList(at);
    if (list && (quote || list.only.length)) {
      const cited = this.cited(list, at);
      if (cited !== undefined) return cited;
    }
    const start = this.start(at);
    let near = start?.pos ?? 0;
    if (quote) {
      const hit = start && this.within(start.file, at, start.pos);
      if (hit && this.trusted(hit, at)) return hit;
      const there = this.elsewhere(at, start?.file);
      if (there) return there;
      if (hit?.exact && hit.sure > 0.6 && foldText(quote).length >= FEW) near = hit.from;
      if (start?.rough) return null;
      if (!start) return list || (this.build?.sync && at.page) ? null : this.oneEntry(quote);
    }
    if (!start || start.rough) return null;
    const p = passageAt(this.read(start.file) ?? '', near);
    return { file: start.file, from: p?.from ?? near, to: p?.to ?? near, exact: false };
  }

  /** Whether words that were found are the ones that were meant. A few letters stand in many places, so there what is around them has to be the same, or they are close by. */
  private trusted(hit: Hit, at: Pointed): boolean {
    if (hit.gone) return true;
    const letters = foldText(at.quote ?? '').length;
    if (letters >= FEW) return hit.sure > 0.8;
    // One letter that is another one makes it another word.
    if ((1 - hit.sure) * letters >= 1) return false;
    if (hit.around >= 4) return true;
    const alone = foldText(`${at.before ?? ''}${at.after ?? ''}`).length < 4;
    return (letters >= 4 || alone) && hit.apart && (hit.far === null || hit.far <= 600);
  }

  /** The very words in another file, since SyncTeX can be off when TeX wrote a title or a caption again. They have to stand in one place only, or among the same words. */
  private elsewhere(at: Pointed, not?: string): Found | null {
    const long = foldText(at.quote ?? '').length;
    if (long < 4) return null;
    const hits = this.texts().flatMap((f) => (f === not ? [] : (this.within(f, at, null, true) ?? [])));
    const beside = hits.filter((h) => h.around + long >= FEW && h.around >= 8);
    if (beside.length) return beside.reduce((a, b) => (b.around > a.around ? b : a));
    return hits.length === 1 && hits[0].only && long >= FEW ? hits[0] : null;
  }

  /** The first line that these very words of a file stand on, or null when they are no longer there. */
  placeOfWords(file: string, quote: string): PdfBox | null {
    const at = quote.trim() ? this.within(file, { quote }, null, true) : null;
    return at && (this.boxes(file, at.from, at.to)[0] ?? null);
  }

  /** Looks for words in a file: on the pages they are the ones that TeX read, and then where these stand now. */
  private within(file: string, at: Pointed, near: number | null, same = false): Hit | null {
    const b = at.page === undefined ? null : this.built(file);
    const old = b && b.was !== b.is ? b : null;
    const r = old ? this.reading(this.then, file, old.was) : this.flow(file);
    if (!r) return null;
    r.index ??= indexOf(r.flow);
    const from = near !== null && old ? old.back(near) : near;
    const m = locate(r.index, { quote: at.quote ?? '', before: at.before, after: at.after, near: from, same });
    if (!m) return null;
    const hit = { file, ...m, exact: true };
    if (!old) return hit;
    const now = this.flow(file);
    if (!now) return null;
    const was = old.was.slice(m.from, m.to);
    let [a, z] = [old.on(m.from), Math.max(old.on(m.from), old.on(Math.max(m.from, m.to - 1)) + 1)];
    if (kept(old.is.slice(a, z)) !== kept(was)) {
      // A whole paragraph can be somewhere else by now, and the way there takes it for another one.
      const close = Math.max(0, a - 200);
      const i = old.is.slice(close, z + 200).indexOf(was);
      const only = was.length >= 20 ? old.is.indexOf(was) : -1;
      if (i >= 0) [a, z] = [close + i, close + i + was.length];
      else if (only >= 0 && old.is.indexOf(was, only + 1) < 0) [a, z] = [only, only + was.length];
      else {
        const [then, is] = [readable(r.flow, m.from, m.to), readable(now.flow, a, z)];
        // Somebody has changed them since. With little left of them there is only the spot.
        if (foldText(then) !== foldText(is)) return { ...hit, from: a, to: alike(then, is) ? z : a, exact: false, gone: true };
      }
    }
    return { ...hit, from: a, to: z };
  }

  /** The file and about the place in it, from SyncTeX or as told. */
  private start(at: Pointed): { file: string; pos: number; rough?: true } | null {
    if (at.file !== undefined) {
      const r = this.flow(at.file);
      return r && { file: at.file, pos: offsetOf(r.flow, r.lines, at.line ?? 1, 0) };
    }
    const { sync } = this.build ?? {};
    const hit = sync && at.page ? pdfToSource(sync, at.page, at.x ?? 0, at.y ?? 0) : null;
    if (sync && at.page && !this.build!.texts[hit?.file ?? ''] && linesAt(sync, at.page, at.x ?? 0, at.y ?? 0, /\.bbl$/))
      // TeX was at the start of the list of references when it set this, so it stands about there.
      for (const file of Object.keys(this.build!.texts)) {
        const print = this.read(file) === null ? null : [...mask(this.build!.texts[file]).matchAll(PRINTS)].at(-1);
        if (print) return { file, pos: this.built(file)!.on(print.index), rough: true };
      }
    if (!hit) return null;
    const b = this.built(hit.file);
    // A file that TeX wrote itself, or one that is gone since.
    if (!b || this.read(hit.file) === null) return null;
    const { flow, lines } = this.reading(this.then, hit.file, b.was);
    // What TeX was still holding when the paper ended, such as the last column, is not from there.
    const rough = b.was.slice(lines.start(hit.line)).trimStart().startsWith('\\end{document}');
    return { file: hit.file, pos: b.on(offsetOf(flow, lines, hit.line, hit.part)), ...(rough && { rough }) };
  }

  /** Whether a point on the page is in the list of references, and which entries stand on that line, as far as TeX says, the nearest first. */
  private inList(at: Pointed): { entries: Listed[]; only: Listed[] } | null {
    const { sync, bbl } = this.build ?? {};
    if (!sync || !bbl || !at.page) return null;
    const [x, y] = [at.x ?? 0, at.y ?? 0];
    const row = linesAt(sync, at.page, x, y, /\.bbl$/);
    if (row) {
      const name = Object.keys(bbl).find((n) => row.file === n || row.file.endsWith(`/${n}`));
      if (name === undefined) return { entries: [], only: [] };
      const entries = this.listed(name);
      const lines = new Lines(bbl[name]);
      // Its first lines hold no entry yet. The last paragraph before the list can have them.
      if (entries.length && row.lines.every((l) => l < lines.at(entries[0].from))) return null;
      const only = row.lines.flatMap((l) => entries.findLast((e) => lines.at(e.from) <= l) ?? []);
      return { entries, only: [...new Set(only)] };
    }
    // Biblatex sets the list where the source says so. TeX has looked at what comes behind it by then.
    const hit = pdfToSource(sync, at.page, x, y);
    const text = hit && this.build!.texts[hit.file];
    if (!text) return null;
    const lines = new Lines(text);
    const [from, to] = [lines.start(hit.line), lines.end(hit.line)];
    const prints = [...mask(text).slice(0, to).matchAll(PRINTS)].at(-1);
    if (!prints) return null;
    let end = prints.index + prints[0].length;
    if (text[end] === '[' || text[end] === '{') end = Math.max(end, closeOf(text, end));
    if (end < from && text.slice(end, from).trim()) return null;
    const entries = Object.keys(bbl).flatMap((n) => this.listed(n));
    if (!entries.length) return null;
    // What stands right behind the list has the same line.
    const next = at.quote?.trim() ? this.within(hit.file, at, end) : null;
    if (next && next.from >= end && next.from <= to && this.trusted(next, at) && next.around >= 4) return null;
    return { entries, only: [] };
  }

  /** The entry of a .bib file for words of the list of references. Null when it isn't clear which, and undefined when no .bib file has it. */
  private cited({ entries, only }: { entries: Listed[]; only: Listed[] }, at: Pointed): Found | null | undefined {
    const quote = at.quote?.trim() ?? '';
    const hit = quote ? entryOf(entries, { quote, before: at.before, after: at.after }, only) : only.length ? { entry: only[0] } : null;
    if (!hit) return null;
    const there = this.files()
      .filter(isBib)
      .flatMap((file) => {
        const text = this.read(file) ?? '';
        const e = bibEntry(text, hit.entry.key);
        return e ? [{ file, text, e }] : [];
      });
    // RevTeX puts footnotes into the list, and their words are in the text.
    if (!there.length) return only.length && quote ? this.elsewhere(at) : null;
    if (there.length > 1) return null;
    const [{ file, text, e }] = there;
    const words = quote && !hit.part ? wordsInEntry(text, e, quote) : null;
    if (words) return { file, ...words, exact: true };
    return { file, from: e.at, to: e.at + e.raw.length, exact: true, whole: true, ...(hit.part && { part: true }) };
  }

  /** The one entry that has nearly all the words of a line of references, for pages that nothing is known of. */
  private oneEntry(quote: string): Found | null {
    const want = [...new Set(quote.split(/[^\p{L}\p{N}]+/u).map(foldText))].filter((w) => w.length > 3);
    if (want.length < 3) return null;
    const found: Found[] = [];
    for (const file of this.files().filter(isBib))
      for (const e of parseBib(this.read(file) ?? '')) {
        const has = foldText(e.raw.replace(/\\["'`^~=.]\s*|[{}]/g, ''));
        if (e.closed && want.filter((w) => has.includes(w)).length / want.length >= 0.9)
          found.push({ file, from: e.at, to: e.at + e.raw.length, exact: true, whole: true });
      }
    return found.length === 1 ? found[0] : null;
  }

  /** The paragraph, heading, item, caption or formula around what someone points at. `words` is where the very words stand in its text, and `part` is set when some of them stand somewhere else. */
  passage(at: Pointed): (Passage & { file: string; line: number; text: string; words?: Passage; part?: true }) | null {
    const f = this.find(at);
    const text = f && this.read(f.file);
    if (!f || text === null || f.gone) return null;
    const entry = isBib(f.file) ? bibEntryAt(text, f.from) : null;
    const p = entry ? { from: entry.at, to: entry.at + entry.raw.length } : f.exact ? passageAt(text, f.from) : f;
    if (!p) return null;
    const words = { from: Math.max(f.from, p.from) - p.from, to: Math.min(f.to, p.to) - p.from };
    const found = f.exact && !f.whole && !!at.quote?.trim() && words.to > words.from;
    return {
      file: f.file,
      line: lineAt(text, p.from),
      from: p.from,
      to: p.to,
      text: text.slice(p.from, p.to),
      ...(found && { words }),
      ...(found && (f.part || f.to > p.to) && { part: true as const }),
    };
  }
}

export function lineAt(text: string, pos: number): number {
  let line = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

/** What each citation looks like in the text, as far as the .aux files say. */
export function citesOf(aux: string[], texts: Record<string, string> = {}): Map<string, string> {
  const out = new Map<string, string>();
  const heads = Object.values(texts).map((t) => t.slice(0, 20_000));
  const numeric = heads.some(
    (t) =>
      /\\usepackage\s*\[[^\]]*\b(numbers|super|square,\s*comma)\b[^\]]*\]\s*\{natbib\}|\\setcitestyle\{[^}]*numbers/.test(t) ||
      /\\documentclass[^{]{0,300}\{(revtex4[\w-]*|elsarticle|IEEEtran)\}/.test(t),
  );
  for (const text of aux)
    for (const m of text.matchAll(/^\\bibcite\{([^{}\n]+)\}(?=\{)/gm)) {
      const at = m.index + m[0].length;
      const end = closeOf(text, at);
      if (end < 0) continue;
      const all = text.slice(at + 1, end - 1);
      const parts: string[] = [];
      for (let i = 0; all[i] === '{' && parts.length < 4;) {
        const shut = closeOf(all, i);
        if (shut < 0) break;
        parts.push(all.slice(i + 1, shut - 1));
        i = shut;
      }
      const clean = (s: string) =>
        s
          .replace(/~/g, ' ')
          .replace(/\\[A-Za-z]+\s*|[{}\\]/g, '')
          .trim();
      // natbib keeps the number, the year and the names. Other styles keep what they print.
      out.set(m[1], clean(parts.length < 4 ? all : numeric || !parts[2] ? parts[0] : `${clean(parts[2])}, ${parts[1]}`).slice(0, 200));
    }
  return out;
}

// ---------------------------------------------------------------- making notes
export interface Message {
  id: string;
  threadId: string;
  file: string | null;
  quote: string;
  body: string;
  createdAt: number;
  resolved: number | boolean;
  userId: string;
  userName: string;
  names?: Record<string, string>;
  /** What stood there when it was written. Comments from Write and from before 0.3 don't have it. */
  source?: string | null;
  /** What `keptSpot` made. */
  spot?: string | null;
}

/** Whether the words that a comment is about are gone from its place. */
function moved(quote: string, source: string | null, now: string, words: string): boolean {
  const is = kept(now);
  if (!quote.trim() || (source !== null && is === source)) return false;
  if (source?.startsWith(WITHOUT)) return source.slice(1) !== is || !is;
  const [want, has] = [foldText(quote), foldText(words)];
  if (is.startsWith(kept(quote)) || (want && (has.includes(want) || foldText(is).includes(want)))) return false;
  // Without the source of then it takes most of the words to be sure, since TeX prints some that no source has.
  const list = bare(quote);
  return source !== null || list.filter((w) => has.includes(w)).length <= list.length / 2;
}

/** A note with its place in the file as it is now. */
export interface Placed {
  note: Note;
  from: number;
  to: number;
}

/** Threads and suggestions as notes, in the order someone reads the paper in. */
export const notesOf = (input: ToPlace): Placed[] => finish(placing(input));

export interface ToPlace {
  paper: Paper;
  messages: Message[];
  /** Where a thread is in its file now. */
  anchor: (threadId: string) => { from: number; to: number } | null;
  changes: { file: string; list: Change[] }[];
  color: (userId: string) => string;
  /** When the person who asks last said they had read the paper, and who that is. */
  since: number | null;
  me?: string;
  order: string[];
}

/** The same with pauses. All places are looked up before the first one, so typing in between does no harm as long as the paper isn't asked to refresh. */
export function* placing(input: ToPlace): Generator<void, Placed[]> {
  const { paper, since } = input;
  const out: Placed[] = [];
  const nobody = { line: null, column: null, boxes: [], words: '' };
  // Nobody's own words are news to them.
  const fresh = (list: { by: string; at: number }[]) => (since === null ? {} : { since: list.some((x) => x.at > since && x.by !== input.me) });
  const threads = new Map<string, Message[]>();
  for (const m of input.messages) {
    const own = threads.get(m.threadId);
    if (own) own.push(m);
    else threads.set(m.threadId, [m]);
  }
  const anchors = new Map([...threads].map(([id, [root]]) => [id, root.file ? input.anchor(id) : null]));
  for (const [id, [root, ...rest]] of threads) {
    yield;
    const user = (m: Message) => ({ id: m.userId, name: m.userName, color: input.color(m.userId) });
    const at = anchors.get(id)!;
    const p = at && root.file ? paper.place(root.file, at.from, at.to) : null;
    const spot = p && spotNow(root.spot, p.boxes);
    const gone = !!p && moved(root.quote, root.source ?? null, paper.source(root.file!, at!.from, at!.to), p.words);
    const near = !!p && !gone && !!root.source?.startsWith(WITHOUT);
    // The very words of the page, unless the source has the same ones.
    const own = !!p && root.source != null && !!root.quote.trim() && foldText(root.quote) !== foldText(p.quote);
    // On the page the mark stands on these. Beside a paragraph without them, or a spot where nothing is left, no words are marked.
    const some = !!p && !!foldText(p.words) && foldText(root.quote).includes(foldText(p.words));
    const words = !p || near || (gone && at!.from === at!.to) ? '' : gone || !own || some ? p.words : root.quote.slice(0, 3000);
    out.push({
      from: at?.from ?? -1,
      to: at?.to ?? -1,
      note: {
        ...{ id, kind: 'comment', file: root.file || null, ...nobody },
        ...(p && { line: p.line, column: p.column, boxes: p.boxes, words }),
        ...(gone ? { moved: true } : near ? { near } : spot && { spot }),
        ...{ user: user(root), at: root.createdAt, quote: (!gone && !own && p?.quote) || root.quote, body: root.body, names: root.names },
        replies: rest.map((m) => ({ id: m.id, user: user(m), at: m.createdAt, body: m.body, names: m.names })),
        resolved: !!root.resolved,
        ...fresh([root, ...rest].map((m) => ({ by: m.userId, at: m.createdAt }))),
      },
    });
  }
  for (const { file, list } of input.changes)
    for (const c of list) {
      yield;
      const p = paper.place(file, c.from, c.to);
      out.push({
        from: c.from,
        to: c.to,
        note: {
          ...{ id: c.ids.join(), kind: 'suggestion', file, line: p.line, column: p.column },
          ...{ user: { id: c.user, name: c.name, color: input.color(c.user) }, at: c.time, quote: p.quote || p.words, resolved: false },
          ...{
            inserted: c.inserted,
            deleted: c.deleted,
            ids: c.ids,
            boxes: p.boxes,
            words: p.words,
            ...(p.gap !== undefined && { gap: p.gap }),
            ...fresh([{ by: c.user, at: c.time }]),
          },
        },
      });
    }
  const ranks = new Map(input.order.map((f, i) => [f, i]));
  const rank = (f: string | null) => (f === null ? -1 : (ranks.get(f) ?? ranks.size));
  return out.sort(
    (a, b) => rank(a.note.file) - rank(b.note.file) || (a.note.file ?? '').localeCompare(b.note.file ?? '') || a.from - b.from || a.note.at - b.note.at,
  );
}

/** Someone who said they have read the paper. */
export interface Finished {
  user: NoteUser;
  at: number;
  /** How many notes they left since the time before, or since the owner last looked. */
  remarks: number;
  body: string;
  /** Only on the line of the person who asks: how many notes and answers came since, their own and those of others. */
  since?: { own: number; others: number };
}
