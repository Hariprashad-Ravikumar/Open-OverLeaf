import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';
import { cleanRelPath } from './paths.js';

/**
 * What the people of a shared project have in common: one Yjs document that lists the files, the comments, the people and
 * the settings (the manifest, whose name is ''), and one for each text file by the id of the file. So a file keeps its text
 * and its comments when somebody gives it another name.
 *
 * What comes in was written by someone with the link, and by any program they like. So every value is checked when it is read.
 */

export interface SharedFile {
  id: string;
  path: string;
  kind: 'text' | 'blob';
  /** What the contents of a file that is no text are called on the relay. */
  blob?: string;
  size?: number;
}
export interface SharedMeta {
  name: string;
  /** The id of the main document, and the path it had last, for when somebody deletes it. */
  main: string;
  mainPath: string;
  compiler: string;
  spelling: string | null;
  trackAll: boolean;
  wordGoal: unknown;
}
export interface SharedComment {
  id: string;
  threadId: string;
  /** The id of its file, and the path that file had. Both are empty for a comment on the whole paper. */
  fileId: string;
  file: string;
  anchor: string;
  quote: string;
  body: string;
  createdAt: number;
  editedAt?: number | null;
  resolved: number;
  userId: string;
  userName: string;
  source?: string;
  spot?: string;
}

/** An id of ours. Plain objects have names of their own, such as `__proto__`, and those are none. */
const isId = (s: string) => /^[\w-]{1,64}$/.test(s) && !(s in Object.prototype);
/** Whether a path is one that a shared project takes. Everybody has to draw a tree of them, so one long path could stop all. */
export const sharedPath = (path: string) => path.length <= 500 && path.split('/', 32).length <= 31;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** "fig.png" becomes "fig (2).png". */
export function numbered(path: string, n: number): string {
  const cut = path.lastIndexOf('/') + 1;
  const dot = path.lastIndexOf('.');
  const at = dot > cut ? dot : path.length;
  return `${path.slice(0, at)} (${n})${path.slice(at)}`;
}

/**
 * Where each file is. When two people give two files the same name at the same time, the one with the lowest id keeps it.
 * Everybody uses this rule, so everybody comes to the same answer.
 */
export function placed(files: Iterable<SharedFile>): Map<string, SharedFile> {
  const all = [...files].sort(byId);
  const folders = new Set<string>();
  for (const { path } of all) for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) folders.add(path.slice(0, at));
  const taken = new Set<string>();
  const out = new Map<string, SharedFile>();
  const late: SharedFile[] = [];
  for (const f of all) {
    if (folders.has(f.path) || taken.has(f.path)) late.push(f);
    else (taken.add(f.path), out.set(f.id, f));
  }
  for (const f of late) {
    let n = 2;
    while (taken.has(numbered(f.path, n)) || folders.has(numbered(f.path, n))) n++;
    const path = numbered(f.path, n);
    taken.add(path);
    out.set(f.id, { ...f, path });
  }
  return out;
}

type Fields = Y.Map<unknown>;
const COMMENT: (keyof SharedComment)[] = [
  'threadId',
  'fileId',
  'file',
  'anchor',
  'quote',
  'body',
  'createdAt',
  'editedAt',
  'resolved',
  'userId',
  'userName',
  'source',
  'spot',
];

export class Manifest {
  readonly doc = new Y.Doc();
  private files = this.doc.getMap<Fields>('files');
  private settings = this.doc.getMap<unknown>('meta');
  private remarks = this.doc.getMap<Fields>('comments');
  private persons = this.doc.getMap<Fields>('people');

  /** Several changes that belong together. */
  change = (fn: () => void) => this.doc.transact(fn, 'here');

  // ---------------------------------------------------------------- files
  /** Every file with the place it has after names that were given twice are sorted out. `more` are files that are not on the list yet. */
  list(more: Iterable<SharedFile> = []): Map<string, SharedFile> {
    const out: SharedFile[] = [];
    for (const [id, f] of this.files) {
      if (!isId(id) || !(f instanceof Y.Map)) continue;
      let path: string;
      try {
        path = cleanRelPath(str(f.get('path'), 501));
      } catch {
        continue;
      }
      if (!sharedPath(path)) continue;
      if (f.get('kind') === 'text') out.push({ id, path, kind: 'text' });
      else if (/^[\w-]{43}$/.test(str(f.get('blob'), 100))) out.push({ id, path, kind: 'blob', blob: str(f.get('blob'), 100), size: num(f.get('size')) });
    }
    // A file that is changed right now stands in for how it was.
    const all = new Map(out.map((f) => [f.id, f]));
    for (const f of more) all.set(f.id, f);
    return placed(all.values());
  }

