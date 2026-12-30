import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync, strToU8 } from 'fflate';
import type { Config } from './config.js';
import type { DB, ProjectRow, Role, UserRow } from './db.js';
import { checkSubmission, stripComments, type SubmissionReport } from '../../shared/submit.js';
import { finder, MAX_HITS, placeHits, type SearchHit, type SearchQuery } from './search.js';
import { DocManager } from './collab.js';
import { EventHub } from './events.js';
import { KeyedMutex } from './mutex.js';
import { newId, SecretBox } from './security.js';
import { cleanRelPath, isTextPath, resolveInside } from './paths.js';
import { rmrf, walk, writeFileAtomic, type TreeEntry } from './fsutil.js';
import * as G from './git.js';
import {
  compile,
  ENGINES,
  filesRead,
  outputBase,
  resolveInput,
  servedDir,
  synctexBackward,
  synctexForward,
  type CompileResult,
  type Engine,
} from './compile.js';
import { setupSandbox } from './sandbox.js';
import { FolderSync } from './mirror.js';
import { parseBib, toCitation, type Citation } from '../../shared/bibtex.js';
import { isGitHubUrl, normalizeRemote, repoWebUrl } from './github.js';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
/** Templates sit next to the server in both dev (server/src) and build (dist/server). */
export function templatesDir(): string {
  for (const p of [path.resolve(here, '../../templates'), path.resolve(here, '../templates'), path.resolve(process.cwd(), 'templates')]) {
    if (fs.existsSync(p)) return p;
  }
  return path.resolve(here, '../../templates');
}

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  main: string;
}

export function listTemplates(): TemplateInfo[] {
  const dir = templatesDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, d.name, 'template.json'), 'utf8'));
        return { id: d.name, name: meta.name, description: meta.description, main: meta.main ?? 'main.tex', order: meta.order ?? 99 };
      } catch {
        return null;
      }
    })
    .filter((t): t is TemplateInfo & { order: number } => !!t)
    .sort((a, b) => a.order - b.order)
    .map(({ order: _order, ...t }) => t);
}

export interface SyncSummary {
  state: 'ok' | 'conflict' | 'nothing';
  committed: string | null;
  pulled: number;
  pushed: boolean;
  conflicts: string[];
  message: string;
}

interface Activity {
  users: Map<string, string>; // id -> name
  lastEdit: number;
}

export class Workspace {
  readonly docs: DocManager;
  readonly events = new EventHub();
  readonly locks = new KeyedMutex();
  readonly secrets: SecretBox;
  readonly folders: FolderSync;
  /** Whether each compile is confined to its own project. */
  readonly sandboxed: boolean;
  private gitBusy = new Set<string>();
  private compiles = new Map<string, { running: Promise<CompileResult>; again: boolean; controller: AbortController; file: string | null }>();
  private lastCompile = new Map<string, CompileResult>();
  private activity = new Map<string, Activity>();
  private lastSnapshot = new Map<string, number>();
  private compileSlots = Math.max(1, Math.floor(os.cpus().length / 2));
  private compileActive = 0;
  private compileWaiters: (() => void)[] = [];
  private timers: NodeJS.Timeout[] = [];

  constructor(
    readonly config: Config,
    readonly db: DB,
  ) {
    fs.mkdirSync(path.join(config.dataDir, 'projects'), { recursive: true });
    this.secrets = new SecretBox(config.dataDir);
    this.docs = new DocManager({
      projectDir: (id) => this.dir(id),
      stateDir: (id) => this.stateDir(id),
      onEdit: (projectId, userId) => this.noteEdit(projectId, userId),
      writesPaused: (id) => this.gitBusy.has(id),
    });
    this.sandboxed = setupSandbox(config.dataDir, config.sandbox === 'off');
    this.folders = new FolderSync(config.syncDir, db, this);
    this.timers.push(setInterval(() => void this.snapshotTick(), 30_000));
    this.timers.push(setInterval(() => this.docs.sweep(), 10 * 60_000));
  }

  async shutdown() {
    for (const t of this.timers) clearInterval(t);
    for (const c of this.compiles.values()) c.controller.abort();
    this.folders.stop();
    for (const id of this.activity.keys()) await this.takeSnapshot(id, 'Edits before shutdown').catch(() => {});
    this.docs.shutdown();
  }

  // ---------------------------------------------------------------- paths
  dir(id: string) {
    return path.join(this.config.dataDir, 'projects', id);
  }
  stateDir(id: string) {
    return path.join(this.config.dataDir, 'state', id);
  }
  buildDir(id: string) {
    return path.join(this.config.dataDir, 'builds', id);
  }

  // ---------------------------------------------------------------- users
  user(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined;
  }

  authorFor(user: UserRow): G.Author {
    return { name: user.name || user.username, email: user.email || `${user.username}@users.noreply.open-overleaf.local` };
  }

  githubToken(user: UserRow): string | null {
    if (!user.github_token) return null;
    try {
      return this.secrets.open(user.github_token);
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- access
  project(id: string): ProjectRow {
    const p = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as unknown as ProjectRow | undefined;
    if (!p) throw new HttpError(404, 'Project not found');
    return p;
  }

  role(projectId: string, userId: string): Role | null {
    const r = this.db.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?').get(projectId, userId) as unknown as { role: Role } | undefined;
    return r?.role ?? null;
  }

  require(projectId: string, user: UserRow, need: 'read' | 'write' | 'own'): { project: ProjectRow; role: Role } {
    const project = this.project(projectId);
    const role = this.role(projectId, user.id);
    if (!role) throw new HttpError(404, 'Project not found');
    if (need === 'write' && role === 'viewer') throw new HttpError(403, 'You have read-only access to this project');
    if (need === 'write' && role === 'reviewer') throw new HttpError(403, 'Reviewers can comment and suggest changes, but not do this');
    if (need === 'own' && role !== 'owner') throw new HttpError(403, 'Only the owner can do that');
    return { project, role };
  }

  listProjects(user: UserRow) {
    const rows = this.db
      .prepare(
        `SELECT p.*, m.role, u.name AS owner_name FROM projects p
         JOIN members m ON m.project_id = p.id AND m.user_id = ?
         JOIN users u ON u.id = p.owner_id
         ORDER BY p.updated_at DESC`,
      )
      .all(user.id) as unknown as (ProjectRow & { role: Role; owner_name: string })[];
    const tags = new Map<string, string[]>();
    for (const t of this.db.prepare('SELECT project_id, tag FROM project_tags WHERE user_id = ? ORDER BY tag').all(user.id) as {
      project_id: string;
      tag: string;
    }[])
      tags.set(t.project_id, [...(tags.get(t.project_id) ?? []), t.tag]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      owner: r.owner_name,
      updatedAt: r.updated_at,
      createdAt: r.created_at,
      trashed: !!r.trashed,
      remote: r.remote_url ? (repoWebUrl(r.remote_url) ?? r.remote_url) : null,
      online: this.events.online(r.id).length,
      thumb: this.thumbTime(r.id),
      tags: tags.get(r.id) ?? [],
    }));
  }

