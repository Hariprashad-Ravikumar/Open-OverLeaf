import fs from 'node:fs';
import path from 'node:path';
import { arxivIn, doiIn, niceKey, parseBib, plain, shortAuthors, tidy, type BibEntry } from '../../shared/bibtex.js';
import { checkReferences, fixReferences, readsRefs, type CheckInput, type LookedUp, type LookupProgress as Progress } from '../../shared/refcheck.js';
import { bibFiles, planAdd } from '../../shared/references.js';
import type { Config } from './config.js';
import { Papers } from './crossref.js';
import type { DB, Role, UserRow } from './db.js';
import { writeFileAtomic } from './fsutil.js';
import { fetchPublic } from './net.js';
import { cleanRelPath } from './paths.js';
import { newId } from './security.js';
import { HttpError, type Workspace } from './service.js';

const ZOTERO = process.env.OPEN_OVERLEAF_ZOTERO_API ?? 'https://api.zotero.org';

const DOI = process.env.OPEN_OVERLEAF_DOI_API ?? 'https://doi.org';
const ARXIV = process.env.OPEN_OVERLEAF_ARXIV_API ?? 'https://arxiv.org';
const WEEK = 7 * 86_400_000;
const LARGEST = 5_000_000;

interface Job extends Progress {
  stop: boolean;
}
type Kept = LookedUp & { at: number };

export interface SourceRow {
  id: string;
  project_id: string;
  user_id: string;
  kind: 'zotero' | 'url';
  label: string;
  file: string;
  /** Sealed: it can hold an API key or a private address. */
  config: string;
  last_at: number | null;
  last_error: string | null;
  count: number;
}

const fail = (e: unknown, what: string) =>
  new HttpError(e instanceof HttpError ? e.status : 502, e instanceof HttpError ? e.message : `${what}: ${(e as Error).message}`);

/** Bibliographies kept up to date from Zotero or a .bib address, and single papers added by DOI or arXiv id. */
export class References {
  readonly papers = new Papers((url) => this.get(url));
  private jobs = new Map<string, Job>();

  constructor(
    private config: Config,
    private db: DB,
    private core: Workspace,
  ) {}

  private get(url: string, headers: Record<string, string> = {}) {
    return fetchPublic(url, { headers, allowPrivate: this.config.privateUrls });
  }

  // ---------------------------------------------------------------- one paper
  async lookup(input: string): Promise<{ key: string; bibtex: string; title: string; authors: string; year: string }> {
    const arxiv = arxivIn(input);
    const doi = doiIn(input);
    if (!arxiv && !doi) throw new HttpError(400, 'Paste a DOI (10.…), an arXiv number, or a link that contains one');
    let text: string;
    try {
      const r = arxiv
        ? await this.get(`${ARXIV}/bibtex/${arxiv}`)
        : await this.get(`${DOI}/${doi!.split('/').map(encodeURIComponent).join('/')}`, { Accept: 'application/x-bibtex; charset=utf-8' });
      if (r.status === 404) throw new HttpError(404, `Nothing is registered under ${arxiv ? `arXiv ${arxiv}` : doi}`);
      if (r.status !== 200) throw new Error(`the server answered ${r.status}`);
      text = r.body;
    } catch (e) {
      throw fail(e, 'The lookup failed');
    }
    const entry = parseBib(text)[0];
    if (!entry) throw new HttpError(502, 'No entry came back. Check the number.');
    const key = niceKey(entry);
    return { key, bibtex: tidy(entry, key), title: plain(entry.fields.title), authors: shortAuthors(entry.fields.author), year: entry.fields.year ?? '' };
  }

  private read = (projectId: string) => (rel: string) => this.core.docs.readText(projectId, rel);

  private linked(projectId: string): string[] {
    return (this.db.prepare('SELECT file FROM ref_sources WHERE project_id = ?').all(projectId) as { file: string }[]).map((s) => s.file);
  }

