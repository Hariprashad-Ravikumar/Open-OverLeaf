import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Readable } from 'node:stream';
import type { Config } from './config.js';
import type { DB, ProjectRow, Role, UserRow } from './db.js';
import { fullReport, packFiles, type FullReport, type PackOptions } from '../../shared/report.js';
import { latexDate } from '../../shared/submit.js';
import { HttpError } from '../../shared/errors.js';
import { fillTemplate, partsOf, pickMainFile, symbolsOf, wordCountOf } from '../../shared/project.js';
import { detectSettings } from '../../shared/moving.js';
import { BEFORE_UTF8, inUtf8, texReads, textOf, utf8Notice } from '../../shared/encoding.js';
import { COPY_NOTE } from '../../shared/linked.js';
import { isPaperFile, isPaperFolder, notWithALink } from '../../shared/paperfiles.js';
import { tooLarge } from '../../shared/uploads.js';
import { printOf } from '../../shared/zip.js';
import { readSpelling } from '../../shared/spelling.js';
import { readGoal } from '../../shared/words.js';
import { MAX_HITS, placeHits, type SearchHit, type SearchQuery } from '../../shared/search.js';
import { finder, SearchLine } from './search.js';
import { DocManager } from './collab.js';
import { GUIDE, guideNotes } from '../../shared/example.js';
import { listChanges, textBefore, type Edit } from '../../shared/tracking.js';
import { colorIn } from './colors.js';
import { EventHub } from './events.js';
import { Outcomes } from './outcome.js';
import { Waiting } from './waiting.js';
import { Facts } from './facts.js';
import { distinctNames, MOST_PEOPLE, type DeskPaper, type DeskPerson } from '../../shared/desk.js';
import { keepMentions } from '../../shared/people.js';
import { KeyedMutex } from './mutex.js';
import { newId, SecretBox } from './security.js';
import { cleanRelPath, isTextPath, resolveInside } from './paths.js';
import { rmrf, walk, writeFileAtomic, type TreeEntry } from './fsutil.js';
import { receive, unzipProject } from './unzip.js';
import { zipOf, type ZipFile } from './zipout.js';
import * as G from './git.js';
import { bringBack, forgetAside, goBack, keepReplaced, listed, look, setAside } from './aside.js';
import { compile, ENGINES, filesRead, outputBase, servedDir, synctexBackward, synctexForward, type CompileResult, type Engine } from './compile.js';
import { exportAs, importDocument } from './convert.js';
import { markedPdf, type Marked } from './marked.js';
import { lookInside } from './pdfinfo.js';
import { setupSandbox } from './sandbox.js';
import { FolderSync } from './mirror.js';
import { anonymousDir } from './submit.js';
import { distrusted, GitHosts, TOKEN_NEEDS } from './hosts.js';
import { KNOWN_HOSTS, nameOf, originOf, repoWebUrl, type HostName } from '../../shared/githosts.js';
import { movedTo, normalizeRemote, remoteEnv } from './remotes.js';

