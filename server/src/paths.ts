import path from 'node:path';
import fs from 'node:fs';

export class PathError extends Error {
  status = 400;
}

/** Files Open-OverLeaf never shows or lets a user touch inside a project folder. */
export function isHiddenName(name: string): boolean {
  return name === '.git';
}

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
    if (part.length > 255) throw new PathError('Path segment too long');
  }
  if (isHiddenName(parts[0])) throw new PathError('That path is reserved');
  return parts.join('/');
}

/** Resolves a relative path inside root and checks no symlink escapes the root. */
export function resolveInside(root: string, rel: string): string {
  const clean = cleanRelPath(rel);
  const abs = path.resolve(root, clean);
  const rootResolved = path.resolve(root);
  if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) throw new PathError('Path escapes project');
  // Walk existing ancestors and refuse symlinks, so a symlink committed by a co-author
  // cannot point the editor at files outside the project.
  let cur = rootResolved;
  for (const part of clean.split('/')) {
    cur = path.join(cur, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      break;
    }
    if (st.isSymbolicLink()) throw new PathError('Symbolic links are not supported');
  }
  return abs;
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
