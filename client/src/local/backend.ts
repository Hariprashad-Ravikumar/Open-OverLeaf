import { gunzipSync, strToU8, unzipSync, zipSync } from 'fflate';
import * as Y from 'yjs';
import { parseBib, tidy } from '../../../shared/bibtex';
import {
  BEFORE_UTF8,
  decodeText,
  inUtf8,
  isOldName,
  namedEncoding,
  projectEncoding,
  sameLines,
  sayUtf8,
  texReads,
  textOf,
  utf8Notice,
} from '../../../shared/encoding';
import { HttpError } from '../../../shared/errors';
import { epsLeftOut, lacksReferences, markLoads, NO_EPS, noReferences, parseBibLog, parseTexLog, type LogEntry } from '../../../shared/logparser';
import { settlePlaces } from '../../../shared/logplaces';
import { cleanRelPath, isTextPath } from '../../../shared/paths';
import { checkReferences, fixReferences, readsRefs, type CheckInput, type TextEdit } from '../../../shared/refcheck';
import { bibFiles, planAdd } from '../../../shared/references';
import { anchorAt, readAnchor } from '../../../shared/anchor';
import { annotatedTex, markNote, notesMarkdown, onPages, rangeOf, turned, turnedSpot, type PageShape, type PageWord } from '../../../shared/notelist';
import {
  kept,
  keptSpot,
  lineAt,
  newText,
  notesOf,
  pagesOld,
  Paper,
  placeOld,
  pointed,
  type NotesAnswer,
  type PagesAge,
  type Placed,
} from '../../../shared/notes';
import { filesInOrder, joinAux } from '../../../shared/outline';
import { COPY_NOTE, type LinkedFile } from '../../../shared/linked';
import { NO_OUTCOME } from '../../../shared/outcome';
import { distinctNames, type DeskPaper, type LastCompile } from '../../../shared/desk';
import { GUIDE, guideNotes } from '../../../shared/example';
import { detectSettings } from '../../../shared/moving';
import { fillTemplate, flatten, numbersOf, partsOf, pickMainFile, projectFiles, symbolsOf, wordCountOf } from '../../../shared/project';
import { matches, MAX_HITS, pattern, placeHits, type SearchHit, type SearchQuery } from '../../../shared/search';
import { isLetter, letterInput, letterMarkdown, letterTex, refreshLinks } from '../../../shared/letter';
import { documentLanguage, readSpelling } from '../../../shared/spelling';
import { hidePdfAuthor } from '../../../shared/blind';
import { passagesOf, ReplyBook, type GonePoint, type Passage, type ReplyPoint } from '../../../shared/reply';
import { anonymousReport, fullReport, openWork, packFiles, type FullReport } from '../../../shared/report';
import { latexDate } from '../../../shared/submit';
import { applyTextDiff, unifiedDiff } from '../../../shared/textdiff';
import { applyPlain, applyTracked, evenLines, hasInsertions, listChanges, settle, textBefore, wordEdits } from '../../../shared/tracking';
import { fromBytes, listZip, printOf, zipGuard } from '../../../shared/zip';
import { readGoal, type WordGoal } from '../../../shared/words';
import type { Comment, CompileResult, HistoryEntry, ProjectInfo, TreeEntry } from '../api';
import { LocalClaims, LocalModel } from './claims';
import { LocalFolders, type LocalProject } from './folder';
import { LocalLibrary } from './library';
import type { Store } from './store';
import { parseSync, pdfToSource, sourceToPdf, type Sync } from '../../../shared/synctex';
import type { Files } from './tex/engine';
import type { Built, Job } from './tex/latexmk';

/**
 * The part of the server that one person needs, inside the page. It answers the same requests as
 * server/src/app.ts, so the interface doesn't know the difference. Projects live in the browser's
 * database and TeX runs in a web worker.
 */

export interface Compiler {
  compile(job: Omit<Job, 'onPartial'>, onPartial?: (b: Built) => void): Promise<Built>;
  /** Makes the running compile fail with `Stopped`. */
  stop(): void;
}
export class Stopped extends Error {}
/** Reads the words of some pages of a PDF, for marks that stand on them exactly. */
export type PageReader = (pdf: Uint8Array, pages: number[]) => Promise<{ words: PageWord[]; shapes: PageShape[] }>;

/** An answer that is a file and not JSON. */
export class FileAnswer {
  constructor(
    readonly data: Uint8Array | string,
    readonly type: string,
    readonly name: string,
  ) {}
}

export interface TemplateSource {
  id: string;
  name: string;
  description: string;
  main: string;
  group: string;
  /** It has notes in it and a button of its own. */
  example?: boolean;
  files: Record<string, string>;
}

interface Meta {
  id: string;
  name: string;
  main: string;
  compiler: string;
  trackAll: boolean;
  spelling?: string | null;
  /** The name and the contents of the zip it came from. */
  print?: string;
  wordGoal?: WordGoal | null;
  createdAt: number;
  updatedAt: number;
  trashed: boolean;
  tags: string[];
  archived?: boolean;
  /** When the picture of the first page was made. */
  thumb: number | null;
  /** Small numbers for the projects page, so that it doesn't have to read the projects. */
  facts?: { words: number; suggestions: number; remarks: number };
  /** The numbers are older than the text. */
  stale?: boolean;
  pages?: number;
  compile?: LastCompile;
  visitedAt?: number;
}
interface Entry {
  data: string | Uint8Array;
  mtime: number;
}
interface Version {
  sha: string;
  time: number;
  message: string;
  parent: string | null;
  name: string | null;
  /** The contents of every file at that moment, by the name of its blob. */
  files: Record<string, string>;
  changed: { status: string; path: string }[];
}
interface Build {
  result: CompileResult;
  log: string;
  blg: string;
  pdf: Uint8Array | null;
  synctex: Uint8Array | null;
  aux: Files;
  read: string[];
  /** The source that the PDF was made from. Compiles from before 0.3 don't have it. */
  texts?: Record<string, string>;
  /** What a preview shows: which chapter, and whether it has pictures. */
  kind?: string;
}
/** A file copied from another project here. */
interface Copied {
  id: string;
  path: string;
  project: string;
  file: string;
  lastAt: number;
  error: string | null;
}
interface Open {
  meta: Meta;
  links: Copied[];
  /** Answers to the reviewers. */
  reply: ReplyPoint[];
  /** Deleted points, until the project is closed. */
  goneReply: GonePoint[];
  files: Map<string, Entry>;
  docs: Map<string, Y.Doc>;
  comments: Comment[];
  build: Build | null;
  part: Build | null;
  /** The copy without the authors, and the state of the project it was made from. */
  anonymous?: { of: string; pdf: Uint8Array | null };
  sync: { of: Uint8Array; data: Sync } | null;
  paper: Paper | null;
  /** The files have been asked, and none names an encoding from before UTF-8. */
  utf8: boolean;
  /** Whether something changed since the last saved version. */
  edited: number;
  snapshotAt: number;
}

interface CompileOptions {
  stopOnError?: boolean;
  only?: string;
  draft?: boolean;
}

/** The same edition in other tabs. */
export interface Others {
  tell(projectId: string): void;
  hear(fn: (projectId: string) => void): void;
}

export interface Person {
  name: string;
}

const ME = 'me';
const COLOR = '#4353d9';
const SNAPSHOT_EVERY = 5 * 60_000;
/** What the projects page may spend on counting again before it answers. */
const COUNTING_MS = 150;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => (b % 36).toString(36)).join('');
const bytes = (d: string | Uint8Array) => (typeof d === 'string' ? strToU8(d) : d);
const safeName = (s: string) => s.replace(/[^\w .()-]+/g, '_').trim() || 'project';
/** The text of a file, or its bytes when they are not UTF-8. Those stay as they are until someone edits the file. */
function asText(data: Uint8Array): string | Uint8Array {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return data;
  }
}
function textsOf(files: Files): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [f, data] of files) {
    if (!/\.(tex|ltx)$/i.test(f)) continue;
    out[f] = textOf(data);
  }
  return out;
}
const shown = (d: string | Uint8Array) => (typeof d === 'string' ? sameLines(d) : textOf(d));

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

