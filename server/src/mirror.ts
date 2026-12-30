import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DB, ProjectRow } from './db.js';
import { rmrf, walk, writeFileAtomic } from './fsutil.js';
import { git } from './git.js';
import { cleanRelPath, isTextPath, resolveInside } from './paths.js';
import type { Workspace } from './service.js';

/**
 * Two-way sync between projects and ordinary folders on the server's disk. Point it at a folder
 * that Dropbox, Nextcloud, Syncthing or iCloud already syncs, or open the files in any editor.
 *
 * It remembers what both sides last agreed on. A file changed on one side is copied to the other;
 * a text file changed on both is merged; when the merge fails, both versions are kept.
 */
const hash = (b: Uint8Array | string) => crypto.createHash('sha1').update(b).digest('hex');

/** Left behind by editors, sync apps and local TeX runs. Never brought into a project. */
const JUNK =
  /(^|\/)(\.DS_Store|\.dropbox.*|\.stfolder.*|\.stversions.*|\.sync.*|desktop\.ini|Thumbs\.db|~\$.*|.*~|.*\.swp|.*\.tmp|.*\.(aux|bbl|bcf|blg|fdb_latexmk|fls|lof|log|lot|nav|out|run\.xml|snm|synctex\.gz|toc|vrb|xdv))$/i;

type Base = Record<string, string>;

export class FolderSync {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private seen = new Map<string, { stamp: string; hash: string }>();

  constructor(
    readonly root: string | null,
    private db: DB,
    private core: Workspace,
  ) {
    if (!root) return;
    fs.mkdirSync(root, { recursive: true });
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  folder(p: ProjectRow): string | null {
    return this.root && p.sync_folder ? path.join(this.root, p.sync_folder) : null;
  }

  enable(projectId: string) {
    if (!this.root) return;
    const p = this.core.project(projectId);
    if (p.sync_folder) return;
    const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/^[. ]+|[. ]+$/g, '') || 'project';
    const owner = this.core.user(p.owner_id)?.username ?? 'someone';
    const parent = this.core.config.singleUser ? '' : `${safe(owner)}/`;
    let name = parent + safe(p.name);
    for (let n = 2; this.db.prepare('SELECT 1 FROM projects WHERE sync_folder = ?').get(name) || fs.existsSync(path.join(this.root, name)); n++)
      name = `${parent}${safe(p.name)} (${n})`;
    this.db.prepare('UPDATE projects SET sync_folder = ? WHERE id = ?').run(name, projectId);
    rmrf(this.baseDir(projectId));
  }

  /** Stops syncing. The folder stays where it is. */
  disable(projectId: string) {
    this.db.prepare('UPDATE projects SET sync_folder = NULL WHERE id = ?').run(projectId);
    rmrf(this.baseDir(projectId));
  }

  async tick() {
    if (this.busy || !this.root) return;
    this.busy = true;
    try {
      for (const p of this.db.prepare('SELECT * FROM projects WHERE sync_folder IS NOT NULL AND trashed = 0').all() as unknown as ProjectRow[]) {
        await this.sync(p.id).catch((e) => console.error(`[folder sync] ${p.name}:`, (e as Error).message));
      }
    } finally {
      this.busy = false;
    }
  }

  private baseDir(projectId: string) {
    return path.join(this.core.stateDir(projectId), 'folder-sync');
  }