  /** The .bib files of a project, and the one new entries go into. */
  files(projectId: string) {
    const list = this.core.tree(projectId).filter((e) => e.text && e.size <= LARGEST);
    return bibFiles(
      this.core.project(projectId).main_file,
      list.map((e) => e.path),
      this.read(projectId),
      this.linked(projectId),
    );
  }

  /** Adds an entry to a .bib file, or finds the paper where the project has it already. */
  add(projectId: string, user: UserRow, role: Role, body: { file?: unknown; bibtex: string; suggest?: unknown }) {
    if (role === 'viewer') throw new HttpError(403, 'You can only view this project');
    const known = this.files(projectId);
    const file = body.file ? cleanRelPath(body.file) : known.pick;
    if (!/\.bib$/i.test(file)) throw new HttpError(400, 'Pick a .bib file');
    const plan = planAdd(
      body.bibtex,
      file,
      known.files.map((f) => f.path),
      this.read(projectId),
    );
    const at = known.files.find((f) => f.path === plan.file);
    const answer = { key: plan.key, existing: plan.existing, file: plan.file, loaded: !!at?.loaded, suggested: false };
    if (!plan.edit) return answer;
    if (at?.linked) throw new HttpError(409, `${file} is filled from another library, so a new entry would be lost there. Pick another file.`);
    if (this.core.docs.readText(projectId, file) !== null)
      return { ...answer, suggested: this.core.editFiles(projectId, user, role, new Map([[file, [plan.edit]]]), !!body.suggest) };
    if (role === 'reviewer') throw new HttpError(403, `This project has no ${file} yet, and only someone who can edit may add files. Ask the owner.`);
    this.core.createFile(projectId, user, file, plan.text);
    return { ...answer, loaded: this.files(projectId).files.some((f) => f.path === file && f.loaded) };
  }

  // ---------------------------------------------------------------- the check
  private input(projectId: string): CheckInput {
    const files = this.core
      .tree(projectId)
      .filter((e) => e.text && e.size <= LARGEST && readsRefs(e.path))
      .map((e) => ({ path: e.path, text: this.core.docs.readText(projectId, e.path) ?? '' }));
    const known = this.known(projectId);
    return {
      files,
      linked: this.linked(projectId),
      record: (e) => {
        const key = Papers.key(e);
        return key ? known[key] : undefined;
      },
    };
  }

  check(projectId: string) {
    return { ...checkReferences(this.input(projectId)), online: this.progress(projectId) };
  }

