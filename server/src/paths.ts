import path from 'node:path';
import fs from 'node:fs';
import { cleanRelPath, PathError } from '../../shared/paths.js';

export * from '../../shared/paths.js';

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
