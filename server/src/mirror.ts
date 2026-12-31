import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FolderEmptied,
  FROM_FOLDER,
  leftBehind,
  LEFT_OUT,
  newsOf,
  syncRound,
  type Base,
  type FolderSide,
  type Look,
  type Memory,
  type Past,
  type ProjectSide,
  type Round,
} from '../../shared/foldersync.js';
import { HttpError } from '../../shared/errors.js';
import { mergeFiles } from '../../shared/merge3.js';
import { onlyHere } from './config.js';
import type { DB, ProjectRow } from './db.js';
import { diskTrouble, rmrf, writeFileAtomic } from './fsutil.js';
import { git } from './git.js';
import { KeyedMutex } from './mutex.js';
import { isPaperFile } from '../../shared/paperfiles.js';
import { isTextPath, resolveInside } from './paths.js';
import type { Workspace } from './service.js';
import { pause } from './turns.js';

/**
 * Two-way sync between projects and ordinary folders on the server's disk. Point it at a folder
 * that Dropbox, Nextcloud, Syncthing or iCloud already syncs, or open the files in any editor.
 *
 * The rules are in shared/foldersync.ts, because the browser edition goes by them too. Here is how the server reads and
 * writes: whatever it is about to replace, it looks at once more right before.
 */
const hash = (b: Uint8Array | string) => crypto.createHash('sha1').update(b).digest('hex');

/** Nobody's paper has this many files. It is what someone's home folder has. */
const MOST_FILES = 20_000;

/**
 * `empty`: other files are where the project's were. `off`: this server was started with settings that don't allow the folder.
 * `merge`: the project's files hold both versions of a git merge, and nothing goes either way before that is over.
 */
export type FolderState = 'ok' | 'gone' | 'refused' | 'empty' | 'off' | 'merge';

/** What is remembered about the folder of a project. */
const KNOWN = ['base.json', 'files', 'past.json'];

/** The disk that holds the folder is not there. */
class FolderGone extends Error {}

interface Entry {
  path: string;
  size: number;
  mtime: number;
  /** Changes whenever the file may have changed, whatever the clock says. */
  stamp: string;
}

/** Every file below a folder. What can't be read is unsure, so that it never counts as deleted. */
function list(root: string, most = Infinity): { files: Entry[]; unsure: (path: string) => boolean } {
  const files: Entry[] = [];
  const unsure: string[] = [];
  const visit = (rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (e) {
      if (!rel) throw new FolderGone((e as Error).message, { cause: e });
      unsure.push(rel);
      return;
    }
    for (const e of entries) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (LEFT_OUT.test(at) || (e.name.startsWith('.') && e.name.endsWith('.tmp'))) continue;
      if (files.length > most) return;
      if (e.isDirectory()) visit(at);
      else if (e.isFile()) {
        try {
          const st = fs.lstatSync(path.join(root, at), { bigint: true });
          files.push({ path: at, size: Number(st.size), mtime: Number(st.mtimeMs), stamp: `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.ino}` });
        } catch {
          unsure.push(at);
        }
      } else unsure.push(at); // A link leads elsewhere. It is left alone, and so is the project's file.
    }
  };
  visit('');
  const all = new Set(unsure);
  const inside = (p: string) => all.has(p) || unsure.some((u) => p.startsWith(`${u}/`));
  return { files, unsure: unsure.length ? inside : () => false };
}

const there = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });

