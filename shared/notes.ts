import { flowOf, indexOf, locate, macrosIn, offsetOf, readable, spotOf, wordsAt, foldText, type Facts, type Flow, type Index } from './pagetext.js';
import { outlineOf, type OutlineEntry } from './outline.js';
import { passageAt, type Passage } from './passage.js';
import { cleanRelPath } from './paths.js';
import { HttpError } from './errors.js';
import { numbersOf } from './project.js';
import { guessWords, pageOfLine, passageToPdf, pdfToSource, type PdfBox, type Sync } from './synctex.js';
import { placeMap } from './textdiff.js';
import type { Change } from './tracking.js';
import { closeOf } from './latex.js';

/** Remarks and suggested changes, wherever they show: beside the source, on the page, in the PDF and in a list. */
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
  /** The thread of a remark, or the ids of a suggestion joined by commas. */
  id: string;
  kind: 'comment' | 'suggestion';
  /** Null for a remark on the whole paper. */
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
  /** Came after the person who asks last said they had read the paper. */
  since?: boolean;
}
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

/** One compile of the whole document: where everything went, and the source as it was then. */
export interface PaperBuild {
  id: string;
  sync: Sync | null;
  texts: Record<string, string>;
  aux: string[];
}

interface Read {
  text: string;
  flow: Flow;
  index: Index | null;
}

const isTex = (f: string) => /\.(tex|ltx)$/i.test(f);

/** Joins the source as it is now with the pages of the last compile. It remembers what it worked out until one of them changes. */
export class Paper {
  build: PaperBuild | null = null;
  private facts: { of: string; is: Facts } = { of: '', is: { macros: {} } };
  private macros = new Map<string, { text: string; is: Facts['macros'] }>();
  private now = new Map<string, Read>();
  private then = new Map<string, Read>();
  private maps = new Map<string, { was: string; is: string; back: (pos: number) => number; on: (pos: number) => number }>();
  private places = new Map<string, { of: string; build: string | null; boxes: PdfBox[]; words: string; quote: string }>();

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

  private reading(kept: Map<string, Read>, file: string, text: string): Read {
    let r = kept.get(file);
    if (r?.text !== text) kept.set(file, (r = { text, flow: flowOf(text, this.facts.is), index: null }));
    return r;
  }
  flow(file: string): Read | null {
    const text = this.read(file);
    return text === null ? null : this.reading(this.now, file, text);
  }

  /** The file as it was at the last compile, with the way there and back. */
  private built(file: string): { was: string; back: (pos: number) => number; on: (pos: number) => number } | null {
    const was = this.build?.texts[file];
    if (was === undefined) return null;
    const is = this.read(file) ?? '';
    let m = this.maps.get(file);
    if (!m || m.was !== was || m.is !== is) this.maps.set(file, (m = { was, is, back: placeMap(is, was), on: placeMap(was, is) }));
    return { was, back: m.back, on: m.on };
  }

  // ---------------------------------------------------------------- source to page
  /** The lines of the page that hold a passage of the source. */
  boxes(file: string, from: number, to: number, close = false): PdfBox[] {
    const b = this.built(file);
    if (!b || !this.build?.sync) return [];
    const { text, flow } = this.reading(this.then, file, b.was);
    const [a, z] = [b.back(from), b.back(to)];
    const last = Math.max(a, z - 1);
    return (close ? guessWords : passageToPdf)(this.build.sync, file, spotOf(flow, text, a), spotOf(flow, text, last));
  }

  /** What to look for on the page to mark a passage. Of a hole it is the words beside it. */
  words(file: string, from: number, to: number): string {
    const flow = this.flow(file)?.flow;
    if (!flow) return '';
    const own = to > from ? readable(flow, from, to) : '';
    return (foldText(own).length > 2 ? own : wordsAt(flow, from) || own).slice(0, 3000);
  }