  /** Someone's own tags for a project. */
  setTags(projectId: string, user: UserRow, tags: unknown) {
    const list = [...new Set((Array.isArray(tags) ? tags : []).map((t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40)))].filter(Boolean).slice(0, 20);
    this.db.prepare('DELETE FROM project_tags WHERE project_id = ? AND user_id = ?').run(projectId, user.id);
    const add = this.db.prepare('INSERT INTO project_tags (user_id, project_id, tag) VALUES (?, ?, ?)');
    for (const t of list) add.run(user.id, projectId, t);
    return list.sort();
  }

  // ---------------------------------------------------------------- the picture of the first page
  private thumbFile(projectId: string) {
    return path.join(this.stateDir(projectId), 'thumb');
  }

  private thumbTime(projectId: string): number | null {
    const at = fs.statSync(this.thumbFile(projectId), { throwIfNoEntry: false })?.mtimeMs;
    return at ? Math.round(at) : null;
  }

  thumb(projectId: string): { data: Buffer; type: string } | null {
    const file = this.thumbFile(projectId);
    if (!fs.existsSync(file)) return null;
    const data = fs.readFileSync(file);
    return { data, type: imageType(data)! };
  }

  setThumb(projectId: string, data: Buffer) {
    if (data.length > 300_000) throw new HttpError(413, 'That picture is too big');
    if (!imageType(data)) throw new HttpError(400, 'Send a PNG or WebP picture');
    writeFileAtomic(this.thumbFile(projectId), data);
  }

  touch(projectId: string) {
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(Date.now(), projectId);
  }

  // ---------------------------------------------------------------- create / import
  private insertProject(owner: UserRow, name: string, mainFile: string): ProjectRow {
    const id = newId(9);
    const now = Date.now();
    this.db
      .prepare('INSERT INTO projects (id, name, owner_id, created_at, updated_at, main_file, compiler) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name.trim().slice(0, 150) || 'Untitled', owner.id, now, now, mainFile, 'pdflatex');
    this.db.prepare('INSERT INTO members (project_id, user_id, role) VALUES (?, ?, ?)').run(id, owner.id, 'owner');
    return this.project(id);
  }

  async createProject(owner: UserRow, name: string, templateId = 'blank'): Promise<ProjectRow> {
    const tdir = path.join(templatesDir(), templateId);
    if (!/^[\w-]+$/.test(templateId) || !fs.existsSync(tdir)) throw new HttpError(400, 'Unknown template');
    const meta = JSON.parse(fs.readFileSync(path.join(tdir, 'template.json'), 'utf8'));
    const project = this.insertProject(owner, name, meta.main ?? 'main.tex');
    const dir = this.dir(project.id);
    await G.initRepo(dir);
    for (const e of walk(tdir)) {
      if (e.type !== 'file' || e.path === 'template.json') continue;
      let data = fs.readFileSync(path.join(tdir, e.path));
      if (isTextPath(e.path)) {
        data = Buffer.from(
          data
            .toString('utf8')
            .replaceAll('{{TITLE}}', escapeTex(project.name))
            .replaceAll('{{AUTHOR}}', escapeTex(owner.name || owner.username)),
        );
      }
      writeFileAtomic(path.join(dir, e.path), data);
    }
    await G.commitAll(dir, `Create ${project.name}`, this.authorFor(owner));
    return project;
  }

  async importZip(owner: UserRow, name: string, zip: Uint8Array): Promise<ProjectRow> {
    let files: Record<string, Uint8Array>;
    let unpacked = 0;
    try {
      // Check sizes before inflating anything, so a zip bomb cannot fill the memory.
      files = unzipSync(zip, {
        filter: (f) => {
          unpacked += f.originalSize;
          if (unpacked > 500 * 1024 * 1024) throw new HttpError(400, 'The archive is larger than 500 MB unpacked');
          return true;
        },
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, 'That file is not a valid zip archive');
    }
    const entries = Object.entries(files).filter(
      ([p]) => !p.endsWith('/') && !p.startsWith('__MACOSX/') && !p.split('/').some((s) => s === '.DS_Store' || s === '.git'),
    );
    if (!entries.length) throw new HttpError(400, 'The zip archive is empty');
    // Drop a single top-level folder, as most zips of a project have one.
    const tops = new Set(entries.map(([p]) => p.split('/')[0]));
    const strip = tops.size === 1 && entries.every(([p]) => p.includes('/')) ? [...tops][0] + '/' : '';
    const project = this.insertProject(owner, name, 'main.tex');
    const dir = this.dir(project.id);
    await G.initRepo(dir);
    for (const [p, data] of entries) {
      let rel: string;
      try {
        rel = cleanRelPath(p.slice(strip.length));
      } catch {
        continue;
      }
      writeFileAtomic(resolveInside(dir, rel), data);
    }
    this.setMainFile(project.id, detectMainFile(dir));
    await G.commitAll(dir, `Import ${project.name}`, this.authorFor(owner));
    return this.project(project.id);
  }

  async importGit(owner: UserRow, name: string, remoteInput: string, branch?: string): Promise<ProjectRow> {
    const url = normalizeRemote(remoteInput);
    const project = this.insertProject(owner, name || repoNameFrom(url), 'main.tex');
    const dir = this.dir(project.id);
    const token = this.githubToken(owner);
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      // core.symlinks=false: a symlink committed by someone else becomes a plain file, so it can't point TeX at server files.
      const args = ['-c', 'core.symlinks=false', 'clone', '--quiet', ...(branch ? ['--branch', branch] : []), url, dir];
      await G.git(path.dirname(dir), args, { env: G.tokenAuthEnv(url, token), timeoutMs: 5 * 60_000 });
    } catch (e) {
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
      rmrf(dir);
      throw new HttpError(400, cloneHint(e, url, !!token));
    }
    await G.git(dir, ['config', 'core.autocrlf', 'false']);
    await G.git(dir, ['config', 'core.symlinks', 'false']);
    const realBranch = await G.currentBranch(dir);
    this.db.prepare('UPDATE projects SET remote_url = ?, remote_branch = ?, last_sync_at = ? WHERE id = ?').run(url, realBranch, Date.now(), project.id);
    if (!(await G.headSha(dir))) {
      // Empty repository: start it with a blank document.
      writeFileAtomic(path.join(dir, 'main.tex'), BLANK_DOC);
      await G.commitAll(dir, 'Start document', this.authorFor(owner));
    }
    this.setMainFile(project.id, detectMainFile(dir));
    return this.project(project.id);
  }

  async copyProject(user: UserRow, projectId: string, name: string): Promise<ProjectRow> {
    const src = this.project(projectId);
    this.docs.flushProject(projectId);
    const copy = this.insertProject(user, name || `${src.name} (copy)`, src.main_file);
    const dir = this.dir(copy.id);
    await G.initRepo(dir);
    for (const e of walk(this.dir(projectId)))
      if (e.type === 'file') writeFileAtomic(path.join(dir, e.path), fs.readFileSync(path.join(this.dir(projectId), e.path)));
    this.db.prepare('UPDATE projects SET compiler = ? WHERE id = ?').run(src.compiler, copy.id);
    // Keeps suggestions as suggestions. Without this the copy would read as if all were accepted.
    for (const d of this.docs.loadedDocs(projectId)) d.persist();
    const live = path.join(this.stateDir(projectId), 'ydocs');
    if (fs.existsSync(live)) fs.cpSync(live, path.join(this.stateDir(copy.id), 'ydocs'), { recursive: true });
    await G.commitAll(dir, `Copy of ${src.name}`, this.authorFor(user));
    return this.project(copy.id);
  }

  async deleteProject(projectId: string) {
    this.compiles.get(projectId)?.controller.abort();
    await this.lastCompile.get(projectId)?.after;
    this.lastCompile.delete(projectId);
    this.submissions.delete(projectId);
    this.docs.closeProject(projectId);
    this.events.kick(projectId);
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    rmrf(this.dir(projectId));
    rmrf(this.stateDir(projectId));
    rmrf(this.buildDir(projectId));
  }

  updateSettings(projectId: string, patch: { name?: string; mainFile?: string; compiler?: string; autoSync?: boolean; trackAll?: boolean }) {
    if (patch.name !== undefined) {
      const name = String(patch.name).trim().slice(0, 150);
      if (!name) throw new HttpError(400, 'Name cannot be empty');
      this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, projectId);
    }
    if (patch.mainFile !== undefined) this.setMainFile(projectId, cleanRelPath(patch.mainFile));
    if (patch.compiler !== undefined) {
      if (!ENGINES.includes(patch.compiler as Engine)) throw new HttpError(400, 'Unknown compiler');
      this.db.prepare('UPDATE projects SET compiler = ? WHERE id = ?').run(patch.compiler, projectId);
    }
    if (patch.autoSync !== undefined) this.db.prepare('UPDATE projects SET auto_sync = ? WHERE id = ?').run(patch.autoSync ? 1 : 0, projectId);
    if (patch.trackAll !== undefined) this.db.prepare('UPDATE projects SET track_all = ? WHERE id = ?').run(patch.trackAll ? 1 : 0, projectId);
    this.events.emit(projectId, { type: 'settings' });
  }