export { HttpError };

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
  /** The heading it stands under when someone chooses. */
  group: string;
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
        // The example has a button of its own.
        if (meta.example) return null;
        return {
          id: d.name,
          name: meta.name,
          description: meta.description,
          main: meta.main ?? 'main.tex',
          group: meta.group ?? 'More',
          order: meta.order ?? 99,
        };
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
  readonly waiting: Waiting;
  readonly outcomes: Outcomes;
  readonly facts: Facts;
  readonly locks = new KeyedMutex();
  readonly secrets: SecretBox;
  readonly hosts: GitHosts;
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
    const builds = path.join(config.dataDir, 'builds');
    // Projects that were on their way in when the server stopped.
    if (fs.existsSync(builds)) for (const f of fs.readdirSync(builds)) if (f.startsWith('import-')) rmrf(path.join(builds, f));
    this.secrets = new SecretBox(config.dataDir);
    this.hosts = new GitHosts(config, db, this.secrets, (user) => this.githubToken(user));
    this.waiting = new Waiting(db, this.events);
    this.outcomes = new Outcomes(db, this.waiting, this.events);
    this.facts = new Facts(db, {
      words: (id) => void this.wordCount(id),
      suggestions: (id) => this.docs.pendingChanges(id),
    });
    this.docs = new DocManager({
      projectDir: (id) => this.dir(id),
      stateDir: (id) => this.stateDir(id),
      mainFile: (id) => this.project(id).main_file,
      toUtf8: (id) => void this.toUtf8(id).catch(() => {}),
      onEdit: (projectId, userId) => this.noteEdit(projectId, userId),
      onSuggestions: (projectId, file, count, fresh) => {
        this.facts.suggestions(
          projectId,
          file,
          [...count.values()].reduce((a, b) => a + b, 0),
        );
        this.waiting.suggestions(projectId, file, count, fresh);
      },
      tell: (projectId, userId, text, kind) => this.events.tell(userId, { type: 'notice', text, kind }, projectId),
      onDecided: (projectId, file, by, decided, back) => this.outcomes.decided(projectId, file, by, decided, back),
      nameTaken: (id, userId, name) =>
        !!db
          .prepare('SELECT 1 FROM members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? AND u.id <> ? AND u.name = ? COLLATE NOCASE')
          .get(id, userId, name.trim()),
      writesPaused: (id) => this.gitBusy.has(id),
      locked: (id, rel) => this.copies(id).has(rel),
    });
    this.sandboxed = setupSandbox(config.dataDir, config.sandbox === 'off');
    this.clearLeftovers();
    this.folders = new FolderSync(config.syncDir, db, this);
    this.timers.push(setInterval(() => void this.snapshotTick(), 30_000));
    this.timers.push(setInterval(() => this.docs.sweep(), 10 * 60_000));
    this.timers.push(setInterval(() => this.sweepPreviews(), 60 * 60_000));
  }

  /** The folders are this server's alone, so a lock that is there when it starts is from one that was cut off. */
  begin() {
    for (const { id } of this.db.prepare('SELECT id FROM projects').all() as { id: string }[]) {
      try {
        G.unlock(this.dir(id));
      } catch (e) {
        console.error(`[git] ${id}`, (e as Error).message);
      }
    }
  }

  private closing = false;
  /** Someone's last window of a project closed, so this is when they last had it open. */
  left(projectId: string, userId: string) {
    if (!this.closing) this.facts.visit(projectId, userId);
  }

  async shutdown() {
    this.closing = true;
    for (const t of this.timers) clearInterval(t);
    for (const [id, t] of this.touches) (clearTimeout(t), this.touch(id));
    for (const c of this.lives.values()) c.abort();
    this.folders.stop();
    await Promise.race([Promise.allSettled(this.working.keys()), new Promise((r) => setTimeout(r, 5000).unref())]);
    for (const id of this.activity.keys()) await this.takeSnapshot(id, 'Edits before shutdown').catch(() => {});
    for (const id of this.gitBusy) await this.saved(id, 5000).catch(() => {});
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

  /** The token to sign in with at this git address. The one from GitHub opens github.com and no other place. */
  private tokenFor(user: UserRow, url: string): string | null {
    return URL.canParse(url) && new URL(url).origin === 'https://github.com' ? this.githubToken(user) : null;
  }

  private signInFor(user: UserRow, url: string): G.SignIn | null {
    const github = this.tokenFor(user, url);
    return github ? { login: 'x-access-token', token: github } : this.hosts.signInFor(user, url);
  }

  private gitError(said: string, url: string, host: HostName | null, hasToken: boolean) {
    return friendlyGitError(said, url, host, hasToken, this.config.key !== null);
  }

  /** The git host at an address, if it is one that everybody knows or that this person has connected. */
  private hostAt(user: UserRow, url: string): HostName | null {
    const origin = originOf(url);
    const known = origin ? [...KNOWN_HOSTS, ...this.hosts.list(user)].find((h) => h.origin === origin) : undefined;
    return known ? { kind: known.kind, origin: known.origin, name: known.name } : null;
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
    if (need === 'write' && role === 'viewer') throw new HttpError(403, 'You can only view this project');
    if (need === 'write' && role === 'reviewer') throw new HttpError(403, 'You can only suggest here. Ask the owner for edit access.');
    if (need === 'own' && role !== 'owner') throw new HttpError(403, 'Only the owner can do that');
    return { project, role };
  }

  listProjects(user: UserRow): DeskPaper[] {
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
    const archived = new Set(
      (this.db.prepare('SELECT project_id FROM archived WHERE user_id = ?').all(user.id) as { project_id: string }[]).map((a) => a.project_id),
    );
    const others = new Map<string, DeskPerson[]>();
    for (const m of this.db
      .prepare(
        `SELECT m.project_id, u.id, u.name FROM members m JOIN users u ON u.id = m.user_id
         WHERE m.user_id != ? AND m.project_id IN (SELECT project_id FROM members WHERE user_id = ?) ORDER BY m.role = 'owner' DESC, u.name`,
      )
      .all(user.id, user.id) as { project_id: string; id: string; name: string }[])
      (others.get(m.project_id) ?? others.set(m.project_id, []).get(m.project_id)!).push({
        id: m.id,
        name: m.name,
        color: colorIn(this.db, m.project_id, m.id),
      });
    const facts = this.facts.of(user.id);
    const hosts = user.guest ? [] : this.hosts.list(user);
    return rows.map((r) => ({
      ...facts(r.id),
      id: r.id,
      name: r.name,
      role: r.role,
      owner: r.owner_name,
      updatedAt: r.updated_at,
      createdAt: r.created_at,
      trashed: !!r.trashed,
      archived: archived.has(r.id),
      remote: r.remote_url && !user.guest ? (repoWebUrl(r.remote_url, hosts) ?? r.remote_url) : null,
      wordGoal: r.word_goal ? { words: r.word_goal, kind: r.word_goal_kind === 'limit' ? ('limit' as const) : ('goal' as const) } : null,
      people: (others.get(r.id) ?? []).slice(0, MOST_PEOPLE),
      others: others.get(r.id)?.length ?? 0,
      ...this.presence(r.id, user.id),
      thumb: this.thumbTime(r.id),
      tags: tags.get(r.id) ?? [],
    }));
  }

  /** Who has a project open. Whoever asks and has it open is there now, however long ago they came. */
  private presence(projectId: string, userId: string): Pick<DeskPaper, 'online' | 'here'> & { visitedAt?: number } {
    const now = this.events.online(projectId);
    return {
      online: now.length,
      here: now.filter((u) => u.id !== userId).map(({ id, name, color }) => ({ id, name, color })),
      ...(now.some((u) => u.id === userId) ? { visitedAt: Date.now() } : {}),
    };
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

  private touches = new Map<string, NodeJS.Timeout>();
  /** Typing is an edit as well. It is written down once a second and not with every letter. */
  private touchSoon(projectId: string) {
    if (!this.touches.has(projectId))
      this.touches.set(
        projectId,
        setTimeout(() => this.touch(projectId), 1000),
      );
  }

  touch(projectId: string) {
    clearTimeout(this.touches.get(projectId));
    this.touches.delete(projectId);
    this.facts.changed(projectId);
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
    this.facts.changed(id);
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
        data = Buffer.from(fillTemplate(data.toString('utf8'), project.name, owner.name || owner.username));
      }
      writeFileAtomic(path.join(dir, e.path), data);
    }
    if (meta.example) this.addGuide(project.id, owner);
    await G.commitAll(dir, `Create ${project.name}`, this.authorFor(owner));
    return project;
  }

  /** A suggestion and two remarks that show in the example how these work. */
  private addGuide(projectId: string, owner: UserRow) {
    const file = this.project(projectId).main_file;
    const doc = this.docs.open(projectId, file);
    const add = this.db.prepare(
      'INSERT INTO comments (id, project_id, thread_id, file, anchor, quote, user_id, body, created_at, author) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const { body, quote, anchor } of guideNotes(doc.ydoc)) {
      const id = newId(9);
      add.run(id, projectId, id, file, anchor, quote, owner.id, body, Date.now(), GUIDE.name);
    }
    // They are part of the example and no news for the list of what waits.
    doc.watchSuggestions();
    this.facts.suggestions(projectId, file, listChanges(doc.ydoc).length);
    doc.persist();
    doc.flush();
  }

  /** Takes the zip in and unpacks it on disk, so that a large project doesn't have to fit into memory. */
  async importZip(owner: UserRow, name: string, zip: Readable): Promise<ProjectRow> {
    const work = path.join(this.config.dataDir, 'builds', `import-${newId(9)}`);
    try {
      const file = path.join(work, 'project.zip');
      if (!(await receive([zip], file, this.config.maxImport))) {
        const limits = { file: this.config.maxUpload, project: this.config.maxImport };
        throw new HttpError(413, tooLarge('/import-zip', null, limits)!);
      }
      const files = path.join(work, 'files');
      const print = printOf(name, await unzipProject(file, files, this.config.maxImport * 4));
      const project = this.insertProject(owner, name, 'main.tex');
      try {
        fs.renameSync(files, this.dir(project.id));
        await G.initRepo(this.dir(project.id));
        this.detectSettings(project.id);
        await G.commitAll(this.dir(project.id), `Import ${project.name}`, this.authorFor(owner));
        this.db.prepare('UPDATE projects SET print = ? WHERE id = ?').run(print, project.id);
      } catch (e) {
        this.db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
        rmrf(this.dir(project.id));
        throw e;
      }
      return this.project(project.id);
    } finally {
      rmrf(work);
    }
  }

  /** Projects of this person that came from these very zips, and are not in the trash. */
  arrived(user: UserRow, prints: string[]): { print: string; id: string; name: string }[] {
    const find = this.db.prepare(
      `SELECT p.print, p.id, p.name FROM projects p JOIN members m ON m.project_id = p.id AND m.user_id = ? WHERE p.print = ? AND p.trashed = 0 ORDER BY p.created_at LIMIT 1`,
    );
    return prints.map((print) => find.get(user.id, print) as { print: string; id: string; name: string } | undefined).filter((x) => !!x);
  }

  /** A new project with these files in it. */
  private async projectOf(owner: UserRow, name: string, entries: Iterable<[string, Uint8Array]>): Promise<ProjectRow> {
    const project = this.insertProject(owner, name, 'main.tex');
    const dir = this.dir(project.id);
    await G.initRepo(dir);
    for (const [p, data] of entries) {
      let rel: string;
      try {
        rel = cleanRelPath(p);
      } catch {
        continue;
      }
      writeFileAtomic(resolveInside(dir, rel), data);
    }
    this.detectSettings(project.id);
    await G.commitAll(dir, `Import ${project.name}`, this.authorFor(owner));
    return this.project(project.id);
  }

  /** A Word, OpenDocument or Markdown file as a new project. */
  async importDocument(owner: UserRow, file: string, data: Uint8Array): Promise<ProjectRow> {
    const work = path.join(this.config.dataDir, 'builds', `convert-${newId(9)}`);
    try {
      return await this.projectOf(owner, file.replace(/\.\w+$/, ''), await this.during('', (life) => importDocument(file, data, work, life)));
    } finally {
      rmrf(work);
    }
  }

  async exportAs(projectId: string, to: string): Promise<Buffer> {
    await this.saved(projectId);
    const work = path.join(this.config.dataDir, 'builds', `convert-${newId(9)}`);
    try {
      return await this.during(projectId, (life) => exportAs(this.dir(projectId), this.project(projectId).main_file, to, work, life));
    } finally {
      rmrf(work);
    }
  }

  async importGit(owner: UserRow, name: string, remoteInput: string, branch?: string): Promise<ProjectRow> {
    let url = normalizeRemote(remoteInput);
    const signIn = this.signInFor(owner, url);
    await remoteEnv(this.config, url, signIn);
    const project = this.insertProject(owner, name || repoNameFrom(url), 'main.tex');
    const dir = this.dir(project.id);
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      // core.symlinks=false: a symlink committed by someone else becomes a plain file, so it can't point TeX at server files.
      const args = ['-c', 'core.symlinks=false', 'clone', '--quiet', ...(branch ? ['--branch', branch] : [])];
      const r = await this.transfer(url, signIn, (at, env) => {
        url = at;
        return G.git(path.dirname(dir), [...args, at, dir], { env, check: false, timeoutMs: 5 * 60_000, signal: this.life(project.id) });
      });
      if (r.code !== 0 && this.life(project.id).aborted) throw new HttpError(409, STOPPED.replace('sync', 'import'));
      if (r.code !== 0) throw new HttpError(400, this.gitError(r.stderr, url, this.hostAt(owner, url), !!signIn));
    } catch (e) {
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
      rmrf(dir);
      throw e;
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
    this.detectSettings(project.id);
    return this.project(project.id);
  }

  /** The main document and the compiler, as the files of a project from elsewhere give them away. */
  private detectSettings(projectId: string) {
    const dir = this.dir(projectId);
    const files = walk(dir)
      .filter((e) => e.type === 'file')
      .map((e) => e.path);
    const { main, compiler } = detectSettings(files, (rel) => textOf(fs.readFileSync(resolveInside(dir, rel))));
    this.db.prepare('UPDATE projects SET main_file = ?, compiler = ? WHERE id = ?').run(main, compiler, projectId);
  }

  async copyProject(user: UserRow, projectId: string, name: string): Promise<ProjectRow> {
    const src = this.project(projectId);
    await this.saved(projectId);
    const copy = this.insertProject(user, name || `${src.name} (copy)`, src.main_file);
    const dir = this.dir(copy.id);
    await G.initRepo(dir);
    for (const e of walk(this.dir(projectId)))
      if (e.type === 'file') writeFileAtomic(path.join(dir, e.path), fs.readFileSync(path.join(this.dir(projectId), e.path)));
    this.db.prepare('UPDATE projects SET compiler = ?, spelling = ? WHERE id = ?').run(src.compiler, src.spelling, copy.id);
    this.sharedToo(copy.id, projectId);
    // Keeps suggestions as suggestions. Without this the copy would read as if all were accepted.
    for (const d of this.docs.loadedDocs(projectId)) d.persist();
    const live = path.join(this.stateDir(projectId), 'ydocs');
    if (fs.existsSync(live)) fs.cpSync(live, path.join(this.stateDir(copy.id), 'ydocs'), { recursive: true });
    if (fs.existsSync(this.thumbFile(projectId))) writeFileAtomic(this.thumbFile(copy.id), fs.readFileSync(this.thumbFile(projectId)));
    this.facts.copied(projectId, copy.id);
    await G.commitAll(dir, `Copy of ${src.name}`, this.authorFor(user));
    return this.project(copy.id);
  }

  /** What somebody else wrote stays that in whatever project it is, also when it comes from one that its owner let people only read. */
  sharedToo(projectId: string, from: string) {
    const [here, there] = [this.project(projectId), this.project(from)];
    if (there.was_shared || there.owner_id !== here.owner_id) this.db.prepare('UPDATE projects SET was_shared = 1 WHERE id = ?').run(projectId);
  }

  async deleteProject(projectId: string) {
    this.life(projectId);
    this.lives.get(projectId)!.abort();
    await Promise.allSettled([...this.working].flatMap(([w, id]) => (id === projectId ? [w] : [])));
    await this.lastCompile.get(projectId)?.after;
    // What git does to the folder comes to its end first.
    await this.locks.get(projectId).run(async () => {});
    this.lives.delete(projectId);
    for (const key of this.lastCompile.keys()) if (key.split(':')[0] === projectId) this.lastCompile.delete(key);
    this.submissions.delete(projectId);
    this.docs.closeProject(projectId);
    this.events.kick(projectId);
    this.waiting.drop('project_id = ?', projectId);
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    rmrf(this.dir(projectId));
    rmrf(this.stateDir(projectId));
    rmrf(this.buildDir(projectId));
    rmrf(anonymousDir(this.config, projectId));
  }

  updateSettings(
    projectId: string,
    patch: { name?: string; mainFile?: string; compiler?: string; autoSync?: boolean; trackAll?: boolean; wordGoal?: unknown; spelling?: unknown },
  ) {
    const goal = patch.wordGoal === undefined ? undefined : readGoal(patch.wordGoal);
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
    if (patch.spelling !== undefined) {
      const spelling = readSpelling(patch.spelling);
      if (spelling === undefined) throw new HttpError(400, 'Unknown language');
      this.db.prepare('UPDATE projects SET spelling = ? WHERE id = ?').run(spelling, projectId);
    }
    if (goal !== undefined)
      this.db.prepare('UPDATE projects SET word_goal = ?, word_goal_kind = ? WHERE id = ?').run(goal?.words ?? null, goal?.kind ?? null, projectId);
    this.events.emit(projectId, { type: 'settings' });
  }

  setMainFile(projectId: string, rel: string) {
    this.db.prepare('UPDATE projects SET main_file = ? WHERE id = ?').run(rel, projectId);
    this.facts.changed(projectId);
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

  /** Guests may change what a paper is made of. Anything else could be run by a git host or a program on somebody's disk. */
  private notForGuests(user: { guest?: number | boolean }, rel: string, folder = false) {
    const clean = cleanRelPath(rel);
    if (user.guest && !(folder ? isPaperFolder(clean) : isPaperFile(clean))) throw new HttpError(403, notWithALink(clean, false, folder));
  }

  /** The same for a file or a folder that is there, with all that is in it. `to` is the name it would get. */
  private notForGuestsInside(projectId: string, user: { guest?: number | boolean }, rel: string, to?: string) {
    if (!user.guest) return;
    const [from, abs] = [cleanRelPath(rel), resolveInside(this.dir(projectId), rel)];
    const isDir = !!fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory();
    const files = isDir
      ? walk(this.dir(projectId))
          .filter((e) => e.type === 'file' && e.path.startsWith(`${from}/`))
          .map((e) => e.path.slice(from.length))
      : [''];
    for (const at of [from, ...(to === undefined ? [] : [cleanRelPath(to)])]) {
      this.notForGuests(user, at, isDir);
      for (const f of files) this.notForGuests(user, at + f);
    }
  }

  createFile(projectId: string, user: UserRow, rel: string, content = '') {
    this.notForGuests(user, rel);
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs)) throw new HttpError(409, 'A file or folder with that name already exists');
    this.docs.clean(projectId, cleanRelPath(rel));
    writeFileAtomic(abs, content);
    this.changed(projectId, user.id);
  }

  createFolder(projectId: string, user: UserRow, rel: string) {
    this.notForGuests(user, rel, true);
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs)) throw new HttpError(409, 'A file or folder with that name already exists');
    fs.mkdirSync(abs, { recursive: true });
    // Git ignores empty folders, so drop a placeholder that keeps it after a sync.
    fs.writeFileSync(path.join(abs, '.gitkeep'), '');
    this.changed(projectId, user.id);
  }

  /** The files that are copies from elsewhere, by project. Asked for with every keystroke, so it is remembered. */
  private copiesOf = new Map<string, Set<string>>();
  copies(projectId: string): Set<string> {
    let set = this.copiesOf.get(projectId);
    if (!set) {
      const rows = this.db.prepare('SELECT path FROM file_sources WHERE project_id = ?').all(projectId) as unknown as { path: string }[];
      this.copiesOf.set(projectId, (set = new Set(rows.map((r) => r.path))));
    }
    return set;
  }

  linksChanged(projectId: string) {
    this.copiesOf.delete(projectId);
    this.events.emit(projectId, { type: 'tree' });
  }

  /** What someone uploads by hand. A copy from elsewhere has to stop being one first. */
  upload(projectId: string, user: UserRow, rel: string, data: Buffer) {
    this.notForGuests(user, rel);
    if (this.copies(projectId).has(rel)) throw new HttpError(409, COPY_NOTE);
    this.fill(projectId, user, rel, data);
  }

  fill(projectId: string, user: UserRow, rel: string, data: Buffer) {
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) throw new HttpError(409, 'A folder with that name exists');
    this.docs.flushProject(projectId);
    this.docs.clean(projectId, cleanRelPath(rel));
    writeFileAtomic(abs, data);
    if (isTextPath(rel)) this.docs.reloadProject(projectId, [rel]);
    this.changed(projectId, user.id);
  }

  rename(projectId: string, user: UserRow, from: string, to: string) {
    this.notForGuestsInside(projectId, user, from, to);
    const dir = this.dir(projectId);
    const absFrom = resolveInside(dir, from);
    const absTo = resolveInside(dir, to);
    if (!fs.existsSync(absFrom)) throw new HttpError(404, 'File not found');
    if (fs.existsSync(absTo)) throw new HttpError(409, 'A file or folder with that name already exists');
    const cFrom = cleanRelPath(from);
    const cTo = cleanRelPath(to);
    if (cTo.startsWith(cFrom + '/')) throw new HttpError(400, 'Cannot move a folder into itself');
    this.docs.flushProject(projectId);
    fs.mkdirSync(path.dirname(absTo), { recursive: true });
    fs.renameSync(absFrom, absTo);
    this.docs.rename(projectId, cFrom, cTo);
    const p = this.project(projectId);
    if (p.main_file === cFrom) this.setMainFile(projectId, cTo);
    else if (p.main_file.startsWith(cFrom + '/')) this.setMainFile(projectId, cTo + p.main_file.slice(cFrom.length));
    this.db
      .prepare("UPDATE comments SET file = ? || substr(file, ?) WHERE project_id = ? AND (file = ? OR substr(file, 1, ?) = ? || '/')")
      .run(cTo, cFrom.length + 1, projectId, cFrom, cFrom.length + 1, cFrom);
    this.db
      .prepare("UPDATE waiting SET file = ? || substr(file, ?) WHERE project_id = ? AND (file = ? OR substr(file, 1, ?) = ? || '/')")
      .run(cTo, cFrom.length + 1, projectId, cFrom, cFrom.length + 1, cFrom);
    this.facts.renamed(projectId, cFrom, cTo);
    this.db
      .prepare("UPDATE file_sources SET path = ? || substr(path, ?) WHERE project_id = ? AND (path = ? OR substr(path, 1, ?) = ? || '/')")
      .run(cTo, cFrom.length + 1, projectId, cFrom, cFrom.length + 1, cFrom);
    this.copiesOf.delete(projectId);
    this.changed(projectId, user.id);
    this.events.emit(projectId, { type: 'renamed', from: cFrom, to: cTo });
  }

  remove(projectId: string, user: UserRow, rel: string) {
    this.notForGuestsInside(projectId, user, rel);
    const abs = resolveInside(this.dir(projectId), rel);
    if (!fs.existsSync(abs)) throw new HttpError(404, 'File not found');
    const clean = cleanRelPath(rel);
    this.docs.forget(projectId, clean);
    rmrf(abs);
    this.db
      .prepare("DELETE FROM file_sources WHERE project_id = ? AND (path = ? OR substr(path, 1, ?) = ? || '/')")
      .run(projectId, clean, clean.length + 1, clean);
    this.copiesOf.delete(projectId);
    this.changed(projectId, user.id);
  }

  // ---------------------------------------------------------------- search and replace
  private textFiles(projectId: string) {
    return this.tree(projectId).filter((e) => e.text && e.size <= 5_000_000);
  }

  private searches = new SearchLine();

  search(projectId: string, user: UserRow, body: SearchQuery) {
    return this.searches.run(user.id, async () => {
      const finds = finder(body);
      const hits: SearchHit[] = [];
      let total = 0;
      let files = 0;
      try {
        if (finds)
          for (const { path: file } of this.textFiles(projectId)) {
            const text = this.docs.readText(projectId, file) ?? '';
            const found = await finds.find(text);
            // Others get a turn between two files.
            await new Promise((r) => setImmediate(r));
            if (!found.length) continue;
            files++;
            total += found.length;
            if (hits.length < MAX_HITS) hits.push(...placeHits(file, text, found.slice(0, MAX_HITS - hits.length)));
          }
      } finally {
        finds?.close();
      }
      return { hits, total, files, cut: total > hits.length };
    });
  }

  /** Replaces every match. With `suggest`, or for people who may only suggest, each change waits for a decision. */
  async replaceAll(projectId: string, user: UserRow, role: Role, body: SearchQuery & { replacement?: unknown; suggest?: unknown }) {
    if (role === 'viewer') throw new HttpError(403, 'You can only view this project');
    if (!(await this.search(projectId, user, body)).total) return { replaced: 0, files: 0 };
    return this.searches.run(user.id, () => this.replaceNow(projectId, user, role, body));
  }

  private async replaceNow(projectId: string, user: UserRow, role: Role, body: SearchQuery & { replacement?: unknown; suggest?: unknown }) {
    const suggest = role === 'reviewer' || !!this.project(projectId).track_all || !!body.suggest;
    const replacement = String(body.replacement ?? '').slice(0, 10_000);
    const finds = finder(body)!;
    const read = (file: string) => this.docs.readText(projectId, file) ?? '';
    const edits = async (text: string) => (await finds.find(text, replacement)).map((m) => ({ from: m.from, to: m.to, insert: m.insert! }));
    try {
      await this.takeSnapshot(projectId, 'Before replacing in all files');
      // Everything is found before anything changes, so a search that takes too long changes nothing.
      const work: { file: string; text: string; edits: Edit[] }[] = [];
      for (const { path: file } of this.textFiles(projectId)) {
        if (this.copies(projectId).has(file) || (user.guest && !isPaperFile(file))) continue;
        const text = read(file);
        const found = await edits(text);
        if (found.length) work.push({ file, text, edits: found });
      }
      const replaced = work.reduce((n, w) => n + w.edits.length, 0);
      if (replaced > 20_000) throw new HttpError(400, `That would change ${replaced} places. Search for something longer.`);
      if (suggest && replaced > 2000) throw new HttpError(400, `That would make ${replaced} suggestions. Search for something longer.`);
      for (const w of work) {
        // Someone may have typed while the files before this one were done, or while this one is looked at again.
        for (let now = read(w.file); now !== w.text; now = read(w.file)) Object.assign(w, { text: now, edits: await edits(now) });
        if (w.edits.length) this.docs.edit(projectId, w.file, w.edits, user, suggest);
        // Others get a turn between two files.
        await new Promise((r) => setImmediate(r));
      }
      if (replaced) this.changed(projectId, user.id);
      return { replaced, files: work.length };
    } finally {
      finds.close();
    }
  }

  /** Changes a few places in some files, as this person may: a reviewer's changes wait for a decision. Says whether they do. */
  editFiles(projectId: string, user: UserRow, role: Role, work: Map<string, { from: number; to: number; insert: string }[]>, suggest = false): boolean {
    if (role === 'viewer') throw new HttpError(403, 'You can only view this project');
    const tracked = role === 'reviewer' || !!this.project(projectId).track_all || suggest;
    for (const [file, edits] of work) this.docs.edit(projectId, file, edits, user, tracked);
    if (work.size) this.changed(projectId, user.id);
    return tracked;
  }

  // ---------------------------------------------------------------- comments
  /** Changes what someone wrote. Only they can do that. */
  editComment(projectId: string, user: UserRow, id: string, typed: unknown): { id: string; body: string; editedAt: number } {
    const c = this.db.prepare('SELECT user_id, author FROM comments WHERE project_id = ? AND id = ?').get(projectId, id) as
      { user_id: string; author: string | null } | undefined;
    if (!c) throw new HttpError(404, 'This comment is gone. Someone deleted it.');
    if (c.user_id !== user.id || c.author !== null) throw new HttpError(403, 'You can only change your own comments');
    const body = keepMentions(
      String(typed ?? '')
        .trim()
        .slice(0, 5000),
      (x) => !!this.role(projectId, x),
    );
    if (!body) throw new HttpError(400, 'Write a comment first');
    const editedAt = Date.now();
    this.db.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').run(body, editedAt, id);
    // Whoever has not looked yet reads the new words.
    this.db.prepare('UPDATE waiting SET text = ? WHERE project_id = ? AND comment_id = ?').run(body.slice(0, 1000), projectId, id);
    this.events.emit(projectId, { type: 'comments' });
    return { id, body, editedAt };
  }

  /** Starts a thread on a passage, or answers one. With `whole` it is about the whole paper, and its file is an empty name. */
  addComment(projectId: string, user: UserRow, input: Record<string, unknown>, whole = false): { id: string; threadId: string } {
    const body = keepMentions(
      String(input.body ?? '')
        .trim()
        .slice(0, 5000),
      (id) => !!this.role(projectId, id),
    );
    if (!body) throw new HttpError(400, 'Write a comment first');
    const id = newId(9);
    const threadId = input.threadId ? String(input.threadId) : id;
    let at: { file: string; anchor: string; quote: string } | undefined;
    if (input.threadId) {
      at = this.db
        .prepare('SELECT file, anchor, quote FROM comments WHERE project_id = ? AND thread_id = ? ORDER BY created_at LIMIT 1')
        .get(projectId, threadId) as typeof at;
      if (!at) throw new HttpError(404, 'Thread not found');
    } else if (whole) at = { file: '', anchor: '', quote: String(input.quote ?? '').slice(0, 500) };
    else {
      if (typeof input.anchor !== 'string') throw new HttpError(400, 'anchor is missing');
      at = { file: cleanRelPath(input.file), anchor: input.anchor.slice(0, 4000), quote: String(input.quote ?? '').slice(0, 500) };
    }
    this.db
      .prepare('INSERT INTO comments (id, project_id, thread_id, file, anchor, quote, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, threadId, at.file, at.anchor, at.quote, user.id, body, Date.now());
    const tell = this.outcomes.answered(projectId, threadId, user.id);
    this.events.emit(projectId, { type: 'comments' });
    this.waiting.message(projectId, user.id, body, { id: threadId, file: at.file || null, comment: id }, tell);
    return { id, threadId };
  }

  // ---------------------------------------------------------------- what runs for a project
  private lives = new Map<string, AbortController>();
  private working = new Map<Promise<unknown>, string>();

  /** Ends when the project is deleted or the server stops, and with it every program that runs for the project. */
  life(projectId: string): AbortSignal {
    let life = this.lives.get(projectId);
    if (!life) this.lives.set(projectId, (life = new AbortController()));
    if (this.closing) life.abort();
    return life.signal;
  }

  /** Runs something that starts programs. Whoever ends the project waits until it has tidied up. */
  async during<T>(projectId: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const work = fn(this.life(projectId));
    this.working.set(work, projectId);
    try {
      return await work;
    } finally {
      this.working.delete(work);
    }
  }

  /** The same, as soon as there is room for another TeX. */
  async compileSlot<T>(fn: (signal: AbortSignal) => Promise<T>, projectId = ''): Promise<T> {
    const life = this.life(projectId);
    while (this.compileActive >= this.compileSlots && !life.aborted)
      await new Promise<void>((go) => {
        const leave = () => {
          this.compileWaiters = this.compileWaiters.filter((w) => w !== turn);
          go();
        };
        const turn = () => (life.removeEventListener('abort', leave), go());
        this.compileWaiters.push(turn);
        life.addEventListener('abort', leave, { once: true });
      });
    if (life.aborted) throw new HttpError(409, 'This was stopped, because the project was deleted or the server is restarting.');
    this.compileActive++;
    try {
      return await this.during(projectId, fn);
    } finally {
      this.compileActive--;
      this.compileWaiters.shift()?.();
    }
  }

  /** Chapters and drafts are looked at once. Those nobody made again for a day only take up room. */
  sweepPreviews(now = Date.now()) {
    for (const [key, r] of this.lastCompile) {
      const [projectId, userId] = key.split(':');
      if (!userId || this.compiles.has(key) || now - parseInt(r.buildId, 36) < 24 * 60 * 60_000) continue;
      rmrf(this.partDir(projectId, userId));
      this.lastCompile.delete(key);
    }
  }

  /** Takes away what a server that was cut off left in the build folder: finished work is copied from there at once. */
  private clearLeftovers() {
    const builds = path.join(this.config.dataDir, 'builds');
    if (!fs.existsSync(builds)) return;
    const known = new Set((this.db.prepare('SELECT id FROM projects').all() as { id: string }[]).map((p) => p.id));
    for (const name of fs.readdirSync(builds)) {
      if (name.startsWith('.')) continue;
      const dir = path.join(builds, name);
      if (!known.has(name)) rmrf(dir);
      else for (const part of fs.readdirSync(dir)) if (part.startsWith('part-')) rmrf(path.join(dir, part));
    }
  }

  // ---------------------------------------------------------------- compile
  /** Compiles the document. With `only` it is just the chapter that file is in, with `draft` it has no pictures, and both are for that one person. */
  async compile(
    projectId: string,
    opts: { stopOnError?: boolean; only?: { file: string; userId: string }; draft?: { userId: string } } = {},
  ): Promise<CompileResult> {
    const mine = opts.only?.userId ?? opts.draft?.userId;
    const key = mine ? `${projectId}:${mine}` : projectId;
    const existing = this.compiles.get(key);
    if (existing) {
      // A compile is already running: run once more afterwards so the newest edits are included.
      existing.again = true;
      if (mine) Object.assign(existing, { file: opts.only?.file ?? null, draft: !!opts.draft });
      await existing.running.catch(() => {});
      const next = this.compiles.get(key);
      if (next) return next.running;
      return this.lastCompile.get(key)!;
    }
    const controller = new AbortController();
    const entry = { running: null as unknown as Promise<CompileResult>, again: false, controller, file: opts.only?.file ?? null, draft: !!opts.draft };
    const run = async (life: AbortSignal): Promise<CompileResult> => {
      let result: CompileResult;
      do {
        entry.again = false;
        await this.lastCompile.get(projectId)?.after;
        const part = !!mine;
        this.events.emit(projectId, { type: 'compile', state: 'running', part });
        await this.saved(projectId);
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
                message: `The main document ${p.main_file} is missing.`,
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
          result = await this.compileSlot(
            () =>
              compile(
                {
                  projectDir: this.dir(projectId),
                  buildDir: this.buildDir(projectId),
                  mainFile: p.main_file,
                  engine: p.compiler as Engine,
                  timeoutSec: this.config.compileTimeout,
                  shellEscape: this.config.shellEscape,
                  stopOnError: opts.stopOnError,
                  only: mine && entry.file ? { file: entry.file, dir: this.partDir(projectId, mine) } : undefined,
                  draft: mine && entry.draft ? { dir: this.partDir(projectId, mine) } : undefined,
                  allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
                  onPartial: (buildId) => this.events.emit(projectId, { type: 'compile', state: 'partial', buildId }),
                },
                AbortSignal.any([controller.signal, life]),
              ),
            projectId,
          );
        }
        this.lastCompile.set(key, result);
        // A compile that someone stopped says nothing about the paper.
        if (!part && !controller.signal.aborted && !life.aborted)
          this.facts.compiled(projectId, result.status, result.entries.filter((e) => e.severity === 'error').length, result.pages);
        this.events.emit(projectId, { type: 'compile', state: 'done', status: result.status, buildId: result.buildId, part });
      } while (entry.again && !life.aborted);
      return result;
    };
    entry.running = this.during(projectId, run).finally(() => this.compiles.delete(key));
    this.compiles.set(key, entry);
    return entry.running;
  }

  private cleaning = new Map<string, Promise<Buffer>>();
  /** The PDF of the paper without the suggestions that nobody decided about. The usual one has them in it. */
  cleanPdf(projectId: string): Promise<Buffer> {
    const running = this.cleaning.get(projectId);
    if (running) return running;
    const mine = this.during(projectId, (life) => this.withoutSuggestions(projectId, life)).finally(() => this.cleaning.delete(projectId));
    this.cleaning.set(projectId, mine);
    return mine;
  }

  private async withoutSuggestions(projectId: string, life: AbortSignal): Promise<Buffer> {
    const waiting = this.docs.pendingChanges(projectId);
    if (!waiting.length) {
      const file = this.pdfPath(projectId);
      if (!fs.existsSync(file)) throw new HttpError(404, 'No PDF yet. Compile first.');
      return fs.promises.readFile(file);
    }
    const p = this.project(projectId);
    const dir = this.dir(projectId);
    const work = path.join(this.config.dataDir, 'builds', `${projectId}-clean-${newId(6)}`);
    const [src, buildDir] = [path.join(work, 'src'), path.join(work, 'out')];
    try {
      await this.saved(projectId);
      await fs.promises.cp(dir, src, {
        recursive: true,
        filter: (f) => path.basename(f) !== '.git' && !fs.lstatSync(f, { throwIfNoEntry: false })?.isSymbolicLink(),
      });
      for (const { path: rel } of waiting) writeFileAtomic(resolveInside(src, rel), textBefore(this.docs.open(projectId, rel).ydoc));
      const opts = {
        projectDir: src,
        buildDir,
        mainFile: p.main_file,
        engine: p.compiler as Engine,
        timeoutSec: this.config.compileTimeout,
        shellEscape: false,
        once: true,
        allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
      };
      const r = await this.compileSlot(() => compile(opts, life), projectId);
      if (!r.pdf) {
        const why = r.entries.find((e) => e.severity === 'error')?.message ?? '';
        throw new HttpError(400, `Without the undecided suggestions the paper does not compile. ${why}`.trim());
      }
      return await fs.promises.readFile(path.join(servedDir(buildDir), `${outputBase(p.main_file)}.pdf`));
    } finally {
      rmrf(work);
    }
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
    this.touchSoon(projectId);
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

  /** Saves a history point if anything changed since the last one. The files in `also` are in it even when .gitignore names them. */
  async takeSnapshot(projectId: string, message?: string, also?: string[]): Promise<string | null> {
    const a = this.activity.get(projectId);
    this.activity.delete(projectId);
    if (!fs.existsSync(this.dir(projectId))) return null;
    await this.saved(projectId);
    return this.locks.get(projectId).run(async () => {
      this.docs.flushProject(projectId);
      const names = a ? [...a.users.values()] : [];
      const firstUser = a ? this.user([...a.users.keys()][0]) : undefined;
      const author = firstUser ? this.authorFor(firstUser) : { name: 'Open-OverLeaf', email: 'open-overleaf@localhost' };
      const msg = message ?? (names.length ? `Edits by ${names.join(', ')}` : 'Edits');
      const sha = await G.snapshot(this.dir(projectId), msg, author, also);
      this.facts.settle(projectId);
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
    await this.saved(projectId);
    await this.locks.get(projectId).run(async () => {
      this.docs.flushProject(projectId);
      const dir = this.dir(projectId);
      if (await G.mergeInProgress(dir)) throw new HttpError(409, 'A merge is open in this project. Finish or cancel it in Open-OverLeaf first.');
      const names = this.activity.get(projectId)?.users;
      // Whoever typed is the author, not whoever happens to clone.
      const author = this.user([...(names?.keys() ?? [])][0] ?? '') ?? this.user(this.project(projectId).owner_id) ?? user;
      const by = names?.size ? ` by ${[...names.values()].join(', ')}` : '';
      if (await G.commitAll(dir, `Edits in Open-OverLeaf${by}`, this.authorFor(author))) this.events.emit(projectId, { type: 'history' });
    });
  }

  /**
   * Runs a push while the folder belongs to git. Open editors then merge in what it changed. `run` answers with the commit
   * that git was ready to take. With `look` it goes only that far, and takes nothing.
   */
  async receivePush(projectId: string, user: UserRow, run: (look: boolean) => Promise<string | null>) {
    await this.takeSnapshot(projectId);
    const dir = this.dir(projectId);
    let before: string | null = null;
    const own: string[] = [];
    const work = this.withGit(projectId, async () => {
      if (await G.mergeInProgress(dir)) throw new HttpError(409, 'A merge is open in this project. Finish or cancel it in Open-OverLeaf first.');
      // Anything typed since the client looked becomes a commit it doesn't know, so the hook in githttp.ts asks it to pull first.
      await G.commitAll(dir, 'Edits in Open-OverLeaf', this.authorFor(user));
      before = await G.headSha(dir);
      own.push(...(await this.keepOwn(projectId)));
      const was = await look(dir);
      const next = was.own.length ? await run(true) : null;
      if (next) await setAside(dir, was, next);
      try {
        const taken = await run(false);
        if (taken && (await G.headSha(dir)) === before) await goBack(dir, was, taken);
      } finally {
        own.push(...(await this.keepOwn(projectId)));
      }
    });
    await work.finally(() => this.tellOwn(projectId, own));
    if (!fs.existsSync(path.join(dir, this.project(projectId).main_file))) this.setMainFile(projectId, detectMainFile(dir));
    this.touch(projectId);
    this.events.emit(projectId, { type: 'history' });
    if ((await G.headSha(dir)) !== before) this.events.emit(projectId, { type: 'pushed', by: user.name || user.username });
  }

  /** The files of the project that git has put others in the place of. A version has them then. */
  private keepOwn(projectId: string): Promise<string[]> {
    return keepReplaced(this.dir(projectId), this.authorFor(this.user(this.project(projectId).owner_id)!));
  }

  private ownNews(files: string[]): string {
    const many = files.length > 1;
    return `Git has brought in ${listed(files)} from your co-authors. You had ${many ? 'files' : 'a file'} of the same name that ${many ? 'were' : 'was'} not in git. History has ${many ? 'them' : 'it'}.`;
  }

  private newsFile = (projectId: string) => path.join(this.dir(projectId), '.git', 'ool-news.json');
  /** Tells everybody who has the project open, but not `except`. When nobody is there, it waits for the next one. */
  private tellOwn(projectId: string, files: string[], except?: string) {
    if (!files.length) return;
    const here = this.events.online(projectId).filter((u) => ['owner', 'editor'].includes(this.role(projectId, u.id) ?? ''));
    for (const u of here) if (u.id !== except) this.events.tell(u.id, { type: 'notice', text: this.ownNews(files) }, projectId);
    if (!here.length && !except) writeFileAtomic(this.newsFile(projectId), JSON.stringify([...new Set([...this.waitingNews(projectId), ...files])]));
  }

  private waitingNews(projectId: string): string[] {
    const file = this.newsFile(projectId);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  }

  /** Somebody has opened the project. */
  joined(projectId: string, userId: string) {
    const files = this.waitingNews(projectId);
    if (!files.length || !['owner', 'editor'].includes(this.role(projectId, userId) ?? '')) return;
    this.events.tell(userId, { type: 'notice', text: this.ownNews(files) }, projectId);
    fs.rmSync(this.newsFile(projectId), { force: true });
  }

  async versionFile(projectId: string, sha: string, rel: string) {
    return G.showFile(this.dir(projectId), sha, cleanRelPath(rel));
  }

  async diff(projectId: string, from: string | null, to: string, rel: string, whole = false, was = rel) {
    const ok = (s: string) => /^[0-9a-f]{7,64}$/i.test(s);
    if ((from && !ok(from)) || (to !== 'WORKTREE' && !ok(to))) throw new HttpError(400, 'Bad version id');
    await this.takeSnapshot(projectId);
    return G.diffFile(this.dir(projectId), from, to, cleanRelPath(rel), whole, was);
  }

  async changedSince(projectId: string, from: string, to = 'WORKTREE') {
    const ok = (s: string) => /^[0-9a-f]{40}$/.test(s);
    if (!ok(from) || (to !== 'WORKTREE' && !ok(to))) throw new HttpError(400, 'Bad version id');
    await this.saved(projectId);
    return G.changedBetween(this.dir(projectId), from, to).catch(() => {
      throw new HttpError(400, 'There is no such version');
    });
  }

  renamedSince(projectId: string, from: string) {
    return G.renamedBetween(this.dir(projectId), from, 'WORKTREE');
  }

  /** The files the paper is made of: what its text brings in, and what TeX read in the last compile. */
  paperFiles(projectId: string): Set<string> {
    const main = this.project(projectId).main_file;
    return new Set([...partsOf(main, (rel) => this.docs.readText(projectId, rel)), ...filesRead(this.dir(projectId), this.buildDir(projectId), main)]);
  }

  /** The files of one version, packed. */
  async zipVersion(projectId: string, sha: string): Promise<AsyncGenerator<Uint8Array>> {
    const dir = this.dir(projectId);
    const names = await this.namesAt(projectId, sha);
    return zipOf(names.map((rel): ZipFile => ({ name: cleanRelPath(rel), from: { get: () => G.showFile(dir, sha, rel) } })));
  }

  private async namesAt(projectId: string, sha: string): Promise<string[]> {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new HttpError(400, 'Bad version id');
    return G.listTree(this.dir(projectId), sha).catch(() => {
      throw new HttpError(400, 'There is no such version');
    });
  }

  /** The files of a version, or of now when `sha` is 'WORKTREE'. */
  private async filesAt(projectId: string, sha: string, want: (rel: string) => boolean = () => true): Promise<Map<string, Buffer>> {
    const dir = this.dir(projectId);
    const files = new Map<string, Buffer>();
    if (sha === 'WORKTREE') {
      for (const e of walk(dir)) if (e.type === 'file' && want(e.path)) files.set(e.path, fs.readFileSync(path.join(dir, e.path)));
      return files;
    }
    for (const rel of (await this.namesAt(projectId, sha)).filter(want)) {
      const data = await G.showFile(dir, sha, rel);
      if (data) files.set(cleanRelPath(rel), data);
    }
    return files;
  }

  /** A PDF of the newer version with the changes since the older one marked. */
  async markedPdf(projectId: string, from: string, to: string): Promise<Marked> {
    if (from === 'WORKTREE') throw new HttpError(400, 'Bad version id');
    const p = this.project(projectId);
    await this.saved(projectId);
    const older = await this.filesAt(projectId, from, (rel) => /\.(tex|ltx)$/i.test(rel));
    const newer = await this.filesAt(projectId, to);
    // Compared letter by letter, so both have to be in the same encoding.
    for (const files of [older, newer]) for (const [rel, text] of inUtf8(p.main_file, files)) files.set(rel, Buffer.from(text));
    const opts = {
      mainFile: p.main_file,
      engine: p.compiler as Engine,
      timeoutSec: this.config.compileTimeout,
      allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
      read: filesRead(this.dir(projectId), this.buildDir(projectId), p.main_file),
      renamed: await G.renamedBetween(this.dir(projectId), from, to),
    };
    const work = path.join(this.config.dataDir, 'builds', `${projectId}-marked-${newId(6)}`);
    return this.compileSlot((life) => markedPdf(work, older, newer, opts, life), projectId);
  }

  private putBack(projectId: string, rel: string, data: Buffer | string) {
    const abs = resolveInside(this.dir(projectId), rel);
    if (fs.existsSync(abs) && fs.readFileSync(abs).equals(Buffer.from(data as string))) return;
    if (isTextPath(rel)) this.docs.dropSuggestions(projectId, rel);
    writeFileAtomic(abs, data);
  }

  /** A file from before the project was saved as UTF-8 has to fit the others as they are now. */
  private async likeTheOthers(projectId: string, sha: string, rel: string, data: Buffer): Promise<string | undefined> {
    if (!texReads(rel) || this.docs.isOld(projectId)) return undefined;
    const main = this.project(projectId).main_file;
    const then = await G.showFile(this.dir(projectId), sha, main);
    return inUtf8(main, [...(then && main !== rel ? [[main, then] as [string, Buffer]] : []), [rel, data]]).get(rel);
  }

  /** Restores one file, or the whole project when rel is omitted, to an older version. */
  async restore(projectId: string, user: UserRow, sha: string, rel?: string) {
    const dir = this.dir(projectId);
    // With the files that .gitignore names, where the older version has others in their place.
    await this.takeSnapshot(projectId, 'Before restoring an older version', rel ? [cleanRelPath(rel)] : await G.listTree(dir, sha));
    await this.withGit(projectId, async () => {
      if (rel) {
        const clean = cleanRelPath(rel);
        const data = await G.showFile(dir, sha, clean);
        if (!data) throw new HttpError(404, 'That file does not exist in this version');
        this.putBack(projectId, clean, (await this.likeTheOthers(projectId, sha, clean, data)) ?? data);
      } else {
        const files = new Set(await G.listTree(dir, sha));
        const own = new Set((await look(dir)).own);
        for (const e of walk(dir)) if (e.type === 'file' && !files.has(e.path) && !own.has(e.path)) rmrf(path.join(dir, e.path));
        for (const f of files) {
          const data = await G.showFile(dir, sha, f);
          if (data) this.putBack(projectId, f, data);
        }
        removeEmptyDirs(dir);
      }
    });
    this.noteEdit(projectId, user.id);
    await this.takeSnapshot(projectId, rel ? `Restored ${rel} from an older version` : 'Restored an older version');
    this.changed(projectId);
  }

  // ---------------------------------------------------------------- whose folder it is
  private converting = new Map<string, Promise<void>>();

  /** Someone changed a file from before UTF-8: the files as they were go into the history, and then all of them are saved as UTF-8. */
  private toUtf8(projectId: string): Promise<void> {
    let run = this.converting.get(projectId);
    if (run) return run;
    run = this.locks
      .get(projectId)
      .run(async () => {
        if (!fs.existsSync(this.dir(projectId))) return;
        await G.snapshot(this.dir(projectId), BEFORE_UTF8, this.authorFor(this.user(this.project(projectId).owner_id)!));
        const said = this.docs.inUtf8(projectId);
        this.events.emit(projectId, { type: 'notice', text: utf8Notice(said) });
        this.events.emit(projectId, { type: 'history' });
      })
      .catch((e) => {
        for (const d of this.docs.loadedDocs(projectId)) if (d.unsaved) d.trouble(e);
        throw e;
      })
      .finally(() => this.converting.delete(projectId));
    this.converting.set(projectId, run);
    return run;
  }

  /**
   * Waits until the folder is ours and holds what people typed. A push to a slow server can take minutes, so after a
   * while it goes on with the folder as it is. False then.
   */
  async saved(projectId: string, ms = 15_000): Promise<boolean> {
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    const end = new Promise<void>((r) => (timer = setTimeout(() => ((late = true), r()), ms)));
    try {
      for (;;) {
        this.docs.flushProject(projectId);
        const wait = this.converting.get(projectId) ?? (this.gitBusy.has(projectId) ? this.locks.get(projectId).run(async () => {}) : null);
        if (!wait) return true;
        await Promise.race([wait, end]);
        if (late) return false;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether git or a restore owns the folder at this moment. */
  gitAtWork(projectId: string): boolean {
    return this.gitBusy.has(projectId) || this.converting.has(projectId);
  }

  /** Whether a merge waits for people to choose. Until then the files hold both versions. */
  merging(projectId: string): boolean {
    return G.merging(this.dir(projectId));
  }

  /** The same for whoever wants to change files, and must not do it while git or a restore is at work. */
  async free(projectId: string): Promise<void> {
    if (!(await this.saved(projectId))) throw new HttpError(409, 'The files are being synced right now. Try again in a minute.');
  }

  // ---------------------------------------------------------------- git sync
  /**
   * Runs fn while the project folder belongs to git: editor writes wait, open docs are
   * flushed first and re-read afterwards so concurrent typing merges with the result.
   */
  async withGit<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    return this.locks.get(projectId).run(async () => {
      this.docs.flushProject(projectId);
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

  /**
   * Has git talk to a remote, if it may go there. GitLab sends an address without .git at its end on to the one with it,
   * and GitHub sends the old name of a repository on to the new one.
   */
  private async transfer(url: string, signIn: string | G.SignIn | null, run: (url: string, env: Record<string, string>) => Promise<G.GitResult>) {
    // The address in its usual spelling, as new links have it.
    if (/^https?:/i.test(url) && URL.canParse(url)) url = new URL(url).href;
    const r = await run(url, await remoteEnv(this.config, url, signIn));
    if (r.code === 0 || !MOVED.test(r.stderr)) return r;
    const next =
      signIn && originOf(url) === 'https://github.com'
        ? await movedTo(url, typeof signIn === 'string' ? signIn : signIn.token)
        : /^https?:.*[^/]$/.test(url) && !url.endsWith('.git')
          ? `${url}.git`
          : null;
    if (!next) return r;
    const again = await run(next, await remoteEnv(this.config, next, signIn));
    return again.code === 0 ? again : r;
  }

  /** Runs a fetch or a push with the repository that the project is linked to. */
  private withRemote(projectId: string, user: UserRow, args: string[], timeoutMs: number) {
    const linked = this.project(projectId).remote_url;
    if (!linked) throw new HttpError(409, 'The repository was unlinked meanwhile');
    return this.transfer(linked, this.signInFor(user, linked), async (url, env) => {
      const [dir, signal] = [this.dir(projectId), this.life(projectId)];
      // Git keeps the address as well, and it goes by its own.
      await G.setRemote(dir, url);
      const r = await G.git(dir, args, { env, check: false, timeoutMs, signal });
      if (r.code !== 0 && signal.aborted) throw new HttpError(409, STOPPED);
      if (r.code === 0 && url !== linked) this.db.prepare('UPDATE projects SET remote_url = ? WHERE id = ? AND remote_url = ?').run(url, projectId, linked);
      return r;
    });
  }

  async linkRemote(projectId: string, user: UserRow, remoteInput: string, branch?: string) {
    const url = normalizeRemote(remoteInput);
    const dir = this.dir(projectId);
    const b = (branch || (await G.currentBranch(dir)) || 'main').trim();
    if (!/^[\w./-]+$/.test(b) || b.includes('..') || b.startsWith('-')) throw new HttpError(400, 'That branch name is not valid');
    await remoteEnv(this.config, url, null);
    await G.setRemote(dir, url);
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
    await this.saved(projectId);
    const host = p.remote_url ? this.hostAt(user, p.remote_url) : null;
    const hasToken = !!p.remote_url && !!this.signInFor(user, p.remote_url);
    let fetchError: string | null = null;
    if (fetchFirst && p.remote_url) {
      try {
        const r = await this.withRemote(projectId, user, fetchOf(p.remote_branch ?? 'main'), 120_000);
        if (r.code !== 0) fetchError = this.gitError(r.stderr, p.remote_url, host, hasToken);
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        fetchError = e.message;
      }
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
      web: p.remote_url ? repoWebUrl(p.remote_url, host ? [host] : []) : null,
      host,
      branch: p.remote_branch,
      changes,
      ahead,
      behind,
      remoteExists,
      merging,
      conflicts: merging ? await G.conflictedFiles(dir) : [],
      lastSyncAt: p.last_sync_at,
      autoSync: !!p.auto_sync,
      hasToken,
      fetchError,
    };
  }

  /**
   * The git sync: commit local edits, pull what co-authors pushed, merge, push.
   * With push=false it stops after merging (Pull only).
   */
  async sync(projectId: string, user: UserRow, message: string, push = true): Promise<SyncSummary> {
    const p = this.project(projectId);
    if (!p.remote_url) throw new HttpError(400, 'Link this project to a repository first');
    await this.takeSnapshot(projectId);
    const branch = p.remote_branch ?? 'main';
    const author = this.authorFor(user);
    const host = this.hostAt(user, p.remote_url);
    const hasToken = !!this.signInFor(user, p.remote_url);
    const own: string[] = [];
    const work = this.withGit(projectId, async (): Promise<SyncSummary> => {
      const dir = this.dir(projectId);
      if (await G.mergeInProgress(dir)) throw new HttpError(409, 'Finish or cancel the open merge first');
      const committed = await G.commitAll(dir, message.trim() || `Update from Open-OverLeaf by ${author.name}`, author);
      let pulled = 0;
      let pushed = false;
      own.push(...(await this.keepOwn(projectId)));
      for (let attempt = 0; attempt < 3; attempt++) {
        const f = await this.withRemote(projectId, user, fetchOf(branch), 120_000);
        const remoteRef = `refs/remotes/origin/${branch}`;
        const missingBranch = f.code !== 0 && /couldn't find remote ref/i.test(f.stderr);
        if (f.code !== 0 && !missingBranch) throw new HttpError(502, this.gitError(f.stderr, p.remote_url!, host, hasToken));
        const remoteSha = missingBranch ? null : await G.revParse(dir, remoteRef);
        if (remoteSha) {
          const head = await G.headSha(dir);
          const newOnes = Number((await G.git(dir, ['rev-list', '--count', `HEAD..${remoteRef}`])).stdout.trim() || '0');
          if (newOnes > 0) {
            const base = head ? await G.git(dir, ['merge-base', 'HEAD', remoteRef], { check: false }) : null;
            const unrelated = !base || base.code !== 0;
            const was = await look(dir);
            await setAside(dir, was, remoteSha);
            const m = await G.git(
              dir,
              // The first edit here gives a file from Windows other line ends. That alone is no reason for a conflict.
              [
                ...['merge', '--no-edit', '-Xignore-cr-at-eol', ...(unrelated ? ['--allow-unrelated-histories'] : [])],
                ...['-m', `Merge changes from ${branch}`, remoteRef],
              ],
              { author, check: false },
            );
            pulled += newOnes;
            // Git may have stopped among the files. Everything that was here is in the last commit, or was set aside.
            if (m.code !== 0 && !(await G.mergeInProgress(dir))) await goBack(dir, was, remoteSha);
            own.push(...(await this.keepOwn(projectId)));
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
        const pr = await this.withRemote(projectId, user, ['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], 180_000);
        if (pr.code === 0) {
          pushed = true;
          await this.withRemote(projectId, user, fetchOf(branch), 60_000);
          break;
        }
        // Someone pushed between our fetch and push: fetch, merge and try again.
        if (/fetch first|non-fast-forward|rejected/i.test(pr.stderr) && attempt < 2) continue;
        throw new HttpError(502, this.gitError(pr.stderr, p.remote_url!, host, hasToken));
      }
      this.db.prepare('UPDATE projects SET last_sync_at = ? WHERE id = ?').run(Date.now(), projectId);
      const state = committed || pulled || pushed ? 'ok' : 'nothing';
      const parts: string[] = [];
      if (committed) parts.push('committed your changes');
      if (pulled) parts.push(`brought in ${pulled} commit${pulled === 1 ? '' : 's'} from co-authors`);
      if (pushed) parts.push(`pushed to ${branch}`);
      const done = parts.length ? capitalize(parts.join(', ')) + '.' : 'Already up to date.';
      return { state, committed, pulled, pushed, conflicts: [], message: own.length ? `${done} ${this.ownNews(own)}` : done };
    });
    const summary = await work.catch((e) => (this.tellOwn(projectId, own), Promise.reject(e)));
    // What it answers with is on the screen of the person who asked, except when there is a conflict.
    this.tellOwn(projectId, own, summary.state === 'conflict' ? undefined : user.id);
    this.touch(projectId);
    this.events.emit(projectId, { type: 'history' });
    return summary;
  }

  /** Before the end of a merge takes text away: what was written since it began is in no commit. The folder has to belong to git. */
  private async keepMerge(projectId: string, message: string) {
    const users = [...(this.activity.get(projectId)?.users.keys() ?? [])];
    const by = this.user(users[0] ?? '') ?? this.user(this.project(projectId).owner_id)!;
    if (await G.snapshot(this.dir(projectId), message, this.authorFor(by), await G.touchedByMerge(this.dir(projectId))))
      this.events.emit(projectId, { type: 'history' });
  }

  /** Resolves one conflicted file: keep ours, keep theirs, or accept the file as edited by hand. */
  async resolveConflict(projectId: string, user: UserRow, rel: string, choice: 'ours' | 'theirs' | 'edited') {
    const clean = cleanRelPath(rel);
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      // Two people can press at once. For the second one there is no "ours" and "theirs" any more, and git would take that as deleted.
      if (!(await G.conflictedFiles(dir)).includes(clean)) throw new HttpError(409, `Somebody has already chosen a version of ${clean}`);
      if (choice === 'edited') {
        const text = fs.existsSync(path.join(dir, clean)) ? fs.readFileSync(path.join(dir, clean), 'utf8') : '';
        if (/^(<{7}|>{7}|={7})( |$)/m.test(text))
          throw new HttpError(400, 'The file still has conflict markers (<<<<<<<, =======, >>>>>>>). Remove them first.');
        await G.git(dir, ['add', '-A', '--', clean]);
      } else {
        await this.keepMerge(projectId, `Before choosing a version of ${clean}`);
        const stage = choice === 'ours' ? ':2:' : ':3:';
        const exists = await G.git(dir, ['cat-file', '-e', `${stage}${clean}`], { check: false });
        if (exists.code === 0) {
          const abs = path.join(dir, clean);
          const now = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
          const r = await G.git(dir, ['checkout', `--${choice}`, '--', clean], { check: false });
          if (r.code !== 0) {
            // Git has taken the file away first.
            if (now) writeFileAtomic(abs, now);
            console.error('[git]', G.scrubSecrets(r.stderr.trim()));
            const other = choice === 'theirs' ? 'Keep yours, or cancel the merge and sync again later.' : 'Cancel the merge and sync again later.';
            throw new HttpError(409, `This version of ${clean} can't be fetched right now. ${other}`);
          }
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
      if (left.length) throw new HttpError(400, `Choose a version for: ${left.join(', ')}`);
      await this.keepMerge(projectId, 'Before finishing the merge');
      await G.addAll(dir);
      await G.git(dir, ['commit', '-q', '--no-edit'], { author });
      forgetAside(dir);
    });
    return this.sync(projectId, user, '', true);
  }

  async abortMerge(projectId: string) {
    await this.withGit(projectId, async () => {
      const dir = this.dir(projectId);
      if (!(await G.mergeInProgress(dir))) return;
      await this.keepMerge(projectId, 'Before cancelling the merge');
      const written = await G.abortMerge(dir, () => bringBack(dir));
      forgetAside(dir);
      for (const [rel, text] of written) writeFileAtomic(path.join(dir, rel), text);
    });
  }

  // ---------------------------------------------------------------- export
  private checks = new Map<string, ReturnType<Workspace['check']>>();
  private submissions = new Map<string, { stamp: string; report: FullReport; bbl: { name: string; data: Buffer } | null }>();

  /** Builds the paper in an empty folder and looks it over. The answer holds until a file changes. */
  submission(projectId: string): ReturnType<Workspace['check']> {
    // Two people asking at once get the same answer, and don't build over each other.
    const running = this.checks.get(projectId);
    if (running) return running;
    const mine = this.during(projectId, (life) => this.check(projectId, life)).finally(() => this.checks.delete(projectId));
    this.checks.set(projectId, mine);
    return mine;
  }

  private async check(projectId: string, life: AbortSignal) {
    await this.saved(projectId);
    const p = this.project(projectId);
    const dir = this.dir(projectId);
    const list = walk(dir).filter((e) => e.type === 'file');
    const undecided = this.docs.pendingChanges(projectId).reduce((n, c) => n + c.count, 0);
    const stamp = JSON.stringify([p.main_file, p.compiler, undecided, ...list.map((e) => [e.path, e.size, e.mtime])]);
    const known = this.submissions.get(projectId);
    if (known?.stamp === stamp) return known;
    const buildDir = path.join(this.config.dataDir, 'builds', `${projectId}-check`);
    rmrf(buildDir);
    try {
      const opts = {
        projectDir: dir,
        buildDir,
        mainFile: p.main_file,
        engine: p.compiler as Engine,
        timeoutSec: this.config.compileTimeout,
        shellEscape: false,
        once: true,
        allowUnsandboxedLua: this.config.singleUser || this.config.sandbox === 'off',
      };
      const r = await this.compileSlot(() => compile(opts, life), projectId);
      if (life.aborted) throw new HttpError(409, 'The check was stopped, because the project was deleted or the server is restarting.');
      const bblFile = path.join(buildDir, `${outputBase(p.main_file)}.bbl`);
      // In the encoding of the paper, so the bytes go into the package as they are.
      const bblData = fs.existsSync(bblFile) ? fs.readFileSync(bblFile) : null;
      const bbl = bblData && textOf(bblData);
      const base = outputBase(p.main_file);
      const report = fullReport({
        mainFile: p.main_file,
        compiler: p.compiler,
        status: r.status,
        entries: r.entries,
        files: list.map((e) => ({ path: e.path, size: e.size, text: isTextPath(e.path) ? (this.docs.readText(projectId, e.path) ?? undefined) : undefined })),
        used: filesRead(dir, buildDir, p.main_file),
        log: r.log,
        toc: readHead(path.join(buildDir, `${base}.toc`), 200_000),
        pages: r.pages,
        data: (rel) => fs.readFileSync(resolveInside(dir, rel)),
        pdf: r.pages ? await lookInside(buildDir, `${base}.pdf`, life) : undefined,
        bbl,
        undecided,
        latex: latexDate(readHead(path.join(buildDir, `${outputBase(p.main_file)}.log`))),
      });
      const mainDir = path.posix.dirname(p.main_file);
      const answer = { stamp, report, bbl: bblData?.length ? { name: path.posix.join(mainDir, `${outputBase(p.main_file)}.bbl`), data: bblData } : null };
      this.submissions.set(projectId, answer);
      return answer;
    } finally {
      rmrf(buildDir);
    }
  }

  /** The names of the people who can change the text. They are often the authors. */
  writers(projectId: string): string[] {
    const rows = this.db
      .prepare("SELECT u.name FROM members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? AND m.role != 'viewer' AND u.guest = 0")
      .all(projectId);
    return (rows as { name: string }[]).map((r) => r.name);
  }

  /** Comments that nobody settled. */
  openComments(projectId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND id = thread_id AND resolved = 0').get(projectId);
    return (row as { n: number }).n;
  }

  /** The source as a journal or arXiv wants it. */
  async submissionZip(projectId: string, opts: PackOptions): Promise<AsyncGenerator<Uint8Array>> {
    const { report, bbl } = await this.submission(projectId);
    const dir = this.dir(projectId);
    // What nobody has to look into stays on the disk until its turn comes.
    const asItIs = new Map<Uint8Array, string>();
    const files = packFiles(
      report,
      this.project(projectId).main_file,
      bbl,
      (f) => {
        const file = resolveInside(dir, f);
        if (texReads(f) || opts.blind) return fs.readFileSync(file);
        const stands = new Uint8Array();
        asItIs.set(stands, file);
        return stands;
      },
      opts,
    );
    return zipOf(
      Object.entries(files).map(([name, data]): ZipFile => {
        const disk = asItIs.get(data);
        return { name, from: disk ? { disk } : { get: () => data } };
      }),
    );
  }

  async zipProject(projectId: string): Promise<AsyncGenerator<Uint8Array>> {
    await this.saved(projectId);
    const dir = this.dir(projectId);
    return zipOf(
      walk(dir)
        .filter((e) => e.type === 'file')
        .map((e): ZipFile => ({ name: e.path, from: { disk: path.join(dir, e.path) } })),
    );
  }

  /** Several projects in one zip, each as a zip of its own, which is also what moving in takes. */
  zipProjects(projects: ProjectRow[]): AsyncGenerator<Uint8Array> {
    const names = distinctNames(
      projects.map((p) => fileName(p.name)),
      '.zip',
    );
    return zipOf(projects.map((p, i) => ({ name: names[i], from: { get: () => this.zipProject(p.id) } })));
  }

  /** Labels, citation keys and macros across the project, for autocomplete and for looking things up. */
  symbols(projectId: string) {
    // The numbers that labels got are in the .aux files of the last compile.
    const build = this.buildDir(projectId);
    const aux = fs.existsSync(build)
      ? walk(build)
          .filter((e) => e.type === 'file' && e.path.endsWith('.aux') && e.size < 2_000_000 && !/^(part-|served\/)/.test(e.path))
          .map((e) => fs.readFileSync(path.join(build, e.path), 'latin1'))
      : [];
    return symbolsOf(
      walk(this.dir(projectId)).filter((e) => e.type === 'file'),
      (rel) => this.docs.readText(projectId, rel),
      aux,
    );
  }

  wordCount(projectId: string) {
    const n = wordCountOf(this.project(projectId).main_file, (rel) => this.docs.readText(projectId, rel));
    this.facts.words(projectId, n.words + n.headers + n.captions);
    return n;
  }
}

// ------------------------------------------------------------------ helpers
/** The name of a project as the name of a file. */
export const fileName = (name: string) => name.replace(/[^\w .()-]+/g, '_').trim() || 'project';

function readHead(file: string, most = 5000): string {
  try {
    return fs.readFileSync(file, 'latin1').slice(0, most);
  } catch {
    return '';
  }
}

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

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function detectMainFile(dir: string): string {
  const tex = walk(dir).filter((e) => e.type === 'file' && /\.(tex|ltx)$/i.test(e.path));
  return pickMainFile(
    tex.map((e) => e.path),
    (rel) => textOf(fs.readFileSync(path.join(dir, rel))),
  );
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

/** With its whole name a branch can't be read as an option. */
const fetchOf = (branch: string) => ['fetch', '--quiet', 'origin', `refs/heads/${branch}`];

/** For whoever waits for git when the server or the project goes. Nothing is lost: the text is saved, and the next sync goes on from there. */
const STOPPED = 'The sync was stopped, because the project was deleted or the server is restarting. Try again in a minute.';

/** What git says when a server answers with another address. */
const MOVED = /returned error: 30\d/;

export function friendlyGitError(stderr: string, url: string, host: HostName | null, hasToken: boolean, inApp = false): string {
  const said = G.scrubSecrets(stderr);
  // The numbers of an error can stand in an address as well.
  const where = originOf(url);
  const s = said.replaceAll(url, '').replaceAll(where ?? url, '');
  const add = host
    ? `add a token for ${host.name} in your account settings`
    : where
      ? `connect ${nameOf(where)} in your account settings, if it runs GitLab, Forgejo or Gitea`
      : null;
  if (MOVED.test(s)) return `${url} sends on to another address, and git does not follow it here. Open it in a browser and use the address you end up at.`;
  if (/not found|\b404\b/i.test(s)) {
    if (hasToken && host)
      return `${host.name} could not find ${url}, or your token cannot reach it. Check the name, and that the token has access to this repository. It needs ${TOKEN_NEEDS[host.kind]}.`;
    return `Could not find ${url}. If it's private, ${add ?? 'use an SSH URL, if this server has a key set up'}.`;
  }
  if (/Authentication failed|could not read Username|\b403\b|Permission .* denied|terminal prompts disabled/i.test(s)) {
    if (hasToken && host)
      return `${host.name} refused the token. It may have expired, or it is not good enough for this repository. It needs ${TOKEN_NEEDS[host.kind]}.`;
    return add
      ? `This repository needs a login. ${add[0].toUpperCase()}${add.slice(1)}, or use an SSH URL if this server has a key set up.`
      : 'This repository needs a login. Use an SSH URL, if this server has a key set up.';
  }
  if (/protected branch|GH006/i.test(s))
    return `This branch is protected${host ? ` on ${host.name}` : ''}. Unlink the repository, then link it again with another branch.`;
  // The last two are how Windows says it.
  if (/SSL certificate|certificate problem|SEC_E_UNTRUSTED_ROOT|CERT_E_/i.test(s)) return distrusted('the certificate of the git server', inApp);
  if (/Could not resolve host|unable to access/i.test(s)) return 'Could not reach the git server. Check the network connection.';
  return said.trim().split('\n').slice(-3).join(' ') || 'Git failed for an unknown reason.';
}
