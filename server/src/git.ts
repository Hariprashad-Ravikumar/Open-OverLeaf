import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { mixedText } from '../../shared/encoding.js';
import { mergeFiles } from '../../shared/merge3.js';
import { KeyedMutex } from './mutex.js';
import { endTree, GROUPS } from './sandbox.js';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Author {
  name: string;
  email: string;
}

export interface GitOptions {
  env?: Record<string, string>;
  input?: string | Buffer;
  author?: Author;
  /** Throw on a non-zero exit code. Default true. */
  check?: boolean;
  timeoutMs?: number;
  /** Ends a transfer. For what talks to another machine only, since work on the folder itself should come to its end. */
  signal?: AbortSignal;
  binary?: boolean;
}

export class GitError extends Error {
  constructor(
    message: string,
    public result: GitResult,
    public args: string[],
  ) {
    super(message);
  }
}

const BASE_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
  // Ignore any system or global config that could change behaviour (hooks, signing, pagers).
  GIT_CONFIG_NOSYSTEM: '1',
  // No folders of this server and no programs as a remote. `remoteEnv` lets folders in where the server says so.
  GIT_ALLOW_PROTOCOL: 'http:https:ssh',
};

/** Windows has paths of up to 260 letters unless a program asks for more. */
const LONG = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];

/** Who git signs in as. GitHub takes any name with a token. */
export interface SignIn {
  login: string;
  token: string;
}

/** The setting that gives git an Authorization header for one host. It goes in the environment, which others can't see. */
export function tokenAuth(remoteUrl: string, token: string | null | undefined, login = 'x-access-token'): [string, string][] {
  if (!token || !URL.canParse(remoteUrl)) return [];
  const url = new URL(remoteUrl);
  if (url.protocol !== 'https:') return [];
  const basic = Buffer.from(`${login}:${token}`).toString('base64');
  return [[`http.${url.origin}/.extraheader`, `AUTHORIZATION: basic ${basic}`]];
}

export function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<GitResult & { buf?: Buffer }> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...BASE_ENV, ...(opts.env ?? {}) };
  if (opts.author) {
    env.GIT_AUTHOR_NAME = opts.author.name;
    env.GIT_AUTHOR_EMAIL = opts.author.email;
    env.GIT_COMMITTER_NAME = opts.author.name;
    env.GIT_COMMITTER_EMAIL = opts.author.email;
  }
  // When no global identity exists git refuses to commit; give it a harmless default.
  env.GIT_AUTHOR_NAME ??= 'Open-OverLeaf';
  env.GIT_AUTHOR_EMAIL ??= 'open-overleaf@localhost';
  env.GIT_COMMITTER_NAME ??= env.GIT_AUTHOR_NAME;
  env.GIT_COMMITTER_EMAIL ??= env.GIT_AUTHOR_EMAIL;
  const fullArgs = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'core.quotePath=false', ...LONG, ...args];
  return new Promise((resolve, reject) => {
    // Git starts helpers for a transfer. In a group of their own, all of them can be ended.
    const child = spawn('git', fullArgs, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: GROUPS && !!opts.signal, windowsHide: true });
    // Not by force, so that git takes away its lock files.
    const end = () => endTree(child, 'SIGTERM');
    opts.signal?.addEventListener('abort', end, { once: true });
    if (opts.signal?.aborted) end();
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) timer = setTimeout(() => (opts.signal ? endTree(child) : child.kill('SIGKILL')), opts.timeoutMs);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', end);
      const buf = Buffer.concat(out);
      let text: string | undefined;
      const result = {
        code: code ?? -1,
        // A picture of 40 MB is no text, and turning it into one takes half a second.
        get stdout() {
          return (text ??= buf.toString('utf8'));
        },
        stderr: Buffer.concat(err).toString('utf8'),
        buf,
      };
      if (opts.check !== false && result.code !== 0) {
        reject(new GitError(`git ${args[0]} failed: ${scrubSecrets(result.stderr.trim() || result.stdout.trim())}`, result, args));
      } else resolve(result);
    });
    // Git may end before it has read everything. Its exit code says what was wrong.
    child.stdin.on('error', () => {});
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/** Removes anything that looks like a credential from text we show to users. */
export function scrubSecrets(text: string): string {
  return text
    .replace(/(https?:\/\/)[^/@\s]+@/g, '$1***@')
    .replace(/(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, '$1***')
    .replace(/(glpat-|gldt-|gloas-)[\w.-]+/g, '$1***')
    .replace(/(:\/\/|token[ :=]+)[0-9a-f]{40}\b/gi, '$1***')
    .replace(/(AUTHORIZATION: basic )\S+/gi, '$1***');
}

export async function isRepo(dir: string): Promise<boolean> {
  return fs.existsSync(path.join(dir, '.git'));
}

/** Takes away the locks of a git that was cut off, by a power cut for example. Only while no git is at work there. */
export function unlock(dir: string): void {
  const clear = (at: string, deep: boolean) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      if (e.isDirectory() && deep) clear(path.join(at, e.name), true);
      else if (e.isFile() && e.name.endsWith('.lock')) fs.rmSync(path.join(at, e.name), { force: true });
    }
  };
  const git = path.join(dir, '.git');
  if (!fs.existsSync(git)) return;
  clear(git, false);
  if (fs.existsSync(path.join(git, 'refs'))) clear(path.join(git, 'refs'), true);
}