  setMainFile(projectId: string, rel: string) {
    this.db.prepare('UPDATE projects SET main_file = ? WHERE id = ?').run(rel, projectId);
  }

  // ---------------------------------------------------------------- files
  tree(projectId: string): (TreeEntry & { text: boolean })[] {
    return walk(this.dir(projectId)).map((e) => ({ ...e, text: e.type === 'file' && isTextPath(e.path) }));
  }

  private changed(projectId: string, userId?: string) {
    this.touch(projectId);
    if (userId) this.noteEdit(projectId, userId);
    this.events.emit(projectId, { type: 'tree' });
  }

  readRaw(projectId: string, rel: string): { abs: string; size: number } {
    const abs = resolveInside(this.dir(projectId), rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, 'File not found');
    this.docs.flushProject(projectId);
    return { abs, size: fs.statSync(abs).size };
  }

  createFile(projectId: string, user: UserRow, rel: string, content = '') {
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs)) throw new HttpError(409, 'A file or folder with that name already exists');
    writeFileAtomic(abs, content);
    this.changed(projectId, user.id);
  }

  createFolder(projectId: string, user: UserRow, rel: string) {
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs)) throw new HttpError(409, 'A file or folder with that name already exists');
    fs.mkdirSync(abs, { recursive: true });
    // Git ignores empty folders, so drop a placeholder that keeps it after a sync.
    fs.writeFileSync(path.join(abs, '.gitkeep'), '');
    this.changed(projectId, user.id);
  }

  upload(projectId: string, user: UserRow, rel: string, data: Buffer) {
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) throw new HttpError(409, 'A folder with that name exists');
    this.docs.flushProject(projectId, true);
    writeFileAtomic(abs, data);
    if (isTextPath(rel)) this.docs.reloadProject(projectId, [rel]);
    this.changed(projectId, user.id);
  }

  rename(projectId: string, user: UserRow, from: string, to: string) {
    const dir = this.dir(projectId);
    const absFrom = resolveInside(dir, from);
    const absTo = resolveInside(dir, to);
    if (!fs.existsSync(absFrom)) throw new HttpError(404, 'File not found');
    if (fs.existsSync(absTo)) throw new HttpError(409, 'A file or folder with that name already exists');
    const cFrom = cleanRelPath(from);
    const cTo = cleanRelPath(to);
    if (cTo.startsWith(cFrom + '/')) throw new HttpError(400, 'Cannot move a folder into itself');
    this.docs.flushProject(projectId, true);
    fs.mkdirSync(path.dirname(absTo), { recursive: true });
    fs.renameSync(absFrom, absTo);
    this.docs.rename(projectId, cFrom, cTo);
    const p = this.project(projectId);
    if (p.main_file === cFrom) this.setMainFile(projectId, cTo);
    else if (p.main_file.startsWith(cFrom + '/')) this.setMainFile(projectId, cTo + p.main_file.slice(cFrom.length));
    this.db
      .prepare("UPDATE comments SET file = ? || substr(file, ?) WHERE project_id = ? AND (file = ? OR file LIKE ? || '/%')")
      .run(cTo, cFrom.length + 1, projectId, cFrom, cFrom);
    this.changed(projectId, user.id);
    this.events.emit(projectId, { type: 'renamed', from: cFrom, to: cTo });
  }

  remove(projectId: string, user: UserRow, rel: string) {
    const abs = resolveInside(this.dir(projectId), rel);
    if (!fs.existsSync(abs)) throw new HttpError(404, 'File not found');
    const clean = cleanRelPath(rel);
    this.docs.forget(projectId, clean);
    rmrf(abs);
    this.changed(projectId, user.id);
  }

  // ---------------------------------------------------------------- search and replace
  private textFiles(projectId: string) {
    return this.tree(projectId).filter((e) => e.text && e.size <= 5_000_000);
  }

  search(projectId: string, body: SearchQuery) {
    const find = finder(body);
    const hits: SearchHit[] = [];
    let total = 0;
    let files = 0;
    if (find)
      for (const { path: file } of this.textFiles(projectId)) {
        const text = this.docs.readText(projectId, file) ?? '';
        const found = find(text);
        if (!found.length) continue;
        files++;
        total += found.length;
        if (hits.length < MAX_HITS) hits.push(...placeHits(file, text, found).slice(0, MAX_HITS - hits.length));
      }
    return { hits, total, files, cut: total > hits.length };
  }

  /** Replaces every match. With `suggest`, or for people who may only suggest, each change waits for a decision. */
  replaceAll(projectId: string, user: UserRow, role: Role, body: SearchQuery & { replacement?: unknown; suggest?: unknown }) {
    if (role === 'viewer') throw new HttpError(403, 'You have read-only access to this project');
    const suggest = role === 'reviewer' || !!this.project(projectId).track_all || !!body.suggest;
    const replacement = String(body.replacement ?? '').slice(0, 10_000);
    const find = finder(body);
    let replaced = 0;
    let files = 0;
    if (find)
      for (const { path: file } of this.textFiles(projectId)) {
        const edits = find(this.docs.readText(projectId, file) ?? '', replacement).map((m) => ({ from: m.from, to: m.to, insert: m.insert! }));
        if (!edits.length) continue;
        this.docs.edit(projectId, file, edits, user, suggest);
        replaced += edits.length;
        files++;
      }
    if (replaced) this.changed(projectId, user.id);
    return { replaced, files };
  }

  // ---------------------------------------------------------------- compile
  private async compileSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.compileActive >= this.compileSlots) await new Promise<void>((r) => this.compileWaiters.push(r));
    this.compileActive++;
    try {
      return await fn();
    } finally {
      this.compileActive--;
      this.compileWaiters.shift()?.();
    }
  }

  /** Compiles the document, or with `only` just the chapter that file is in, for that one person. */
  async compile(projectId: string, opts: { stopOnError?: boolean; only?: { file: string; userId: string } } = {}): Promise<CompileResult> {
    const key = opts.only ? `${projectId}:${opts.only.userId}` : projectId;
    const existing = this.compiles.get(key);
    if (existing) {
      // A compile is already running: run once more afterwards so the newest edits are included.
      existing.again = true;
      if (opts.only) existing.file = opts.only.file;
      await existing.running.catch(() => {});
      const next = this.compiles.get(key);
      if (next) return next.running;
      return this.lastCompile.get(key)!;
    }
    const controller = new AbortController();
    const entry = { running: null as unknown as Promise<CompileResult>, again: false, controller, file: opts.only?.file ?? null };
    const run = async (): Promise<CompileResult> => {
      let result: CompileResult;
      do {
        entry.again = false;
        await this.lastCompile.get(projectId)?.after;
        const part = !!opts.only;
        this.events.emit(projectId, { type: 'compile', state: 'running', part });
        this.docs.flushProject(projectId, true);
        const p = this.project(projectId);
        const mainAbs = path.join(this.dir(projectId), p.main_file);
        if (!fs.existsSync(mainAbs)) {
          result = {
            status: 'error',
            buildId: Date.now().toString(36),
            durationMs: 0,
            pdf: false,
            entries: [
              {
                severity: 'error',
                message: `The main document ${p.main_file} does not exist.`,
                file: null,
                line: null,
                context: '',
                hint: 'Pick the main document in the project settings.',
              },
            ],
            log: '',
            output: '',
          };
        } else {
          result = await this.compileSlot(() =>
            compile(
              {
                projectDir: this.dir(projectId),
                buildDir: this.buildDir(projectId),
                mainFile: p.main_file,
                engine: p.compiler as Engine,
                timeoutSec: this.config.compileTimeout,
                shellEscape: this.config.shellEscape,
                stopOnError: opts.stopOnError,
                only: opts.only ? { file: entry.file!, dir: this.partDir(projectId, opts.only.userId) } : undefined,
                allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
                onPartial: (buildId) => this.events.emit(projectId, { type: 'compile', state: 'partial', buildId }),
              },
              controller.signal,
            ),
          );
        }
        this.lastCompile.set(key, result);
        this.events.emit(projectId, { type: 'compile', state: 'done', status: result.status, buildId: result.buildId, part });
      } while (entry.again);
      return result;
    };
    entry.running = run().finally(() => this.compiles.delete(key));
    this.compiles.set(key, entry);
    return entry.running;
  }

  private partDir(projectId: string, userId: string) {
    return path.join(this.buildDir(projectId), `part-${userId.replace(/[^\w-]/g, '_')}`);
  }

  stopCompile(projectId: string, userId: string) {
    this.compiles.get(projectId)?.controller.abort();
    this.compiles.get(`${projectId}:${userId}`)?.controller.abort();
  }

  lastResult(projectId: string): CompileResult | undefined {
    return this.lastCompile.get(projectId);
  }

  /** The folder of the full document, or of one person's chapter preview. */
  private viewDir(projectId: string, partUser?: string) {
    return partUser ? this.partDir(projectId, partUser) : this.buildDir(projectId);
  }

  pdfPath(projectId: string, partUser?: string): string {
    return path.join(servedDir(this.viewDir(projectId, partUser)), `${outputBase(this.project(projectId).main_file)}.pdf`);
  }

  clearCache(projectId: string) {
    rmrf(this.buildDir(projectId));
    this.lastCompile.delete(projectId);
  }

  synctexForward(projectId: string, file: string, line: number, column: number, partUser?: string) {
    const p = this.project(projectId);
    return synctexForward(this.dir(projectId), this.viewDir(projectId, partUser), p.main_file, cleanRelPath(file), line, column);
  }

  synctexBackward(projectId: string, page: number, x: number, y: number, partUser?: string) {
    const p = this.project(projectId);
    return synctexBackward(this.dir(projectId), this.viewDir(projectId, partUser), p.main_file, page, x, y);
  }

  // ---------------------------------------------------------------- history
  noteEdit(projectId: string, userId: string) {
    let a = this.activity.get(projectId);
    if (!a) {
      a = { users: new Map(), lastEdit: 0 };
      this.activity.set(projectId, a);
    }
    if (!a.users.has(userId)) {
      const u = this.user(userId);
      a.users.set(userId, u?.name || u?.username || 'someone');
    }
    a.lastEdit = Date.now();
  }

  private async snapshotTick() {
    const now = Date.now();
    for (const [projectId, a] of this.activity) {
      const last = this.lastSnapshot.get(projectId) ?? 0;
      const quiet = now - a.lastEdit > 60_000;
      if (now - last >= this.config.snapshotMinutes * 60_000 || quiet) {
        await this.takeSnapshot(projectId).catch((e) => console.error('[history] snapshot failed', e));
      }
    }
  }

  /** Saves a history point if anything changed since the last one. */
  async takeSnapshot(projectId: string, message?: string): Promise<string | null> {
    const a = this.activity.get(projectId);
    this.activity.delete(projectId);
    if (!fs.existsSync(this.dir(projectId))) return null;
    return this.locks.get(projectId).run(async () => {
      this.docs.flushProject(projectId, true);
      const names = a ? [...a.users.values()] : [];
      const firstUser = a ? this.user([...a.users.keys()][0]) : undefined;
      const author = firstUser ? this.authorFor(firstUser) : { name: 'Open-OverLeaf', email: 'open-overleaf@localhost' };
      const msg = message ?? (names.length ? `Edits by ${names.join(', ')}` : 'Edits');
      const sha = await G.snapshot(this.dir(projectId), msg, author);
      this.lastSnapshot.set(projectId, Date.now());
      if (sha) this.events.emit(projectId, { type: 'history' });
      return sha;
    });
  }

  async history(projectId: string, limit = 200) {
    await this.takeSnapshot(projectId);
    const names = new Map(
      (this.db.prepare('SELECT sha, name FROM version_names WHERE project_id = ?').all(projectId) as { sha: string; name: string }[]).map((r) => [
        r.sha,
        r.name,
      ]),
    );
    const list = await G.history(this.dir(projectId), limit);
    const missing = [...names.keys()].filter((s) => !list.some((e) => e.sha === s));
    // Named versions always show, however old they are.
    return [...list, ...(await G.entriesFor(this.dir(projectId), missing))].map((e) => ({ ...e, name: names.get(e.sha) ?? null }));
  }

  async nameVersion(projectId: string, user: UserRow, sha: string, name: string) {
    const known = /^[0-9a-f]{40}$/.test(sha) && (await G.git(this.dir(projectId), ['cat-file', '-e', `${sha}^{commit}`], { check: false })).code === 0;
    if (!known) throw new HttpError(400, 'There is no such version');
    const clean = name.trim().slice(0, 100);
    if (!clean) this.db.prepare('DELETE FROM version_names WHERE project_id = ? AND sha = ?').run(projectId, sha);
    else
      this.db
        .prepare(
          'INSERT INTO version_names (project_id, sha, name, user_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, sha) DO UPDATE SET name = excluded.name',
        )
        .run(projectId, sha, clean, user.id, Date.now());
    this.events.emit(projectId, { type: 'history' });
  }

  // ---------------------------------------------------------------- direct git access
  branchName(projectId: string) {
    return G.currentBranch(this.dir(projectId));
  }

  /** Turns live edits into a commit, so git clients see what the editor shows. */
  async commitForGit(projectId: string, user: UserRow) {
    await this.locks.get(projectId).run(async () => {
      this.docs.flushProject(projectId, true);
      const dir = this.dir(projectId);
      if (await G.mergeInProgress(dir)) throw new HttpError(409, 'A GitHub merge is open in this project. Finish or cancel it in Open-OverLeaf first.');
      const names = this.activity.get(projectId)?.users;
      // Whoever typed is the author, not whoever happens to clone.
      const author = this.user([...(names?.keys() ?? [])][0] ?? '') ?? this.user(this.project(projectId).owner_id) ?? user;
      const by = names?.size ? ` by ${[...names.values()].join(', ')}` : '';
      if (await G.commitAll(dir, `Edits in Open-OverLeaf${by}`, this.authorFor(author))) this.events.emit(projectId, { type: 'history' });
    });
  }

  /** Runs a push while the folder belongs to git. Open editors then merge in what it changed. */
  async receivePush(projectId: string, user: UserRow, run: () => Promise<void>) {
    await this.takeSnapshot(projectId);
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      if (await G.mergeInProgress(dir)) throw new HttpError(409, 'A GitHub merge is open in this project. Finish or cancel it in Open-OverLeaf first.');
      // Anything typed since the client looked becomes a commit it doesn't know, so git asks it to pull first.
      await G.commitAll(dir, 'Edits in Open-OverLeaf', this.authorFor(user));
      await run();
    });
    if (!fs.existsSync(path.join(this.dir(projectId), this.project(projectId).main_file))) this.setMainFile(projectId, detectMainFile(this.dir(projectId)));
    this.touch(projectId);
    this.events.emit(projectId, { type: 'history' });
    this.events.emit(projectId, { type: 'pushed', by: user.name || user.username });
  }

  async versionFile(projectId: string, sha: string, rel: string) {
    return G.showFile(this.dir(projectId), sha, cleanRelPath(rel));
  }

  async diff(projectId: string, from: string | null, to: string, rel: string) {
    const ok = (s: string) => /^[0-9a-f]{7,64}$/i.test(s);
    if ((from && !ok(from)) || (to !== 'WORKTREE' && !ok(to))) throw new HttpError(400, 'Bad version id');
    await this.takeSnapshot(projectId);
    return G.diffFile(this.dir(projectId), from, to, cleanRelPath(rel));
  }

  /** Restores one file, or the whole project when rel is omitted, to an older version. */
  async restore(projectId: string, user: UserRow, sha: string, rel?: string) {
    await this.takeSnapshot(projectId, 'Before restoring an older version');
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      if (rel) {
        const clean = cleanRelPath(rel);
        const data = await G.showFile(dir, sha, clean);
        if (!data) throw new HttpError(404, 'That file does not exist in this version');
        writeFileAtomic(resolveInside(dir, clean), data);
      } else {
        const files = new Set(await G.listTree(dir, sha));
        for (const e of walk(dir)) if (e.type === 'file' && !files.has(e.path)) rmrf(path.join(dir, e.path));
        for (const f of files) {
          const data = await G.showFile(dir, sha, f);
          if (data) writeFileAtomic(resolveInside(dir, f), data);
        }
        removeEmptyDirs(dir);
      }
    });
    this.noteEdit(projectId, user.id);
    await this.takeSnapshot(projectId, rel ? `Restored ${rel} from an older version` : 'Restored an older version');
    this.changed(projectId);
  }

  // ---------------------------------------------------------------- git sync
  /**
   * Runs fn while the project folder belongs to git: editor writes wait, open docs are
   * flushed first and re-read afterwards so concurrent typing merges with the result.
   */
  async withGit<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    return this.locks.get(projectId).run(async () => {
      this.docs.flushProject(projectId, true);
      this.gitBusy.add(projectId);
      this.events.emit(projectId, { type: 'sync', state: 'running' });
      try {
        return await fn();
      } finally {
        this.gitBusy.delete(projectId);
        this.docs.reloadProject(projectId);
        this.events.emit(projectId, { type: 'tree' });
        this.events.emit(projectId, { type: 'sync', state: 'idle' });
      }
    });
  }

  private remoteEnv(p: ProjectRow, user: UserRow) {
    return G.tokenAuthEnv(p.remote_url ?? '', this.githubToken(user));
  }

  async linkRemote(projectId: string, user: UserRow, remoteInput: string, branch?: string) {
    const url = normalizeRemote(remoteInput);
    const dir = this.dir(projectId);
    await G.setRemote(dir, url);
    const b = (branch || (await G.currentBranch(dir)) || 'main').trim();
    if (!/^[\w./-]+$/.test(b) || b.includes('..')) throw new HttpError(400, 'That branch name is not valid');
    this.db.prepare('UPDATE projects SET remote_url = ?, remote_branch = ? WHERE id = ?').run(url, b, projectId);
    this.events.emit(projectId, { type: 'settings' });
    void user;
  }

  async unlinkRemote(projectId: string) {
    await G.removeRemote(this.dir(projectId));
    this.db.prepare('UPDATE projects SET remote_url = NULL, remote_branch = NULL, last_sync_at = NULL, auto_sync = 0 WHERE id = ?').run(projectId);
    this.events.emit(projectId, { type: 'settings' });
  }

  async syncStatus(projectId: string, user: UserRow, fetchFirst = false) {
    const p = this.project(projectId);
    const dir = this.dir(projectId);
    this.docs.flushProject(projectId, true);
    let fetchError: string | null = null;
    if (fetchFirst && p.remote_url) {
      const r = await G.git(dir, ['fetch', '--quiet', 'origin', p.remote_branch ?? 'main'], { env: this.remoteEnv(p, user), check: false, timeoutMs: 120_000 });
      if (r.code !== 0) fetchError = friendlyGitError(r.stderr, p.remote_url, !!this.githubToken(user));
    }
    const changes = (await G.status(dir)).map((s) => ({ path: s.path, change: describeStatus(s) }));
    let ahead = 0;
    let behind = 0;
    let remoteExists = false;
    if (p.remote_url) {
      const remoteRef = `refs/remotes/origin/${p.remote_branch ?? 'main'}`;
      remoteExists = !!(await G.revParse(dir, remoteRef));
      const head = await G.headSha(dir);
      if (remoteExists && head) {
        const r = await G.git(dir, ['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`], { check: false });
        const [a, b] = r.stdout.trim().split(/\s+/).map(Number);
        ahead = a || 0;
        behind = b || 0;
      } else if (head) {
        ahead = Number((await G.git(dir, ['rev-list', '--count', 'HEAD'])).stdout.trim());
      }
    }
    const merging = await G.mergeInProgress(dir);
    return {
      linked: !!p.remote_url,
      remote: p.remote_url,
      web: p.remote_url ? repoWebUrl(p.remote_url) : null,
      github: p.remote_url ? isGitHubUrl(p.remote_url) : false,
      branch: p.remote_branch,
      changes,
      ahead,
      behind,
      remoteExists,
      merging,
      conflicts: merging ? await G.conflictedFiles(dir) : [],
      lastSyncAt: p.last_sync_at,
      autoSync: !!p.auto_sync,
      hasToken: !!user.github_token,
      fetchError,
    };
  }

  /**
   * The GitHub sync: commit local edits, pull what co-authors pushed, merge, push.
   * With push=false it stops after merging (Pull only).
   */
  async sync(projectId: string, user: UserRow, message: string, push = true): Promise<SyncSummary> {
    const p = this.project(projectId);
    if (!p.remote_url) throw new HttpError(400, 'Link this project to a repository first');
    await this.takeSnapshot(projectId);
    const branch = p.remote_branch ?? 'main';
    const author = this.authorFor(user);
    const env = this.remoteEnv(p, user);
    const hasToken = !!this.githubToken(user);
    const summary = await this.withGit(projectId, async (): Promise<SyncSummary> => {
      const dir = this.dir(projectId);
      if (await G.mergeInProgress(dir)) throw new HttpError(409, 'Finish or cancel the open merge first');
      const committed = await G.commitAll(dir, message.trim() || `Update from Open-OverLeaf by ${author.name}`, author);
      let pulled = 0;
      let pushed = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const f = await G.git(dir, ['fetch', '--quiet', 'origin', branch], { env, check: false, timeoutMs: 120_000 });
        const remoteRef = `refs/remotes/origin/${branch}`;
        const missingBranch = f.code !== 0 && /couldn't find remote ref/i.test(f.stderr);
        if (f.code !== 0 && !missingBranch) throw new HttpError(502, friendlyGitError(f.stderr, p.remote_url!, hasToken));
        const remoteSha = missingBranch ? null : await G.revParse(dir, remoteRef);
        if (remoteSha) {
          const head = await G.headSha(dir);
          const newOnes = Number((await G.git(dir, ['rev-list', '--count', `HEAD..${remoteRef}`])).stdout.trim() || '0');
          if (newOnes > 0) {
            const base = head ? await G.git(dir, ['merge-base', 'HEAD', remoteRef], { check: false }) : null;
            const unrelated = !base || base.code !== 0;
            const m = await G.git(
              dir,
              ['merge', '--no-edit', ...(unrelated ? ['--allow-unrelated-histories'] : []), '-m', `Merge changes from ${branch}`, remoteRef],
              { author, check: false },
            );
            pulled += newOnes;
            if (m.code !== 0) {
              const conflicts = await G.conflictedFiles(dir);
              if (conflicts.length) {
                return {
                  state: 'conflict',
                  committed,
                  pulled,
                  pushed: false,
                  conflicts,
                  message: "Your changes and a co-author's changes overlap. Pick which version to keep for each file.",
                };
              }
              throw new HttpError(500, `Merge failed: ${G.scrubSecrets(m.stderr || m.stdout)}`);
            }
          }
        }
        if (!push) break;
        const ahead = remoteSha ? Number((await G.git(dir, ['rev-list', '--count', `${remoteRef}..HEAD`])).stdout.trim() || '0') : 1;
        if (ahead === 0) break;
        const pr = await G.git(dir, ['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], { env, check: false, timeoutMs: 180_000 });
        if (pr.code === 0) {
          pushed = true;
          await G.git(dir, ['fetch', '--quiet', 'origin', branch], { env, check: false, timeoutMs: 60_000 });
          break;
        }
        // Someone pushed between our fetch and push: fetch, merge and try again.
        if (/fetch first|non-fast-forward|rejected/i.test(pr.stderr) && attempt < 2) continue;
        throw new HttpError(502, friendlyGitError(pr.stderr, p.remote_url!, hasToken));
      }
      this.db.prepare('UPDATE projects SET last_sync_at = ? WHERE id = ?').run(Date.now(), projectId);
      const state = committed || pulled || pushed ? 'ok' : 'nothing';
      const parts: string[] = [];
      if (committed) parts.push('committed your changes');
      if (pulled) parts.push(`brought in ${pulled} commit${pulled === 1 ? '' : 's'} from co-authors`);
      if (pushed) parts.push(`pushed to ${branch}`);
      return { state, committed, pulled, pushed, conflicts: [], message: parts.length ? capitalize(parts.join(', ')) + '.' : 'Already up to date.' };
    });
    this.touch(projectId);
    this.events.emit(projectId, { type: 'history' });
    return summary;
  }

  /** Resolves one conflicted file: keep ours, keep theirs, or accept the file as edited by hand. */
  async resolveConflict(projectId: string, user: UserRow, rel: string, choice: 'ours' | 'theirs' | 'edited') {
    const clean = cleanRelPath(rel);
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      if (choice === 'edited') {
        const text = fs.existsSync(path.join(dir, clean)) ? fs.readFileSync(path.join(dir, clean), 'utf8') : '';
        if (/^(<{7}|>{7}|={7})( |$)/m.test(text))
          throw new HttpError(400, 'The file still has conflict markers (<<<<<<<, =======, >>>>>>>). Remove them first.');
        await G.git(dir, ['add', '-A', '--', clean]);
      } else {
        const stage = choice === 'ours' ? ':2:' : ':3:';
        const exists = await G.git(dir, ['cat-file', '-e', `${stage}${clean}`], { check: false });
        if (exists.code === 0) {
          await G.git(dir, ['checkout', `--${choice}`, '--', clean]);
          await G.git(dir, ['add', '--', clean]);
        } else {
          await G.git(dir, ['rm', '-q', '--', clean], { check: false });
        }
      }
    });
    void user;
    this.events.emit(projectId, { type: 'sync', state: 'idle' });
  }

  /** After all conflicts are resolved: record the merge, then push. */
  async finishMerge(projectId: string, user: UserRow): Promise<SyncSummary> {
    const author = this.authorFor(user);
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      if (!(await G.mergeInProgress(dir))) throw new HttpError(400, 'No merge in progress');
      const left = await G.conflictedFiles(dir);
      if (left.length) throw new HttpError(400, `Still conflicted: ${left.join(', ')}`);
      await G.git(dir, ['add', '-A', '.']);
      await G.git(dir, ['commit', '-q', '--no-edit'], { author });
    });
    return this.sync(projectId, user, '', true);
  }

  async abortMerge(projectId: string) {
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      if (await G.mergeInProgress(dir)) await G.git(dir, ['merge', '--abort']);
    });
  }

  // ---------------------------------------------------------------- export
  private submissions = new Map<string, { stamp: string; report: SubmissionReport; bbl: { name: string; text: string } | null }>();

  /** Builds the paper in an empty folder and looks it over. The answer holds until a file changes. */
  async submission(projectId: string) {
    this.docs.flushProject(projectId, true);
    const p = this.project(projectId);
    const dir = this.dir(projectId);
    const list = walk(dir).filter((e) => e.type === 'file');
    const stamp = JSON.stringify([p.main_file, p.compiler, ...list.map((e) => [e.path, e.size, e.mtime])]);
    const known = this.submissions.get(projectId);
    if (known?.stamp === stamp) return known;
    const buildDir = path.join(this.config.dataDir, 'builds', `${projectId}-check`);
    rmrf(buildDir);
    try {
      const r = await this.compileSlot(() =>
        compile({
          projectDir: dir,
          buildDir,
          mainFile: p.main_file,
          engine: p.compiler as Engine,
          timeoutSec: this.config.compileTimeout,
          shellEscape: false,
          once: true,
          allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
        }),
      );
      const bblFile = path.join(buildDir, `${outputBase(p.main_file)}.bbl`);
      const bbl = fs.existsSync(bblFile) ? fs.readFileSync(bblFile, 'utf8') : null;
      const report = checkSubmission({
        mainFile: p.main_file,
        compiler: p.compiler,
        status: r.status,
        entries: r.entries,
        files: list.map((e) => ({ path: e.path, size: e.size, text: isTextPath(e.path) ? (this.docs.readText(projectId, e.path) ?? undefined) : undefined })),
        used: filesRead(dir, buildDir, p.main_file),
        bbl,
      });
      const mainDir = path.posix.dirname(p.main_file);
      const answer = { stamp, report, bbl: bbl ? { name: path.posix.join(mainDir, `${outputBase(p.main_file)}.bbl`), text: bbl } : null };
      this.submissions.set(projectId, answer);
      return answer;
    } finally {
      rmrf(buildDir);
    }
  }

  /** The source as a journal or arXiv wants it. */
  async submissionZip(projectId: string, opts: { comments?: boolean; all?: boolean }): Promise<Uint8Array> {
    const { report, bbl } = await this.submission(projectId);
    const dir = this.dir(projectId);
    const files: Record<string, Uint8Array> = {};
    for (const f of opts.all ? [...report.used, ...report.unused] : report.used) {
      const data = fs.readFileSync(resolveInside(dir, f));
      files[f] = !opts.comments && /\.(tex|ltx|sty|cls|tikz)$/i.test(f) ? strToU8(stripComments(data.toString('utf8'))) : data;
    }
    if (bbl) files[bbl.name] = strToU8(bbl.text);
    if (!Object.keys(files).length) throw new HttpError(400, 'The paper has to compile before it can be packed');
    return zipSync(files, { level: 6 });
  }

  zipProject(projectId: string): Uint8Array {
    this.docs.flushProject(projectId, true);
    const dir = this.dir(projectId);
    const files: Record<string, Uint8Array> = {};
    for (const e of walk(dir)) if (e.type === 'file') files[e.path] = fs.readFileSync(path.join(dir, e.path));
    if (!Object.keys(files).length) files['README.txt'] = strToU8('Empty project');
    return zipSync(files, { level: 6 });
  }

  /** Labels, citation keys and macros across the project, for autocomplete. */
  symbols(projectId: string) {
    const labels = new Map<string, { file: string; line: number }>();
    const cites: Citation[] = [];
    const commands = new Set<string>();
    const environments = new Set<string>();
    const files: string[] = [];
    for (const e of walk(this.dir(projectId))) {
      if (e.type !== 'file') continue;
      files.push(e.path);
      if (e.size > 2_000_000) continue;
      if (/\.(tex|sty|cls|ltx)$/i.test(e.path)) {
        const text = this.docs.readText(projectId, e.path) ?? '';
        const lines = text.split('\n');
        lines.forEach((line, i) => {
          const code = line.replace(/(^|[^\\])%.*$/, '$1');
          for (const m of code.matchAll(/\\label\{([^}]+)\}/g)) if (!labels.has(m[1])) labels.set(m[1], { file: e.path, line: i + 1 });
          for (const m of code.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?/g)) commands.add(m[1]);
          for (const m of code.matchAll(/\\(?:DeclareMathOperator|def)\*?\s*\{?\\([A-Za-z@]+)/g)) commands.add(m[1]);
          for (const m of code.matchAll(/\\newenvironment\{([^}]+)\}/g)) environments.add(m[1]);
          for (const m of code.matchAll(/\\newtheorem\{([^}]+)\}/g)) environments.add(m[1]);
        });
      } else if (/\.bib$/i.test(e.path)) {
        const text = this.docs.readText(projectId, e.path) ?? '';
        for (const b of parseBib(text)) cites.push(toCitation(b, e.path));
      }
    }
    return {
      labels: [...labels].map(([name, at]) => ({ name, ...at })),
      cites,
      commands: [...commands],
      environments: [...environments],
      files,
    };
  }

  /** Rough word count that follows \input and \include. Uses texcount when installed. */
  wordCount(projectId: string): { words: number; headers: number; math: number; files: string[] } {
    const p = this.project(projectId);
    const dir = this.dir(projectId);
    const seen = new Set<string>();
    let words = 0;
    let headers = 0;
    let math = 0;
    const visit = (rel: string) => {
      if (seen.has(rel) || seen.size > 200) return;
      seen.add(rel);
      const text = this.docs.readText(projectId, rel);
      if (text === null) return;
      const body = rel === p.main_file && text.includes('\\begin{document}') ? text.slice(text.indexOf('\\begin{document}')) : text;
      const r = countWords(body);
      words += r.words;
      headers += r.headers;
      math += r.math;
      for (const m of body.matchAll(/\\(?:input|include|subfile)\{([^}]+)\}/g)) {
        let target: string;
        try {
          target = cleanRelPath(resolveInput(dir, p.main_file, m[1].trim()));
        } catch {
          continue;
        }
        if (fs.existsSync(path.join(dir, target))) visit(target);
      }
    };
    visit(p.main_file);
    return { words, headers, math, files: [...seen] };
  }
}

