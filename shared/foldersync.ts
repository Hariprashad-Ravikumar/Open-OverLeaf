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

/** Left behind by editors, sync apps, disks and local TeX runs. Never brought into a project. */
export const JUNK = new RegExp(
  `(^|/)(${[
    // Editors, while a text is open or not saved yet.
    /~\$.*|.*~|#.*#|\.#.*|\.~lock\..*|\..*\.sw[a-z]|.*\.swp|.*\.kate-swp|\.goutputstream-.*|.*___jb_(tmp|old)___|4913|.*\.tmp|.*\.crswap/,
    // Sync apps, and what systems and disks keep for themselves.
    /\.dropbox.*|\.stfolder.*|\.stversions.*|\.stignore|\.sync.*|\._.*|\.(next|own)cloud.*|\.DS_Store|\.directory|\.localized|\.apdisk|\.VolumeIcon\.icns|Icon\r/,
    /desktop\.ini|Thumbs\.db|\.fuse_hidden.*|\.nfs[\da-f]{8,}|\.Trash-\d+\/.*/,
    /(\.fseventsd|\.Trashes|\.Spotlight-V100|\.TemporaryItems|\.DocumentRevisions-V100|System Volume Information|\$RECYCLE\.BIN|lost\+found|@eaDir)\/.*/,
    // LaTeX and the programs that it calls.
    /.*\.(aux|bbl|bcf|blg|dvi|fdb_latexmk|fls|glg|idx|ilg|ind|lof|log|lot|nav|out|run\.xml|snm|synctex(\.gz)?(\(busy\))?|toc|vrb|xdv)/,
    /_minted(-[^/]*)?\/.*|.*-eps-converted-to\.pdf/,
  ]
    .map((r) => r.source)
    .join('|')})$`,
  'i',
);

/** LaTeX makes these too, but somebody may also have a figure.ps or an index style of their own. */
const MADE_FROM_TEX = /^(.*?)(?:\.(?:acn|acr|alg|fmt|glo|gls|ist|listing|loa|lol|maf|mtc\d*|nlo|nls|ps|pyg|thm)|-blx\.bib)$/i;

/** Whether a file in the folder is something that a program left there, and nobody's work. */
export function leftBehind(path: string, there: { has(path: string): boolean }): boolean {
  const made = MADE_FROM_TEX.exec(path);
  return JUNK.test(path) || (!!made && there.has(`${made[1]}.tex`));
}

/** Says which copy of a shared project is in step with the folder, see `claim` in client/src/local/folder.ts. */
export const MARK = '.open-overleaf-folder.json';

/** Whole papers come from one template, and then these are the same in all of them. */
const OF_A_TEMPLATE = /\.(cls|sty|clo|cfg|def|fd|ldf|lco|bst|bbx|cbx|dbx|lbx|ist)$/i;
/** What somebody writes themselves. */
const WRITING = /\.(tex|ltx|rtex|[rs]nw)$/i;

/** What is no part of a paper. It stays where it is, on either side. */
export const LEFT_OUT = /(^|\/)(\.git|node_modules)(\/|$)|(^|\/)\.open-overleaf-folder\.json$/;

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
      if (a || !leftBehind(path, theirs)) add(b ? 'in' : 'remove in');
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
  /** Saves a version that has these files as they are now, so that what the folder takes away can be had back. */
  keep(paths: string[]): Promise<void>;
}

export interface FolderSide extends Side {
  /** The names that are there now, without a look into the files. */
  names(): Promise<Set<string>>;
}

/** What is known about a file from earlier rounds. It tells whether the folder brings something new or something old. */
export interface Past {
  /** Lines that were written in the project, and that nobody has saved in the folder since. An editor there may not know them. */
  typed: string[];
  /** Hashes of what both sides had before, and when something newer took its place. */
  older: [hash: string, until: number][];
}

export interface Memory {
  base: Base;
  /** The text both sides last agreed on, for merging. */
  text(path: string): Promise<Uint8Array | null>;
  past?(path: string): Promise<Past | null>;
  /** Null when the file is gone on both sides. */
  agree(path: string, data: Uint8Array | null, hash: string | null, past?: Past): Promise<void>;
}

