import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './fsutil.js';
import { commitTo, git, headSha, merging, type Author } from './git.js';

/**
 * Looks after the files that are in the project and in no commit, while git brings in what others have. They are the ones
 * that .gitignore names. What git puts in their place comes with a version that has them, and when a merge is given up, or
 * git can't finish, they come back.
 */
interface Aside {
  /** The last commit before, and when that was. */
  head: string | null;
  at: number;
  files: Record<string, { blob: string; run: boolean }>;
}

/** What is in the folder before git works on it. */
export interface Before {
  own: string[];
  folders: Set<string>;
}

const listOf = (dir: string) => path.join(dir, '.git', 'ool-aside.json');
const names = (out: string) => out.split('\0').filter(Boolean);
const LEFT_OUT = ['ls-files', '-o', '-z'];
/** On Macs and Windows "Plot.pdf" and "plot.pdf" are one file. */
const key = (rel: string) => rel.normalize().toLowerCase();
const parents = (rel: string) =>
  rel
    .split('/')
    .slice(0, -1)
    .map((_, i, all) => all.slice(0, i + 1).join('/'));
const isFile = (abs: string) => {
  try {
    return fs.lstatSync(abs).isFile();
  } catch {
    // It isn't there, or a file has the name of its folder.
    return false;
  }
};

/** Everything that isn't ignored has to be in a commit already. */
export async function look(dir: string): Promise<Before> {
  const own = names((await git(dir, [...LEFT_OUT, '-i', '--exclude-standard'])).stdout).filter((f) => isFile(path.join(dir, f)));
  const folders = new Set<string>();
  const visit = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === '.git') continue;
      const sub = rel ? `${rel}/${e.name}` : e.name;
      folders.add(sub);
      visit(sub);
    }
  };
  visit('');
  return { own, folders };
}

/** Says of a file whether git may write there when it goes from the last commit to `target`. It says so of a few too many. */
async function placesOf(dir: string, target: string): Promise<(rel: string) => boolean> {
  const args = ['diff', '--name-only', '--no-renames', '--diff-filter=AD', '-z', 'HEAD', target];
  const changed = names((await git(dir, args)).stdout).map(key);
  const files = new Set(changed);
  const folders = new Set(changed.flatMap(parents));
  // When one side has given a folder another name, git moves new files of the other side along.
  const last = new Set(changed.map((f) => path.posix.basename(f)));
  return (rel) => {
    // Where a file and a folder have the same name, git adds "~" and the name of the side.
    const k = key(rel).replace(/~[^/]*$/, '');
    return files.has(k) || folders.has(k) || last.has(path.posix.basename(k)) || parents(key(rel)).some((p) => files.has(p.replace(/~.*$/, '')));
  };
}

/** Writes down the own files where git may put others. */
export async function setAside(dir: string, before: Before, target: string): Promise<void> {
  if (!before.own.length) return;
  const may = await placesOf(dir, target);
  const own = before.own.filter(may);
  const files: Aside['files'] = {};
  for (let i = 0; i < own.length; i += 50) {
    const some = own.slice(i, i + 50);
    const blobs = (await git(dir, ['hash-object', '-w', '--no-filters', '--', ...some])).stdout.trim().split('\n');
    for (const [n, f] of some.entries()) files[f] = { blob: blobs[n], run: !!(fs.statSync(path.join(dir, f)).mode & 0o100) };
  }
  if (own.length) writeFileAtomic(listOf(dir), JSON.stringify({ head: await headSha(dir), at: Date.now(), files } satisfies Aside));
}

function read(dir: string): Aside | null {
  const list = listOf(dir);
  return fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, 'utf8')) : null;
}

export const forgetAside = (dir: string) => fs.rmSync(listOf(dir), { force: true });

const hashOf = async (dir: string, rel: string, ...how: string[]) => {
  const r = await git(dir, ['hash-object', ...how, '--', rel], { check: false });
  return r.code === 0 ? r.stdout.trim() : null;
};

/** The own files that are not there any more as they were. */
async function replaced(dir: string, aside: Aside): Promise<string[]> {
  const out: string[] = [];
  for (const [f, { blob }] of Object.entries(aside.files)) if (!isFile(path.join(dir, f)) || (await hashOf(dir, f, '--no-filters')) !== blob) out.push(f);
  return out;
}

