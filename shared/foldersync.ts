import { mergeFiles } from './merge3.js';
import { cleanRelPath } from './paths.js';

/**
 * The rules that keep a project and a folder in step. The server and the browser edition both go by them, each with its
 * own way to read and write. `base` is what both sides last agreed on.
 *
 * What it is built around: nobody's words get lost. So every write names what it expects to find, a file that can't be
 * read never counts as deleted, and when two versions of a file can't become one, both stay.
 */
export type Hashes = Map<string, string>;
export type Base = Record<string, string>;
export type Step = { do: 'agree' | 'out' | 'remove out' | 'in' | 'remove in' | 'merge' | 'edit wins here' | 'edit wins there'; path: string };

/** Left behind by editors, sync apps and local TeX runs. Never brought into a project. */
export const JUNK =
  /(^|\/)(\.DS_Store|\.dropbox.*|\.stfolder.*|\.stversions.*|\.sync.*|desktop\.ini|Thumbs\.db|~\$.*|.*~|.*\.swp|.*\.tmp|.*\.crswap|.*\.(aux|bbl|bcf|blg|fdb_latexmk|fls|lof|log|lot|nav|out|run\.xml|snm|synctex\.gz|toc|vrb|xdv))$/i;

/** Folders that are no part of a paper. They stay where they are, on either side. */
export const LEFT_OUT = /(^|\/)(\.git|node_modules)(\/|$)/;

/** What has to happen to each file, from what each side has and what they last agreed on. Files that need nothing are not in it. */
export function plan(ours: Hashes, theirs: Hashes, base: Base): Step[] {
  const steps: Step[] = [];
  for (const path of new Set([...ours.keys(), ...theirs.keys(), ...Object.keys(base)])) {
    if (LEFT_OUT.test(path)) continue;
    const [a, b, was] = [ours.get(path), theirs.get(path), Object.hasOwn(base, path) ? base[path] : undefined];
    const add = (what: Step['do']) => void steps.push({ do: what, path });
    if (a === b) {
      if (a !== was) add('agree');
    } else if (b === was) add(a ? 'out' : 'remove out');
    else if (a === was) {
      if (a || !JUNK.test(path)) add(b ? 'in' : 'remove in');
    } else if (!b) add('edit wins here');
    else if (!a) add('edit wins there');
    else add('merge');
  }
  // On a disk where "Fig.tex" and "fig.tex" are one file, the old name has to go before the new one comes.
  const order = ['agree', 'remove out', 'out', 'edit wins here', 'merge', 'in', 'edit wins there', 'remove in'];
  return steps.sort((x, y) => order.indexOf(x.do) - order.indexOf(y.do));
}

/** Files that have another name in the folder and the same content. They keep their comments that way, and their place in the open tabs. */
export function renamed(steps: Step[], theirs: Hashes, base: Base): Map<string, string> {
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  const fresh = new Map<string, string[]>();
  for (const s of steps) if (s.do === 'in' && !Object.hasOwn(base, s.path)) fresh.set(theirs.get(s.path)!, [...(fresh.get(theirs.get(s.path)!) ?? []), s.path]);
  const out = new Map<string, string>();
  for (const s of steps) {
    if (s.do !== 'remove in') continue;
    const same = fresh.get(base[s.path]);
    if (!same?.length) continue;
    const at = same.findIndex((p) => name(p) === name(s.path));
    out.set(s.path, same.splice(Math.max(0, at), 1)[0]);
  }
  return out;
}

const utf8 = new TextEncoder();

/** `main (from folder 2026-12-30 19.05).tex`. `n` counts on where that name is taken. */
export function conflictName(path: string, at: Date, n = 1): string {
  const two = (x: number) => String(x).padStart(2, '0');
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const mark = ` (from folder ${day} ${two(at.getHours())}.${two(at.getMinutes())}${n > 1 ? `, ${n}` : ''})`;
  const slash = path.lastIndexOf('/') + 1;
  const dot = path.lastIndexOf('.');
  const cut = dot > slash ? dot : path.length;
  let stem = [...path.slice(slash, cut)];
  // A name may have 255 bytes, and the text must not get lost because of its name.
  while (stem.length && utf8.encode(stem.join('') + mark + path.slice(cut)).length > 255) stem = stem.slice(0, -1);
  return path.slice(0, slash) + stem.join('') + mark + path.slice(cut);
}

/** What is there. `unsure` says which files can't be told right now, because they can't be read or are too large. */
export interface Look {
  files: Hashes;
  unsure?: (path: string) => boolean;
  /** Files that somebody may still be writing. What is new in them waits for the next round. */
  fresh?: Set<string>;
  /** Files that are too large for a project. */
  large?: Set<string>;
}

/** The files of one side. `was` is what a file has to be, by its hash, or undefined for none. Anything else, and nothing happens: false then. */
export interface Side {
  look(): Promise<Look>;
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, data: Uint8Array, was: string | undefined): Promise<boolean>;
  remove(path: string, was: string): Promise<boolean>;
}