  /** Adds a file, or gives one other contents. */
  set({ id, path, kind, blob, size }: SharedFile) {
    let f = this.files.get(id);
    if (!f) this.files.set(id, (f = new Y.Map()));
    for (const [k, v] of Object.entries({ path, kind, blob, size })) if (v !== undefined && f.get(k) !== v) f.set(k, v);
  }
  /** Gives a file that is no text other contents, and leaves its name alone. */
  fill = (id: string, blob: string, size: number) => {
    const f = this.files.get(id);
    f?.set('blob', blob);
    f?.set('size', size);
  };
  has = (id: string) => this.files.get(id) instanceof Y.Map;
  pathOf(id: string): string | null {
    const f = this.files.get(id);
    const path = f instanceof Y.Map ? str(f.get('path'), 501) : '';
    try {
      return sharedPath(path) ? cleanRelPath(path) : null;
    } catch {
      return null;
    }
  }
  /** Gives a file another name, and leaves what else somebody changes in it alone. */
  move = (id: string, path: string) => void this.files.get(id)?.set('path', path);
  remove = (id: string) => this.files.delete(id);
  /** The file was here and somebody deleted it, which is not the same as one that hasn't arrived yet. */
  gone = (id: string) => this.files._map.has(id) && !this.files.has(id);

  // ---------------------------------------------------------------- settings
  meta(): SharedMeta {
    const at = (k: string) => this.settings.get(k);
    return {
      name: str(at('name'), 150).trim(),
      main: str(at('main'), 64),
      mainPath: str(at('mainPath'), 1000),
      compiler: str(at('compiler'), 20),
      spelling: typeof at('spelling') === 'string' ? str(at('spelling'), 20) : null,
      trackAll: at('trackAll') === true,
      wordGoal: at('wordGoal') ?? null,
    };
  }
  setMeta(meta: Partial<SharedMeta>) {
    for (const [k, v] of Object.entries(meta)) if (JSON.stringify(this.settings.get(k) ?? null) !== JSON.stringify(v ?? null)) this.settings.set(k, v ?? null);
  }

  // ---------------------------------------------------------------- comments
  comments(): SharedComment[] {
    const out: SharedComment[] = [];
    for (const [id, c] of this.remarks) {
      if (!isId(id) || !(c instanceof Y.Map)) continue;
      const body = str(c.get('body'), 5000);
      const threadId = str(c.get('threadId'), 64);
      if (!body.trim() || !isId(threadId)) continue;
      out.push({
        id,
        threadId,
        fileId: str(c.get('fileId'), 64),
        file: str(c.get('file'), 1000),
        anchor: str(c.get('anchor'), 5000),
        quote: str(c.get('quote'), 500),
        body,
        createdAt: num(c.get('createdAt')),
        ...(num(c.get('editedAt')) && { editedAt: num(c.get('editedAt')) }),
        resolved: num(c.get('resolved')) ? 1 : 0,
        userId: str(c.get('userId'), 64),
        userName: str(c.get('userName'), 80).trim() || 'Somebody',
        ...(typeof c.get('source') === 'string' && { source: str(c.get('source'), 20_000) }),
        ...(/^\[-?\d{1,6},-?\d{1,6}\]$/.test(str(c.get('spot'), 30)) && { spot: str(c.get('spot'), 30) }),
      });
    }
    // An answer whose thread was deleted meanwhile goes with it.
    const threads = new Set(out.filter((c) => c.id === c.threadId).map((c) => c.id));
    return out.filter((c) => threads.has(c.threadId)).sort((a, b) => a.createdAt - b.createdAt || byId(a, b));
  }
  /** Makes the comments the ones in this list. Fields that are the same are left alone, for others may be changing them. */
  setComments(list: SharedComment[]) {
    const now = new Map(this.comments().map((c) => [c.id, c]));
    for (const c of list) {
      let f = this.remarks.get(c.id);
      if (!f) this.remarks.set(c.id, (f = new Y.Map()));
      const before = now.get(c.id);
      for (const k of COMMENT) if (c[k] !== undefined && (!before || before[k] !== c[k])) f.set(k, c[k]);
      now.delete(c.id);
    }
    for (const id of now.keys()) this.remarks.delete(id);
  }