/** Makes a version with the own files that git has put others in the place of. The answer has their names. */
export async function keepReplaced(dir: string, author: Author): Promise<string[]> {
  const aside = read(dir);
  if (!aside) return [];
  const gone = await replaced(dir, aside);
  if (gone.length) {
    const env = { GIT_INDEX_FILE: path.join(dir, '.git', 'ool-aside-index') };
    await git(dir, ['read-tree', ...(aside.head ? [aside.head] : ['--empty'])], { env });
    const lines = gone.map((f) => `${aside.files[f].run ? 100755 : 100644} ${aside.files[f].blob}\t${f}\0`);
    await git(dir, ['update-index', '-z', '--index-info'], { env, input: lines.join('') });
    const tree = (await git(dir, ['write-tree'], { env })).stdout.trim();
    fs.rmSync(env.GIT_INDEX_FILE, { force: true });
    await commitTo(dir, tree, `Before git brought in another ${listed(gone)}`, author, aside.at);
  }
  // A merge that is open can still be given up.
  if (!merging(dir)) forgetAside(dir);
  return gone;
}

/** A few names in a sentence. */
export const listed = (files: string[]): string => {
  const some = files.length > 4 ? [...files.slice(0, 3), `${files.length - 3} more`] : files;
  return some.length > 1 ? `${some.slice(0, -1).join(', ')} and ${some.at(-1)}` : some[0];
};

/** Whether git has these bytes, so that nothing is lost without the file. `target` is the commit that git was bringing in. */
async function isGits(dir: string, rel: string, target?: string): Promise<boolean> {
  for (const how of [['--no-filters'], []]) {
    const hash = await hashOf(dir, rel, ...how);
    if (hash && (await git(dir, ['cat-file', '-e', hash], { check: false })).code === 0) return true;
  }
  if (!target) return false;
  // Git may have stopped in the middle of the file.
  const whole = await git(dir, ['cat-file', 'blob', `${target}:${rel}`], { check: false });
  return whole.code === 0 && whole.buf!.subarray(0, fs.statSync(path.join(dir, rel)).size).equals(fs.readFileSync(path.join(dir, rel)));
}

/** Puts the own files back. What somebody else has written in such a place since then stays. */
export async function bringBack(dir: string): Promise<void> {
  const aside = read(dir);
  if (!aside) return;
  for (const f of await replaced(dir, aside)) {
    const abs = path.join(dir, f);
    if (fs.existsSync(abs) && !(isFile(abs) && (await isGits(dir, f)))) continue;
    const { blob, run } = aside.files[f];
    try {
      writeFileAtomic(abs, (await git(dir, ['cat-file', 'blob', blob])).buf!);
      if (run) fs.chmodSync(abs, 0o755);
    } catch (e) {
      // There is a file now where its folder was. The version has it.
      console.error('[git]', (e as Error).message);
    }
  }
}

/** Git stopped while it wrote the files of `target`. The project goes back to its last commit, with its own files. */
export async function goBack(dir: string, before: Before, target: string): Promise<void> {
  const may = await placesOf(dir, target);
  const aside = read(dir)?.files ?? {};
  const own = new Set(before.own);
  const came: string[] = [];
  // Before the files go back, since .gitattributes says how git writes them.
  for (const f of names((await git(dir, LEFT_OUT)).stdout)) {
    if (!may(f) || !isFile(path.join(dir, f)) || (own.has(f) && (!aside[f] || (await hashOf(dir, f, '--no-filters')) === aside[f].blob))) continue;
    if (await isGits(dir, f, target)) came.push(f);
  }
  await git(dir, ['reset', '-q', '--hard'], { check: false });
  const left = new Set(names((await git(dir, LEFT_OUT)).stdout));
  for (const f of came) {
    if (!left.has(f)) continue;
    fs.rmSync(path.join(dir, f), { force: true });
    for (const p of parents(f).reverse()) {
      if (before.folders.has(p) || fs.readdirSync(path.join(dir, p)).length) break;
      fs.rmdirSync(path.join(dir, p));
    }
  }
  await bringBack(dir);
}