export async function initRepo(dir: string, branch = 'main'): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  if (!(await isRepo(dir))) {
    await git(dir, ['init', '-q', '-b', branch]);
  }
  await git(dir, ['config', 'core.autocrlf', 'false']);
  // Never create real symlinks from what co-authors push.
  await git(dir, ['config', 'core.symlinks', 'false']);
}

export async function currentBranch(dir: string): Promise<string> {
  const r = await git(dir, ['symbolic-ref', '--short', 'HEAD'], { check: false });
  return r.code === 0 ? r.stdout.trim() : 'main';
}

export async function headSha(dir: string): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'], { check: false });
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function revParse(dir: string, ref: string): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--verify', '-q', ref], { check: false });
  return r.code === 0 ? r.stdout.trim() : null;
}

// ---------------------------------------------------------------------------
// History snapshots. These live on their own ref so they never show up on the
// branch that gets pushed to GitHub, while still giving full project history.
// ---------------------------------------------------------------------------

export const SNAPSHOT_REF = 'refs/open-overleaf/snapshots';

function snapshotIndex(dir: string): string {
  return path.join(dir, '.git', 'ool-snapshot-index');
}

/** What `writeFileAtomic` writes before it gives the file its name. No version should hold one. */
const HALF_SAVED = `.${'[0-9a-f]'.repeat(16)}.tmp`;

/**
 * Stages every file. People go on saving while git reads the folder, so a file that it has just seen can be gone or
 * have other text a moment later, and git stops there. It looks again then. `also` are files that have to be in it even
 * when the project's .gitignore leaves them out.
 */
