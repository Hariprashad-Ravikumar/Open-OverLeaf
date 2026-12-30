import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Gives a file the name of another one, in its place. Windows refuses that for as long as some program has the other one
 * open, such as TeX or a virus scanner. That is over in a moment, so it is tried again for a fifth of a second.
 */
function replace(from: string, to: string): void {
  for (let wait = 5; ; wait *= 2) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      const held = ['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '');
      if (process.platform !== 'win32' || !held || wait > 100 || fs.statSync(to, { throwIfNoEntry: false })?.isDirectory()) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Without the name of the file in it, because that may be as long as a name can be.
  const tmp = path.join(path.dirname(file), `.${crypto.randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, data);
    replace(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Why the disk refused, in words for the person whose text it is about. Null when it was something else. */
export function diskTrouble(e: unknown): string | null {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'the disk of the server is full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'the server may not write to its folder';
  return (e as NodeJS.ErrnoException | null)?.syscall ? `the server could not write it (${code})` : null;
}

export interface TreeEntry {
  path: string;
  type: 'file' | 'dir';
  size: number;
  mtime: number;
}

/** Lists a project folder, skipping .git and temp files. */
export function walk(root: string): TreeEntry[] {
  const out: TreeEntry[] = [];
  const visit = (dir: string, prefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.git') continue;
      if (e.name.startsWith('.') && e.name.endsWith('.tmp')) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        const st = fs.statSync(abs);
        out.push({ path: rel, type: 'dir', size: 0, mtime: st.mtimeMs });
        visit(abs, rel);
      } else if (e.isFile()) {
        const st = fs.statSync(abs);
        out.push({ path: rel, type: 'file', size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  visit(root, '');
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function rmrf(p: string): void {
  fs.rmSync(p, { recursive: true, force: true });
}