// ------------------------------------------------------------------ helpers
/** What the first bytes say, whatever the sender calls it. */
function imageType(b: Buffer): string | null {
  if (b.length > 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 24 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const BLANK_DOC = `\\documentclass{article}
\\begin{document}
Start writing here.
\\end{document}
`;

function escapeTex(s: string): string {
  return s.replace(/[\\{}$&#^_%~]/g, (c) =>
    c === '\\' ? '\\textbackslash{}' : c === '~' ? '\\textasciitilde{}' : c === '^' ? '\\textasciicircum{}' : `\\${c}`,
  );
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function detectMainFile(dir: string): string {
  const tex = walk(dir).filter((e) => e.type === 'file' && /\.(tex|ltx)$/i.test(e.path));
  const withClass = tex.filter((e) => /\\documentclass/.test(fs.readFileSync(path.join(dir, e.path), 'utf8').slice(0, 20000)));
  const prefer = ['main.tex', 'paper.tex', 'thesis.tex', 'manuscript.tex', 'article.tex', 'report.tex', 'document.tex'];
  for (const name of prefer) {
    const hit = withClass.find((e) => e.path === name) ?? withClass.find((e) => e.path.endsWith('/' + name));
    if (hit) return hit.path;
  }
  const shallow = withClass.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
  return shallow[0]?.path ?? tex[0]?.path ?? 'main.tex';
}

function repoNameFrom(url: string): string {
  const m = /([^/:]+?)(?:\.git)?\/?$/.exec(url);
  return m ? m[1] : 'Imported project';
}

function removeEmptyDirs(root: string) {
  const visit = (d: string): boolean => {
    let empty = true;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') {
        empty = false;
        continue;
      }
      const abs = path.join(d, e.name);
      if (e.isDirectory()) {
        if (visit(abs)) fs.rmdirSync(abs);
        else empty = false;
      } else empty = false;
    }
    return empty;
  };
  visit(root);
}

function describeStatus(s: G.StatusEntry): 'added' | 'modified' | 'deleted' | 'conflict' | 'renamed' {
  const xy = s.index + s.worktree;
  if (xy === '??' || s.index === 'A') return 'added';
  if (xy.includes('U') || xy === 'AA' || xy === 'DD') return 'conflict';
  if (xy.includes('D')) return 'deleted';
  if (xy.includes('R')) return 'renamed';
  return 'modified';
}

export function friendlyGitError(stderr: string, url: string, hasToken: boolean): string {
  const s = G.scrubSecrets(stderr);
  if (/Repository not found|not found|404/i.test(s)) {
    return hasToken
      ? `GitHub could not find ${url}, or your token cannot reach it. Check the name, and that the token has access to this repository with Contents read and write permission.`
      : `Could not find ${url}. If it's private, add a GitHub token in your account settings.`;
  }
  if (/Authentication failed|could not read Username|403|Permission .* denied|terminal prompts disabled/i.test(s)) {
    return hasToken
      ? 'GitHub refused the token. It may have expired, or it lacks Contents read and write permission for this repository.'
      : 'This repository needs a login. Add a GitHub token in your account settings, or use an SSH URL if this server has a key set up.';
  }
  if (/protected branch|GH006/i.test(s)) return 'GitHub refused the push because the branch is protected. Pick another branch in the sync settings.';
  if (/Could not resolve host|unable to access/i.test(s)) return 'Could not reach the git server. Check the network connection.';
  return s.trim().split('\n').slice(-3).join(' ') || 'Git failed for an unknown reason.';
}

function cloneHint(e: unknown, url: string, hasToken: boolean): string {
  const stderr = e instanceof G.GitError ? e.result.stderr : String(e);
  return friendlyGitError(stderr, url, hasToken);
}

/** Word counter for LaTeX source; it ignores commands, comments and math. */
export function countWords(src: string): { words: number; headers: number; math: number } {
  let text = src.replace(/(^|[^\\])%.*$/gm, '$1');
  text = text.replace(/\\end\{document\}[\s\S]*$/, '');
  let math = 0;
  const mathRe =
    /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$]*\$|\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math)\*?\}[\s\S]*?\\end\{\1\*?\}/g;
  text = text.replace(mathRe, () => {
    math++;
    return ' ';
  });
  let headers = 0;
  text = text.replace(/\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]*)\}/g, (_m, _c, title: string) => {
    headers += title.split(/\s+/).filter(Boolean).length;
    return ' ';
  });
  text = text
    .replace(
      /\\(begin|end|label|ref|eqref|cite\w*|includegraphics|input|include|usepackage|documentclass|bibliography\w*|url|href)\*?(\[[^\]]*\])?\{[^}]*\}/g,
      ' ',
    )
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/[{}[\]~\\&]/g, ' ');
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { words, headers, math };
}