export interface Round {
  in: string[];
  out: string[];
  conflicts: string[];
  /** Files in which the folder took away what was written here, and files that it took away as a whole. A version has them. */
  lost: string[];
  gone: string[];
  /** Files of the project that stay out of the folder, although both sides are not the same. */
  apart: string[];
  /** The other way round: files that are only in the folder and stay there. */
  outside: string[];
  /** Files that could not be read or written, and why. The others went through. */
  trouble: { path: string; why: string }[];
}

/** The message of the versions that are saved before the folder takes something away. */
export const FROM_FOLDER = 'Before changes from the synced folder';

/** What people have to hear about after a round. */
export function newsOf({ conflicts, lost, gone }: Round): string[] {
  const some = (l: string[]) => (l.length < 3 ? l.join(' and ') : `${l[0]} and ${l.length - 1} more files`);
  const news: string[] = [];
  if (conflicts.length) news.push(`Folder sync saved the folder's version as ${conflicts.join(', ')}`);
  if (lost.length) news.push(`The folder replaced text in ${some(lost)}. What was here before is in History.`);
  if (gone.length)
    news.push(
      `${some(gone)} ${gone.length > 1 ? 'are' : 'is'} gone from the folder and so from the project too. History still has ${gone.length > 1 ? 'them' : 'it'}.`,
    );
  return news;
}

/** The project's files are gone from the folder. An unplugged disk looks like that, so nothing was done. */
export class FolderEmptied extends Error {
  constructor(
    message: string,
    /** Whether somebody else's files are there, as when another disk has the same place. */
    readonly others = false,
  ) {
    super(message);
  }
}

export interface RoundOptions {
  project: ProjectSide;
  folder: FolderSide;
  memory: Memory;
  hash(data: Uint8Array): string | Promise<string>;
  isText(path: string): boolean;
  /**
   * Files that somebody else may have put into the project and that a program could run. They never go to the folder, and new
   * ones in the folder stay there. What people change in the folder in one that both sides had agreed on still comes in,
   * because it is theirs.
   */
  apart?(path: string): boolean;
  /** Merges lines, or null when it can't. */
  merge?(path: string, ours: Uint8Array, base: Uint8Array, theirs: Uint8Array): Promise<Uint8Array | null>;
  now?: () => Date;
  /** Between two files: lets others have a turn. False ends the round. */
  turn?(): Promise<boolean>;
  /** This folder is not the one of the last round, although it has the same place. What it lacks was not deleted then. */
  another?: boolean;
  /** How long a file has to be missing before it counts as deleted, since many editors take the old one away for a moment. */
  patience?: number;
}

const lines = (d: Uint8Array) => new TextDecoder('latin1').decode(d).split('\n');
const written = (d: Uint8Array) =>
  new Set(
    lines(d)
      .map((l) => l.trim())
      .filter(Boolean),
  );

/** Whether everything that was in a text is still in it, in the same order: something was added in one place, or whole lines were. */
export function stillHas(now: Uint8Array, before: Uint8Array): boolean {
  if (now.length < before.length) return false;
  let [a, b] = [0, 0];
  while (a < before.length && now[a] === before[a]) a++;
  while (b < before.length - a && now[now.length - 1 - b] === before[before.length - 1 - b]) b++;
  if (a + b === before.length) return true;
  const old = lines(before);
  let at = 0;
  for (const l of lines(now)) if (l === old[at]) at++;
  return at === old.length;
}

/** Enough to know an old file by, however often an editor saves. */
const MOST_OLDER = 200;
const MOST_TYPED = 5000;
/** Somebody who goes back one step in an editor knows that. An older file that comes later may come from a sync app. */
const JUST_NOW = 120_000;

