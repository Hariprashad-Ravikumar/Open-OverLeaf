import fs from 'node:fs';
import { directAddress, nameFrom, type LinkedFile } from '../../shared/linked.js';
import type { Config } from './config.js';
import type { DB, UserRow } from './db.js';
import { fetchPublic } from './net.js';
import { cleanRelPath, resolveInside } from './paths.js';
import { newId } from './security.js';
import { HttpError, type Workspace } from './service.js';

interface Row {
  id: string;
  project_id: string;
  user_id: string;
  path: string;
  kind: 'url' | 'project';
  /** Sealed: an address can hold a key. */
  config: string;
  last_at: number | null;
  last_error: string | null;
}

type Origin = { url: string } | { project: string; file: string };

/** Files copied from a web address or another project, with where they came from. */
export class LinkedFiles {
  constructor(
    private config: Config,
    private db: DB,
    private core: Workspace,
  ) {}

  private origin(r: Row): Origin {
    return JSON.parse(this.core.secrets.open(r.config));
  }

  list(projectId: string, user: UserRow): LinkedFile[] {
    const rows = this.db.prepare('SELECT * FROM file_sources WHERE project_id = ? ORDER BY path').all(projectId) as unknown as Row[];
    return rows.map((r) => {
      const from = this.origin(r);
      const base = { id: r.id, path: r.path, kind: r.kind, lastAt: r.last_at, error: r.last_error, newer: false, mine: true };
      if ('url' in from) return { ...base, label: [new URL(from.url).host, nameFrom(from.url)].filter(Boolean).join(', ') };
      // The name of a project is news to someone who can't open it.
      if (!this.core.role(from.project, user.id)) return { ...base, mine: false, error: null, label: 'another project' };
      return { ...base, label: `${this.core.project(from.project).name}, ${from.file}`, newer: this.changedAt(from) > (r.last_at ?? 0) };
    });
  }

  private changedAt(from: { project: string; file: string }): number {
    try {
      return Math.floor(fs.statSync(resolveInside(this.core.dir(from.project), from.file)).mtimeMs);
    } catch {
      return 0;
    }
  }

  async add(projectId: string, user: UserRow, body: Record<string, unknown>): Promise<LinkedFile[]> {
    const path = cleanRelPath(body.path);
    if (fs.existsSync(resolveInside(this.core.dir(projectId), path)))
      throw new HttpError(409, `There is already something called ${path} in this project. Choose another name.`);
    let from: Origin;
    if (body.kind === 'project') {
      from = { project: String(body.project ?? ''), file: cleanRelPath(body.file) };
      if (from.project === projectId) throw new HttpError(400, 'That file is already in this project');
      this.core.require(from.project, user, 'read');
    } else {
      const url = directAddress(String(body.url ?? ''));
      if (!/^https?:\/\/[^/]/i.test(url)) throw new HttpError(400, 'Paste a full address that starts with https://');
      from = { url };
    }
    const at = Date.now();
    const data = await this.get(from, user);
    this.sharedToo(projectId, from);
    await this.core.free(projectId);
    this.core.fill(projectId, user, path, data);
    // A sync or an older version can take a file away without a word to its link.
    this.db.prepare('DELETE FROM file_sources WHERE project_id = ? AND path = ?').run(projectId, path);
    this.db
      .prepare('INSERT INTO file_sources (id, project_id, user_id, path, kind, config, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId(9), projectId, user.id, path, 'url' in from ? 'url' : 'project', this.core.secrets.seal(JSON.stringify(from)), at);
    this.core.linksChanged(projectId);
    return this.list(projectId, user);
  }

  /** Whoever asks needs access to the other project now, whatever they had when the file was first copied. */
  async refresh(projectId: string, user: UserRow, id: string): Promise<LinkedFile[]> {
    const r = this.db.prepare('SELECT * FROM file_sources WHERE project_id = ? AND id = ?').get(projectId, id) as unknown as Row | undefined;
    if (!r) throw new HttpError(404, 'That file is no longer linked');
    const from = this.origin(r);
    if ('project' in from && !this.core.role(from.project, user.id))
      throw new HttpError(403, `You cannot open the project ${r.path} comes from. Ask ${this.core.user(r.user_id)?.name || 'its owner'} to fetch it again.`);
    const at = Date.now();
    try {
      const data = await this.get(from, user);
      this.sharedToo(projectId, from);
      await this.core.takeSnapshot(projectId, `Before fetching ${r.path} again`);
      await this.core.free(projectId);
      // The file may have been moved or deleted while the other server answered.
      const now = this.db.prepare('SELECT path FROM file_sources WHERE id = ?').get(id) as { path: string } | undefined;
      if (now) this.core.fill(projectId, user, now.path, data);
      this.db.prepare('UPDATE file_sources SET last_at = ?, last_error = NULL WHERE id = ?').run(at, id);
    } catch (e) {
      this.db.prepare('UPDATE file_sources SET last_error = ? WHERE id = ?').run((e as Error).message, id);
      throw e;
    }
    this.core.linksChanged(projectId);
    return this.list(projectId, user);
  }

  /** What others may have written stays that, in whatever project it is. */
  private sharedToo(projectId: string, from: Origin) {
    if ('project' in from && this.core.project(from.project).was_shared) this.db.prepare('UPDATE projects SET was_shared = 1 WHERE id = ?').run(projectId);
  }

  /** The file stays and can be edited from now on. */
  unlink(projectId: string, user: UserRow, id: string): LinkedFile[] {
    this.db.prepare('DELETE FROM file_sources WHERE project_id = ? AND id = ?').run(projectId, id);
    this.core.linksChanged(projectId);
    return this.list(projectId, user);
  }

  private async get(from: Origin, user: UserRow): Promise<Buffer> {
    if ('url' in from) return this.download(from.url);
    this.core.require(from.project, user, 'read');
    try {
      return fs.readFileSync(this.core.readRaw(from.project, from.file).abs);
    } catch {
      throw new HttpError(404, `${from.file} is no longer in ${this.core.project(from.project).name}`);
    }
  }

  private async download(url: string): Promise<Buffer> {
    let r: Awaited<ReturnType<typeof fetchPublic>>;
    try {
      r = await fetchPublic(url, { allowPrivate: this.config.privateUrls, maxBytes: this.config.maxUpload, timeoutMs: 60_000 });
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code === 'ENOTFOUND' ? 'There is no website with that name' : (e as Error).message;
      throw new HttpError(400, `The file did not come. ${why.replace(/\.$/, '')}.`);
    }
    if (r.status === 404 || r.status === 410) throw new HttpError(400, 'There is nothing at that address. Check it in your browser.');
    if (r.status === 401 || r.status === 403) throw new HttpError(400, 'That address needs a sign-in, so the server cannot fetch it.');
    if (r.status !== 200) throw new HttpError(502, `The website answered with an error (${r.status}). Try again later.`);
    if (!r.data.length) throw new HttpError(400, 'The file at that address is empty');
    if (/^text\/html/i.test(r.headers['content-type'] ?? '') && !/\.html?$/i.test(nameFrom(url)))
      throw new HttpError(400, 'That address shows a web page about the file. Look there for a link that says Raw or Download, and copy that.');
    return r.data;
  }
}