function hashOf(file: string): string | undefined {
  try {
    return hash(fs.readFileSync(file));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Takes away folders that are empty now, from the one of this file up. */
function tidy(root: string, rel: string) {
  for (let dir = path.dirname(rel); dir !== '.'; dir = path.dirname(dir)) {
    try {
      fs.rmdirSync(path.join(root, dir));
    } catch {
      return;
    }
  }
}

const words = (e: unknown) => {
  if (/^(ENOTDIR|EISDIR|EEXIST)$/.test((e as NodeJS.ErrnoException).code ?? '')) return new Error('A file and a folder have the same name.');
  const why = diskTrouble(e);
  return new Error(why ? `${why[0].toUpperCase()}${why.slice(1)}.` : (e as Error).message);
};

export class FolderSync {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private seen = new Map<string, { stamp: string; hash: string }>();
  /** The files of each folder at the last look, to tell which of them somebody is still writing. */
  private last = new Map<string, Map<string, string>>();
  private states = new Map<string, { state: FolderState; why?: string; apart?: string[]; outside?: string[] }>();
  private locks = new KeyedMutex();
  /** Whether the owner may choose any folder of this computer. For that this server has to be theirs alone, see also `fromThisComputer`. */
  readonly anywhere: boolean;

  constructor(
    readonly root: string | null,
    private db: DB,
    private core: Workspace,
  ) {
    this.anywhere = core.config.anyFolder && onlyHere(core.config);
    if (root) fs.mkdirSync(root, { recursive: true });
    if (!root && !this.anywhere) return;
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  folder(p: ProjectRow): string | null {
    if (!p.sync_folder) return null;
    if (path.isAbsolute(p.sync_folder)) return this.anywhere ? p.sync_folder : null;
    return this.root ? path.join(this.root, p.sync_folder) : null;
  }

  /** What people see about it. `here` is whether they sit at this computer. */
  info(
    p: ProjectRow,
    here: boolean,
  ): {
    available: boolean;
    anywhere: boolean;
    shared: boolean;
    folder: string | null;
    state?: FolderState;
    why?: string;
    apart?: string[];
    outside?: string[];
  } {
    const anywhere = this.anywhere && here;
    const info = { available: !!this.root || anywhere, anywhere, shared: !!this.root, folder: p.sync_folder };
    if (!p.sync_folder) return info;
    if (this.folder(p)) return { ...info, ...(this.states.get(p.id) ?? { state: 'ok' as const }) };
    const why = path.isAbsolute(p.sync_folder)
      ? 'Nothing goes to this folder or comes from it now. The server was started with settings under which projects cannot use a folder of their own choice.'
      : 'Nothing goes to this folder or comes from it now. It is in a sync folder, and the server was started without one.';
    return { ...info, state: 'off', why };
  }

  enable(projectId: string) {
    if (!this.root) return;
    const p = this.core.project(projectId);
    if (this.folder(p)) return;
    const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/^[. ]+|[. ]+$/g, '') || 'project';
    const owner = this.core.user(p.owner_id)?.username ?? 'someone';
    const parent = this.core.config.singleUser ? '' : `${safe(owner)}/`;
    let name = parent + safe(p.name);
    for (let n = 2; this.db.prepare('SELECT 1 FROM projects WHERE sync_folder = ?').get(name) || fs.existsSync(path.join(this.root, name)); n++)
      name = `${parent}${safe(p.name)} (${n})`;
    this.start(projectId, name);
  }

  /**
   * Syncs with a folder that the owner chose. When there are files in it, nothing happens before they said yes: `files`
   * is how many there are then.
   */
  async use(projectId: string, wanted: unknown, sure: boolean): Promise<{ files?: number }> {
    if (!this.anywhere) throw new HttpError(400, 'On this server you cannot choose a folder');
    const p = this.core.project(projectId);
    const typed = String(wanted ?? '').trim();
    const folder = typed === '~' || /^~[/\\]/.test(typed) ? path.join(os.homedir(), typed.slice(1)) : typed;
    if (!path.isAbsolute(folder) || folder.includes('\0')) throw new HttpError(400, 'Give the whole path of the folder, from the top of the disk on');
    const clean = path.resolve(folder);
    const place = realPlace(clean);
    const touches = (other: string) => within(place, realPlace(other)) || within(realPlace(other), place);
    if (touches(this.core.config.dataDir))
      throw new HttpError(400, 'Open-OverLeaf keeps its own files there. Choose a folder that has nothing to do with them.');
    for (const o of this.db.prepare('SELECT * FROM projects WHERE sync_folder IS NOT NULL AND id != ?').all(projectId) as unknown as ProjectRow[]) {
      const theirs = this.folder(o);
      if (theirs && touches(theirs)) throw new HttpError(409, `The project "${o.name}" syncs with ${theirs}. Each project needs a folder of its own.`);
    }
    if (this.root && within(realPlace(this.root), place)) throw new HttpError(400, 'Other projects sync with folders in there. Choose another one.');
    const st = fs.statSync(clean, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw new HttpError(400, 'That is a file. Choose a folder.');
    let files = 0;
    try {
      if (st) {
        const all = new Set(list(clean, MOST_FILES).files.map((f) => f.path));
        files = [...all].filter((f) => !leftBehind(f, all)).length;
        fs.accessSync(clean, fs.constants.W_OK);
      }
    } catch (e) {
      throw new HttpError(400, `That folder cannot be used. ${words((e as Error).cause ?? e).message}`);
    }
    if (files > MOST_FILES) throw new HttpError(400, `There are more than ${MOST_FILES} files in that folder. Choose one that is for this project alone.`);
    if (files && !sure) return { files };
    try {
      fs.mkdirSync(clean, { recursive: true });
    } catch (e) {
      throw new HttpError(400, `That folder cannot be made. ${words(e).message}`);
    }
    if (p.sync_folder) await this.disable(projectId);
    this.start(projectId, clean);
    return {};
  }

  private start(projectId: string, name: string) {
    this.db.prepare('UPDATE projects SET sync_folder = ? WHERE id = ?').run(name, projectId);
    this.states.delete(projectId);
    rmrf(this.baseDir(projectId));
  }

  /** Stops syncing. The folder stays where it is. */
  async disable(projectId: string) {
    this.db.prepare('UPDATE projects SET sync_folder = NULL WHERE id = ?').run(projectId);
    // A round that is at work sees that and ends.
    await this.locks.get(projectId).run(async () => {
      if (this.core.project(projectId).sync_folder) return;
      this.states.delete(projectId);
      this.last.delete(projectId);
      rmrf(this.baseDir(projectId));
    });
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const p of this.db.prepare('SELECT * FROM projects WHERE sync_folder IS NOT NULL AND trashed = 0').all() as unknown as ProjectRow[]) {
        await this.sync(p.id).catch((e) => console.error(`[folder sync] ${p.name}:`, (e as Error).message));
      }
    } finally {
      this.busy = false;
    }
  }

  private baseDir(projectId: string) {
    return path.join(this.core.stateDir(projectId), 'folder-sync');
  }

  /** `done` is the round, or left out when there was none, and then the lists stay as they were. */
  private say(projectId: string, state: FolderState, why?: string, done?: Round) {
    const was = this.states.get(projectId) ?? { state: 'ok', why: undefined };
    const { apart, outside } = done ?? was;
    const now = { state, why, ...(apart?.length ? { apart } : {}), ...(outside?.length ? { outside } : {}) };
    if (was.state === state && was.why === why && String([was.apart, was.outside]) === String([now.apart, now.outside])) return;
    this.states.set(projectId, now);
    if (state !== 'ok' && state !== 'merge' && was.state !== state) console.error(`[folder sync] ${this.core.project(projectId).name}: ${why}`);
    this.core.events.emit(projectId, { type: 'settings' });
  }

  sync(projectId: string): Promise<Round> {
    // Turning it on starts a round of its own, beside the one of the timer.
    return this.locks.get(projectId).run(async () => {
      const none: Round = { in: [], out: [], conflicts: [], lost: [], gone: [], apart: [], outside: [], trouble: [] };
      const folder = this.folder(this.core.project(projectId));
      if (!folder) return none;
      if (this.core.merging(projectId)) {
        this.say(projectId, 'merge');
        return none;
      }
      try {
        const done = await this.round(projectId, folder);
        const [bad] = done.trouble;
        const more = done.trouble.length > 1 ? ` The same goes for ${done.trouble.length - 1} more.` : '';
        this.say(projectId, bad ? 'refused' : 'ok', bad && `${bad.path} is not in step. ${bad.why}${more}`, done);
        return done;
      } catch (e) {
        if (e instanceof FolderGone) this.say(projectId, 'gone', 'The folder is not there. When it is back, the sync goes on.');
        else if (e instanceof FolderEmptied) this.say(projectId, 'empty', 'Other files are in the folder, and the files of the project are not.');
        else this.say(projectId, 'refused', words(e).message);
        return none;
      }
    });
  }

  private async round(projectId: string, folder: string): Promise<Round> {
    // Another disk may have taken the place of the one that was unplugged.
    if (!there(folder)) this.again(projectId, folder);
    const another = this.recognize(projectId, folder);
    try {
      const done = await this.look(projectId, folder, another);
      if (another) this.remember(projectId, folder);
      return done;
    } catch (e) {
      // With somebody's files in it, it may be another disk. Then people have to say what they want.
      if (!(e instanceof FolderEmptied) || e.others) throw e;
      this.again(projectId, folder);
      return await this.look(projectId, folder);
    }
  }

  /** Writes all files into a folder that has lost them, once someone has said that it is the right one. */
  async writeAgain(projectId: string) {
    await this.locks.get(projectId).run(async () => {
      const folder = this.folder(this.core.project(projectId));
      if (folder && this.states.get(projectId)?.state === 'empty') this.again(projectId, folder);
    });
  }

  private idOf = (folder: string) => String(fs.statSync(folder, { bigint: true }).ino);
  private remember = (projectId: string, folder: string) => writeFileAtomic(path.join(this.baseDir(projectId), 'folder.txt'), this.idOf(folder));

  /**
   * A folder that disappeared (an unplugged disk, a sync app signed out) is written again, not taken as "everything was
   * deleted". What both sides had agreed on is put aside: when the old folder comes back, its files are older than ours,
   * and nobody may take them for new ones.
   */
  private again(projectId: string, folder: string) {
    const inRoot = this.root && within(folder, this.root);
    if (!there(inRoot ? this.root! : path.dirname(folder))) throw new FolderGone('The folder is not there');
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch (e) {
      throw new FolderGone((e as Error).message, { cause: e });
    }
    const dir = this.baseDir(projectId);
    const before = path.join(dir, 'before');
    const base = path.join(dir, 'base.json');
    if (fs.existsSync(base) && !fs.existsSync(before)) {
      fs.mkdirSync(before);
      for (const f of [...KNOWN, 'folder.txt']) if (fs.existsSync(path.join(dir, f))) fs.renameSync(path.join(dir, f), path.join(before, f));
    } else for (const f of KNOWN) rmrf(path.join(dir, f));
    this.remember(projectId, folder);
  }

  /** Whether another folder is there now than at the last round. */
  private recognize(projectId: string, folder: string): boolean {
    const dir = this.baseDir(projectId);
    const known = path.join(dir, 'folder.txt');
    const before = path.join(dir, 'before');
    const id = this.idOf(folder);
    const was = fs.existsSync(known) ? fs.readFileSync(known, 'utf8') : null;
    if (was === id) return false;
    if (was === null) this.remember(projectId, folder);
    if (was === null || !fs.existsSync(before)) return was !== null;
    rmrf(known);
    for (const f of [...KNOWN, 'folder.txt']) {
      rmrf(path.join(dir, f));
      if (fs.existsSync(path.join(before, f))) fs.renameSync(path.join(before, f), path.join(dir, f));
    }
    rmrf(before);
    // It is the one from before, or a third one.
    const old = fs.existsSync(known) ? fs.readFileSync(known, 'utf8') : id;
    if (old === id) this.remember(projectId, folder);
    return old !== id;
  }

  /** The hashes of all files. Reading them takes a while, so others get a turn in between. */
  private async hashes(root: string): Promise<Look & { entries: Entry[] }> {
    const { files: entries, unsure } = list(root);
    const files = new Map<string, string>();
    const lost = new Set<string>();
    let since = performance.now();
    for (const e of entries) {
      const abs = path.join(root, e.path);
      const known = this.seen.get(abs);
      if (known?.stamp === e.stamp) {
        files.set(e.path, known.hash);
        continue;
      }
      try {
        const h = hash(fs.readFileSync(abs));
        // A file touched a moment ago may still be changing within the same timestamp.
        const age = Date.now() - Number(e.stamp.split(':')[1]) / 1e6;
        if (age > 1500) this.seen.set(abs, { stamp: e.stamp, hash: h });
        files.set(e.path, h);
      } catch {
        // Gone meanwhile, or a file that a sync app has not fetched. The next round tells.
        lost.add(e.path);
      }
      if (performance.now() - since > 20) {
        await pause();
        since = performance.now();
      }
    }
    return { files, entries, unsure: (p) => lost.has(p) || unsure(p) };
  }

  private async look(projectId: string, folder: string, another = false): Promise<Round> {
    const { core } = this;
    const dir = core.dir(projectId);
    const user = core.user(core.project(projectId).owner_id)!;
    const store = this.memory(projectId);
    /** Whether it still goes on. Someone may have turned it off, deleted the project, or begun a merge. */
    const on = () => {
      const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as unknown as ProjectRow | undefined;
      return !!row && this.folder(row) === folder;
    };
    const wanted = () => on() && !core.merging(projectId);
    const ready = async () => wanted() && (await core.saved(projectId, 500)) && wanted();

    /** Whether we may change this file of the project now. Nothing is waited for from here to the change. */
    const ours = (rel: string, was: string | undefined) => {
      if (core.gitAtWork(projectId) || core.merging(projectId)) return false;
      core.docs.flushProject(projectId);
      const abs = resolveInside(dir, rel);
      return was === undefined ? !there(abs) : hashOf(abs) === was;
    };
    const project: ProjectSide = {
      ready,
      look: () => this.hashes(dir),
      read: async (rel) => readOrNull(path.join(dir, rel)),
      write: async (rel, data, was) => {
        try {
          if (!ours(rel, was)) return false;
          core.fill(projectId, user, rel, Buffer.from(data));
          return true;
        } catch (e) {
          throw words(e);
        }
      },
      remove: async (rel, was) => {
        if (!ours(rel, was)) return false;
        core.remove(projectId, user, rel);
        tidy(dir, rel);
        return true;
      },
      rename: async (from, to, was) => {
        if (!ours(from, was)) return false;
        if (from.toLowerCase() === to.toLowerCase() && there(path.join(dir, to))) {
          // On a disk where both names are the same file.
          const between = `${from} (${crypto.randomBytes(4).toString('hex')})`;
          core.rename(projectId, user, from, between);
          core.rename(projectId, user, between, to);
        } else if (there(path.join(dir, to))) return false;
        else core.rename(projectId, user, from, to);
        tidy(dir, from);
        return true;
      },
      keep: async (paths) => void (await core.takeSnapshot(projectId, FROM_FOLDER, paths)),
    };

    const other: FolderSide = {
      look: async () => {
        const look = await this.hashes(folder);
        const last = this.last.get(projectId);
        this.last.set(projectId, new Map(look.entries.map((e) => [e.path, e.stamp])));
        const now = Date.now();
        // An editor that empties a file and then fills it is done a second later. A clock that is wrong only costs a round.
        const fresh = look.entries.filter((e) => now - e.mtime < 1000 && last?.get(e.path) !== e.stamp);
        const large = look.entries.filter((e) => e.size > core.config.maxUpload);
        return { ...look, fresh: new Set(fresh.map((e) => e.path)), large: new Set(large.map((e) => e.path)) };
      },
      names: async () => new Set(list(folder).files.map((e) => e.path)),
      read: async (rel) => readOrNull(path.join(folder, rel)),
      write: async (rel, data, was) => {
        const abs = resolveInside(folder, rel);
        const now = there(abs);
        if (was === undefined ? now : !now?.isFile()) return false;
        // The disk may have gone. A folder made in its place would hide it when it is back.
        if (!there(folder)) throw new FolderGone('The folder is not there');
        const tmp = path.join(path.dirname(abs), `.${crypto.randomBytes(8).toString('hex')}.tmp`);
        try {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(tmp, data, now ? { mode: now.mode } : undefined);
          // Looked at again after the writing, which can take a while on a slow disk.
          if (was === undefined ? there(abs) : hashOf(abs) !== was) return false;
          fs.renameSync(tmp, abs);
          return true;
        } catch (e) {
          throw words(e);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      },
      remove: async (rel, was) => {
        const abs = resolveInside(folder, rel);
        if (!there(abs)?.isFile() || hashOf(abs) !== was) return false;
        fs.rmSync(abs);
        tidy(folder, rel);
        return true;
      },
    };

    // Others may have written them, and programs on the disk where the folder is would run them.
    const apart = (rel: string) => !!core.project(projectId).was_shared && !isPaperFile(rel);
    let since = performance.now();
    const turn = async () => {
      if (performance.now() - since < 20) return true;
      await pause();
      since = performance.now();
      return ready();
    };
    try {
      const done = await syncRound({ project, folder: other, memory: store, hash, isText: isTextPath, apart, turn, merge: this.merge(projectId), another });
      this.tell(projectId, newsOf(done));
      return done;
    } finally {
      if (on()) store.save();
    }
  }

  /** Someone who works in another program may open the project days later, so the news waits for them. */
  private tell(projectId: string, news: string[]) {
    const file = path.join(this.baseDir(projectId), 'news.json');
    const waiting: string[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    const all = [...new Set([...waiting, ...news])].slice(-5);
    if (!all.length) return;
    if (this.core.events.online(projectId).length) {
      for (const text of all) this.core.events.emit(projectId, { type: 'notice', text });
      fs.rmSync(file, { force: true });
    } else if (news.length) writeFileAtomic(file, JSON.stringify(all));
  }

  private memory(projectId: string): Memory & { save(): void } {
    const dir = this.baseDir(projectId);
    const text = (rel: string) => path.join(dir, 'files', rel);
    const read = <T extends object>(name: string): T => {
      try {
        // Without a prototype, a file named "constructor" is a file like any other.
        return Object.assign(Object.create(null), JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
      } catch {
        return Object.create(null); // first run
      }
    };
    const base = read<Base>('base.json');
    const past = read<Record<string, Past>>('past.json');
    let changed = false;
    return {
      base,
      text: async (rel) => readOrNull(text(rel)),
      past: async (rel) => past[rel] ?? null,
      async agree(rel, data, h, before) {
        changed = true;
        if (before?.typed.length || before?.older.length) past[rel] = before;
        else delete past[rel];
        if (!data) {
          delete base[rel];
          fs.rmSync(text(rel), { force: true });
          tidy(path.join(dir, 'files'), rel);
          return;
        }
        if (isTextPath(rel) && data.length < 4_000_000) {
          try {
            writeFileAtomic(text(rel), data);
          } catch (e) {
            // Without it the next change on both sides keeps both files, and nothing worse.
            console.error('[folder sync]', (e as Error).message);
          }
        }
        base[rel] = h!;
      },
      save() {
        if (!changed) return;
        writeFileAtomic(path.join(dir, 'past.json'), JSON.stringify(past));
        writeFileAtomic(path.join(dir, 'base.json'), JSON.stringify(base));
      },
    };
  }

  /** Long files are for git, which has a process of its own. Both come to the same text. */
  private merge = (projectId: string) => async (_rel: string, ours: Uint8Array, base: Uint8Array, theirs: Uint8Array) => {
    if (ours.length + base.length + theirs.length < 1_000_000) return mergeFiles(ours, base, theirs);
    const all = [ours, base, theirs].map((b) => Buffer.from(b));
    const windows = all.map((b) => b.includes('\r\n'));
    const texts = windows.includes(true) && windows.includes(false) ? all.map((b) => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')) : all;
    const tmp = this.baseDir(projectId);
    fs.mkdirSync(tmp, { recursive: true });
    const files = ['ours.tmp', 'base.tmp', 'theirs.tmp'].map((f) => path.join(tmp, f));
    try {
      for (const [i, f] of files.entries()) fs.writeFileSync(f, texts[i]);
      const r = await git(tmp, ['merge-file', '-p', '-q', ...files], { check: false });
      return r.code === 0 ? r.buf! : null;
    } finally {
      for (const f of files) fs.rmSync(f, { force: true });
    }
  };
}

function readOrNull(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR') return null;
    throw words(e);
  }
}

/** Where a folder really is, also when it is not there yet. */
function realPlace(folder: string): string {
  const rest: string[] = [];
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync(at), ...rest);
    } catch {
      if (at === path.dirname(at)) return folder;
      rest.unshift(path.basename(at));
    }
  }
}

function within(inner: string, outer: string): boolean {
  // On Macs and Windows "Paper" and "paper" are one folder.
  const same = (s: string) => (process.platform === 'linux' ? s : s.toLowerCase()).normalize();
  const rel = path.relative(same(outer), same(inner));
  return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