export async function addAll(dir: string, env?: Record<string, string>, also: string[] = []): Promise<void> {
  const ignored = path.join(dir, '.git', 'info', 'exclude');
  const now = fs.existsSync(ignored) ? fs.readFileSync(ignored, 'utf8') : '';
  if (!now.split('\n').includes(HALF_SAVED)) {
    fs.mkdirSync(path.dirname(ignored), { recursive: true });
    fs.writeFileSync(ignored, `${now}${now && !now.endsWith('\n') ? '\n' : ''}${HALF_SAVED}\n`);
  }
  for (let left = 10; ; left--) {
    try {
      await git(dir, ['add', '-A', '.'], { env });
      const there = also.filter((f) => fs.existsSync(path.join(dir, f)));
      const left = there.length ? (await git(dir, ['check-ignore', '-z', '--stdin'], { env, input: there.join('\0'), check: false })).stdout : '';
      if (left) await git(dir, ['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: left });
      return;
    } catch (e) {
      const moved = e instanceof GitError && /No such file|unable to (stat|index)|short read|failed to insert/i.test(e.message);
      if (!moved || !left) throw e;
      await new Promise((r) => setTimeout(r, 5 * (11 - left)));
    }
  }
}

/** The list of files that versions are made from belongs to one look at a time. */
const looks = new KeyedMutex();

export function writeWorktreeTree(dir: string, also: string[] = []): Promise<string> {
  return looks.get(dir).run(async () => {
    const env = { GIT_INDEX_FILE: snapshotIndex(dir) };
    // A co-author can have put a file into git that .gitignore names. It belongs to the project like the others.
    const known = (await git(dir, ['ls-files', '-c', '-i', '--exclude-standard', '-z'], { check: false })).stdout.split('\0').filter(Boolean);
    await addAll(dir, env, [...new Set([...known, ...also])]);
    return (await git(dir, ['write-tree'], { env })).stdout.trim();
  });
}

/** Records the current files as a snapshot. Returns the snapshot sha, or null when nothing changed. */
export async function snapshot(dir: string, message: string, author: Author, also?: string[]): Promise<string | null> {
  const tree = await writeWorktreeTree(dir, also);
  const prev = await revParse(dir, SNAPSHOT_REF);
  if (prev) {
    const prevTree = (await git(dir, ['rev-parse', `${prev}^{tree}`])).stdout.trim();
    if (prevTree === tree) return null;
  } else {
    const head = await headSha(dir);
    if (head) {
      const headTree = (await git(dir, ['rev-parse', `${head}^{tree}`])).stdout.trim();
      if (headTree === tree) return null;
    }
  }
  return commitTo(dir, tree, message, author);
}

/** Puts a version on top of the others. `at` is its time when that isn't now. */
export async function commitTo(dir: string, tree: string, message: string, author: Author, at?: number): Promise<string> {
  const prev = await revParse(dir, SNAPSHOT_REF);
  // The first snapshot hangs off the current commit, so its diff shows only what changed since then.
  const parent = prev ?? (await headSha(dir));
  const args = ['commit-tree', tree, '-m', message];
  if (parent) args.splice(2, 0, '-p', parent);
  const date = `@${Math.floor((at ?? 0) / 1000)} +0000`;
  const commit = (await git(dir, args, { author, env: at ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {} })).stdout.trim();
  await git(dir, ['update-ref', SNAPSHOT_REF, commit, ...(prev ? [prev] : [])]);
  return commit;
}

export interface HistoryEntry {
  sha: string;
  kind: 'snapshot' | 'commit';
  author: string;
  email: string;
  time: number;
  message: string;
  parent: string | null;
  files: { status: string; path: string }[];
  /** A name someone gave this version. */
  name?: string | null;
}

async function logEntries(dir: string, ref: string, kind: HistoryEntry['kind'], limit: number, exclude?: string): Promise<HistoryEntry[]> {
  if (!(await revParse(dir, ref))) return [];
  const SEP = '\x1e';
  const r = await git(dir, [
    'log',
    `--max-count=${limit}`,
    '--name-status',
    '--no-renames',
    '-m',
    '--first-parent',
    `--format=${SEP}%H%x00%an%x00%ae%x00%at%x00%P%x00%s`,
    ref,
    ...(exclude && (await revParse(dir, exclude)) ? ['--not', exclude] : []),
  ]);
  const entries: HistoryEntry[] = [];
  for (const block of r.stdout.split(SEP)) {
    if (!block.trim()) continue;
    const [header, ...rest] = block.split('\n');
    const [sha, author, email, at, parents, message] = header.split('\0');
    const files = rest
      .filter((l) => l.trim())
      .map((l) => {
        const [status, ...p] = l.split('\t');
        return { status: status.charAt(0), path: p.join('\t') };
      });
    entries.push({ sha, kind, author, email, time: Number(at) * 1000, message, parent: parents.split(' ')[0] || null, files });
  }
  return entries;
}

export async function history(dir: string, limit = 200): Promise<HistoryEntry[]> {
  const [snaps, commits] = await Promise.all([logEntries(dir, SNAPSHOT_REF, 'snapshot', limit, 'HEAD'), logEntries(dir, 'HEAD', 'commit', limit)]);
  return [...snaps, ...commits].sort((a, b) => b.time - a.time).slice(0, limit);
}

/** The last version that was there at some moment. Null when the project is younger. */
export async function versionAt(dir: string, at: number): Promise<string | null> {
  const found = await Promise.all(
    [SNAPSHOT_REF, 'HEAD'].map((ref) =>
      git(dir, ['log', '-1', '--first-parent', '--format=%ct %H', `--before=@${Math.floor(at / 1000)}`, ref], { check: false }),
    ),
  );
  const last = found.flatMap((r) => (r.code === 0 && r.stdout.trim() ? [r.stdout.trim().split(' ')] : [])).sort((a, b) => Number(b[0]) - Number(a[0]))[0];
  return last?.[1] ?? null;
}

/** History entries for specific versions, wherever they are. */
export async function entriesFor(dir: string, shas: string[]): Promise<HistoryEntry[]> {
  const out: HistoryEntry[] = [];
  for (const s of shas) out.push(...(await logEntries(dir, s, 'snapshot', 1).catch(() => [])));
  return out;
}

export async function showFile(dir: string, sha: string, rel: string): Promise<Buffer | null> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error('Bad version id');
  const r = await git(dir, ['show', `${sha}:${rel}`], { check: false });
  return r.code === 0 ? r.buf! : null;
}

export async function listTree(dir: string, sha: string): Promise<string[]> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error('Bad version id');
  const r = await git(dir, ['ls-tree', '-r', '-z', '--name-only', sha]);
  return r.stdout.split('\0').filter(Boolean);
}

