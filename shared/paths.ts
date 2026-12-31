export class PathError extends Error {
  status = 400;
}

const utf8 = new TextEncoder();

/** Files Open-OverLeaf never shows or lets a user touch inside a project folder. */
export function isHiddenName(name: string): boolean {
  // Disks of Macs and Windows machines find the same folder under other spellings of it.
  const bare = name.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').toLowerCase();
  return /^(\.git|git~\d+)[. ]*(:.*)?$/.test(bare);
}

/**
 * What a git host runs by itself once it is pushed there, such as the workflows of GitHub, with whatever the owner of the
 * repository lets them reach. Somebody without an account may not change these.
 */
function runsOnHost(rel: string): boolean {
  const first = rel.split('/', 1)[0].replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '');
  return /^\.(github|gitlab|gitea|forgejo|(gitlab-ci|woodpecker)(\.ya?ml)?)[. ]*(:.*)?$/i.test(first);
}

/**
 * What programs on the disk of whoever works on the files read as settings, with commands in them: latexmk, editors and shells.
 * A project reaches a disk through a synced folder or git.
 */
function runsOnDisk(rel: string): boolean {
  return rel
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .split('/')
    .some((part) => /^(\.?latexmkrc|\.(vscode|idea|devcontainer|envrc|exrc|n?vimrc|nvim\.lua|dir-locals(-2)?\.el))[. ]*(:.*)?$/i.test(part));
}

/** Files that something runs by itself, outside this app. They stay with people who are known. */
export const runsElsewhere = (rel: string) => runsOnHost(rel) || runsOnDisk(rel);

export const NOT_FOR_GUESTS = 'Other programs can run what is in this file, so changing it needs an account on this server.';

/**
 * Turns a user-supplied project path into a clean relative POSIX path, or throws.
 * Rejects absolute paths, '..', empty segments, NUL bytes and anything inside .git.
 */
export function cleanRelPath(input: unknown): string {
  if (typeof input !== 'string') throw new PathError('Path must be a string');
  const raw = input.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!raw) throw new PathError('Path is empty');
  if (raw.includes('\0')) throw new PathError('Invalid character in path');
  const parts = raw.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new PathError(`Invalid path: ${input}`);
    // Disks count bytes, and letters outside English take two or more.
    if (part.length > 255 || utf8.encode(part).length > 255) throw new PathError('That name is too long. Choose a shorter one.');
  }
  if (parts.some(isHiddenName)) throw new PathError('That path is reserved');
  return parts.join('/');
}

const TEXT_EXT = new Set([
  'tex',
  'sty',
  'cls',
  'bib',
  'bst',
  'bbx',
  'cbx',
  'lbx',
  'dtx',
  'ins',
  'ltx',
  'txt',
  'md',
  'markdown',
  'cfg',
  'def',
  'clo',
  'fd',
  'tikz',
  'pgf',
  'csv',
  'tsv',
  'dat',
  'json',
  'yaml',
  'yml',
  'xml',
  'svg',
  'py',
  'r',
  'm',
  'jl',
  'lua',
  'sh',
  'gitignore',
  'latexmkrc',
  'rnw',
  'rtex',
  'asy',
  'gp',
  'gnuplot',
  'bbl',
  'glo',
  'ist',
  'xdy',
  'mf',
  'html',
  'css',
  'js',
  'toml',
  'ini',
  'log',
]);

export function isTextPath(rel: string): boolean {
  const base = rel.split('/').pop() ?? rel;
  if (base === 'latexmkrc' || base === '.latexmkrc' || base === 'Makefile' || base === '.gitignore' || base === 'README') return true;
  const dot = base.lastIndexOf('.');
  if (dot < 0) return false;
  return TEXT_EXT.has(base.slice(dot + 1).toLowerCase());
}