export interface ProjectSide extends Side {
  /** Whether the files are ours to change right now. False while git or a restore is at work. */
  ready(): Promise<boolean>;
  rename(from: string, to: string, was: string): Promise<boolean>;
  /** Saves a version, so that what the folder takes away can be had back. */
  keep(): Promise<void>;
}

export interface FolderSide extends Side {
  /** The names that are there now, without a look into the files. */
  names(): Promise<Set<string>>;
}

export interface Memory {
  base: Base;
  /** The text both sides last agreed on, for merging. */
  text(path: string): Promise<Uint8Array | null>;
  /** Null when the file is gone on both sides. */
  agree(path: string, data: Uint8Array | null, hash: string | null): Promise<void>;
}

export interface Round {
  in: string[];
  out: string[];
  conflicts: string[];
  /** Files that could not be read or written, and why. The others went through. */
  trouble: { path: string; why: string }[];
}

/** All files are gone from the folder at once. An unplugged disk looks like that, so nothing was done. */
export class FolderEmptied extends Error {}

export interface RoundOptions {
  project: ProjectSide;
  folder: FolderSide;
  memory: Memory;
  hash(data: Uint8Array): string | Promise<string>;
  isText(path: string): boolean;
  /** Merges lines, or null when it can't. */
  merge?(path: string, ours: Uint8Array, base: Uint8Array, theirs: Uint8Array): Promise<Uint8Array | null>;
  now?: () => Date;
  /** Between two files: lets others have a turn. False ends the round. */
  turn?(): Promise<boolean>;
  /** How long a file has to be missing before it counts as deleted, since many editors take the old one away for a moment. */
  patience?: number;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Looks at both sides once and brings them in step. */
export async function syncRound(o: RoundOptions): Promise<Round> {
  const { project, folder, memory } = o;
  const { base } = memory;
  const done: Round = { in: [], out: [], conflicts: [], trouble: [] };
  if (!(await project.ready())) return done;
  const here = await project.look();
  const ours = here.files;

  // Disks of a Mac may hand back an "é" as two characters. It is the same file for all that.
  const paths = new Set([...Object.keys(base), ...ours.keys()]);
  const known = new Map([...paths].map((p) => [p.normalize(), p]));
  const real = new Map<string, string>();
  const at = (path: string) => real.get(path) ?? path;
  const lookThere = async () => {
    const l = await folder.look();
    const files: Hashes = new Map();
    const [fresh, large] = [new Set<string>(), new Set<string>()];
    real.clear();
    for (const [name, h] of l.files) {
      const path = paths.has(name) ? name : (known.get(name.normalize()) ?? name);
      if (path !== name) {
        if (l.files.has(path)) continue;
        real.set(path, name);
      }
      files.set(path, h);
      if (l.fresh?.has(name)) fresh.add(path);
      if (l.large?.has(name)) large.add(path);
    }
    return { files, fresh, large, unsure: (p: string) => !!l.unsure?.(at(p)) };
  };
  const emptied = (files: Hashes) => Object.keys(base).some((p) => ours.has(p)) && ![...files.keys()].some((p) => !JUNK.test(p) || Object.hasOwn(base, p));

  let there = await lookThere();
  if (emptied(there.files)) {
    await wait(o.patience ?? 300);
    there = await lookThere();
    if (emptied(there.files)) throw new FolderEmptied('The folder is empty');
  }
  const theirs = there.files;
  const good = (path: string) => {
    try {
      return cleanRelPath(path) === path;
    } catch {
      return false;
    }
  };
  // Text that a file here already had is whole, however new its name is.
  const whole = new Set(Object.values(base));
  let coming = false;
  const steps = plan(ours, theirs, base).filter(({ path }) => {
    if (!good(path) || here.unsure?.(path) || there.unsure(path)) return false;
    const h = theirs.get(path);
    if (!there.fresh.has(path) || h === base[path] || h === ours.get(path) || whole.has(h!)) return true;
    coming ||= !Object.hasOwn(base, path);
    return false;
  });
  if (!steps.length) return done;

  const agree = async (path: string, data: Uint8Array | null) => memory.agree(path, data, data && (await o.hash(data)));
  /** What a side has, if it is still what the look found. */
  const still = async (data: Uint8Array | null, h: string | undefined) => (data && h && (await o.hash(data)) === h ? data : null);
  const mine = async (path: string) => still(await project.read(path), ours.get(path));
  const other = async (path: string) => still(await folder.read(at(path)), theirs.get(path));

  const made: string[] = [];
  const out = async (path: string) => {
    const data = await mine(path);
    if (!data || !(await folder.write(at(path), data, theirs.get(path)))) return;
    await agree(path, data);
    if (!theirs.has(path)) made.push(path);
    done.out.push(path);
  };
  const take = async (path: string) => {
    const data = await other(path);
    if (!data || !(await project.write(path, data, ours.get(path)))) return;
    await agree(path, data);
    done.in.push(path);
  };
  const together = async (path: string) => {
    const [a, b] = [await mine(path), await other(path)];
    if (!a || !b) return;
    const old = o.isText(path) ? await still(await memory.text(path), base[path]) : null;
    const merged = old && (await (o.merge ? o.merge(path, a, old, b) : mergeFiles(a, old, b)));
    if (merged) {
      if (!(await project.ready()) || !(await project.write(path, merged, ours.get(path)))) return;
      done.in.push(path);
      // The project has all of the folder's text now, whatever becomes of the next step.
      await agree(path, b);
      if (await folder.write(at(path), merged, theirs.get(path))) await agree(path, merged);
      return;
    }
    if (!b.length && !old) {
      // An empty file that nobody knows holds nothing to keep. A page that closed while it wrote leaves one behind.
      if (await folder.write(at(path), a, theirs.get(path))) await agree(path, a);
      return;
    }
    const names = await folder.names();
    const when = (o.now ?? (() => new Date()))();
    let copy = conflictName(path, when);
    for (let n = 2; ours.has(copy) || names.has(copy); n++) copy = conflictName(path, when, n);
    // The folder's version is safe under its new name before anything takes its place.
    if (!(await folder.write(copy, b, undefined))) return;
    made.push(copy);
    done.conflicts.push(copy);
    if (await folder.write(at(path), a, theirs.get(path))) await agree(path, a);
    if (await project.write(copy, b, undefined)) {
      await agree(copy, b);
      done.in.push(copy);
    }
  };

  let bad = 0;
  const each = async (path: string, work: () => Promise<unknown>): Promise<boolean> => {
    if (o.turn && !(await o.turn())) return false;
    try {
      await work();
      bad = 0;
    } catch (e) {
      done.trouble.push({ path, why: (e as Error).message });
      // A full disk or one that is gone says no to every file.
      if (++bad >= 5) return false;
    }
    return true;
  };

  try {
    // A file that is on its way in may be one of those that are missing, with another name. Then they wait for it.
    const goneThere = coming ? [] : steps.filter((s) => s.do === 'remove in').map((s) => s.path);
    const moved = goneThere.length ? renamed(steps, theirs, base) : new Map<string, string>();
    const arrived = new Set(moved.values());
    for (const { do: what, path } of steps) {
      if (what === 'remove in' || arrived.has(path)) continue;
      if (there.large.has(path) && ['in', 'edit wins there', 'merge'].includes(what)) {
        done.trouble.push({ path, why: 'This file is too large for a project.' });
        continue;
      }
      const ok = await each(path, async () => {
        if (what === 'agree') {
          if (!ours.has(path)) return agree(path, null);
          const data = await mine(path);
          return data && agree(path, data);
        }
        if (what === 'out' || what === 'edit wins here') return out(path);
        if (what === 'merge') return together(path);
        if (what === 'in' || what === 'edit wins there') return (await project.ready()) && take(path);
        // Git may have been at work while we looked, and a file can be back.
        if (await project.read(path)) return;
        if (await folder.remove(at(path), theirs.get(path)!)) {
          await agree(path, null);
          done.out.push(path);
        }
      });
      if (!ok) return done;
    }

    if (goneThere.length) {
      if (goneThere.some((p) => !moved.has(p))) await project.keep();
      await wait(o.patience ?? 300);
      // Whatever is back by now was only away for a moment. If the folder itself is gone, this look says so and ends it.
      const again = await lookThere();
      if (emptied(again.files)) throw new FolderEmptied('The folder is empty');
      if (!(await project.ready())) return done;
      const small = new Set([...again.files.keys()].map((f) => f.toLowerCase()));
      for (const path of goneThere) {
        if (again.files.has(path) || again.unsure(path)) continue;
        const to = moved.get(path);
        const ok = await each(path, async () => {
          // Something still answers to that name, like a link that no list shows. Unless it is the same name in other letters.
          if (!small.has(path.toLowerCase()) && (await folder.read(at(path)))) return;
          const was = base[path];
          if (to) {
            if (again.files.get(to) !== was || !(await project.rename(path, to, was))) return;
            await agree(path, null);
            const data = await still(await folder.read(at(to)), was);
            if (data) await agree(to, data);
            done.in.push(to);
          } else if (await project.remove(path, was)) {
            await agree(path, null);
            done.in.push(path);
          }
        });
        if (!ok) return done;
      }
    }
  } finally {
    // Some disks can't hold every name, and some take two names for one. What did not arrive under its name must not look deleted later.
    if (made.length) {
      const names = await folder.names().then(
        (all) => new Set([...all].map((n) => n.normalize())),
        () => null,
      );
      for (const path of made)
        if (!names?.has(path.normalize())) {
          await memory.agree(path, null, null);
          if (names) done.trouble.push({ path, why: 'The folder cannot hold a file with this name.' });
        }
    }
  }
  return done;
}
