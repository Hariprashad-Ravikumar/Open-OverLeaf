import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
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