  /** Boxes and words of a passage, remembered for as long as nothing in the file or the PDF changes. */
  place(file: string, from: number, to: number) {
    const text = this.read(file) ?? '';
    const key = `${file}\n${from}\n${to}`;
    let p = this.places.get(key);
    if (!p || p.of !== text || p.build !== (this.build?.id ?? null)) {
      const flow = this.flow(file)?.flow;
      if (this.places.size > 5000) this.places.clear();
      const quote = flow && to > from ? readable(flow, from, to) : '';
      this.places.set(key, (p = { of: text, build: this.build?.id ?? null, boxes: this.boxes(file, from, to), words: this.words(file, from, to), quote }));
    }
    const start = text.lastIndexOf('\n', from - 1) + 1;
    return { line: lineAt(text, from), column: from - start + 1, boxes: p.boxes, words: p.words, quote: p.quote };
  }

  /** The contents of the whole paper, with the numbers and pages of the last compile. */
  outline(main: string): OutlineEntry[] {
    const starts = new Map<string, number[]>();
    const lineIn = (file: string, text: string, pos: number) => {
      let list = starts.get(file);
      if (!list) starts.set(file, (list = [...text.matchAll(/\n/g)].map((m) => m.index)));
      let [lo, hi] = [0, list.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid] < pos) lo = mid + 1;
        else hi = mid;
      }
      return lo + 1;
    };
    return outlineOf({
      main,
      read: this.read,
      macros: this.facts.is.macros,
      aux: this.build ? this.build.aux.join('\n') : null,
      page: (file, pos) => {
        const was = this.build?.texts[file];
        const b = was === undefined ? null : this.built(file);
        return b && this.build?.sync ? pageOfLine(this.build.sync, file, lineIn(file, was!, b.back(pos))) : null;
      },
    });
  }

  // ---------------------------------------------------------------- page to source
  /** The place in the source of what someone points at. */
  find(at: Pointed): Found | null {
    const start = this.start(at);
    const quote = at.quote?.trim() ?? '';
    if (quote) {
      const hit = (start && this.within(start.file, at, start.pos)) || null;
      if (hit && hit.sure > 0.8) return hit;
      // Elsewhere only the very words count: SyncTeX can be off when TeX wrote a title or a caption again.
      const long = foldText(quote).length;
      if (long >= (start ? 8 : 4))
        for (const file of this.files().filter((f) => isTex(f) && f !== start?.file)) {
          const there = this.within(file, at, null, true);
          if (there) return there;
        }
      if (hit) return hit;
      const cited = this.inReferences(quote);
      if (cited) return cited;
      // Without a place to start from, a tolerant search has to stay within reason.
      if (!start) {
        let left = 100_000_000;
        for (const file of this.files().filter(isTex)) {
          left -= (this.read(file)?.length ?? 0) * Math.min(long, 160);
          const there = left > 0 ? this.within(file, at, null) : null;
          if (there) return there;
        }
      }
    }
    if (!start) return null;
    const p = passageAt(this.read(start.file) ?? '', start.pos);
    return { file: start.file, from: p?.from ?? start.pos, to: p?.to ?? start.pos, exact: false };
  }

  private within(file: string, at: Pointed, near: number | null, same = false): (Found & { sure: number }) | null {
    const r = this.flow(file);
    if (!r) return null;
    r.index ??= indexOf(r.flow);
    const m = locate(r.index, { quote: at.quote ?? '', before: at.before, after: at.after, near, same });
    return m && { file, from: m.from, to: m.to, exact: true, sure: m.sure };
  }

  /** The file and about the place in it, from SyncTeX or as told. */
  private start(at: Pointed): { file: string; pos: number } | null {
    if (at.file !== undefined) {
      const r = this.flow(at.file);
      return r && { file: at.file, pos: offsetOf(r.flow, r.text, at.line ?? 1, 0) };
    }
    const hit = this.build?.sync && at.page ? pdfToSource(this.build.sync, at.page, at.x ?? 0, at.y ?? 0) : null;
    if (!hit) return null;
    const b = this.built(hit.file);
    // A file that TeX wrote itself, or one that is gone since.
    if (!b || this.read(hit.file) === null) return null;
    const { flow, text } = this.reading(this.then, hit.file, b.was);
    return { file: hit.file, pos: b.on(offsetOf(flow, text, hit.line, hit.part)) };
  }

  /** The entry of the .bib file that a line in the list of references came from. */
  private inReferences(quote: string): (Found & { sure: number }) | null {
    const want = [...new Set(quote.split(/[^\p{L}\p{N}]+/u).map(foldText))].filter((w) => w.length > 3);
    if (want.length < 3) return null;
    let best: (Found & { sure: number }) | null = null;
    for (const file of this.files().filter((f) => /\.bib$/i.test(f))) {
      const text = this.read(file) ?? '';
      for (const m of text.matchAll(/^[ \t]*@\w+\s*(?=\{)/gm)) {
        const open = m.index + m[0].length;
        const end = closeOf(text, open);
        if (end < 0) continue;
        const has = foldText(text.slice(open, end).replace(/\\["'`^~=.]\s*|[{}]/g, ''));
        const sure = want.filter((w) => has.includes(w)).length / want.length;
        if (sure >= 0.6 && sure > (best?.sure ?? 0)) best = { file, from: m.index + m[0].search(/\S/), to: end, exact: true, sure };
      }
    }
    return best;
  }

  /** The paragraph, heading, item, caption or formula around what someone points at. */
  passage(at: Pointed): (Passage & { file: string; line: number; text: string }) | null {
    const f = this.find(at);
    const text = f && this.read(f.file);
    if (!f || text === null) return null;
    const p = f.exact ? passageAt(text, f.from) : f;
    return p && { file: f.file, line: lineAt(text, p.from), from: p.from, to: p.to, text: text.slice(p.from, p.to) };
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
}

/** A note with its place in the file as it is now. */
export interface Placed {
  note: Note;
  from: number;
  to: number;
}

/** Threads and suggestions as notes, in the order someone reads the paper in. */
export function notesOf(input: {
  paper: Paper;
  messages: Message[];
  /** Where a thread is in its file now. */
  anchor: (threadId: string) => { from: number; to: number } | null;
  changes: { file: string; list: Change[] }[];
  color: (userId: string) => string;
  /** When the person who asks last said they had read the paper. */
  since: number | null;
  order: string[];
}): Placed[] {
  const { paper, since } = input;
  const out: Placed[] = [];
  const nobody = { line: null, column: null, boxes: [], words: '' };
  const fresh = (at: number) => (since === null ? {} : { since: at > since });
  const threads = new Map<string, Message[]>();
  for (const m of input.messages) threads.set(m.threadId, [...(threads.get(m.threadId) ?? []), m]);
  for (const [id, [root, ...rest]] of threads) {
    const user = (m: Message) => ({ id: m.userId, name: m.userName, color: input.color(m.userId) });
    const at = root.file ? input.anchor(id) : null;
    const p = at && root.file ? paper.place(root.file, at.from, at.to) : null;
    out.push({
      from: at?.from ?? -1,
      to: at?.to ?? -1,
      note: {
        ...{ id, kind: 'comment', file: root.file || null, ...nobody },
        ...(p && { line: p.line, column: p.column, boxes: p.boxes, words: p.words }),
        ...{ user: user(root), at: root.createdAt, quote: p?.quote || root.quote, body: root.body, names: root.names },
        replies: rest.map((m) => ({ id: m.id, user: user(m), at: m.createdAt, body: m.body, names: m.names })),
        resolved: !!root.resolved,
        ...fresh(Math.max(root.createdAt, ...rest.map((m) => m.createdAt))),
      },
    });
  }
  for (const { file, list } of input.changes)
    for (const c of list) {
      const p = paper.place(file, c.from, c.to);
      out.push({
        from: c.from,
        to: c.to,
        note: {
          ...{ id: c.ids.join(), kind: 'suggestion', file, line: p.line, column: p.column },
          ...{ user: { id: c.user, name: c.name, color: input.color(c.user) }, at: c.time, quote: p.quote || p.words, resolved: false },
          ...{ inserted: c.inserted, deleted: c.deleted, ids: c.ids, boxes: p.boxes, words: p.words, ...fresh(c.time) },
        },
      });
    }
  const rank = (f: string | null) => (f === null ? -1 : (input.order.indexOf(f) + input.order.length + 1) % (input.order.length + 1));
  return out.sort(
    (a, b) => rank(a.note.file) - rank(b.note.file) || (a.note.file ?? '').localeCompare(b.note.file ?? '') || a.from - b.from || a.note.at - b.note.at,
  );
}

/** Someone who said they have read the paper. */
export interface Finished {
  user: NoteUser;
  at: number;
  /** How many remarks they left since the time before. */
  remarks: number;
  body: string;
}