/** A name for a file's contents. Two of these 53-bit hashes and the length leave no room for a mix-up by chance. */
function blobName(d: string | Uint8Array): string {
  const hash = (seed: number) => {
    let a = 0xdeadbeef ^ seed;
    let b = 0x41c6ce57 ^ seed;
    for (let i = 0; i < d.length; i++) {
      const c = typeof d === 'string' ? d.charCodeAt(i) : d[i];
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  };
  return `${typeof d === 'string' ? 't' : 'b'}${d.length.toString(36)}-${hash(0)}-${hash(7)}`;
}

export class Backend {
  private metas = new Map<string, Meta>();
  private thumbs = new Map<string, Uint8Array>();
  private open = new Map<string, Promise<Open>>();
  private listeners = new Map<string, Set<(event: Record<string, unknown>) => void>>();
  private dirty: Record<string, unknown> = {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  /** What went out while an older write was still under way. */
  private overtook = new Set<string>();
  /** For each project the compile that was asked for last, and those that have not begun. */
  private compiling = new Map<
    string,
    { last: Promise<CompileResult> | null; waiting: Map<string, { opts: CompileOptions; result: Promise<CompileResult> }> }
  >();
  private person: Person = { name: 'You' };
  private library: LocalLibrary;
  readonly folders: LocalFolders;
  /** The projects that this tab alone has open. */
  private held = new Set<string>();
  /** Told when a save fails, since the edit that caused it is long done. */
  onSaveError: (e: Error) => void = () => {};
  onSaved: () => void = () => {};
  /** Without one, marks on the pages go by where TeX says the words are. */
  readPages: PageReader | null = null;
  private model: LocalModel;
  private claims: LocalClaims;

  private constructor(
    private store: Store,
    private compiler: Compiler,
    private templates: TemplateSource[],
    private version: string,
    private others?: Others,
  ) {
    this.folders = new LocalFolders(store, async (id) => this.forFolder(id, await this.project(id)));
    this.model = new LocalModel(store);
    this.claims = new LocalClaims(store, this.model);
    this.library = new LocalLibrary(store, (changes) => this.saveOrRefuse(changes), newId);
  }

  static async start(store: Store, compiler: Compiler, templates: TemplateSource[], version: string, others?: Others): Promise<Backend> {
    const b = new Backend(store, compiler, templates, version, others);
    others?.hear((id) => void b.changedElsewhere(id));
    for (const [, m] of await store.list<Meta>('project/')) b.metas.set(m.id, m);
    for (const [k, t] of await store.list<Uint8Array>('thumb/')) b.thumbs.set(k.slice(6), t);
    await b.model.load();
    b.person = (await store.get<Person>('person')) ?? b.person;
    return b;
  }

  // ---------------------------------------------------------------- saving
  /** Writes together what changed together. Typing waits for a short pause. */
  private save(changes: Record<string, unknown>, soon = false): Promise<void> {
    Object.assign(this.dirty, changes);
    if (!soon) return this.flush();
    this.timer ??= setTimeout(() => void this.flush().catch(() => {}), 400);
    return Promise.resolve();
  }

  /** For a new project or a picture: it is either kept or refused, and a refusal must not hold up anything else. */
  private async saveOrRefuse(changes: Record<string, unknown>): Promise<void> {
    await this.store.save(changes);
    this.told(Object.keys(changes));
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.writing && !Object.keys(this.dirty).length) return Promise.resolve();
    return (this.writing ??= this.write());
  }

  /** The page is about to go away, so there is no time to wait for a write that is under way. The database keeps them in order. */
  flushNow() {
    const changes = this.dirty;
    this.dirty = {};
    for (const k of Object.keys(changes)) this.overtook.add(k);
    if (Object.keys(changes).length)
      void this.store.save(changes).then(
        () => this.told(Object.keys(changes)),
        () => this.putBack(changes),
      );
  }

  private putBack(changes: Record<string, unknown>) {
    for (const [k, v] of Object.entries(changes)) if (!(k in this.dirty)) this.dirty[k] = v;
  }

  private async write(): Promise<void> {
    try {
      this.overtook.clear();
      while (Object.keys(this.dirty).length) {
        const changes = this.dirty;
        this.dirty = {};
        try {
          await this.store.save(changes);
          this.told(Object.keys(changes));
          this.onSaved();
        } catch (e) {
          // One thing that doesn't fit must not take the rest with it. Text goes first, then everything else by itself.
          const small = (k: string, v: unknown) =>
            v === undefined || /^(project|doc|comments|links|reply|version|person)/.test(k) || (k.startsWith('file/') && typeof (v as Entry).data === 'string');
          const list = Object.entries(changes);
          const parts = [Object.fromEntries(list.filter(([k, v]) => small(k, v))), ...list.filter(([k, v]) => !small(k, v)).map(([k, v]) => ({ [k]: v }))];
          const lost: Record<string, unknown> = {};
          for (const part of parts) {
            if (!Object.keys(part).length) continue;
            await this.store.save(part).then(
              () => this.told(Object.keys(part)),
              // A PDF can be made again.
              () => Object.assign(lost, Object.keys(part).every((k) => /^(build|thumb)\//.test(k)) ? {} : part),
            );
          }
          if (!Object.keys(lost).length) continue;
          // Tried again with the next change, unless something newer took its place.
          for (const k of this.overtook) delete lost[k];
          this.putBack(lost);
          this.onSaveError(e as Error);
          throw e;
        }
      }
    } finally {
      this.writing = null;
    }
  }

  /** Whether something is still on its way to the database. */
  get unsaved(): boolean {
    return !!this.writing || Object.keys(this.dirty).length > 0;
  }

  /** Lets other tabs know which projects have changed. */
  private told(keys: string[]) {
    const about = (k: string) => (k.startsWith('library/') ? 'library' : k.split('/')[1]);
    for (const id of new Set(keys.filter((k) => !/^(build|thumb|person)/.test(k)).map(about))) this.others?.tell(id);
  }

  /** Another tab changed a project: what this one remembers of it is out of date. */
  private async changedElsewhere(id: string) {
    if (id === 'library') return this.library.forget();
    const meta = await this.store.get<Meta>(`project/${id}`);
    if (meta) this.metas.set(id, Object.assign(this.metas.get(id) ?? meta, meta));
    else {
      this.metas.delete(id);
      for (const k of Object.keys(this.dirty)) if (k.split('/')[1] === id) delete this.dirty[k];
      this.emit(id, { type: 'gone' });
    }
    // The project someone has open here is held by this tab alone.
    if (!meta || !this.listeners.get(id)?.size) this.open.delete(id);
  }

  // ---------------------------------------------------------------- folder sync
  /** Two tabs must not write to one folder, so only the one that has the project to itself does. */
  hold(id: string, held: boolean) {
    if (held) {
      this.held.add(id);
      this.folders.start(id);
    } else {
      this.held.delete(id);
      this.folders.stop(id);
    }
  }

  private async forFolder(id: string, p: Open): Promise<LocalProject> {
    const files = () => new Map([...p.files].map(([f, e]) => [f, e.data]));
    const now = this.open.get(id);
    return {
      files,
      held: () => this.held.has(id) && this.metas.has(id) && this.open.get(id) === now,
      put: (rel, data) => this.put(p, rel, isTextPath(rel) ? asText(data) : data),
      drop: (rel) => this.drop(p, rel),
      rename: (from, to) => this.rename(p, from, to),
      keep: (message) => this.snapshot(p, message),
      flush: () => this.flush(),
      tell: (event) => this.emit(id, event),
    };
  }

  // ---------------------------------------------------------------- events
  listen(id: string, fn: (event: Record<string, unknown>) => void): () => void {
    let set = this.listeners.get(id);
    if (!set) this.listeners.set(id, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }
  private emit(id: string, event: Record<string, unknown>) {
    for (const fn of this.listeners.get(id) ?? []) fn(event);
  }

  // ---------------------------------------------------------------- projects
  private meta(id: string): Meta {
    const m = this.metas.get(id);
    if (!m) throw new HttpError(404, 'This project is not in this browser. Projects stay in the browser they were made in.');
    return m;
  }

  private project(id: string): Promise<Open> {
    this.meta(id);
    let p = this.open.get(id);
    if (!p) {
      p = this.load(id);
      this.open.set(id, p);
      p.catch(() => this.open.delete(id));
    }
    return p;
  }

  private async load(id: string): Promise<Open> {
    const cut = `file/${id}/`.length;
    const [files, comments, build, links, reply] = await Promise.all([
      this.store.list<Entry>(`file/${id}/`),
      this.store.get<Comment[]>(`comments/${id}`),
      this.store.get<Build>(`build/${id}`),
      this.store.get<Copied[]>(`links/${id}`),
      this.store.get<ReplyPoint[]>(`reply/${id}`),
    ]);
    return {
      meta: this.meta(id),
      files: new Map(files.map(([k, v]) => [k.slice(cut), v])),
      docs: new Map(),
      comments: comments ?? [],
      links: links ?? [],
      reply: reply ?? [],
      goneReply: [],
      build: build ?? null,
      part: null,
      sync: null,
      paper: null,
      utf8: false,
      edited: 0,
      snapshotAt: Date.now(),
    };
  }

  /** Lets go of a project nobody looks at any more. */
  async close(id: string) {
    const p = await this.open.get(id);
    if (!p || !this.metas.has(id)) return;
    p.meta.visitedAt = Date.now();
    if (p.edited) await this.snapshot(p, 'Edits');
    await this.count(p);
    await this.flush();
    if (this.listeners.get(id)?.size) return;
    this.open.delete(id);
    for (const d of p.docs.values()) d.destroy();
  }

  private async create(
    name: string,
    main: string,
    files: [string, string | Uint8Array][],
    message: string,
    compiler = 'pdflatex',
    docs: Record<string, Uint8Array> = {},
  ): Promise<Meta> {
    const now = Date.now();
    const meta: Meta = {
      id: newId(),
      name: name.trim().slice(0, 150) || 'Untitled',
      main,
      compiler,
      trackAll: false,
      createdAt: now,
      updatedAt: now,
      trashed: false,
      tags: [],
      thumb: null,
    };
    const changes: Record<string, unknown> = { [`project/${meta.id}`]: meta };
    for (const [p, data] of files) changes[`file/${meta.id}/${p}`] = { data, mtime: now } satisfies Entry;
    for (const [p, state] of Object.entries(docs)) changes[`doc/${meta.id}/${p}`] = state;
    await this.saveOrRefuse(changes);
    this.metas.set(meta.id, meta);
    await this.snapshot(await this.project(meta.id), message);
    return meta;
  }

  /** A suggestion and two remarks that show in the example how these work. */
  private async addGuide(id: string, file: string) {
    const p = await this.project(id);
    const doc = await this.doc(id, file);
    for (const note of guideNotes(doc)) {
      const cid = newId();
      p.comments.push({ ...note, id: cid, threadId: cid, file, createdAt: Date.now(), resolved: 0, userId: '', userName: GUIDE.name });
    }
    await this.save({ [`comments/${id}`]: p.comments, [`doc/${id}/${file}`]: Y.encodeStateAsUpdate(doc) });
  }

  private async fromZip(name: string, zip: Uint8Array): Promise<Meta> {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(zip, { filter: zipGuard(200 * 1024 * 1024) });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, 'That file is not a valid zip archive');
    }
    const list: [string, string | Uint8Array][] = [];
    for (const [p, data] of projectFiles(files)) {
      try {
        const rel = cleanRelPath(p);
        list.push([rel, isTextPath(rel) ? asText(data) : data]);
      } catch {
        /* a name that can't be a file here */
      }
    }
    if (!list.length) throw new HttpError(400, 'The zip archive is empty');
    const text = new Map(list.map(([p, d]) => [p, shown(d)]));
    const { main, compiler } = detectSettings([...text.keys()], (p) => text.get(p) ?? '');
    return this.create(name, main, list, `Import ${name}`, compiler);
  }

  private async remove(id: string) {
    this.meta(id);
    this.open.delete(id);
    this.folders.forget(id);
    const gone: Record<string, unknown> = {
      [`project/${id}`]: undefined,
      [`thumb/${id}`]: undefined,
      [`comments/${id}`]: undefined,
      [`links/${id}`]: undefined,
      [`reply/${id}`]: undefined,
      [`build/${id}`]: undefined,
    };
    for (const kind of ['file', 'doc', 'version', 'blob', LocalClaims.kind]) for (const k of await this.store.keys(`${kind}/${id}/`)) gone[k] = undefined;
    for (const k of await this.folders.keys(id)) gone[k] = undefined;
    for (const k of Object.keys(this.dirty)) if (k.includes(`/${id}`)) delete this.dirty[k];
    await this.save(gone);
    this.metas.delete(id);
    this.thumbs.delete(id);
  }

  private touch(p: Open) {
    p.meta.updatedAt = Date.now();
    p.meta.stale = true;
    p.edited ||= Date.now();
    void this.save({ [`project/${p.meta.id}`]: p.meta }, true);
  }

  private setMeta(id: string, patch: Partial<Meta>) {
    return this.save({ [`project/${id}`]: Object.assign(this.meta(id), patch) });
  }

  // ---------------------------------------------------------------- the projects page
  private async undecided(p: Open): Promise<{ path: string; count: number }[]> {
    const id = p.meta.id;
    const out: { path: string; count: number }[] = [];
    const cut = `doc/${id}/`.length;
    await this.flush();
    for (const key of await this.store.keys(`doc/${id}/`)) {
      const doc = await this.doc(id, key.slice(cut)).catch(() => null);
      const count = doc ? listChanges(doc).length : 0;
      if (count) out.push({ path: key.slice(cut), count });
    }
    return out;
  }

  private async count(p: Open) {
    p.meta.stale = false;
    const w = wordCountOf(p.meta.main, (rel) => this.text(p, rel));
    p.meta.facts = {
      words: w.words + w.headers + w.captions,
      suggestions: (await this.undecided(p)).reduce((n, c) => n + c.count, 0),
      remarks: p.comments.filter((c) => c.id === c.threadId && !c.resolved).length,
    };
    if (this.metas.has(p.meta.id)) await this.save({ [`project/${p.meta.id}`]: p.meta }, true);
  }

  private async list(): Promise<DeskPaper[]> {
    const until = Date.now() + COUNTING_MS;
    for (const m of [...this.metas.values()].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (Date.now() > until) break;
      if (!m.trashed && (m.stale || !m.facts)) await this.project(m.id).then((p) => this.count(p), console.error);
    }
    return [...this.metas.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => ({
        id: p.id,
        name: p.name,
        role: 'owner',
        owner: this.person.name,
        updatedAt: p.updatedAt,
        createdAt: p.createdAt,
        trashed: p.trashed,
        archived: !!p.archived,
        remote: null,
        thumb: p.thumb,
        tags: p.tags,
        pages: p.pages ?? null,
        words: p.facts?.words ?? null,
        wordGoal: p.wordGoal ?? null,
        compile: p.compile ?? null,
        suggestions: p.facts?.suggestions ?? 0,
        remarks: p.facts?.remarks ?? 0,
        visitedAt: p.visitedAt ?? null,
        online: 0,
        here: [],
        people: [],
        others: 0,
      }));
  }

  // ---------------------------------------------------------------- files
  private text = (p: Open, rel: string): string | null => {
    const d = p.docs.get(rel);
    if (d) return d.getText('content').toString();
    const f = p.files.get(rel);
    return f ? this.decoded(p, f.data) : null;
  };
  private decoded = (p: Open, data: string | Uint8Array) =>
    typeof data === 'string' ? sameLines(data) : decodeText(data, () => namedEncoding(textOf(data)) ?? this.encoding(p.meta.main, p.files)).text;

  private encoding = (main: string, files: Map<string, Entry>) =>
    projectEncoding(main, [...files.keys()], (f) => (files.has(f) ? shown(files.get(f)!.data) : null));

  /**
   * The first edit in a project from before UTF-8. The files as they were go into the history, and then all of them are
   * saved as UTF-8 and say so, because LaTeX reads them all in the same way.
   */
  private toUtf8(p: Open) {
    const id = p.meta.id;
    p.utf8 = true;
    void this.snapshot(p, BEFORE_UTF8, new Map(p.files)).catch(() => {});
    const files = [...p.files].map(([f, e]): [string, string | Uint8Array] => [f, e.data]);
    const said: string[] = [];
    const changes: Record<string, unknown> = {};
    for (const [f, text] of inUtf8(p.meta.main, files)) {
      if (sayUtf8(shown(p.files.get(f)!.data)).length) said.push(f);
      const doc = p.docs.get(f);
      if (doc) doc.transact(() => applyPlain(doc, sayUtf8(doc.getText('content').toString()), hasInsertions(doc)), 'local');
      const entry: Entry = { data: doc ? doc.getText('content').toString() : text, mtime: Date.now() };
      p.files.set(f, entry);
      changes[`file/${id}/${f}`] = entry;
      if (doc) changes[`doc/${id}/${f}`] = Y.encodeStateAsUpdate(doc);
    }
    void this.save(changes, true);
    this.emit(id, { type: 'notice', text: utf8Notice(said) });
  }

  private tree(p: Open): TreeEntry[] {
    const out = new Map<string, TreeEntry>();
    for (const [rel, f] of p.files) {
      const parts = rel.split('/');
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!out.has(dir)) out.set(dir, { path: dir, type: 'dir', size: 0, mtime: f.mtime, text: false });
      }
      out.set(rel, { path: rel, type: 'file', size: f.data.length, mtime: f.mtime, text: isTextPath(rel) });
    }
    return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  private exists = (p: Open, rel: string) => p.files.has(rel) || [...p.files.keys()].some((f) => f.startsWith(`${rel}/`));

  private async put(p: Open, rel: string, data: string | Uint8Array) {
    // A name can't be a file and a folder at once.
    for (let at = rel.lastIndexOf('/'); at > 0; at = rel.lastIndexOf('/', at - 1))
      if (p.files.has(rel.slice(0, at))) throw new HttpError(409, `${rel.slice(0, at)} is a file, so nothing can go inside it`);
    const entry: Entry = { data, mtime: Date.now() };
    p.utf8 = false;
    if (typeof data !== 'string') await this.saveOrRefuse({ [`file/${p.meta.id}/${rel}`]: entry });
    p.files.set(rel, entry);
    const changes: Record<string, unknown> = typeof data === 'string' ? { [`file/${p.meta.id}/${rel}`]: entry } : {};
    const doc = p.docs.get(rel);
    if (doc) {
      const text = doc.getText('content');
      doc.transact(() => applyTextDiff(text, text.toString(), this.decoded(p, data)), 'local');
      changes[`doc/${p.meta.id}/${rel}`] = Y.encodeStateAsUpdate(doc);
    }
    this.touch(p);
    return this.save(changes);
  }

  /** Changes a few places in a file, as suggestions when those are on. */
  private async change(p: Open, rel: string, wanted: TextEdit[], suggest: boolean) {
    const doc = await this.doc(p.meta.id, rel);
    const edits = wanted.map((e) => ({ ...e, insert: sameLines(e.insert) }));
    doc.transact(() => (suggest ? applyTracked(doc, edits, { id: ME, name: this.person.name }) : applyPlain(doc, edits, hasInsertions(doc))), 'replace');
  }

  private async drop(p: Open, rel: string) {
    const changes: Record<string, unknown> = {};
    for (const f of [...p.files.keys()]) {
      if (f !== rel && !f.startsWith(`${rel}/`)) continue;
      p.files.delete(f);
      p.docs.get(f)?.destroy();
      p.docs.delete(f);
      changes[`file/${p.meta.id}/${f}`] = undefined;
      changes[`doc/${p.meta.id}/${f}`] = undefined;
    }
    if (!Object.keys(changes).length) throw new HttpError(404, 'File not found');
    if (p.links.some((l) => changes[`file/${p.meta.id}/${l.path}`] === undefined && !p.files.has(l.path))) {
      p.links = p.links.filter((l) => p.files.has(l.path));
      changes[`links/${p.meta.id}`] = p.links;
    }
    this.touch(p);
    await this.save(changes);
  }

  // ---------------------------------------------------------------- files from other projects
  private async linkList(p: Open): Promise<LinkedFile[]> {
    const out: LinkedFile[] = [];
    for (const l of [...p.links].sort((a, b) => a.path.localeCompare(b.path))) {
      const from = this.metas.has(l.project) ? await this.project(l.project) : null;
      const label = from ? `${from.meta.name}, ${l.file}` : 'a project that is gone';
      const newer = (from?.files.get(l.file)?.mtime ?? 0) > l.lastAt;
      out.push({ id: l.id, path: l.path, kind: 'project', label, lastAt: l.lastAt, error: l.error, newer, mine: true });
    }
    return out;
  }

  /** Copies the file again. A project can only be read when it is still in this browser. */
  private async fetchCopy(p: Open, l: Copied) {
    if (!this.metas.has(l.project)) throw new HttpError(404, 'The project this file comes from is no longer in this browser');
    const from = await this.project(l.project);
    const f = from.files.get(l.file);
    if (!f) throw new HttpError(404, `${l.file} is no longer in ${from.meta.name}`);
    l.lastAt = Date.now();
    l.error = null;
    await this.put(p, l.path, f.data);
  }

  private async links(p: Open, method: string, rest: string, json: Record<string, unknown>): Promise<LinkedFile[]> {
    const id = p.meta.id;
    const [, linkId, again] = /^\/links\/(\w+)(\/refresh)?$/.exec(rest) ?? [];
    const l = p.links.find((x) => x.id === linkId);
    if (method === 'POST' && !linkId) {
      if (json.kind !== 'project') throw new HttpError(400, 'Files from a web address need an Open-OverLeaf server');
      const next: Copied = { id: newId(), path: cleanRelPath(json.path), project: String(json.project), file: cleanRelPath(json.file), lastAt: 0, error: null };
      if (next.project === id) throw new HttpError(400, 'That file is already in this project');
      if (this.exists(p, next.path)) throw new HttpError(409, `There is already something called ${next.path} in this project. Choose another name.`);
      await this.fetchCopy(p, next);
      p.links.push(next);
    } else if (linkId && !l) throw new HttpError(404, 'That file is no longer linked');
    else if (l && again) {
      await this.snapshot(p, `Before fetching ${l.path} again`);
      try {
        await this.fetchCopy(p, l);
      } catch (e) {
        l.error = (e as Error).message;
        throw e;
      }
    } else if (l && method === 'DELETE') p.links = p.links.filter((x) => x !== l);
    if (method !== 'GET') {
      await this.save({ [`links/${id}`]: p.links });
      this.emit(id, { type: 'tree' });
    }
    return this.linkList(p);
  }

  private async rename(p: Open, from: string, to: string) {
    if (!this.exists(p, from)) throw new HttpError(404, 'File not found');
    if (this.exists(p, to)) throw new HttpError(409, 'A file or folder with that name already exists');
    if (to.startsWith(`${from}/`)) throw new HttpError(400, 'Cannot move a folder into itself');
    const id = p.meta.id;
    const changes: Record<string, unknown> = {};
    const moved = (f: string) => (f === from ? to : f.startsWith(`${from}/`) ? to + f.slice(from.length) : f);
    // Everything that has to be waited for comes first, so that nothing typed in the meantime is missed.
    const kept = new Map(await this.store.list<Uint8Array>(`doc/${id}/`));
    for (const [f] of [...p.files]) {
      const next = moved(f);
      if (next === f) continue;
      const entry = p.files.get(f)!;
      p.files.delete(f);
      p.files.set(next, entry);
      const doc = p.docs.get(f);
      const state = doc ? Y.encodeStateAsUpdate(doc) : (this.dirty[`doc/${id}/${f}`] ?? kept.get(`doc/${id}/${f}`));
      if (doc) {
        p.docs.delete(f);
        p.docs.set(next, doc);
      }
      Object.assign(changes, { [`file/${id}/${f}`]: undefined, [`doc/${id}/${f}`]: undefined, [`file/${id}/${next}`]: entry });
      if (state) changes[`doc/${id}/${next}`] = state;
    }
    p.meta.main = moved(p.meta.main);
    for (const c of p.comments) c.file = moved(c.file);
    for (const l of p.links) l.path = moved(l.path);
    this.touch(p);
    await this.save({ ...changes, [`comments/${id}`]: p.comments, [`links/${id}`]: p.links });
    this.emit(id, { type: 'tree' });
    this.emit(id, { type: 'renamed', from, to });
  }

  /** The shared documents of a project as they are now, by file. */
  private async states(p: Open): Promise<Record<string, Uint8Array>> {
    const id = p.meta.id;
    await this.flush();
    const cut = `doc/${id}/`.length;
    const out = Object.fromEntries((await this.store.list<Uint8Array>(`doc/${id}/`)).map(([k, state]) => [k.slice(cut), state]));
    for (const [f, doc] of p.docs) out[f] = Y.encodeStateAsUpdate(doc);
    return Object.fromEntries(Object.entries(out).filter(([f]) => p.files.has(f)));
  }

  /** The shared document of a text file, with its suggestions and the places comments point to. */
  async doc(id: string, rel: string): Promise<Y.Doc> {
    const p = await this.project(id);
    const known = p.docs.get(rel);
    if (known) return known;
    const text = this.text(p, rel);
    if (text === null) throw new HttpError(404, 'File not found');
    const state = (this.dirty[`doc/${id}/${rel}`] as Uint8Array | undefined) ?? (await this.store.get<Uint8Array>(`doc/${id}/${rel}`));
    const again = p.docs.get(rel);
    if (again) return again;
    const doc = new Y.Doc();
    const ytext = doc.getText('content');
    if (state) Y.applyUpdate(doc, state);
    // Until 0.3 the ends of Windows lines were kept as two letters.
    evenLines(doc, 'local');
    if (ytext.toString() !== text) doc.transact(() => applyTextDiff(ytext, ytext.toString(), text));
    p.docs.set(rel, doc);
    doc.on('update', (_u: Uint8Array, origin: unknown) => {
      // Someone may still type in a project that was deleted in another tab.
      if (origin === 'local' || !this.metas.has(id)) return;
      // The file may have been renamed since it was opened.
      const at = [...p.docs].find(([, d]) => d === doc)?.[0];
      if (!at) return;
      const now = ytext.toString();
      if (texReads(at)) {
        const foreign = /[^\0-\x7f]/.test(now);
        if (typeof p.files.get(at)?.data !== 'string' || (foreign && !p.utf8 && isOldName(this.encoding(p.meta.main, p.files)))) this.toUtf8(p);
        else if (foreign) p.utf8 = true;
      }
      const entry: Entry = { data: ytext.toString(), mtime: Date.now() };
      p.files.set(at, entry);
      this.touch(p);
      void this.save({ [`file/${id}/${at}`]: entry, [`doc/${id}/${at}`]: Y.encodeStateAsUpdate(doc) }, true);
      if (Date.now() - p.snapshotAt > SNAPSHOT_EVERY) void this.snapshot(p, 'Edits').catch(() => {});
    });
    return doc;
  }

  // ---------------------------------------------------------------- history
  private async snapshot(p: Open, message: string, then?: Open['files']): Promise<void> {
    p.snapshotAt = Date.now();
    const id = p.meta.id;
    const last = (await this.versions(id)).at(-1);
    const files: Record<string, string> = {};
    const blobs: Record<string, unknown> = {};
    const have = new Set(await this.store.keys(`blob/${id}/`));
    for (const [rel, f] of then ?? p.files) {
      const key = `blob/${id}/${(files[rel] = blobName(f.data))}`;
      if (!have.has(key)) blobs[key] = f.data;
    }
    const changed = [
      ...Object.keys(files)
        .filter((f) => files[f] !== last?.files[f])
        .map((path) => ({ status: last?.files[path] ? 'M' : 'A', path })),
      ...Object.keys(last?.files ?? {})
        .filter((f) => !files[f])
        .map((path) => ({ status: 'D', path })),
    ];
    if (!then) p.edited = 0;
    if (!changed.length) return;
    const time = Math.max(Date.now(), (last?.time ?? 0) + 1);
    const v: Version = { sha: `${time.toString(36).padStart(9, '0')}${newId()}`, time, message, parent: last?.sha ?? null, name: null, files, changed };
    await this.saveOrRefuse({ ...blobs, [`version/${id}/${v.sha}`]: v });
    this.emit(id, { type: 'history' });
  }

  private async versions(id: string): Promise<Version[]> {
    await this.flush();
    return (await this.store.list<Version>(`version/${id}/`)).map(([, v]) => v);
  }

  private async blob(id: string, name: string | undefined): Promise<string | Uint8Array | null> {
    return name ? ((await this.store.get<string | Uint8Array>(`blob/${id}/${name}`)) ?? null) : null;
  }

  /** What each file held in a version, by the name of its blob. */
  private async filesAt(p: Open, sha: string): Promise<Record<string, string>> {
    if (sha === 'WORKTREE') return Object.fromEntries([...p.files].map(([rel, f]) => [rel, blobName(f.data)]));
    const v = await this.store.get<Version>(`version/${p.meta.id}/${sha}`);
    if (!v) throw new HttpError(400, 'There is no such version');
    return v.files;
  }

  private async diff(p: Open, from: string | null, to: string, rel: string, whole = false): Promise<string> {
    const id = p.meta.id;
    const around = whole ? 1e6 : undefined;
    const at = async (sha: string | null) => {
      if (!sha) return null;
      if (sha === 'WORKTREE') return p.files.get(rel)?.data ?? null;
      return this.blob(id, (await this.store.get<Version>(`version/${id}/${sha}`))?.files[rel]);
    };
    const [a, b] = [await at(from), await at(to)];
    if (isTextPath(rel)) return unifiedDiff(a ? shown(a) : '', b ? shown(b) : '', around);
    if (a instanceof Uint8Array || b instanceof Uint8Array) return a && b && blobName(a) === blobName(b) ? '' : 'Binary files differ\n';
    return unifiedDiff(a ?? '', b ?? '', around);
  }

  private async restore(p: Open, sha: string, rel?: string) {
    const id = p.meta.id;
    await this.snapshot(p, 'Before restoring an older version');
    const v = await this.store.get<Version>(`version/${id}/${sha}`);
    if (!v) throw new HttpError(400, 'There is no such version');
    if (rel && !v.files[rel]) throw new HttpError(404, 'That file does not exist in this version');
    // One file from before the project was saved as UTF-8 has to fit the others as they are now.
    const main = await this.blob(id, v.files[p.meta.main]);
    const fit = rel && !isOldName(this.encoding(p.meta.main, p.files));
    const kept = new Set([...(await this.store.keys(`doc/${id}/`)), ...[...p.docs.keys()].map((f) => `doc/${id}/${f}`)]);
    for (const f of rel ? [rel] : Object.keys(v.files)) {
      const then = await this.blob(id, v.files[f]);
      if (then === null) continue;
      const data =
        (fit &&
          inUtf8(p.meta.main, [
            [p.meta.main, main ?? ''],
            [f, then],
          ]).get(f)) ||
        then;
      const now = p.files.get(f);
      if (now && blobName(now.data) === blobName(data)) continue;
      // What was suggested was meant for the text that goes now.
      const doc = now && kept.has(`doc/${id}/${f}`) ? await this.doc(id, f) : null;
      doc?.transact(() => settle(doc, null, true), 'local');
      await this.put(p, f, data);
    }
    if (!rel) for (const f of [...p.files.keys()]) if (!v.files[f]) await this.drop(p, f);
    await this.snapshot(p, rel ? `Restored ${rel} from an older version` : 'Restored an older version');
    this.emit(id, { type: 'tree' });
  }

  // ---------------------------------------------------------------- compile
  private compile(p: Open, opts: CompileOptions): Promise<CompileResult> {
    const id = p.meta.id;
    const what = opts.only || opts.draft ? 'preview' : 'whole';
    const queue = this.compiling.get(id) ?? { last: null, waiting: new Map() };
    this.compiling.set(id, queue);
    // One more run after this one covers everything asked for in the meantime.
    const next = queue.waiting.get(what);
    if (next) {
      next.opts = opts;
      return next.result;
    }
    const before = queue.last;
    const turn = { opts, result: null as unknown as Promise<CompileResult> };
    const run = async () => {
      if (before) {
        await before.catch(() => {});
        queue.waiting.delete(what);
      }
      return this.compileNow(p, turn.opts);
    };
    const result = run().finally(() => queue.last === result && this.compiling.delete(id));
    turn.result = queue.last = result;
    if (before) queue.waiting.set(what, turn);
    return result;
  }

  private async compileNow(p: Open, opts: CompileOptions): Promise<CompileResult> {
    const id = p.meta.id;
    // A chapter or a draft is a preview beside the paper itself.
    const mine = !!opts.only || !!opts.draft;
    const started = Date.now();
    const buildId = started.toString(36);
    const event = (state: string, more = {}) => this.emit(id, { type: 'compile', state, buildId, part: mine, ...more });
    event('running');
    let build: Build;
    try {
      if (p.meta.compiler !== 'pdflatex')
        return this.problem(
          p,
          `${p.meta.compiler === 'xelatex' ? 'XeLaTeX' : 'LuaLaTeX'} does not run in the browser.`,
          'Choose pdfLaTeX in Settings, or open this project on an Open-OverLeaf server.',
        );
      if (!p.files.has(p.meta.main)) return this.problem(p, `The main document ${p.meta.main} is missing.`, 'Choose another main document in Settings.');
      const files: Files = new Map([...p.files].map(([rel, f]) => [rel, bytes(f.data)]));
      const job = { files, main: p.meta.main, aux: p.build?.aux ?? new Map(), ...opts };
      const built = await this.compiler.compile(job, (b) => {
        if (mine || !b.pdf) return;
        p.build = this.toBuild(p, b, started, p.build, files);
        event('partial', { buildId: p.build.result.buildId });
      });
      if (opts.only && !built.part)
        return this.problem(
          p,
          `${opts.only} is not a chapter of ${p.meta.main}.`,
          'Compiling one chapter works for files that the main document brings in with \\include. Open one of those, or switch back to the whole document.',
        );
      const kind = JSON.stringify([p.meta.main, built.part, !!opts.draft]);
      // Pages of another chapter are no stand-in when this one fails.
      const last = !mine ? p.build : p.part?.kind === kind ? p.part : null;
      build = { ...this.toBuild(p, built, started, last, files, !!opts.draft), kind };
      build.result.draft = !!opts.draft;
    } catch (e) {
      if (e instanceof Stopped) return this.problem(p, 'The compile was stopped.', 'Press Compile to run it again.');
      throw e;
    } finally {
      event('done');
    }
    if (mine) p.part = build;
    else {
      p.build = build;
      const { status, entries, pages } = build.result;
      p.meta.compile = { state: status, errors: entries.filter((e) => e.severity === 'error').length, at: Date.now() };
      if (pages) p.meta.pages = pages;
      if (this.metas.has(id)) void this.save({ [`build/${id}`]: build, [`project/${id}`]: p.meta }, true);
    }
    return build.result;
  }

  private problem(_p: Open, message: string, hint: string): CompileResult {
    const entries: LogEntry[] = [{ severity: 'error', message, file: null, line: null, context: '', hint }];
    return { status: 'error', buildId: Date.now().toString(36), durationMs: 0, pdf: false, entries, output: '' };
  }

  private toBuild(p: Open, b: Built, started: number, last: Build | null, files?: Files, draft = false): Build {
    let entries = markLoads(parseTexLog(b.log, '/work'), (f) => this.text(p, f));
    if (b.blg) entries.push(...parseBibLog(b.blg, 'bibtex'));
    if ([...b.aux.keys()].some((f) => f.endsWith('.bcf')) && !b.blg && lacksReferences(b.log))
      entries = noReferences(
        entries,
        p.meta.main,
        'The list of references needs Biber, which does not run in the browser.',
        'Load biblatex as \\usepackage[backend=bibtex]{biblatex} to use BibTeX here.',
      );
    const read = [p.meta.main, ...b.read.filter((f) => f !== p.meta.main)];
    const told = epsLeftOut(entries, NO_EPS.browser, [...p.files.keys()], draft ? null : read, (f) => (isTextPath(f) ? this.text(p, f) : null));
    // A draft has boxes in place of all pictures, so there it is no news.
    entries = draft ? entries.filter((e, i) => told[i] === e) : told;
    const made = (name: string) => (b.aux.has(name) && /\.(bbl|vrb)$/.test(name) ? textOf(b.aux.get(name)!) : null);
    entries = settlePlaces(entries, {
      mainFile: p.meta.main,
      files: [...p.files.keys()],
      read,
      text: (f) => (isTextPath(f) ? this.text(p, f) : null),
      made,
      roots: ['/work'],
    });
    const failed = entries.some((e) => e.severity === 'error');
    if (!b.pdf && !entries.length)
      entries.push({
        severity: 'error',
        message: 'TeX stopped before it could read the document.',
        file: null,
        line: null,
        context: b.output.trim().split('\n').slice(-25).join('\n'),
        hint: 'The lines below are the last thing it printed.',
      });
    const pages = /Output written on .*?\((\d+) pages?/.exec(b.log)?.[1];
    // The last good pages stay in view while the document doesn't compile.
    const old = b.pdf ? null : last;
    return {
      result: {
        status: !b.pdf ? 'error' : failed ? 'failure' : 'success',
        buildId: `${started.toString(36)}-${Date.now().toString(36)}`,
        durationMs: Date.now() - started,
        pdf: !!(b.pdf ?? old?.pdf),
        pages: pages ? Number(pages) : undefined,
        part: b.part,
        entries,
        output: b.output.slice(-50_000),
      },
      log: b.log.slice(-2_000_000),
      blg: b.blg,
      pdf: b.pdf ?? old?.pdf ?? null,
      synctex: b.pdf ? b.synctex : (old?.synctex ?? null),
      aux: b.aux,
      read: b.read,
      texts: b.pdf ? files && textsOf(files) : old?.texts,
    };
  }

  private async syncOf(p: Open, part: boolean): Promise<Sync | null> {
    const of = (part ? p.part : p.build)?.synctex;
    if (!of) return null;
    if (p.sync?.of !== of) {
      p.sync = { of, data: parseSync(new TextDecoder().decode(gunzipSync(of))) };
    }
    return p.sync.data;
  }

  private async submission(p: Open) {
    const files: Files = new Map([...p.files].map(([rel, f]) => [rel, bytes(f.data)]));
    const built = await this.compiler.compile({ files, main: p.meta.main, aux: new Map() });
    const base = p.meta.main
      .split('/')
      .pop()!
      .replace(/\.(tex|ltx)$/i, '');
    const bblData = built.aux.get(`${base}.bbl`);
    const bbl = bblData ? textOf(bblData) : null;
    const { result } = this.toBuild(p, built, Date.now(), null);
    const toc = built.aux.get(`${base}.toc`);
    const report = fullReport({
      mainFile: p.meta.main,
      compiler: p.meta.compiler,
      status: result.status,
      entries: result.entries,
      files: [...p.files].map(([path, f]) => ({ path, size: f.data.length, text: isTextPath(path) ? (this.text(p, path) ?? undefined) : undefined })),
      used: built.read,
      bbl,
      latex: latexDate(built.log),
      log: built.log,
      toc: toc ? new TextDecoder().decode(toc) : '',
      pages: result.pages,
      data: (rel) => bytes(p.files.get(rel)!.data),
      undecided: ((await this.handle('GET', `/api/projects/${p.meta.id}/changes`)) as { count: number }[]).reduce((n, c) => n + c.count, 0),
    });
    const dir = p.meta.main.includes('/') ? p.meta.main.slice(0, p.meta.main.lastIndexOf('/') + 1) : '';
    return { report, bbl: bblData?.length ? { name: `${dir}${base}.bbl`, data: bblData } : null };
  }

  /** Changes when the text or the files do. */
  private stamp = (p: Open) => JSON.stringify([p.meta.main, [...p.files].map(([rel, f]) => [rel, f.data.length, f.mtime])]);

  /** The report together with the copy without the authors, compiled as reviewers will get it. */
  private async anonymous(p: Open): Promise<FullReport> {
    const of = this.stamp(p);
    const { report, bbl } = await this.submission(p);
    const files = packFiles(report, p.meta.main, bbl, (rel) => bytes(p.files.get(rel)!.data), { blind: true });
    const built = await this.compiler.compile({ files: new Map(Object.entries(files)), main: p.meta.main, aux: new Map() });
    const { result } = this.toBuild(p, built, Date.now(), null);
    const toc = [...built.aux].find(([name]) => name.endsWith('.toc'))?.[1];
    const pdf = built.pdf ? (hidePdfAuthor(built.pdf) ?? built.pdf) : null;
    p.anonymous = { of, pdf };
    const first = pdf && (await this.readPages?.(pdf, [1]).catch(() => null));
    return {
      ...report,
      anonymous: anonymousReport(report, {
        status: result.status,
        entries: result.entries,
        pages: result.pages,
        pdf: !!pdf,
        log: built.log,
        toc: toc ? new TextDecoder().decode(toc) : '',
        first: first ? first.words.map((w) => w.text).join(' ') : undefined,
      }),
    };
  }

  // ---------------------------------------------------------------- comments and changes on the page
  private async paper(p: Open): Promise<Paper> {
    p.paper ??= new Paper(
      (rel) => (isTextPath(rel) ? this.text(p, rel) : null),
      () => [...p.files.keys()].filter((f) => isTextPath(f)).sort(),
    );
    const b = p.build;
    const base = p.meta.main
      .split('/')
      .pop()!
      .replace(/\.(tex|ltx)$/i, '');
    if (!b?.texts) p.paper.use(null);
    else if (p.paper.build?.id !== b.result.buildId) {
      const aux = joinAux(`${base}.aux`, (name) => (b.aux.has(name) ? new TextDecoder().decode(b.aux.get(name)) : null));
      p.paper.use({ id: b.result.buildId, sync: await this.syncOf(p, false), texts: b.texts, aux: [aux] });
    }
    p.paper.refresh();
    return p.paper;
  }

  private async placed(p: Open, paper: Paper, all: boolean): Promise<Placed[]> {
    const messages = p.comments.filter((c) => all || !c.resolved);
    const docs = new Map<string, Y.Doc>();
    for (const f of new Set(messages.map((c) => c.file))) if (p.files.has(f)) docs.set(f, await this.doc(p.meta.id, f));
    const changes = [];
    for (const { path } of (await this.handle('GET', `/api/projects/${p.meta.id}/changes`)) as { path: string }[])
      changes.push({ file: path, list: listChanges(await this.doc(p.meta.id, path)) });
    return notesOf({
      paper,
      messages,
      changes,
      since: null,
      color: () => COLOR,
      order: filesInOrder(p.meta.main, (rel) => this.text(p, rel)),
      anchor: (thread) => {
        const c = messages.find((x) => x.id === thread);
        const doc = c && docs.get(c.file);
        return doc ? readAnchor(doc, c.anchor) : null;
      },
    });
  }

  private async notes(p: Open, method: string, rest: string, q: URLSearchParams, json: Record<string, unknown>): Promise<unknown> {
    const id = p.meta.id;
    const paper = await this.paper(p);
    /** What a paragraph is known by when it is saved later. */
    const stand = async (file: string, from: number, to: number) => ({
      version: blobName(this.text(p, file) ?? ''),
      anchor: anchorAt(await this.doc(id, file), from, to),
    });
    switch (`${method} ${rest}`) {
      case 'GET /outline':
        return paper.outline(p.meta.main);
      case 'GET /notes': {
        const notes = await this.placed(p, paper, q.get('all') === '1');
        return { build: paper.build?.id ?? null, notes: notes.map((n) => n.note) } satisfies NotesAnswer;
      }
      case 'POST /notes': {
        if (!String(json.body ?? '').trim()) throw new HttpError(400, 'Write a comment first');
        const at = pointed(json);
        const found = at && paper.find(at);
        if (!found && at?.file !== undefined) throw new HttpError(404, `There is no ${at.file} in this project`);
        const quote = at?.quote?.replace(/\s+/g, ' ').trim() ?? '';
        const place = found && {
          file: found.file,
          anchor: anchorAt(await this.doc(id, found.file), found.from, found.to),
          quote: quote || paper.place(found.file, found.from, found.to).quote,
          source: kept(paper.source(found.file, found.from, found.to)),
          spot: keptSpot(at, paper.boxes(found.file, found.from, found.to)),
        };
        const { id: thread } = await this.comment(p, { body: json.body, ...(place ?? { quote }) }, !place);
        const notes = await this.placed(p, await this.paper(p), true);
        return { note: notes.find((n) => n.note.id === thread)!.note, exact: found ? found.exact && !found.part : !at, ...(found?.part && { part: true }) };
      }
      case 'GET /paragraph': {
        const at = pointed(Object.fromEntries(q));
        if (!at) throw new HttpError(400, 'Say which place: a page with x and y, or a file with a line');
        const passage = paper.passage(at);
        if (!passage) throw new HttpError(404, 'The source of this place was not found. Compile again, or open the text in Write.');
        return { ...passage, ...(await stand(passage.file, passage.from, passage.to)) };
      }
      case 'POST /paragraph': {
        const file = cleanRelPath(json.file);
        const held = isTextPath(file) && p.files.has(file) ? await this.doc(id, file) : null;
        const find = () => placeOld(held && this.text(p, file), file, json, blobName, (anchor) => readAnchor(held!, anchor));
        if (p.links.some((l) => l.path === file)) throw new HttpError(409, COPY_NOTE);
        let at = find();
        const suggested = p.meta.trackAll || !!json.suggest;
        const { old } = json as { old: string };
        const text = newText(json);
        if (text !== old) {
          if (!suggested) await this.snapshot(p, `Before a change in ${file}`);
          at = find();
          await this.change(p, file, wordEdits(old, text, at), suggested);
          this.emit(id, { type: 'tree' });
        }
        const to = at + text.length;
        return { file, line: lineAt(this.text(p, file) ?? '', at), from: at, to, text, ...(await stand(file, at, to)), suggested };
      }
      case 'GET /pages':
        return this.pagesAge(p);
      // Nobody else reads a paper that stays in this browser.
      case 'GET /finished':
        return [];
      case 'GET /outcome':
        return NO_OUTCOME;
      case 'GET /notes.md': {
        const notes = await this.placed(p, paper, false);
        const list = notes.map((n) => n.note);
        return new FileAnswer(notesMarkdown(p.meta.name, list, paper.outline(p.meta.main)), 'text/markdown', `${safeName(p.meta.name)}-notes.md`);
      }
      case 'GET /notes.pdf':
        return new FileAnswer(await this.notesPdf(p, paper, rangeOf(q.get('pages'))), 'application/pdf', `${safeName(p.meta.name)}-notes.pdf`);
    }
    throw new HttpError(404, 'This part needs an Open-OverLeaf server');
  }

  /** When the pages were made, and whether the text has changed since. */
  private pagesAge(p: Open): PagesAge {
    const b = p.build;
    const at = b?.pdf && b.texts ? parseInt(b.result.buildId.split('-')[0], 36) : null;
    if (!at) return { at, old: false };
    const files = [...p.files].map(([path, f]) => ({ path, mtime: f.mtime }));
    return { at, old: pagesOld(b!.texts!, new Set(b!.read), (f) => this.text(p, f), files, at) };
  }

  /** The PDF of the paper without the suggestions that nobody decided about. */
  private async cleanPdf(p: Open): Promise<Uint8Array> {
    const waiting = (await this.handle('GET', `/api/projects/${p.meta.id}/changes`)) as { path: string }[];
    if (!waiting.length) {
      if (!p.build?.pdf) throw new HttpError(404, 'No PDF yet. Compile first.');
      return p.build.pdf;
    }
    const files: Files = new Map([...p.files].map(([rel, f]) => [rel, bytes(f.data)]));
    for (const { path } of waiting) files.set(path, strToU8(textBefore(await this.doc(p.meta.id, path))));
    const made = await this.compiler.compile({ files, main: p.meta.main, aux: p.build?.aux ?? new Map() });
    if (made.pdf) return made.pdf;
    const why = parseTexLog(made.log, '/work').find((e) => e.severity === 'error')?.message ?? '';
    throw new HttpError(400, `Without the undecided suggestions the paper does not compile. ${why}`.trim());
  }

  /** The finished PDF with the notes as highlights. TeX makes it, as on a server. */
  private async notesPdf(p: Open, paper: Paper, asked: { from: number; to: number } | null = null): Promise<Uint8Array> {
    const pdf = p.build?.pdf;
    if (!pdf) throw new HttpError(404, 'There is no PDF yet. Compile first.');
    const outline = paper.outline(p.meta.main);
    const placed = await this.placed(p, paper, false);
    if (!placed.length && !asked) return pdf;
    const notes = placed.map(({ note, from, to }) => ({ note, guess: note.file && note.boxes.length ? paper.boxes(note.file, from, to, true) : [] }));
    const on = [...new Set(notes.flatMap((n) => n.note.boxes.map((b) => b.page)))];
    const seen = await this.readPages?.(pdf, on).catch(() => null);
    const all = notes.map(({ note, guess }) => {
      const [boxes, near] = [note.boxes, guess].map((list) => list.map((b) => turned(b, seen?.shapes[b.page - 1])));
      const pages = new Set(boxes.map((b) => b.page));
      return markNote(note, seen?.words.filter((w) => pages.has(w.page)) ?? [], boxes, near, turnedSpot(note.spot, seen?.shapes[(note.spot?.page ?? 1) - 1]));
    });
    const pages = seen?.shapes.length || p.build!.result.pages || Math.max(1, ...(paper.build?.sync?.pages.keys() ?? []));
    const range = asked ? { from: Math.min(asked.from, pages), to: Math.min(asked.to, pages) } : undefined;
    const text = annotatedTex({
      name: p.meta.name,
      range,
      pdf: 'paper.pdf',
      pages,
      width: seen?.shapes[0]?.width ?? 595,
      a4: (seen?.shapes[0]?.height ?? 842) > 800,
      marked: range ? onPages(all, range) : all,
      outline,
      at: Date.now(),
    });
    const files: Files = new Map([
      ['paper.pdf', pdf],
      ['notes.tex', strToU8(text)],
    ]);
    const made = await this.compiler.compile({ files, main: 'notes.tex', aux: new Map() });
    if (!made.pdf) throw new HttpError(400, 'The PDF with the notes could not be made. Save the notes as Markdown instead.');
    return made.pdf;
  }

  /** Starts a thread or answers one. With `whole` it is about the whole paper, and its file is an empty name. */
  private async comment(p: Open, json: Record<string, unknown>, whole = false): Promise<{ id: string; threadId: string }> {
    const id = p.meta.id;
    const text = String(json.body ?? '')
      .trim()
      .slice(0, 5000);
    if (!text) throw new HttpError(400, 'Write a comment first');
    const cid = newId();
    const root = json.threadId ? p.comments.find((c) => c.id === json.threadId) : null;
    if (json.threadId && !root) throw new HttpError(404, 'Thread not found');
    if (!root && !whole && typeof json.anchor !== 'string') throw new HttpError(400, 'anchor is missing');
    // An answer says that something is left to do.
    for (const c of p.comments) if (root && c.threadId === root.id) c.resolved = 0;
    p.comments.push({
      id: cid,
      threadId: root?.id ?? cid,
      file: root?.file ?? (whole ? '' : cleanRelPath(json.file)),
      anchor: root?.anchor ?? (whole ? '' : String(json.anchor)),
      quote: root?.quote ?? String(json.quote ?? '').slice(0, 500),
      body: text,
      createdAt: Date.now(),
      resolved: 0,
      userId: ME,
      userName: this.person.name,
      ...(typeof json.source === 'string' && { source: json.source }),
      ...(typeof json.spot === 'string' && { spot: json.spot }),
    });
    // An answer to a resolved comment says that it is not dealt with.
    if (root) for (const c of p.comments) if (c.threadId === root.id) c.resolved = 0;
    // The place a comment points to is a place in this very document, so the document is kept too.
    const at = p.comments.at(-1)!.file;
    p.meta.stale = true;
    await this.save({
      [`comments/${id}`]: p.comments,
      [`project/${id}`]: p.meta,
      ...(p.files.has(at) ? { [`doc/${id}/${at}`]: Y.encodeStateAsUpdate(await this.doc(id, at)) } : {}),
    });
    this.emit(id, { type: 'comments' });
    return { id: cid, threadId: root?.id ?? cid };
  }

  /** What the last compile knows about citations and labels. */
  private made(p: Open): { aux: string[]; bbl: string | null } | undefined {
    if (!p.build) return undefined;
    const files = (ext: string) => [...p.build!.aux].filter(([f]) => f.endsWith(ext)).map(([, data]) => textOf(data));
    return { aux: files('.aux'), bbl: files('.bbl')[0] ?? null };
  }

  // ---------------------------------------------------------------- answers to reviewers
  private letter(p: Open) {
    if (!p.reply.length) throw new HttpError(400, 'Paste the decision letter first');
    const read = (rel: string) => this.text(p, rel);
    const tex = [...p.files.keys()].filter((f) => /\.(tex|ltx)$/i.test(f)).sort();
    const { points, stale } = refreshLinks(p.reply, tex, read);
    const texts = [...p.files.keys()]
      .filter((f) => /\.(tex|ltx|sty|cls)$/i.test(f))
      .map((f) => read(f) ?? '')
      .filter((text) => !isLetter(text));
    let main = '';
    try {
      main = flatten(p.meta.main, read);
    } catch {
      // Chapters that hold each other. The name of the project will do for a title.
    }
    return { points, stale, input: letterInput(p.meta.name, main, texts, this.made(p)) };
  }

  private async replies(p: Open, method: string, rest: string, q: URLSearchParams, json: Record<string, unknown>): Promise<unknown> {
    const id = p.meta.id;
    if (method === 'GET')
      switch (rest) {
        case '/reply':
          return { points: p.reply };
        case '/reply/letter.md': {
          const { points, input } = this.letter(p);
          return new FileAnswer(letterMarkdown(points, input), 'text/markdown', `${safeName(p.meta.name)}-response.md`);
        }
        case '/reply/letter.pdf': {
          const { points, input } = this.letter(p);
          const files: Files = new Map([['response.tex', strToU8(letterTex(points, input))]]);
          const { pdf } = await this.compiler.compile({ files, main: 'response.tex', aux: new Map() });
          if (!pdf) throw new HttpError(400, 'The letter did not compile. Save it as .tex to see why.');
          return new FileAnswer(pdf, 'application/pdf', `${safeName(p.meta.name)}-response.pdf`);
        }
        case '/reply/changes': {
          const out: (Passage & { by: string })[] = [];
          for (const { path } of (await this.handle('GET', `/api/projects/${id}/changes`)) as { path: string }[]) {
            const doc = await this.doc(id, path);
            const text = doc.getText('content').toString();
            for (const c of listChanges(doc))
              out.push({ file: path, line: text.slice(0, c.from).split('\n').length, quote: c.inserted, was: c.deleted, by: c.name });
          }
          return out.filter((c) => c.quote.trim() || c.was.trim());
        }
        case '/reply/passages': {
          const from = q.get('from') ?? '';
          if (!(await this.store.get<Version>(`version/${id}/${from}`))) throw new HttpError(400, 'There is no such version');
          const changed = (await this.handle('GET', `/api/projects/${id}/history/changed?from=${encodeURIComponent(from)}`)) as { path: string }[];
          const out: Passage[] = [];
          const paper = new Set([...partsOf(p.meta.main, (rel) => this.text(p, rel)), ...(p.build?.read ?? [])]);
          for (const { path: file } of changed)
            if (/\.(tex|ltx)$/i.test(file) && paper.has(file) && !isLetter(this.text(p, file) ?? ''))
              out.push(...passagesOf(file, await this.diff(p, from, 'WORKTREE', file)));
          return out;
        }
      }
    if (method === 'POST' && rest === '/reply/export') {
      const file = cleanRelPath(json.file);
      if (!/\.tex$/i.test(file)) throw new HttpError(400, 'The file name has to end in .tex');
      if (file === p.meta.main) throw new HttpError(400, `${file} is the paper itself. Choose another name.`);
      const { points, stale, input } = this.letter(p);
      if (this.exists(p, file)) {
        if (!json.replace) throw new HttpError(409, `${file} is already there`);
        await this.snapshot(p, `Before writing ${file} again`);
      }
      await this.put(p, file, letterTex(points, input));
      this.emit(id, { type: 'tree' });
      return { path: file, open: points.filter((x) => !x.answer.trim()).length, stale };
    }
    const book = new ReplyBook([...p.reply], newId, Date.now, p.goneReply);
    const [, point, act] = /^\/reply\/(\w+)(?:\/(split|merge))?$/.exec(rest) ?? [];
    const by = this.person.name;
    if (rest === '/reply' && method === 'POST') book.add(json.points);
    else if (rest === '/reply' && method === 'DELETE') book.clear();
    else if (rest === '/reply/restore' && method === 'POST') book.restore(json.ids);
    else if (point && act === 'split') book.split(point, json.version, json.at, by);
    else if (point && act === 'merge') book.merge(point, json.version, by);
    else if (point && method === 'PATCH') book.change(point, json.version, json, by);
    else if (point && method === 'DELETE') book.remove(point, Number(q.get('version')));
    else throw new HttpError(404, 'Not found');
    p.reply = book.points;
    p.goneReply = book.gone;
    await this.save({ [`reply/${id}`]: p.reply });
    this.emit(id, { type: 'reply' });
    return { points: p.reply };
  }

  // ---------------------------------------------------------------- requests
  async handle(method: string, url: string, body?: unknown): Promise<unknown> {
    const u = new URL(url, 'http://x');
    const q = u.searchParams;
    const json = (body && typeof body === 'object' && !(body instanceof Uint8Array) ? body : {}) as Record<string, unknown>;
    const str = (v: unknown, what: string) => {
      if (typeof v !== 'string') throw new HttpError(400, `${what} is missing`);
      return v;
    };
    const m = /^\/api\/projects\/(\w+)(\/.*)?$/.exec(u.pathname);
    if (m && !u.pathname.startsWith('/api/projects/import-')) return this.inProject(method, m[1], m[2] ?? '', q, json, body, str);
    switch (`${method} ${u.pathname}`) {
      case 'GET /api/status':
        return {
          version: this.version,
          needsSetup: false,
          singleUser: true,
          allowSignup: false,
          signedIn: true,
          sandboxed: true,
          browser: true,
          tex: { latexmk: true, synctex: true, engines: { pdflatex: true, xelatex: false, lualatex: false }, version: null },
        };
      case 'GET /api/me':
        return { user: this.me() };
      case 'PATCH /api/me':
        this.person = { name: str(json.name, 'name').trim().slice(0, 80) || 'You' };
        await this.save({ person: this.person });
        return { ok: true };
      case 'GET /api/admin/ai':
        return this.model.shown();
      case 'PUT /api/admin/ai':
        return this.model.change(json);
      case 'GET /api/templates':
        return this.templates.filter((t) => !t.example).map(({ files: _files, example: _example, ...t }) => t);
      case 'GET /api/projects':
        return this.list();
      case 'GET /api/projects.zip': {
        const ids = [...new Set((q.get('ids') ?? '').split(','))].filter(Boolean);
        if (!ids.length) throw new HttpError(400, 'Select a paper first');
        return new FileAnswer(
          await this.zipOf(ids.map((id) => this.meta(id))),
          'application/zip',
          `open-overleaf-${new Date().toISOString().slice(0, 10)}.zip`,
        );
      }
      case 'POST /api/projects': {
        const t = this.templates.find((x) => x.id === (json.template ?? 'blank'));
        if (!t) throw new HttpError(400, 'Unknown template');
        const name = String(json.name ?? 'Untitled');
        const author = this.person.name === 'You' ? 'Your name' : this.person.name;
        const files = Object.entries(t.files).map(([p, text]) => [p, fillTemplate(text, name, author)] as [string, string]);
        const { id } = await this.create(name, t.main, files, `Create ${name}`);
        if (t.example) await this.addGuide(id, t.main);
        return { id };
      }
      case 'POST /api/projects/import-zip': {
        if (!(body instanceof Uint8Array)) throw new HttpError(400, 'Send the zip file as the request body');
        const name = q.get('name') ?? 'Imported project';
        const made = await this.fromBackup(name, body);
        if (!made.id) return made;
        const meta = this.meta(made.id);
        meta.print = printOf(name, await listZip(fromBytes(body)).catch(() => []));
        await this.save({ [`project/${made.id}`]: meta });
        return made;
      }
      case 'POST /api/projects/arrived':
        return (Array.isArray(json.prints) ? json.prints : []).flatMap((print) => {
          const p = [...this.metas.values()].find((m) => m.print === print && !m.trashed);
          return p ? [{ print, id: p.id, name: p.name }] : [];
        });
      case 'GET /api/library': {
        const { total, entries } = await this.library.search(q.get('q') ?? '');
        return { total, entries: entries.map(({ hay: _hay, ...e }) => e) };
      }
      case 'GET /api/library.bib':
        return new FileAnswer(await this.library.file(), 'text/plain; charset=utf-8', 'library.bib');
      case 'POST /api/library': {
        if (!json.project) return this.library.add(str(json.bibtex, 'bibtex'));
        const text = this.text(await this.project(String(json.project)), cleanRelPath(json.file));
        const entry = parseBib(text ?? '').find((e) => e.key === json.key);
        if (!entry) throw new HttpError(404, 'That entry is no longer in the file');
        return this.library.add(tidy(entry, entry.key));
      }
      case 'GET /api/backup.zip':
        return new FileAnswer(await this.backup(), 'application/zip', `open-overleaf-${new Date().toISOString().slice(0, 10)}.zip`);
    }
    const kept = /^\/api\/library\/(\w+)$/.exec(u.pathname);
    if (method === 'DELETE' && kept) return this.library.remove(kept[1]);
    throw new HttpError(404, 'This part needs an Open-OverLeaf server');
  }

  private refInput(p: Open): CheckInput {
    const files = [...p.files.keys()].filter((f) => readsRefs(f)).sort();
    return { files: files.map((path) => ({ path, text: this.text(p, path) ?? '' })) };
  }

  /** The paper as the check of its numbers reads it. */
  private paperOf(p: Open) {
    const files = [...p.files.keys()].filter((f) => /\.(tex|ltx|rnw|rtex|bbl|tikz|inc|bib|sty|cls|def)$/i.test(f));
    const aux = p.build ? [...p.build.aux].filter(([f]) => f.endsWith('.aux')).map(([, data]) => new TextDecoder('latin1').decode(data)) : [];
    const labels = numbersOf(aux);
    return { main: p.meta.main, files: files.map((path) => ({ path, text: this.text(p, path) ?? '' })), label: (l: string) => labels.get(l)?.number };
  }

  private me() {
    return { id: ME, username: 'you', name: this.person.name, email: '', isAdmin: false, githubLogin: null, hasGithubToken: false, color: COLOR };
  }

  /** Every project as its own zip, in one zip. Each can be uploaded here or on a server. */
  private async backup(): Promise<Uint8Array> {
    const kept = [...this.metas.values()].filter((m) => !m.trashed);
    if (!kept.length) throw new HttpError(400, 'There are no projects to back up');
    return this.zipOf(kept);
  }

  private async zipOf(metas: Meta[]): Promise<Uint8Array> {
    const names = distinctNames(
      metas.map((m) => safeName(m.name)),
      '.zip',
    );
    const out: Record<string, Uint8Array> = {};
    for (const [i, m] of metas.entries()) out[names[i]] = this.zip(await this.project(m.id));
    return zipSync(out, { level: 0 });
  }

  /** A zip that holds one project, or a backup that holds one zip for each project. */
  private async fromBackup(name: string, zip: Uint8Array): Promise<{ id: string | null; count: number; main?: string; compiler?: string }> {
    const inside: string[] = [];
    try {
      unzipSync(zip, { filter: (f) => (/(^|\/)(__MACOSX|\.DS_Store)|\/$/.test(f.name) || inside.push(f.name), false) });
    } catch {
      // The next step says what is wrong with it.
    }
    if (!inside.length || !inside.every((f) => /\.zip$/i.test(f))) {
      const { id, main, compiler } = await this.fromZip(name, zip);
      return { id, main, compiler, count: 1 };
    }
    for (const [f, data] of Object.entries(unzipSync(zip, { filter: (f) => inside.includes(f.name) })))
      await this.fromZip(
        f
          .split('/')
          .pop()!
          .replace(/\.zip$/i, ''),
        data,
      );
    return { id: null, count: inside.length };
  }

  private zip(p: Open): Uint8Array {
    const files: Record<string, Uint8Array> = {};
    for (const [rel, f] of p.files) files[rel] = bytes(f.data);
    if (!Object.keys(files).length) files['README.txt'] = strToU8('Empty project');
    return zipSync(files, { level: 6 });
  }

  private async inProject(
    method: string,
    id: string,
    rest: string,
    q: URLSearchParams,
    json: Record<string, unknown>,
    body: unknown,
    str: (v: unknown, what: string) => string,
  ): Promise<unknown> {
    if (method === 'DELETE' && !rest) return (await this.remove(id), { ok: true });
    if (method === 'POST' && rest === '/trash') return (await this.setMeta(id, { trashed: !!json.trashed }), { ok: true });
    if (method === 'PUT' && rest === '/archive') {
      const archived = json.archived === true;
      await this.setMeta(id, { archived });
      return { archived };
    }
    if (method === 'PUT' && rest === '/tags') {
      const tags = [...new Set((Array.isArray(json.tags) ? json.tags : []).map((t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40)))]
        .filter(Boolean)
        .slice(0, 20)
        .sort();
      await this.setMeta(id, { tags });
      return { tags };
    }
    if (method === 'PUT' && rest === '/thumb') {
      this.thumbs.set(id, body as Uint8Array);
      await this.save({ [`thumb/${id}`]: body, [`project/${id}`]: Object.assign(this.meta(id), { thumb: Date.now() }) });
      return { ok: true };
    }

    if (method === 'GET' && rest === '/thumb') {
      const picture = this.thumbs.get(id);
      if (!picture) throw new HttpError(404, 'No picture yet');
      return new FileAnswer(picture, 'image/webp', 'first-page.webp');
    }

    const p = await this.project(id);
    const read = (rel: string) => this.text(p, rel);
    const list = [...p.files].map(([path, f]) => ({ path, size: f.data.length })).sort((a, b) => a.path.localeCompare(b.path));
    const part = q.get('part') === '1';
    const resolve = /^\/comments\/(\w+)(\/resolve)?$/.exec(rest);
    if (resolve) {
      if (method === 'DELETE') p.comments = p.comments.filter((c) => c.id !== resolve[1] && c.threadId !== resolve[1]);
      else if (method === 'PATCH') {
        const c = p.comments.find((x) => x.id === resolve[1]);
        const body = String(json.body ?? '')
          .trim()
          .slice(0, 5000);
        if (!c) throw new HttpError(404, 'This comment is gone. Someone deleted it.');
        if (c.userId !== ME) throw new HttpError(403, 'You can only change your own comments');
        if (!body) throw new HttpError(400, 'Write a comment first');
        Object.assign(c, { body, editedAt: Date.now() });
      } else for (const c of p.comments) if (c.threadId === resolve[1]) c.resolved = json.resolved === false ? 0 : 1;
      p.meta.stale = true;
      await this.save({ [`comments/${id}`]: p.comments, [`project/${id}`]: p.meta });
      this.emit(id, { type: 'comments' });
      return { ok: true };
    }
    if (/^\/claims(\/|$)/.test(rest)) return this.claims.answer(`${method} ${rest}`, id, () => this.paperOf(p), q.get('key') ?? '', json);
    if (/^\/links(\/|$)/.test(rest)) return this.links(p, method, rest, json);
    if (/^\/reply(\/|$)/.test(rest)) return this.replies(p, method, rest, q, json);
    if (/^\/(notes|notes\.pdf|notes\.md|paragraph|finished|outcome|outline|pages)$/.test(rest)) return this.notes(p, method, rest, q, json);
    switch (`${method} ${rest}`) {
      case 'GET ': {
        p.meta.visitedAt = Date.now();
        void this.save({ [`project/${id}`]: p.meta }, true);
        const info: ProjectInfo = {
          id,
          name: p.meta.name,
          role: 'owner',
          mainFile: p.meta.main,
          compiler: p.meta.compiler,
          trackAll: p.meta.trackAll,
          spelling: p.meta.spelling ?? null,
          language: documentLanguage(this.text(p, p.meta.main) ?? ''),
          guestLinks: false,
          asked: null,
          wordGoal: p.meta.wordGoal ?? null,
          ai: this.model.enabled,
          folderSync: await this.folders.info(id),
          remote: null,
          branch: null,
          tree: this.tree(p),
          members: [{ id: ME, username: 'you', name: this.person.name, role: 'owner', color: COLOR, guest: false }],
          me: this.me(),
          lastCompile: p.build ? { status: p.build.result.status, buildId: p.build.result.buildId, pdf: p.build.result.pdf } : null,
        };
        return info;
      }
      case 'PUT /folder-sync': {
        let files: number | undefined;
        if (json.on && json.again) await this.folders.again(id);
        else if (json.on) ({ files } = await this.folders.use(id, !!json.sure));
        else await this.folders.end(id);
        if (json.on && !files) await this.folders.sync(id);
        this.emit(id, { type: 'settings' });
        return { ...(await this.folders.info(id)), ...(files ? { files } : {}) };
      }
      case 'PATCH ': {
        const patch: Partial<Meta> = {};
        if (json.name !== undefined) {
          patch.name = String(json.name).trim().slice(0, 150);
          if (!patch.name) throw new HttpError(400, 'Name cannot be empty');
        }
        if (json.mainFile !== undefined) Object.assign(patch, { main: cleanRelPath(json.mainFile), stale: true });
        if (json.compiler !== undefined) patch.compiler = String(json.compiler);
        if (json.trackAll !== undefined) patch.trackAll = !!json.trackAll;
        if (json.spelling !== undefined) {
          const spelling = readSpelling(json.spelling);
          if (spelling === undefined) throw new HttpError(400, 'Unknown language');
          patch.spelling = spelling;
        }
        if (json.wordGoal !== undefined) patch.wordGoal = readGoal(json.wordGoal);
        await this.setMeta(id, patch);
        this.emit(id, { type: 'settings' });
        return { ok: true };
      }
      case 'POST /copy': {
        const copy = await this.create(
          String(json.name ?? '') || `${p.meta.name} (copy)`,
          p.meta.main,
          [...p.files].map(([rel, f]) => [rel, f.data]),
          `Copy of ${p.meta.name}`,
          p.meta.compiler,
          // Without these the copy would read as if all suggestions were accepted.
          await this.states(p),
        );
        const picture = this.thumbs.get(id);
        if (picture) await this.inProject('PUT', copy.id, '/thumb', q, {}, picture, str);
        return { id: copy.id };
      }
      case 'GET /tree':
        return this.tree(p);
      case 'GET /members':
        return [{ id: ME, username: 'you', name: this.person.name, role: 'owner', color: COLOR, guest: false }];
      case 'POST /files': {
        const rel = cleanRelPath(json.path);
        if (this.exists(p, rel)) throw new HttpError(409, 'A file or folder with that name already exists');
        await this.put(p, json.type === 'folder' ? `${rel}/.gitkeep` : rel, typeof json.content === 'string' ? json.content : '');
        this.emit(id, { type: 'tree' });
        return { path: rel };
      }
      case 'PUT /upload': {
        const rel = cleanRelPath(q.get('path'));
        if (!p.files.has(rel) && this.exists(p, rel)) throw new HttpError(409, 'A folder with that name exists');
        if (p.links.some((l) => l.path === rel)) throw new HttpError(409, COPY_NOTE);
        const data = body instanceof Uint8Array ? body : new Uint8Array();
        if (q.get('keep')) await this.snapshot(p, `Before replacing ${rel}`);
        await this.put(p, rel, isTextPath(rel) ? asText(data) : data);
        this.emit(id, { type: 'tree' });
        return { path: rel };
      }
      case 'POST /rename':
        await this.rename(p, cleanRelPath(json.from), cleanRelPath(json.to));
        return { ok: true };
      case 'DELETE /files':
        // Without room for a copy, taking files away is still the way to make some.
        await this.snapshot(p, `Before deleting ${cleanRelPath(q.get('path'))}`).catch(() => {});
        await this.drop(p, cleanRelPath(q.get('path')));
        this.emit(id, { type: 'tree' });
        return { ok: true };
      case 'GET /raw': {
        const rel = cleanRelPath(q.get('path'));
        const f = p.files.get(rel);
        if (!f) throw new HttpError(404, 'File not found');
        const type = isTextPath(rel) ? 'text/plain; charset=utf-8' : (TYPES[rel.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream');
        return new FileAnswer(f.data, type, rel.split('/').pop()!);
      }
      case 'GET /doc': {
        const rel = cleanRelPath(q.get('path'));
        if (!isTextPath(rel)) throw new HttpError(400, 'Only text files open in the editor');
        await this.doc(id, rel);
        return { docId: rel, path: rel };
      }
      case 'GET /download.zip':
        return new FileAnswer(this.zip(p), 'application/zip', `${safeName(p.meta.name)}.zip`);
      case 'GET /submission':
        return {
          claims: await this.claims.work(this.paperOf(p)),
          ...(q.get('blind') === '1' ? await this.anonymous(p) : (await this.submission(p)).report),
          work: openWork(checkReferences(this.refInput(p)), p.comments.filter((c) => c.id === c.threadId && !c.resolved).length),
        };
      case 'GET /submission.pdf': {
        if (p.anonymous?.of !== this.stamp(p)) await this.anonymous(p);
        if (!p.anonymous?.pdf) throw new HttpError(400, 'The anonymous copy has no PDF, because it did not compile. Submit says what went wrong.');
        return new FileAnswer(p.anonymous.pdf, 'application/pdf', 'anonymous.pdf');
      }
      case 'GET /submission.zip': {
        const { report, bbl } = await this.submission(p);
        const opts = { comments: q.get('comments') === '1', all: q.get('all') === '1', blind: q.get('blind') === '1' };
        const files = packFiles(report, p.meta.main, bbl, (rel) => bytes(p.files.get(rel)!.data), opts);
        const name = opts.blind ? 'anonymous-source.zip' : `${safeName(p.meta.name)}-source.zip`;
        return new FileAnswer(zipSync(files, { level: 6 }), 'application/zip', name);
      }
      case 'POST /search': {
        const re = pattern(json as SearchQuery);
        const hits: SearchHit[] = [];
        let [total, files] = [0, 0];
        if (re)
          for (const f of list) {
            if (!isTextPath(f.path) || f.size > 5_000_000) continue;
            const text = read(f.path) ?? '';
            const found = matches(re, text, null, false);
            if (!found.length) continue;
            files++;
            total += found.length;
            if (hits.length < MAX_HITS) hits.push(...placeHits(f.path, text, found).slice(0, MAX_HITS - hits.length));
          }
        return { hits, total, files, cut: total > hits.length };
      }
      case 'POST /replace': {
        const re = pattern(json as SearchQuery);
        const suggest = p.meta.trackAll || !!json.suggest;
        let [replaced, files] = [0, 0];
        if (re) await this.snapshot(p, 'Before replacing in all files');
        if (re)
          for (const f of list) {
            if (!isTextPath(f.path) || f.size > 5_000_000 || p.links.some((l) => l.path === f.path)) continue;
            const edits = matches(re, read(f.path) ?? '', String(json.replacement ?? '').slice(0, 10_000), !!json.regex).map((h) => ({
              from: h.from,
              to: h.to,
              insert: h.insert!,
            }));
            if (!edits.length) continue;
            await this.change(p, f.path, edits, suggest);
            replaced += edits.length;
            files++;
          }
        if (replaced) this.emit(id, { type: 'tree' });
        return { replaced, files };
      }
      case 'GET /changes':
        return this.undecided(p);
      case 'GET /comments':
        return p.comments;
      case 'POST /comments':
        return this.comment(p, json);
      case 'GET /refs':
        return [];
      case 'GET /refs/files':
        return bibFiles(
          p.meta.main,
          list.map((f) => f.path),
          read,
          [],
        );
      case 'POST /refs/add': {
        const known = bibFiles(
          p.meta.main,
          list.map((f) => f.path),
          read,
          [],
        );
        const file = json.file ? cleanRelPath(json.file) : known.pick;
        if (!/\.bib$/i.test(file)) throw new HttpError(400, 'Pick a .bib file');
        const bibtex = json.library ? await this.library.bibtex(String(json.library)) : str(json.bibtex, 'bibtex');
        const plan = planAdd(
          bibtex,
          file,
          known.files.map((f) => f.path),
          read,
        );
        const suggest = p.files.has(file) && (p.meta.trackAll || !!json.suggest);
        if (plan.edit && p.files.has(file)) await this.change(p, file, [plan.edit], suggest);
        else if (plan.edit) await this.put(p, file, plan.text);
        if (plan.edit) this.emit(id, { type: 'tree' });
        const now = bibFiles(p.meta.main, [...p.files.keys()], read, []).files;
        return {
          key: plan.key,
          existing: plan.existing,
          file: plan.file,
          loaded: now.some((f) => f.path === plan.file && f.loaded),
          suggested: !!plan.edit && suggest,
        };
      }
      case 'GET /refs/check':
        return { ...checkReferences(this.refInput(p)), online: null };
      case 'POST /refs/fix': {
        const ids = (Array.isArray(json.ids) ? json.ids : []).map(String);
        if (!fixReferences(this.refInput(p), ids).fixed.length) throw new HttpError(409, 'That has changed since the check. Check again.');
        await this.snapshot(p, 'Before fixing references');
        const { edits, fixed } = fixReferences(this.refInput(p), ids);
        const suggested = p.meta.trackAll || !!json.suggest;
        // Every file is open before the first one changes, so that nobody types in between.
        for (const f of edits.keys()) await this.doc(id, f);
        for (const [f, list] of edits) await this.change(p, f, list, suggested);
        if (edits.size) this.emit(id, { type: 'tree' });
        return { fixed: fixed.length, files: [...edits.keys()], suggested };
      }
      case 'POST /assist':
        return this.model.ask(json.task, json);
      case 'GET /symbols':
        return symbolsOf(
          list,
          read,
          p.build ? [...p.build.aux].filter(([f]) => f.endsWith('.aux')).map(([, data]) => new TextDecoder('latin1').decode(data)) : [],
        );
      case 'GET /wordcount':
        return wordCountOf(p.meta.main, read);
      case 'GET /sync':
        return { linked: false };
      case 'POST /compile':
        return this.compile(p, {
          stopOnError: !!json.stopOnError,
          only: typeof json.only === 'string' && json.only ? cleanRelPath(json.only) : undefined,
          draft: json.draft === true,
        });
      case 'POST /compile/stop':
        this.compiler.stop();
        return { ok: true };
      case 'GET /compile':
        return p.build?.result ?? null;
      case 'DELETE /cache':
        if (p.build) p.build.aux = new Map();
        return { ok: true };
      case 'GET /output.pdf': {
        if (q.get('clean') === '1') return new FileAnswer(await this.cleanPdf(p), 'application/pdf', `${safeName(p.meta.name)}-without-suggestions.pdf`);
        const pdf = (part ? p.part : p.build)?.pdf;
        if (!pdf) throw new HttpError(404, 'No PDF yet. Compile first.');
        return new FileAnswer(pdf, 'application/pdf', `${safeName(p.meta.name)}.pdf`);
      }
      case 'GET /output.log':
        return new FileAnswer(p.build?.log ?? '', 'text/plain; charset=utf-8', 'output.log');
      case 'GET /synctex/forward': {
        const s = await this.syncOf(p, part);
        return s ? sourceToPdf(s, q.get('file') ?? '', Number(q.get('line')) || 1) : [];
      }
      case 'GET /synctex/backward': {
        const s = await this.syncOf(p, part);
        return s ? pdfToSource(s, Number(q.get('page')), Number(q.get('x')), Number(q.get('y'))) : null;
      }
      case 'GET /history/changed': {
        const old = await this.filesAt(p, q.get('from') ?? '');
        const now = await this.filesAt(p, q.get('to') ?? 'WORKTREE');
        const out: { status: string; path: string }[] = [];
        for (const path of Object.keys(now)) if (old[path] !== now[path]) out.push({ status: old[path] ? 'M' : 'A', path });
        for (const path of Object.keys(old)) if (!now[path]) out.push({ status: 'D', path });
        return out.sort((a, b) => (a.path < b.path ? -1 : 1));
      }
      case 'GET /history': {
        if (p.edited) await this.snapshot(p, 'Edits');
        const out: HistoryEntry[] = (await this.versions(id))
          .reverse()
          .slice(0, Number(q.get('limit')) || 200)
          .map((v) => ({
            sha: v.sha,
            kind: 'snapshot',
            author: this.person.name,
            email: '',
            time: v.time,
            message: v.message,
            parent: v.parent,
            files: v.changed,
            name: v.name,
          }));
        return out;
      }
      case 'GET /history/diff':
        return this.diff(p, q.get('from'), q.get('to') ?? 'WORKTREE', cleanRelPath(q.get('path')), q.get('whole') === '1');
      case 'GET /history/file': {
        const rel = cleanRelPath(q.get('path'));
        const data = await this.blob(id, (await this.filesAt(p, q.get('sha') ?? ''))[rel]);
        if (data === null) throw new HttpError(404, 'That file does not exist in this version');
        return new FileAnswer(bytes(data), 'application/octet-stream', rel.split('/').pop()!);
      }
      case 'GET /history/version.zip': {
        const files: Record<string, Uint8Array> = {};
        for (const [rel, name] of Object.entries(await this.filesAt(p, q.get('sha') ?? ''))) {
          const data = await this.blob(id, name);
          if (data !== null) files[rel] = bytes(data);
        }
        return new FileAnswer(zipSync(files, { level: 6 }), 'application/zip', `${safeName(p.meta.name)}-version.zip`);
      }
      case 'POST /history/restore':
        await this.restore(p, str(json.sha, 'sha'), json.path ? cleanRelPath(json.path) : undefined);
        return { ok: true };
      case 'PUT /history/name': {
        const key = `version/${id}/${str(json.sha, 'sha')}`;
        const v = await this.store.get<Version>(key);
        if (!v) throw new HttpError(400, 'There is no such version');
        await this.save({
          [key]: {
            ...v,
            name:
              String(json.name ?? '')
                .trim()
                .slice(0, 100) || null,
          },
        });
        this.emit(id, { type: 'history' });
        return { ok: true };
      }
    }
    throw new HttpError(404, 'This part needs an Open-OverLeaf server');
  }
}