  private hashes(root: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const e of walk(root)) {
      if (e.type !== 'file') continue;
      const abs = path.join(root, e.path);
      const stamp = `${e.mtime}:${e.size}`;
      const known = this.seen.get(abs);
      if (known?.stamp === stamp) {
        out.set(e.path, known.hash);
        continue;
      }
      try {
        const h = hash(fs.readFileSync(abs));
        // A file touched a moment ago may still be changing within the same timestamp.
        if (Date.now() - e.mtime > 1500) this.seen.set(abs, { stamp, hash: h });
        out.set(e.path, h);
      } catch {
        /* vanished meanwhile */
      }
    }
    return out;
  }

  async sync(projectId: string): Promise<{ in: string[]; out: string[]; conflicts: string[] }> {
    const p = this.core.project(projectId);
    const folder = this.folder(p);
    const done = { in: [] as string[], out: [] as string[], conflicts: [] as string[] };
    if (!folder) return done;
    const dir = this.core.dir(projectId);
    const user = this.core.user(p.owner_id)!;
    const baseFile = path.join(this.baseDir(projectId), 'base.json');
    const baseText = (rel: string) => path.join(this.baseDir(projectId), 'files', rel);
    let base: Base = {};
    try {
      base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
    } catch {
      /* first run */
    }
    // A folder that disappeared (an unplugged disk, a sync app signed out) is written again, not taken as "everything was deleted".
    if (!fs.existsSync(folder)) {
      base = {};
      fs.mkdirSync(folder, { recursive: true });
    }
    // Git or a restore may be at work in the project. The next round comes in two seconds.
    if (!(await this.core.saved(projectId, 500))) return done;
    const ours = this.hashes(dir);
    const theirs = this.hashes(folder);
    const paths = new Set([...ours.keys(), ...theirs.keys(), ...Object.keys(base)]);
    let changed = false;

    const agree = (rel: string, data: Buffer | null) => {
      changed = true;
      if (!data) {
        delete base[rel];
        fs.rmSync(baseText(rel), { force: true });
        return;
      }
      base[rel] = hash(data);
      if (isTextPath(rel) && data.length < 4_000_000) writeFileAtomic(baseText(rel), data);
    };
    const toFolder = (rel: string, data: Buffer) => writeFileAtomic(resolveInside(folder, rel), data);
    /** `from` is what the project had, by its hash. Merging takes a moment, and people go on typing. */
    const incoming: { rel: string; data: Buffer | null; from?: string; merged?: boolean }[] = [];

    for (const rel of paths) {
      const a = ours.get(rel);
      const b = theirs.get(rel);
      const was = base[rel];
      if (a === b) {
        if (a !== was) agree(rel, a ? fs.readFileSync(path.join(dir, rel)) : null);
        continue;
      }
      if (b === was) {
        // Changed here.
        if (a) {
          const data = fs.readFileSync(path.join(dir, rel));
          toFolder(rel, data);
          agree(rel, data);
        } else {
          fs.rmSync(resolveInside(folder, rel), { force: true });
          agree(rel, null);
        }
        done.out.push(rel);
      } else if (a === was) {
        // Changed in the folder.
        if (!a && JUNK.test(rel)) continue;
        try {
          if (cleanRelPath(rel) !== rel) continue;
        } catch {
          continue;
        }
        const data = b ? fs.readFileSync(path.join(folder, rel)) : null;
        if (data && data.length > this.core.config.maxUpload) continue;
        incoming.push({ rel, data, from: a });
      } else if (!a || !b) {
        // Deleted on one side and edited on the other: the edit wins.
        const data = fs.readFileSync(path.join(a ? dir : folder, rel));
        if (a) {
          toFolder(rel, data);
          agree(rel, data);
        } else incoming.push({ rel, data });
      } else {
        const mine = fs.readFileSync(path.join(dir, rel));
        const other = fs.readFileSync(path.join(folder, rel));
        const merged = isTextPath(rel) && fs.existsSync(baseText(rel)) ? await merge3(this.baseDir(projectId), mine, baseText(rel), other) : null;
        if (merged) incoming.push({ rel, data: merged, from: hash(mine), merged: true });
        else {
          const copy = conflictName(rel);
          incoming.push({ rel: copy, data: other });
          toFolder(copy, other);
          toFolder(rel, mine);
          agree(rel, mine);
          done.conflicts.push(copy);
        }
      }
    }
    if (incoming.length) {
      if (incoming.some((f) => !f.data)) await this.core.takeSnapshot(projectId, 'Before changes from the synced folder');
      const ready = (await this.core.saved(projectId, 500)) ? incoming : [];
      for (const { rel, data, from, merged } of ready) {
        this.core.docs.flushProject(projectId);
        // Someone typed meanwhile. Both sides stay as they are, and the next round starts from there.
        if (hashOf(path.join(dir, rel)) !== from) continue;
        if (data) this.core.fill(projectId, user, rel, data);
        else if (from) this.core.remove(projectId, user, rel);
        if (data && merged) toFolder(rel, data);
        agree(rel, data);
        done.in.push(rel);
      }
      if (done.conflicts.length)
        this.core.events.emit(projectId, { type: 'notice', text: `Folder sync saved the folder's version as ${done.conflicts.join(', ')}` });
    }
    if (changed) writeFileAtomic(baseFile, JSON.stringify(base));
    return done;
  }
}

function hashOf(file: string): string | undefined {
  try {
    return hash(fs.readFileSync(file));
  } catch {
    return undefined;
  }
}

async function merge3(tmp: string, ours: Buffer, baseFile: string, theirs: Buffer): Promise<Buffer | null> {
  // The first edit here gives a file from Windows other line ends, and then every line of it would count as changed.
  const all = [ours, fs.readFileSync(baseFile), theirs];
  const windows = all.map((b) => b.includes('\r\n'));
  const texts = windows.includes(true) && windows.includes(false) ? all.map((b) => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')) : all;
  const files = ['ours.tmp', 'base.tmp', 'theirs.tmp'].map((f) => path.join(tmp, f));
  try {
    for (const [i, f] of files.entries()) fs.writeFileSync(f, texts[i]);
    const r = await git(tmp, ['merge-file', '-p', '-q', ...files], { check: false });
    return r.code === 0 ? r.buf! : null;
  } finally {
    for (const f of files) fs.rmSync(f, { force: true });
  }
}

function conflictName(rel: string): string {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const dot = rel.lastIndexOf('.');
  const cut = dot > rel.lastIndexOf('/') + 1 ? dot : rel.length;
  return `${rel.slice(0, cut)} (from folder ${stamp})${rel.slice(cut)}`;
}
