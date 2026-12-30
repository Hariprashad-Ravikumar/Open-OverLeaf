import { parseBib, plain, shortAuthors, type BibEntry } from '../../shared/bibtex.js';
import type { Config } from './config.js';
import type { DB, UserRow } from './db.js';
import { fetchPublic } from './net.js';
import { cleanRelPath } from './paths.js';
import { newId } from './security.js';
import { HttpError, type Workspace } from './service.js';

const ZOTERO = process.env.OPEN_OVERLEAF_ZOTERO_API ?? 'https://api.zotero.org';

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
    const id = input.trim();
    const arxiv = /(?:arxiv\.org\/(?:abs|pdf|html)\/|arxiv:\s*|10\.48550\/arxiv\.|^)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?$/i.exec(
      id,
    )?.[1];
    const doi = /(10\.\d{4,9}\/[^\s"<>]+)/.exec(id)?.[1]?.replace(/[.,;)]+$/, '');
    if (!arxiv && !doi) throw new HttpError(400, 'Paste a DOI (10.…), an arXiv number, or a link that contains one');
    let text: string;
    try {
      const r = arxiv
        ? await this.get(`https://arxiv.org/bibtex/${arxiv}`)
        : await this.get(`https://doi.org/${encodeURI(doi!)}`, { Accept: 'application/x-bibtex; charset=utf-8' });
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

  /** Appends an entry to a .bib file, or returns the key it already has there. */
  add(projectId: string, user: UserRow, file: string, bibtex: string): { key: string; existing: boolean } {
    const rel = cleanRelPath(file);
    if (!/\.bib$/i.test(rel)) throw new HttpError(400, 'Pick a .bib file');
    const entry = parseBib(bibtex)[0];
    if (!entry) throw new HttpError(400, 'That is not a BibTeX entry');
    const current = this.core.docs.readText(projectId, rel);
    const have = parseBib(current ?? '');
    const doi = entry.fields.doi?.toLowerCase();
    const same = have.find((e) => (doi && e.fields.doi?.toLowerCase() === doi) || (entry.fields.eprint && e.fields.eprint === entry.fields.eprint));
    if (same) return { key: same.key, existing: true };
    let key = entry.key;
    for (let n = 0; have.some((e) => e.key === key); n++) key = entry.key + String.fromCharCode(97 + (n % 26)).repeat(1 + Math.floor(n / 26));
    const text = tidy(entry, key);
    if (current === null) this.core.createFile(projectId, user, rel, `${text}\n`);
    else this.core.upload(projectId, user, rel, Buffer.from(`${current.replace(/\s*$/, '')}\n\n${text}\n`));
    return { key, existing: false };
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

function niceKey(e: BibEntry): string {
  const ascii = (s: string) => s.normalize('NFD').replace(/[^A-Za-z0-9]/g, '');
  const first = (e.fields.author ?? '').split(/\s+and\s+/i)[0];
  const last = ascii(first.includes(',') ? plain(first.split(',')[0]) : (plain(first).split(' ').pop() ?? ''));
  const word = ascii(
    plain(e.fields.title)
      .split(' ')
      .find((w) => w.length > 3 && !/^(with|from|that|this|some|about|under|over|into|the)$/i.test(w)) ?? '',
  );
  return (last.toLowerCase() + (e.fields.year ?? '') + word.toLowerCase()).slice(0, 60) || e.key;
}

function tidy(e: BibEntry, key: string): string {
  const rows = Object.entries(e.fields)
    .filter(([k, v]) => v && (k !== 'url' || !e.fields.doi))
    .map(([k, v]) => `  ${k} = {${v.replace(/\s+/g, ' ').trim()}}`);
  return `@${e.type}{${key},\n${rows.join(',\n')}\n}`;
}