  /** Settles findings of the check. What has changed since is worked out again, so nothing old is written back. */
  async fix(projectId: string, user: UserRow, role: Role, body: { ids?: unknown; suggest?: unknown }) {
    if (role === 'viewer') throw new HttpError(403, 'You can only view this project');
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).slice(0, 20_000);
    if (!fixReferences(this.input(projectId), ids).fixed.length) throw new HttpError(409, 'That has changed since the check. Check again.');
    await this.core.takeSnapshot(projectId, 'Before fixing references');
    const { edits, fixed } = fixReferences(this.input(projectId), ids);
    const suggested = this.core.editFiles(projectId, user, role, edits, !!body.suggest);
    return { fixed: fixed.length, files: [...edits.keys()], suggested };
  }

  // ---------------------------------------------------------------- the check at Crossref
  private store(projectId: string) {
    return path.join(this.core.stateDir(projectId), 'crossref.json');
  }

  /** What Crossref said in the last week. */
  private known(projectId: string): Record<string, Kept> {
    try {
      const all = JSON.parse(fs.readFileSync(this.store(projectId), 'utf8')) as Record<string, Kept>;
      return Object.fromEntries(Object.entries(all).filter(([, k]) => k.at > Date.now() - WEEK));
    } catch {
      return {};
    }
  }

  progress(projectId: string): Progress {
    const job = this.jobs.get(projectId);
    if (job) return { running: job.running, done: job.done, total: job.total, error: job.error, at: job.at };
    const at = Math.max(0, ...Object.values(this.known(projectId)).map((k) => k.at));
    return { running: false, done: 0, total: 0, error: null, at: at || null };
  }

  /** Asks Crossref about every entry it hasn't been asked about this week. The answer says how far it is; the rest goes on by itself. */
  lookUpAll(projectId: string): Progress {
    if (this.jobs.get(projectId)?.running) return this.progress(projectId);
    const known = this.known(projectId);
    const todo = new Map<string, BibEntry>();
    for (const { path: file, text } of this.input(projectId).files)
      if (/\.bib$/i.test(file))
        for (const e of parseBib(text)) {
          const key = Papers.key(e);
          if (key && !known[key]) todo.set(key, e);
        }
    const job: Job = { running: true, stop: false, done: 0, total: todo.size, error: null, at: Date.now() };
    this.jobs.set(projectId, job);
    void this.work(projectId, job, todo, known);
    return this.progress(projectId);
  }

  stopLookUp(projectId: string): Progress {
    const job = this.jobs.get(projectId);
    if (job) job.stop = true;
    return this.progress(projectId);
  }

  private async work(projectId: string, job: Job, todo: Map<string, BibEntry>, known: Record<string, Kept>) {
    const save = () => {
      // The project may have been deleted in the meantime.
      if (job.done && fs.existsSync(this.core.dir(projectId))) writeFileAtomic(this.store(projectId), JSON.stringify(known));
    };
    try {
      for (const [key, entry] of todo) {
        if (job.stop) break;
        known[key] = { ...(await this.papers.record(entry)), at: Date.now() };
        if (++job.done % 10 === 0) save();
      }
    } catch (e) {
      job.error = fail(e, 'Crossref could not be reached').message;
    }
    try {
      save();
    } catch (e) {
      job.error ??= `The answers could not be saved: ${(e as Error).message}`;
    }
    job.at = Date.now();
    job.running = false;
  }

  // ---------------------------------------------------------------- linked bibliographies
  list(projectId: string) {
    return (this.db.prepare('SELECT * FROM ref_sources WHERE project_id = ?').all(projectId) as unknown as SourceRow[]).map((s) => ({
      id: s.id,
      kind: s.kind,
      label: s.label,
      file: s.file,
      lastAt: s.last_at,
      error: s.last_error,
      count: s.count,
      by: this.core.user(s.user_id)?.name ?? '',
      userId: s.user_id,
    }));
  }

  /** What a Zotero key can read: the person's library and collections, and their groups. */
  async zoteroPlaces(key: string): Promise<{ path: string; name: string }[]> {
    const headers = { 'Zotero-API-Key': key, 'Zotero-API-Version': '3' };
    const json = async (p: string) => {
      const r = await this.get(ZOTERO + p, headers);
      if (r.status === 403 || r.status === 404) throw new HttpError(400, 'Zotero did not accept that key');
      if (r.status !== 200) throw new Error(`Zotero answered ${r.status}`);
      return JSON.parse(r.body);
    };
    try {
      const me = await json(`/keys/${encodeURIComponent(key)}`);
      const base = `/users/${Number(me.userID)}`;
      const out = [{ path: base, name: 'My library (everything)' }];
      for (const c of await json(`${base}/collections?limit=100`)) out.push({ path: `${base}/collections/${c.key}`, name: c.data.name });
      for (const g of await json(`${base}/groups?limit=100`)) out.push({ path: `/groups/${Number(g.id)}`, name: `Group: ${g.data.name}` });
      return out;
    } catch (e) {
      throw fail(e, 'Could not reach Zotero');
    }
  }

  async link(projectId: string, user: UserRow, body: { kind?: unknown; file?: unknown; url?: unknown; key?: unknown; path?: unknown; label?: unknown }) {
    const kind = body.kind === 'url' ? 'url' : 'zotero';
    const file = cleanRelPath(body.file);
    if (!/\.bib$/i.test(file)) throw new HttpError(400, 'The file name must end in .bib');
    if (this.db.prepare('SELECT 1 FROM ref_sources WHERE project_id = ? AND file = ?').get(projectId, file))
      throw new HttpError(409, `${file} is already filled from another library`);
    if (this.core.docs.readText(projectId, file)?.trim())
      throw new HttpError(409, `${file} already has text in it. Pick a new file name, so nothing gets replaced.`);
    let config: Record<string, string>;
    if (kind === 'url') {
      const url = String(body.url ?? '').trim();
      if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'Paste a full address that starts with https://');
      config = { url };
    } else {
      const path = String(body.path ?? '');
      if (!/^\/(users|groups)\/\d+(\/collections\/[A-Z0-9]+)?$/.test(path)) throw new HttpError(400, 'Pick a Zotero library');
      config = { key: String(body.key ?? '').trim(), path };
    }
    const id = newId(9);
    const label = String(body.label ?? '').slice(0, 100) || (kind === 'url' ? new URL(config.url).host : 'Zotero');
    this.db
      .prepare('INSERT INTO ref_sources (id, project_id, user_id, kind, label, file, config, count) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
      .run(id, projectId, user.id, kind, label, file, this.core.secrets.seal(JSON.stringify(config)));
    try {
      await this.refresh(projectId, id);
    } catch (e) {
      this.db.prepare('DELETE FROM ref_sources WHERE id = ?').run(id);
      throw e;
    }
    return this.list(projectId);
  }

  async refresh(projectId: string, id: string) {
    const s = this.db.prepare('SELECT * FROM ref_sources WHERE project_id = ? AND id = ?').get(projectId, id) as unknown as SourceRow | undefined;
    if (!s) throw new HttpError(404, 'That library is no longer linked');
    const user = this.core.user(s.user_id);
    if (!user) throw new HttpError(404, 'The person who linked this left');
    try {
      const config = JSON.parse(this.core.secrets.open(s.config)) as Record<string, string>;
      const text = s.kind === 'url' ? await this.fromUrl(config.url) : await this.fromZotero(config.path, config.key);
      const count = parseBib(text).length;
      if (!count && s.count > 0) throw new HttpError(502, `The library came back empty, so ${s.file} was left as it was`);
      const now = this.core.docs.readText(projectId, s.file);
      if (now === null) this.core.createFile(projectId, user, s.file, text);
      else if (now !== text) this.core.upload(projectId, user, s.file, Buffer.from(text));
      this.db.prepare('UPDATE ref_sources SET last_at = ?, last_error = NULL, count = ? WHERE id = ?').run(Date.now(), count, id);
    } catch (e) {
      const err = fail(e, 'Could not update the bibliography');
      this.db.prepare('UPDATE ref_sources SET last_error = ? WHERE id = ?').run(err.message, id);
      throw err;
    }
  }

  unlink(projectId: string, id: string) {
    this.db.prepare('DELETE FROM ref_sources WHERE project_id = ? AND id = ?').run(projectId, id);
  }

  private async fromUrl(url: string): Promise<string> {
    const r = await this.get(url);
    if (r.status !== 200) throw new Error(`the address answered ${r.status}`);
    if (!parseBib(r.body).length) throw new HttpError(400, 'That address has no BibTeX entries in it');
    return r.body.endsWith('\n') ? r.body : `${r.body}\n`;
  }

  private async fromZotero(path: string, key: string): Promise<string> {
    const parts: string[] = [];
    let start = 0;
    let total = Infinity;
    while (start < total && start < 20_000) {
      const r = await this.get(`${ZOTERO}${path}/items/top?format=bibtex&limit=100&start=${start}`, {
        'Zotero-API-Version': '3',
        ...(key ? { 'Zotero-API-Key': key } : {}),
      });
      if (r.status === 403) throw new HttpError(400, 'Zotero refused the key. It may have been deleted, or it cannot read this library.');
      if (r.status !== 200) throw new Error(`Zotero answered ${r.status}`);
      parts.push(r.body.trim());
      total = Number(r.headers['total-results'] ?? 0);
      start += 100;
    }
    return `${parts.filter(Boolean).join('\n\n')}\n`;
  }
}