/** A look into the files, when their names don't tell whose folder it is, ends after so many. */
const MOST_LOOKED_AT = 50;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Looks at both sides once and brings them in step. */
export async function syncRound(o: RoundOptions): Promise<Round> {
  const { project, folder, memory } = o;
  const { base } = memory;
  const done: Round = { in: [], out: [], conflicts: [], lost: [], gone: [], apart: [], outside: [], trouble: [] };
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
  const now = () => (o.now ?? (() => new Date()))();
  const nothing = await o.hash(new Uint8Array());
  /**
   * An unplugged disk leaves an empty folder behind, or another disk has taken its place. So the folder is only believed
   * when it says that files were deleted if something of what both sides agreed on is still in it.
   */
  const emptied = async ({ files, unsure }: Awaited<ReturnType<typeof lookThere>>): Promise<FolderEmptied | null> => {
    const all = Object.keys(base).filter((p) => ours.has(p));
    if (!all.length) return null;
    if (![...files.keys()].some((p) => !leftBehind(p, files) || Object.hasOwn(base, p))) return new FolderEmptied('The folder is empty');
    const agreed = all.filter((p) => base[p] !== nothing && !unsure(p));
    const held = new Set(files.values());
    if (!agreed.length) return null;
    const missing = agreed.filter((p) => !files.has(p)).length;
    const same = agreed.filter((p) => held.has(base[p]));
    if (missing < 2) {
      if (same.length || missing < agreed.length) return null;
    } else {
      // Two papers can have a class, a logo or the references in common. So where several files would go, one that somebody
      // wrote has to be there as it was, or more of the others than are missing.
      const own = same.filter((p) => !OF_A_TEMPLATE.test(p));
      if (own.some((p) => WRITING.test(p)) || own.length > missing) return null;
    }
    // Somebody may have changed every file, and given some another name. Then most lines of one of them are still in the folder.
    // Another paper may begin with the same lines, though. So where several files would go, one of the paper's own has to be there with all its lines.
    const share = missing < 2 ? 0.5 : 0.999;
    const now: Set<string>[] = [];
    for (const f of [...files.keys()].filter((f) => o.isText(f) && !leftBehind(f, files)).slice(0, MOST_LOOKED_AT)) {
      const data = await folder.read(at(f)).catch(() => null);
      if (data) now.push(written(data));
    }
    for (const p of agreed.filter((p) => o.isText(p) && (missing < 2 || WRITING.test(p))).slice(0, MOST_LOOKED_AT)) {
      const old = await memory.text(p);
      const had = old ? [...written(old)] : [];
      if (now.some((has) => had.filter((l) => has.has(l)).length > had.length * share)) return null;
    }
    return new FolderEmptied('The folder has other files in it', true);
  };

  let there = await lookThere();
  if (await emptied(there)) {
    await wait(o.patience ?? 300);
    there = await lookThere();
    const gone = await emptied(there);
    if (gone) throw gone;
  }
  if (o.another) for (const p of Object.keys(base)) if (!there.files.has(p) && !there.unsure(p)) await memory.agree(p, null, null);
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
  for (const path of theirs.keys())
    if (!good(path) && !leftBehind(path, theirs))
      done.trouble.push({ path, why: 'A project cannot have a file with this name. Give it another one in the folder.' });
  let coming = false;
  const wanted = plan(ours, theirs, base).filter(({ path }) => {
    if (!good(path) || here.unsure?.(path) || there.unsure(path)) return false;
    const h = theirs.get(path);
    if (!there.fresh.has(path) || h === base[path] || h === ours.get(path) || whole.has(h!)) return true;
    coming ||= !Object.hasOwn(base, path);
    return false;
  });
  const mayGo = ({ do: what, path }: Step) => {
    if (!o.apart?.(path) || what === 'agree') return true;
    if (Object.hasOwn(base, path) && ['in', 'remove in', 'edit wins there'].includes(what)) return true;
    (ours.has(path) ? done.apart : done.outside).push(path);
    return false;
  };
  const steps = wanted.filter(mayGo);
  done.apart.sort();
  done.outside.sort();
  if (!steps.length) return done;

  const agree = async (path: string, data: Uint8Array | null, typed: string[] = []) => {
    if (!data) return memory.agree(path, null, null);
    const [h, was] = [await o.hash(data), base[path]];
    const older = ((await memory.past?.(path))?.older ?? []).filter(([x]) => x !== h && x !== was);
    if (was && was !== h) older.push([was, now().getTime()]);
    return memory.agree(path, data, h, { typed: typed.slice(-MOST_TYPED), older: older.slice(-MOST_OLDER) });
  };
  /** What a side has, if it is still what the look found. */
  const still = async (data: Uint8Array | null, h: string | undefined) => (data && h && (await o.hash(data)) === h ? data : null);
  const mine = async (path: string) => still(await project.read(path), ours.get(path));
  const other = async (path: string) => still(await folder.read(at(path)), theirs.get(path));

  /** What the folder may take away here. One version before the first of it is enough, because nothing is taken that has changed since the look. */
  const atRisk = steps.filter((s) => ['in', 'merge', 'remove in'].includes(s.do) && ours.has(s.path)).map((s) => s.path);
  let kept = false;
  const keep = async () => {
    if (!kept) await project.keep(atRisk);
    kept = true;
  };
  /** Puts the folder's text, or a merged one, in the place of ours. Nothing goes from the project before a version has it. */
  const put = async (path: string, data: Uint8Array): Promise<boolean> => {
    if (!ours.has(path)) return (await project.ready()) && project.write(path, data, undefined);
    const mineNow = await mine(path);
    if (!mineNow) return false;
    // The PDF beside a .tex file is made again with every run.
    const made = /\.pdf$/i.test(path) && ours.has(path.replace(/\.pdf$/i, '.tex'));
    const whole = made || (o.isText(path) && stillHas(data, mineNow));
    if (!whole) await keep();
    if (!(await project.ready()) || !(await project.write(path, data, ours.get(path)))) return false;
    if (whole) return true;
    const past = await memory.past?.(path);
    const [had, has] = o.isText(path) ? [written(mineNow), written(data)] : [new Set<string>(), new Set<string>()];
    const back = past?.older.find(([h]) => h === theirs.get(path));
    if (!data.length || past?.typed.some((l) => had.has(l) && !has.has(l)) || (back && now().getTime() - back[1] > JUST_NOW)) done.lost.push(path);
    return true;
  };
  /** The lines of a text that goes to the folder and that nobody there has seen. `known` is what the folder has. */
  const unseen = async (path: string, data: Uint8Array, known: Uint8Array | null, more: string[] = []) => {
    if (!o.isText(path)) return [];
    const [all, seen] = [written(data), known && written(known)];
    return [...new Set([...more.filter((l) => all.has(l)), ...(seen ? [...all].filter((l) => !seen.has(l)) : [])])];
  };

  const made: string[] = [];
  const out = async (path: string) => {
    const data = await mine(path);
    if (!data) return;
    const known = theirs.has(path) && o.isText(path) ? await still(await memory.text(path), base[path]) : null;
    const typed = await unseen(path, data, known, (await memory.past?.(path))?.typed);
    if (!(await folder.write(at(path), data, theirs.get(path)))) return;
    await agree(path, data, typed);
    if (!theirs.has(path)) made.push(path);
    done.out.push(path);
  };
  const take = async (path: string) => {
    const data = await other(path);
    if (!data || !(await put(path, data))) return;
    await agree(path, data);
    done.in.push(path);
  };
  const together = async (path: string) => {
    const [a, b] = [await mine(path), await other(path)];
    if (!a || !b) return;
    const old = o.isText(path) ? await still(await memory.text(path), base[path]) : null;
    const merged = old && (await (o.merge ? o.merge(path, a, old, b) : mergeFiles(a, old, b)));
    if (merged) {
      if (!(await put(path, merged))) return;
      done.in.push(path);
      // The project has all of the folder's text now, whatever becomes of the next step.
      await agree(path, b);
      if (await folder.write(at(path), merged, theirs.get(path))) await agree(path, merged, await unseen(path, merged, b));
      return;
    }
    if (!b.length && !old) {
      // An empty file that nobody knows holds nothing to keep. A page that closed while it wrote leaves one behind.
      if (await folder.write(at(path), a, theirs.get(path))) await agree(path, a);
      return;
    }
    const names = await folder.names();
    const when = now();
    let copy = conflictName(path, when);
    for (let n = 2; ours.has(copy) || names.has(copy); n++) copy = conflictName(path, when, n);
    // The folder's version is safe under its new name before anything takes its place.
    if (!(await folder.write(copy, b, undefined))) return;
    made.push(copy);
    done.conflicts.push(copy);
    if (await folder.write(at(path), a, theirs.get(path))) await agree(path, a, await unseen(path, a, b));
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
        if (what === 'in' || what === 'edit wins there') return take(path);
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
      if (goneThere.some((p) => !moved.has(p))) await keep();
      await wait(o.patience ?? 300);
      // Whatever is back by now was only away for a moment. If the folder itself is gone, this look says so and ends it.
      const again = await lookThere();
      const gone = await emptied(again);
      if (gone) throw gone;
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
            done.gone.push(path);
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
