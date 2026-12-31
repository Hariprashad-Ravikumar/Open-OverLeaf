import path from 'node:path';
import fs from 'node:fs';
import { cleanRelPath, PathError } from '../../shared/paths.js';

export * from '../../shared/paths.js';

/** Names that mean something else on Windows: a device like AUX, or a second stream in a file after a colon. */
const NOT_ON_WINDOWS = /[<>:"|?*\u0000-\u001f]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** The part of a path that Windows can't take as the name of a file, if there is one. */
export const notOnWindows = (rel: string): string | null => rel.split('/').find((part) => NOT_ON_WINDOWS.test(part)) ?? null;

/** The same path with names that Windows takes. */
export const forWindows = (rel: string): string =>
  rel
    .split('/')
    .map((part) => {
      const name = part.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '_');
      return notOnWindows(name) ? `_${name}` : name;
    })
    .join('/');

/** Resolves a relative path inside root and checks no symlink escapes the root. */
export function resolveInside(root: string, rel: string): string {
  const clean = cleanRelPath(rel);
  const bad = process.platform === 'win32' && notOnWindows(clean);
  if (bad) throw new PathError(`Windows can't have a file or folder called ${bad}. Choose another name.`);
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