  // ---------------------------------------------------------------- people
  people(): { id: string; name: string }[] {
    return [...this.persons].flatMap(([id, p]) => {
      const name = p instanceof Y.Map ? str(p.get('name'), 80).trim() : '';
      return isId(id) && name ? [{ id, name }] : [];
    });
  }
  setPerson(id: string, name: string) {
    let p = this.persons.get(id);
    if (!p) this.persons.set(id, (p = new Y.Map()));
    if (p.get('name') !== name) p.set('name', name);
  }
}

// ---------------------------------------------------------------- what is sealed
/** A part of a batch that is too large for one frame. */
export interface Part {
  id: string;
  part: number;
  of: number;
  data: Uint8Array;
}
/** Changes that go out together: who made them, and for each document one update. */
export interface Batch {
  who: string;
  changes: [doc: string, update: Uint8Array][];
  /** In a snapshot, parts of batches that were not complete yet, so that they are not lost with the log. */
  parts?: Part[];
}

export function packBatch({ who, changes, parts = [] }: Batch): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarString(enc, who);
  encoding.writeVarUint(enc, changes.length);
  for (const [doc, update] of changes) {
    encoding.writeVarString(enc, doc);
    encoding.writeVarUint8Array(enc, update);
  }
  encoding.writeVarUint(enc, parts.length);
  for (const p of parts) {
    encoding.writeVarString(enc, JSON.stringify([p.id, p.part, p.of]));
    encoding.writeVarUint8Array(enc, p.data);
  }
  return encoding.toUint8Array(enc);
}
export function unpackBatch(data: Uint8Array): Batch {
  const dec = decoding.createDecoder(data);
  const who = decoding.readVarString(dec);
  const changes: Batch['changes'] = [];
  for (let n = decoding.readVarUint(dec); n > 0; n--) changes.push([decoding.readVarString(dec), decoding.readVarUint8Array(dec)]);
  const parts: Part[] = [];
  for (let n = decoding.readVarUint(dec); n > 0; n--) {
    const [id, part, of] = JSON.parse(decoding.readVarString(dec));
    parts.push({ id: String(id), part: Number(part), of: Number(of), data: decoding.readVarUint8Array(dec) });
  }
  return { who, changes, parts };
}

/** Cuts data into parts of a size that a frame takes. */
export function cut(data: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < data.length || !out.length; at += size) out.push(data.subarray(at, at + size));
  return out;
}
export function glue(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

/** Puts parts together that come in any order, twice, or never. */
export class Pieces {
  private sets = new Map<string, { of: number; have: Map<number, Uint8Array>; from: number }>();
  /** `n` is the number of the frame it came in. The whole, once it is there. */
  add({ id, part, of, data }: Part, n: number): Uint8Array | null {
    if (!Number.isInteger(of) || of < 1 || of > 100 || !Number.isInteger(part) || part < 0 || part >= of) return null;
    const key = `${id}/${of}`;
    const set = this.sets.get(key) ?? { of, have: new Map(), from: n };
    this.sets.set(key, set);
    set.from = Math.min(set.from, n);
    set.have.set(part, data);
    if (set.have.size < of) return null;
    this.sets.delete(key);
    return glue([...set.have].sort((a, b) => a[0] - b[0]).map(([, d]) => d));
  }
  /** The number of the first frame that a set still waits with, or null. */
  first(): number | null {
    return this.sets.size ? Math.min(...[...this.sets.values()].map((s) => s.from)) : null;
  }
  rest(): Part[] {
    return [...this.sets].flatMap(([key, s]) => [...s.have].map(([part, data]) => ({ id: key.slice(0, key.lastIndexOf('/')), part, of: s.of, data })));
  }
  clear = () => this.sets.clear();
}