/** Which files differ between two versions; `to` may be 'WORKTREE'. */
export async function changedBetween(dir: string, from: string, to: string): Promise<{ status: string; path: string }[]> {
  const r = await git(dir, ['diff', '--no-renames', '--name-status', '-z', from, to === 'WORKTREE' ? await writeWorktreeTree(dir) : to]);
  const parts = r.stdout.split('\0').filter(Boolean);
  return Array.from({ length: parts.length / 2 }, (_, i) => ({ status: parts[2 * i], path: parts[2 * i + 1] }));
}

/** Files that have another name in the newer version, each with the name it had. A file counts as the same when half of it is. */
export async function renamedBetween(dir: string, from: string, to: string): Promise<Map<string, string>> {
  const tree = to === 'WORKTREE' ? await writeWorktreeTree(dir) : to;
  const r = await git(dir, ['diff', '-M', '--diff-filter=R', '--name-status', '-z', from, tree], { check: false });
  const parts = r.stdout.split('\0').filter(Boolean);
  return new Map(Array.from({ length: Math.floor(parts.length / 3) }, (_, i) => [parts[3 * i + 2], parts[3 * i + 1]]));
}

/** Unified diff of one file between two versions; `to` may be 'WORKTREE'. `whole` keeps all lines around the changes. `was` is its name before. */
export async function diffFile(dir: string, from: string | null, to: string, rel: string, whole = false, was = rel): Promise<string> {
  const toTree = to === 'WORKTREE' ? await writeWorktreeTree(dir) : to;
  const fromRef = from ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; // the empty tree
  // Files from Windows lose their second line end with the first edit. That is no change to show.
  const how = ['--no-color', '--ignore-cr-at-eol', was === rel ? '--no-renames' : '-M', ...(whole ? ['-U1000000'] : [])];
  const r = await git(dir, ['diff', ...how, fromRef, toTree, '--', ...new Set([rel, was])], { check: false });
  return mixedText(r.buf!);
}

