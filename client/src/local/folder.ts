import {
  FolderEmptied,
  FROM_FOLDER,
  leftBehind,
  LEFT_OUT,
  MARK,
  newsOf,
  syncRound,
  type Base,
  type FolderSide,
  type Memory,
  type Past,
  type ProjectSide,
  type Round,
} from '../../../shared/foldersync';
import { HttpError } from '../../../shared/errors';
import { isTextPath } from '../../../shared/paths';
import type { FolderInfo } from '../api';
import type { Store } from './store';

/** Largest file that comes in from a folder. A page has less room than a server. */
const MOST_BYTES = 50 * 1024 * 1024;
/** Nobody's paper has this many files. It is what someone's home folder has. */
const MOST_FILES = 20_000;
const EVERY = 2000;
const PERMISSION = { mode: 'readwrite' } as const;

export const sha1 = async (data: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', data as BufferSource)), (b) => b.toString(16).padStart(2, '0')).join('');

/** The project's side of it, which has to be the methods the page itself uses, so that an open editor hears of every change. */
export interface LocalProject {
  /** The files as they are at this moment. */
  files(): Map<string, string | Uint8Array>;
  /** False when the project is closed, or held by another tab. */
  held(): boolean;
  /** Files that somebody else may have written and a program could run, see `RoundOptions`. */
  apart(path: string): boolean;
  /** The room of a shared project, which its copies have in common. */
  room(): string | null;
  put(path: string, data: Uint8Array): Promise<void>;
  drop(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  keep(message: string): Promise<void>;
  /** Waits until everything is in the browser's database. */
  flush(): Promise<void>;
  /** Tells the page about files that came or went, about the state of the folder, or something to read. */
  tell(event: { type: 'tree' } | { type: 'settings' } | { type: 'notice'; text: string }): void;
}

interface Agreed {
  hash: string;
  /** For text files, so that both sides can be merged. */
  text?: Uint8Array;
  past?: Past;
}

/** Thrown when the disk or the folder is not there. */
class FolderGone extends Error {}
class NotAllowed extends Error {}

/** Which copy of each shared project a mark names, by the hash of its room. */
function copiesIn(mark: Uint8Array | null): Record<string, string> {
  try {
    const all = Object.entries(JSON.parse(new TextDecoder().decode(mark ?? undefined)).copies as object);
    return Object.fromEntries(all.filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

const named = (e: unknown, ...names: string[]) => names.includes((e as DOMException | null)?.name ?? '');
/** Why the browser said no, in words for the person whose text it is about. */
function said(e: unknown): Error {
  if (named(e, 'QuotaExceededError')) return new Error('The disk is full.');
  if (named(e, 'NotAllowedError')) return new NotAllowed('The browser may not write to the folder.');
  if (named(e, 'TypeMismatchError')) return new Error('A file and a folder have the same name.');
  if (named(e, 'NoModificationAllowedError')) return new Error('Another program is using this file.');
  if (e instanceof TypeError) return new Error('The browser does not allow this file name in a folder.');
  return e as Error;
}

/** What one of them writes would come to the other as a new file in a folder further down, and back again, without an end. */
const OTHER_INSIDE = (dir: string) =>
  `Another copy of this project is in step with the folder "${dir}" in here. Each copy needs a folder of its own that is not inside the other one. Choose another folder, or stop the sync of the other copy.`;

/** Reads and writes a folder on this computer. */
export class BrowserFolder implements FolderSide {
  private seen = new Map<string, { stamp: string; hash: string; at: number }>();
  private last = new Map<string, string>();
  /** When each file was written, by the last look. */
  times = new Map<string, number>();
  /** The copy that this is the folder of, and the hash of its room. */
  mine: { copy: string; room: string } | null = null;

  constructor(readonly handle: FileSystemDirectoryHandle) {}

  /** Every file, by its path. What can't be read is in `unsure`, so that it never counts as deleted. */
  private async walk(most = Infinity): Promise<{ files: Map<string, FileSystemFileHandle>; unsure: string[] }> {
    const files = new Map<string, FileSystemFileHandle>();
    const unsure: string[] = [];
    const marks: string[] = [];
    const visit = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      const inside: [string, FileSystemDirectoryHandle][] = [];
      try {
        for await (const [name, h] of dir.entries()) {
          const path = prefix + name;
          if (name === MARK && prefix) marks.push(path);
          if (LEFT_OUT.test(path)) continue;
          if (h.kind === 'file') files.set(path, h as FileSystemFileHandle);
          else inside.push([path, h as FileSystemDirectoryHandle]);
          if (files.size > most) return;
        }
      } catch (e) {
        if (named(e, 'NotAllowedError')) throw new NotAllowed('The browser may not read the folder.');
        if (!prefix) throw new FolderGone('The folder is not there.');
        unsure.push(prefix.slice(0, -1));
      }
      for (const [path, h] of inside) await visit(h, `${path}/`);
    };
    await visit(this.handle, '');
    for (const mark of this.mine ? marks : []) {
      const other = copiesIn(await this.read(mark))[this.mine!.room];
      if (other && other !== this.mine!.copy) throw new HttpError(409, OTHER_INSIDE(mark.slice(0, -MARK.length - 1)));
    }
    return { files, unsure };
  }

  async count(): Promise<number> {
    const { files } = await this.walk(MOST_FILES);
    return [...files.keys()].filter((f) => !leftBehind(f, files)).length;
  }

  async names() {
    return new Set((await this.walk()).files.keys());
  }

  async look() {
    const { files: handles, unsure } = await this.walk();
    const files = new Map<string, string>();
    const [fresh, large, lost] = [new Set<string>(), new Set<string>(), new Set(unsure)];
    const stamps = new Map<string, string>();
    const times = new Map<string, number>();
    for (const [path, h] of handles) {
      try {
        const f = await h.getFile();
        const stamp = `${f.lastModified}:${f.size}`;
        stamps.set(path, stamp);
        times.set(path, f.lastModified);
        const now = Date.now();
        // An editor that empties a file and then fills it is done a second later. A clock that is wrong only costs a round.
        if (now - f.lastModified < 1000 && this.last.get(path) !== stamp) fresh.add(path);
        if (f.size > MOST_BYTES) {
          large.add(path);
          files.set(path, `large ${stamp}`);
          continue;
        }
        const known = this.seen.get(path);
        // A file touched a moment before it was read may have changed again within the same timestamp.
        if (known?.stamp === stamp && known.at - f.lastModified > 1500) {
          files.set(path, known.hash);
          continue;
        }
        const hash = await sha1(new Uint8Array(await f.arrayBuffer()));
        this.seen.set(path, { stamp, hash, at: now });
        files.set(path, hash);
      } catch (e) {
        if (named(e, 'NotAllowedError')) throw new NotAllowed('The browser may not read the folder.');
        lost.add(path);
      }
    }
    this.last = stamps;
    this.times = times;
    const inside = (p: string) => lost.has(p) || unsure.some((u) => p.startsWith(`${u}/`));
    return { files, fresh, large, unsure: inside };
  }

  private async dir(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    let at = this.handle;
    for (const part of path.split('/').slice(0, -1)) at = await at.getDirectoryHandle(part, { create });
    return at;
  }

  private async file(path: string): Promise<FileSystemFileHandle | null> {
    try {
      return await (await this.dir(path)).getFileHandle(path.slice(path.lastIndexOf('/') + 1));
    } catch (e) {
      if (named(e, 'NotFoundError')) return null;
      throw e;
    }
  }

  /** Which copy of each shared project is in step with this folder. */
  async claims(): Promise<Record<string, string>> {
    return copiesIn(await this.read(MARK));
  }
  /** Says that this copy is in step with the folder, or with null for the room that it no longer is. */
  async claim(copy: string, room: string | null) {
    const was = await this.read(MARK);
    const copies = Object.fromEntries(Object.entries(await this.claims()).filter(([, c]) => c !== copy));
    if (room) copies[room] = copy;
    const before = was ? await sha1(was) : undefined;
    if (!Object.keys(copies).length) return void (before && (await this.remove(MARK, before)));
    const about = 'Open-OverLeaf keeps this folder in step with a shared project. Only one copy of the project can do that.';
    await this.write(MARK, new TextEncoder().encode(`${JSON.stringify({ about, copies }, null, 2)}\n`), before);
  }

  async read(path: string): Promise<Uint8Array | null> {
    try {
      const h = await this.file(path);
      return h && new Uint8Array(await (await h.getFile()).arrayBuffer());
    } catch (e) {
      if (named(e, 'NotFoundError', 'TypeMismatchError')) return null;
      throw said(e);
    }
  }

  private async is(path: string, was: string | undefined): Promise<boolean> {
    const h = await this.file(path);
    if (!h || was === undefined) return !h && was === undefined;
    return (await sha1(new Uint8Array(await (await h.getFile()).arrayBuffer()))) === was;
  }

  async write(path: string, data: Uint8Array, was: string | undefined): Promise<boolean> {
    try {
      if (!(await this.is(path, was))) return false;
      const name = path.slice(path.lastIndexOf('/') + 1);
      const dir = await this.dir(path, true);
      const h = await dir.getFileHandle(name, { create: was === undefined });
      let stream: FileSystemWritableFileStream | null = null;
      try {
        // It goes to a file of its own first and takes the other's place when it is closed.
        stream = await h.createWritable();
        await stream.write(data as BufferSource);
        if (was !== undefined && !(await this.is(path, was))) {
          await stream.abort();
          return false;
        }
        await stream.close();
      } catch (e) {
        await stream?.abort().catch(() => {});
        // What was made for it a moment ago is still empty.
        if (was === undefined && !(await h.getFile().catch(() => null))?.size) await dir.removeEntry(name).catch(() => {});
        throw e;
      }
      return true;
    } catch (e) {
      throw said(e);
    }
  }

  async remove(path: string, was: string): Promise<boolean> {
    try {
      if (!(await this.is(path, was))) return false;
      await (await this.dir(path)).removeEntry(path.slice(path.lastIndexOf('/') + 1));
      // Folders that are empty now go too. One that is not empty stays by itself.
      for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
        const parent = await this.dir(path.slice(0, at));
        if (
          !(await parent.removeEntry(path.slice(path.lastIndexOf('/', at - 1) + 1, at)).then(
            () => true,
            () => false,
          ))
        )
          break;
      }
      return true;
    } catch (e) {
      throw said(e);
    }
  }
}

interface Active {
  folder: BrowserFolder;
  state: FolderInfo['state'];
  why?: string;
  apart?: string[];
  outside?: string[];
  /** What both sides last agreed on, once it was read. */
  base?: Base;
}

/** Which project goes with which folder, and the clockwork that keeps them in step while the page is looked at. */
export class LocalFolders {
  private active = new Map<string, Active>();
  private running = new Map<string, Promise<void>>();
  private timers = new Map<string, ReturnType<typeof setInterval>>();
  /** The folder someone has just chosen in the browser's window. */
  picked: FileSystemDirectoryHandle | null = null;
  /** Whether this browser can do it at all. */
  can = false;
  /** How long a file has to be away before it counts as deleted. */
  patience = 300;

  constructor(
    private store: Store,
    private project: (id: string) => Promise<LocalProject>,
  ) {}

  private async known(id: string) {
    const now = this.active.get(id);
    if (now) return now;
    const handle = await this.store.get<FileSystemDirectoryHandle>(`folder/${id}`);
    const raced = this.active.get(id);
    if (raced || !handle) return raced;
    const made: Active = { folder: new BrowserFolder(handle), state: 'ok' };
    this.active.set(id, made);
    return made;
  }

  async info(id: string): Promise<FolderInfo> {
    const now = await this.known(id);
    const info = { available: this.can, anywhere: true, folder: now?.folder.handle.name ?? null };
    return now
      ? {
          ...info,
          state: now.state,
          ...(now.why ? { why: now.why } : {}),
          ...(now.apart?.length ? { apart: now.apart } : {}),
          ...(now.outside?.length ? { outside: now.outside } : {}),
        }
      : info;
  }

  /** What to take away from the database with a project. */
  async keys(id: string): Promise<string[]> {
    return [`folder/${id}`, `folderleft/${id}`, ...(await this.store.keys(`folderbase/${id}/`)), ...(await this.store.keys(`folderbefore/${id}/`))];
  }

  forget(id: string) {
    this.stop(id);
    this.active.delete(id);
  }

  private roomOf = async (p: LocalProject) => {
    const room = p.room();
    return room && (await sha1(new TextEncoder().encode(room)));
  };

  /**
   * Starts with the folder that was picked. When files are in it, nothing happens before someone said yes to that. When another
   * copy of this shared project is in step with it, they have to say that this one takes its place: what both of them write
   * reaches each other through the relay and through the folder, and would be there twice.
   */
  async use(id: string, sure: boolean, take = false): Promise<{ files?: number; taken?: boolean }> {
    const handle = this.picked;
    if (!handle) throw new HttpError(400, 'Choose a folder first');
    for (const [key, h] of await this.store.list<FileSystemDirectoryHandle>('folder/')) {
      if (key === `folder/${id}`) continue;
      if ((await h.isSameEntry(handle)) || (await h.resolve(handle)) || (await handle.resolve(h)))
        throw new HttpError(409, `Another project syncs with the folder "${h.name}". Each project needs a folder of its own.`);
    }
    const room = await this.roomOf(await this.project(id));
    const folder = new BrowserFolder(handle);
    folder.mine = room ? { copy: id, room } : null;
    const files = await folder.count().catch((e) => {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, `That folder cannot be used. ${said(e).message}`);
    });
    if (files > MOST_FILES) throw new HttpError(400, `There are more than ${MOST_FILES} files in that folder. Choose one that is for this project alone.`);
    const other = room && (await folder.claims())[room];
    if (other && other !== id && !take) return { files, taken: true };
    if (files && !sure) return { files };
    this.picked = null;
    await this.end(id);
    if (room)
      await folder.claim(id, room).catch((e) => {
        throw new HttpError(400, `That folder cannot be used. ${said(e).message}`);
      });
    await this.store.save({ [`folder/${id}`]: handle });
    this.active.set(id, { folder, state: 'ok' });
    return {};
  }

  /** Stops syncing. The folder stays where it is. */
  async end(id: string) {
    this.active.delete(id);
    await this.running.get(id)?.catch(() => {});
    await this.leave(id);
    await this.store.save(Object.fromEntries((await this.keys(id)).map((k) => [k, undefined])));
  }

  /** Makes room for another copy. Without the permission the mark stays, and the other one asks. */
  async leave(id: string) {
    const handle = await this.store.get<FileSystemDirectoryHandle>(`folder/${id}`);
    if (!handle || ((await handle.queryPermission?.(PERMISSION)) ?? 'granted') !== 'granted') return;
    const folder = new BrowserFolder(handle);
    if (Object.values(await folder.claims().catch(() => ({}))).includes(id)) await folder.claim(id, null).catch(() => {});
  }

  /**
   * Writes all files into a folder that was emptied, once someone has said that it is the right one. What both sides had
   * agreed on is put aside: if the old disk comes back after all, its files are older than ours and not newer.
   */
  async again(id: string) {
    await this.running.get(id)?.catch(() => {});
    const now = await this.known(id);
    if (now?.state === 'taken') {
      this.picked = now.folder.handle;
      return void (await this.use(id, true, true));
    }
    if (!now || now.state !== 'empty') return;
    now.base = undefined;
    const first = !(await this.store.get(`folderleft/${id}`));
    const changes: Record<string, unknown> = first ? { [`folderleft/${id}`]: Date.now() } : {};
    for (const [key, agreed] of await this.store.list<Agreed>(`folderbase/${id}/`)) {
      changes[key] = undefined;
      if (first) changes[key.replace('folderbase', 'folderbefore')] = agreed;
    }
    await this.store.save(changes);
  }

  /**
   * After `again`, tells whether the old disk is back. The browser doesn't say which disk it is, but all files that are
   * agreed on now were written since, and those of the old disk before. Then what was agreed on with that one counts.
   */
  private async backAgain(id: string, now: Active) {
    const left = await this.store.get<number>(`folderleft/${id}`);
    if (!left) return;
    await now.folder.look();
    const cut = `folderbase/${id}/`.length;
    const keys = await this.store.keys(`folderbase/${id}/`);
    const times = keys.map((k) => now.folder.times.get(k.slice(cut))).filter((t) => t !== undefined);
    if (times.filter((t) => t < left).length * 2 <= times.length) return;
    now.base = undefined;
    const changes: Record<string, unknown> = { [`folderleft/${id}`]: undefined, ...Object.fromEntries(keys.map((k) => [k, undefined])) };
    for (const [key, agreed] of await this.store.list<Agreed>(`folderbefore/${id}/`)) {
      changes[key] = undefined;
      changes[key.replace('folderbefore', 'folderbase')] = agreed;
    }
    await this.store.save(changes);
  }

  /** Has to be called from a press, or the browser doesn't ask. */
  async allow(id: string): Promise<boolean> {
    const now = await this.known(id);
    if (!now) return false;
    const answer = (await now.folder.handle.requestPermission?.(PERMISSION)) ?? 'granted';
    await this.sync(id);
    return answer === 'granted';
  }

  start(id: string) {
    this.stop(id);
    const look = () => void (document.visibilityState === 'visible' && this.sync(id));
    this.timers.set(id, setInterval(look, EVERY));
    look();
  }

  /** When someone goes to another program or comes back, both sides should be the same right then. */
  lookNow() {
    for (const id of this.timers.keys()) void this.sync(id);
  }

  stop(id: string) {
    clearInterval(this.timers.get(id));
    this.timers.delete(id);
  }

  /** `done` is the round, or left out when there was none, and then the lists stay as they were. */
  private say(id: string, p: LocalProject, state: FolderInfo['state'], why?: string, done?: Round) {
    const now = this.active.get(id);
    const { apart = [], outside = [] } = done ?? now ?? {};
    if (!now || (now.state === state && now.why === why && String([now.apart ?? [], now.outside ?? []]) === String([apart, outside]))) return;
    Object.assign(now, { state, why, apart, outside });
    p.tell({ type: 'settings' });
  }

  /** One round. While one is at work, a second call waits for that one. */
  sync(id: string): Promise<void> {
    let run = this.running.get(id);
    if (!run) {
      run = this.round(id).finally(() => this.running.delete(id));
      this.running.set(id, run);
    }
    return run;
  }

  private async round(id: string): Promise<void> {
    const now = await this.known(id);
    if (!now) return;
    const p = await this.project(id);
    const wanted = () => p.held() && this.active.get(id) === now;
    if (!wanted()) return;
    const allowed = (await now.folder.handle.queryPermission?.(PERMISSION)) ?? 'granted';
    if (allowed !== 'granted') return this.say(id, p, 'asks');
    try {
      const room = await this.roomOf(p);
      now.folder.mine = room ? { copy: id, room } : null;
      const claims = await now.folder.claims();
      if (room && claims[room] && claims[room] !== id) return this.say(id, p, 'taken');
      await this.backAgain(id, now);
      if (!wanted()) return;
      const done = await this.look(id, p, now, wanted);
      // It was shared after the folder was chosen, or is no longer shared.
      if (wanted() && (room ? claims[room] !== id : Object.values(claims).includes(id))) await now.folder.claim(id, room);
      const { trouble } = done;
      const more = trouble.length > 1 ? ` The same goes for ${trouble.length - 1} more.` : '';
      for (const text of newsOf(done)) p.tell({ type: 'notice', text });
      this.say(id, p, trouble.length ? 'refused' : 'ok', trouble.length ? `${trouble[0].path} is not in step. ${trouble[0].why}${more}` : undefined, done);
    } catch (e) {
      if (e instanceof FolderEmptied) this.say(id, p, 'empty');
      else if (e instanceof FolderGone) this.say(id, p, 'gone', 'The folder is not there. When it is back, the sync goes on.');
      else if (e instanceof NotAllowed || named(e, 'NotAllowedError')) this.say(id, p, 'asks');
      else this.say(id, p, 'refused', said(e).message);
    }
  }

  private async look(id: string, p: LocalProject, now: Active, wanted: () => boolean) {
    /** The hash of each file, for as long as it is the same piece of data. */
    const hashes = this.hashes(id);
    const bytes = (d: string | Uint8Array) => (typeof d === 'string' ? new TextEncoder().encode(d) : d);
    const hashOf = async (path: string, data: string | Uint8Array) => {
      const known = hashes.get(path);
      if (known?.data === data) return known.hash;
      const hash = await sha1(bytes(data));
      hashes.set(path, { data, hash });
      return hash;
    };
    /** Whether a file is still what it was. Nothing is waited for between the answer and what is done with it. */
    const still = async (path: string, was: string | undefined) => {
      const data = p.files().get(path);
      if (data === undefined || was === undefined) return data === was && wanted();
      const hash = await hashOf(path, data);
      return hash === was && p.files().get(path) === data && wanted();
    };
    let came = false;
    const project: ProjectSide = {
      ready: async () => wanted(),
      look: async () => {
        const files = new Map<string, string>();
        for (const [path, data] of [...p.files()]) files.set(path, await hashOf(path, data));
        for (const path of [...hashes.keys()]) if (!files.has(path)) hashes.delete(path);
        return { files };
      },
      read: async (path) => {
        const data = p.files().get(path);
        return data === undefined ? null : bytes(data);
      },
      write: async (path, data, was) => {
        if (!(await still(path, was))) return false;
        await p.put(path, data);
        return (came = true);
      },
      remove: async (path, was) => {
        if (!(await still(path, was))) return false;
        await p.drop(path);
        return (came = true);
      },
      rename: async (from, to, was) => {
        if (!(await still(from, was)) || p.files().has(to)) return false;
        await p.rename(from, to);
        return (came = true);
      },
      keep: () => p.keep(FROM_FOLDER),
    };
    const folder: FolderSide = {
      look: () => now.folder.look(),
      names: () => now.folder.names(),
      read: (path) => now.folder.read(path),
      write: (path, data, was) => now.folder.write(path, data, was),
      remove: (path, was) => now.folder.remove(path, was),
    };
    const cut = `folderbase/${id}/`.length;
    const base: Base = (now.base ??= Object.fromEntries((await this.store.list<Agreed>(`folderbase/${id}/`)).map(([k, a]) => [k.slice(cut), a.hash])));
    const changes: Record<string, Agreed | undefined> = {};
    const memory: Memory = {
      base,
      text: async (path) => {
        const key = `folderbase/${id}/${path}`;
        return (key in changes ? changes[key] : await this.store.get<Agreed>(key))?.text ?? null;
      },
      past: async (path) => {
        const key = `folderbase/${id}/${path}`;
        return (key in changes ? changes[key] : await this.store.get<Agreed>(key))?.past ?? null;
      },
      agree: async (path, data, hash, past) => {
        if (data) base[path] = hash!;
        else delete base[path];
        changes[`folderbase/${id}/${path}`] = data
          ? { hash: hash!, ...(isTextPath(path) && data.length < 4_000_000 ? { text: data } : {}), ...(past ? { past } : {}) }
          : undefined;
      },
    };
    try {
      return await syncRound({ project, folder, memory, hash: sha1, isText: isTextPath, apart: p.apart, turn: async () => wanted(), patience: this.patience });
    } finally {
      if (came) p.tell({ type: 'tree' });
      if (Object.keys(changes).length) {
        // Read again from the database, unless all of it gets there.
        now.base = undefined;
        // The project is saved before anyone notes that both sides have it. The other way round, a page that closes in
        // between would come back with older text and take it for newer.
        await p.flush();
        if (wanted()) {
          await this.store.save(changes);
          now.base = base;
        }
      }
    }
  }

  private memo = new Map<string, Map<string, { data: string | Uint8Array; hash: string }>>();
  private hashes(id: string) {
    let m = this.memo.get(id);
    if (!m) this.memo.set(id, (m = new Map()));
    return m;
  }
}