// ---------------------------------------------------------------------------
// Working tree status and commits for git sync.
// ---------------------------------------------------------------------------

export interface StatusEntry {
  path: string;
  index: string;
  worktree: string;
}

export async function status(dir: string): Promise<StatusEntry[]> {
  const r = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const parts = r.stdout.split('\0');
  const out: StatusEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const x = p[0];
    const y = p[1];
    const file = p.slice(3);
    out.push({ path: file, index: x, worktree: y });
    if (x === 'R' || x === 'C') i++; // skip rename source
  }
  return out;
}

export async function commitAll(dir: string, message: string, author: Author): Promise<string | null> {
  await addAll(dir);
  const staged = await git(dir, ['diff', '--cached', '--quiet'], { check: false });
  const hasHead = !!(await headSha(dir));
  if (staged.code === 0 && hasHead) return null;
  await git(dir, ['commit', '-q', '--allow-empty-message', '-m', message], { author });
  return headSha(dir);
}

export const merging = (dir: string): boolean => fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'));
export async function mergeInProgress(dir: string): Promise<boolean> {
  return merging(dir);
}

/** The files that a merge has changed or can't decide, up to now. */
export async function touchedByMerge(dir: string): Promise<string[]> {
  return (await git(dir, ['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD'], { check: false })).stdout.split('\0').filter(Boolean);
}

/**
 * Takes a merge back. Git refuses to when somebody has changed a file since that the merge had changed too. So these files go
 * back first, and what was written in them is put on the text from before the merge: the answer has their new contents, where
 * both fit together. `after` runs when the merge is gone.
 */
export async function abortMerge(dir: string, after?: () => Promise<void>): Promise<Map<string, Uint8Array>> {
  const names = async (...args: string[]) => (await git(dir, ['diff', '--name-only', '--no-renames', '-z', ...args])).stdout.split('\0').filter(Boolean);
  const conflicts = new Set(await conflictedFiles(dir));
  const merged = new Set(await touchedByMerge(dir));
  const written = (await names()).filter((f) => merged.has(f) && !conflicts.has(f));
  const was = new Map<string, [merged: Buffer, now: Buffer | null]>();
  for (const f of written) {
    const abs = path.join(dir, f);
    was.set(f, [(await git(dir, ['cat-file', 'blob', `:0:${f}`])).buf!, fs.existsSync(abs) ? fs.readFileSync(abs) : null]);
    await git(dir, ['checkout-index', '-f', '-u', '--', f]);
  }
  // Somebody made a file again that the merge had deleted. The version that was saved before this has it.
  for (const f of await names('--cached', '--diff-filter=D', 'HEAD')) fs.rmSync(path.join(dir, f), { force: true, recursive: true });
  await git(dir, ['merge', '--abort']);
  await after?.();
  const out = new Map<string, Uint8Array>();
  for (const [f, [base, now]] of was) {
    const abs = path.join(dir, f);
    const text = now && fs.existsSync(abs) ? mergeFiles(fs.readFileSync(abs), base, now) : null;
    if (text) out.set(f, text);
  }
  return out;
}

export async function conflictedFiles(dir: string): Promise<string[]> {
  const r = await git(dir, ['diff', '--name-only', '--diff-filter=U', '-z'], { check: false });
  return r.stdout.split('\0').filter(Boolean);
}

export async function setRemote(dir: string, url: string): Promise<void> {
  const has = await git(dir, ['config', '--get', 'remote.origin.url'], { check: false });
  if (has.stdout.trim() === url) return;
  if (has.code === 0) await git(dir, ['remote', 'set-url', 'origin', url]);
  else await git(dir, ['remote', 'add', 'origin', url]);
}

export async function removeRemote(dir: string): Promise<void> {
  await git(dir, ['remote', 'remove', 'origin'], { check: false });
}
