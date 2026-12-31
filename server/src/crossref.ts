import type { IncomingHttpHeaders } from 'node:http';
import { bare, doiIn, firstAuthor, plain, shortAuthors, yearOf, type BibEntry } from '../../shared/bibtex.js';
import { pickRecord, type CrossrefRecord, type LookedUp } from '../../shared/refcheck.js';
import { Mutex } from './mutex.js';
import { HttpError } from './service.js';

export interface Paper {
  /** What to look it up by when someone adds it. */
  id: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  retracted: boolean;
}
type Get = (
  url: string,
  limits?: { maxBytes: number; timeoutMs: number },
) => Promise<{ status: number; body: string; data: Buffer; headers: IncomingHttpHeaders }>;

/**
 * One request at a time, with a pause between two. Crossref allows a server that gives no address
 * 5 single records or 1 search a second, and arXiv asks for 3 seconds.
 */
class Line {
  private lock = new Mutex();
  private free = 0;
  run<T>(pause: number, fn: () => Promise<T>): Promise<T> {
    return this.lock.run(async () => {
      await wait(this.free - Date.now());
      try {
        return await fn();
      } finally {
        this.free = Date.now() + pause;
      }
    });
  }
}
const wait = (ms: number) => new Promise<void>((r) => (ms > 0 ? setTimeout(r, ms) : r()));

/** Papers whose DOI comes from another agency: arXiv, Zenodo, figshare, Dryad, Mendeley Data, Dataverse. */
const ELSEWHERE = /^10\.(48550|5281|6084|5061|17632|7910)\//;

export class Papers {
  private crossref = process.env.OPEN_OVERLEAF_CROSSREF_API ?? 'https://api.crossref.org';
  private arxiv = process.env.OPEN_OVERLEAF_ARXIV_API ?? 'https://export.arxiv.org';
  // A mirror or a test sets its own limits.
  private pause = { one: process.env.OPEN_OVERLEAF_CROSSREF_API ? 0 : 220, search: process.env.OPEN_OVERLEAF_CROSSREF_API ? 0 : 1100 };
  private arxivPause = process.env.OPEN_OVERLEAF_ARXIV_API ? 0 : 3000;
  private lines = { crossref: new Line(), arxiv: new Line() };

  constructor(private get: Get) {}

  private async ask(path: string, search: boolean): Promise<any | null> {
    for (let tries = 0; ; tries++) {
      const r = await this.lines.crossref.run(search ? this.pause.search : this.pause.one, () => this.get(this.crossref + path));
      if (r.status === 404) return null;
      if (r.status === 200)
        try {
          return JSON.parse(r.body).message ?? null;
        } catch {
          throw new HttpError(502, 'Crossref sent an answer that could not be read. Try again later.');
        }
      if (r.status !== 429 && r.status < 500) throw new HttpError(502, `Crossref answered ${r.status}. Try again later.`);
      if (tries >= 2) throw new HttpError(502, 'Crossref is busy. Wait a few minutes and try again.');
      await wait(this.pause.one && Math.min(30, Number(r.headers['retry-after']) || 5 * (tries + 1)) * 1000);
    }
  }

  /** Under what an entry is looked up, or null when there is no use in asking. */
  static key(e: BibEntry): string | null {
    const doi = doiIn(e.fields.doi);
    if (doi) return ELSEWHERE.test(doi) ? null : `doi:${doi.toLowerCase()}`;
    const title = bare(e.fields.title);
    // One word finds everything and nothing.
    return title.length > 8 ? `title:${title}:${bare(firstAuthor(e.fields.author ?? e.fields.editor))}:${plain(yearOf(e))}` : null;
  }

  async record(e: BibEntry): Promise<LookedUp> {
    const doi = doiIn(e.fields.doi);
    if (doi) {
      const work = await this.ask(`/works/${encodeURIComponent(doi)}`, false);
      return { by: 'doi', record: work && toRecord(work) };
    }
    const words = [plain(e.fields.title), firstAuthor(e.fields.author ?? e.fields.editor), plain(yearOf(e))].join(' ').slice(0, 400);
    const found = await this.ask(`/works?rows=5&query.bibliographic=${encodeURIComponent(words)}`, true);
    return { by: 'title', record: pickRecord(e, listOf(found?.items).map(toRecord)) };
  }

  async find(source: string, query: string, author: string): Promise<Paper[]> {
    const [q, a] = [query, author].map((s) => s.replace(/\s+/g, ' ').trim().slice(0, 300));
    if (!q && !a) throw new HttpError(400, 'Type a few words or an author');
    try {
      return source === 'arxiv' ? await this.findArxiv(q, a) : await this.findCrossref(q, a);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, `The search failed: ${(e as Error).message}`);
    }
  }

  private async findCrossref(q: string, a: string): Promise<Paper[]> {
    const parts = [q && `query.bibliographic=${encodeURIComponent(q)}`, a && `query.author=${encodeURIComponent(a)}`].filter(Boolean);
    const found = await this.ask(`/works?rows=25&${parts.join('&')}`, true);
    return listOf(found?.items)
      .map(toRecord)
      .filter((r) => r.title && r.doi)
      .map((r) => ({
        id: r.doi,
        title: r.title,
        authors: shortAuthors(r.authors.map((n) => `{${n.replace(/[{}]/g, '')}},`).join(' and ')),
        year: String(r.years[0] ?? ''),
        venue: r.venue || (r.type === 'posted-content' ? 'Preprint' : ''),
        retracted: r.notices.some((n) => /retract|withdraw|removal/i.test(n.type)),
      }));
  }

  /** The source of a paper as arXiv keeps it: an archive, one file, or a PDF. Null when arXiv has none. */
  async source(arxivId: string, maxBytes: number): Promise<Buffer | null> {
    const url = `${this.arxiv}/e-print/${arxivId.split('/').map(encodeURIComponent).join('/')}`;
    const r = await this.lines.arxiv.run(this.arxivPause, () => this.get(url, { maxBytes, timeoutMs: 60_000 }));
    if (r.status === 404 || r.status === 410) return null;
    if (r.status === 403 || r.status === 429) throw new HttpError(503, 'arXiv asks to wait. Try again in a few minutes.');
    if (r.status !== 200) throw new HttpError(502, `arXiv answered ${r.status}. Try again later.`);
    return r.data;
  }

  private async findArxiv(q: string, a: string): Promise<Paper[]> {
    const words = (s: string, field: string) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 12).map((w) => `${field}:${encodeURIComponent(w)}`);
    const terms = [...words(q, 'all'), ...words(a, 'au')];
    if (!terms.length) return [];
    const r = await this.lines.arxiv.run(this.arxivPause, () =>
      this.get(`${this.arxiv}/api/query?search_query=${terms.join('+AND+')}&sortBy=relevance&max_results=25`),
    );
    if (r.status !== 200) throw new Error(`arXiv answered ${r.status}`);
    return readAtom(r.body);
  }
}

// ---------------------------------------------------------------- reading the answers
const listOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const CODES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const char = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const decode = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) => (dec ? char(Number(dec)) : hex ? char(parseInt(hex, 16)) : (CODES[name] ?? all)));
/** Titles come with bits of markup in them. */
const clean = (v: unknown) =>
  decode(text(v).replace(/<\/?[a-z][^<>]*>/gi, ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);

function toRecord(w: any): CrossrefRecord {
  const years = ['published-print', 'issued', 'published', 'published-online']
    .map((k) => Number(w[k]?.['date-parts']?.[0]?.[0]))
    .filter((y) => Number.isInteger(y) && y > 1000 && y < 3000);
  const doiOf = (v: unknown) => doiIn(text(v));
  // The record of a paper has "updated-by" for each notice about it. The notice itself has "update-to".
  const notices = listOf(w['updated-by']).flatMap((u) => {
    const doi = doiOf(u?.DOI);
    return doi ? [{ type: text(u?.type).slice(0, 60), doi }] : [];
  });
  const about = listOf(w['update-to']).find((u) => /retract|withdraw|removal|corr|errat|concern/i.test(text(u?.type)));
  return {
    doi: doiOf(w.DOI) ?? '',
    title: clean([listOf(w.title)[0], listOf(w.subtitle)[0]].filter(Boolean).join(': ')),
    years: [...new Set(years)],
    authors: listOf(w.author)
      .slice(0, 50)
      .map((a) => clean(a?.family ?? a?.name))
      .filter(Boolean),
    type: text(w.type).slice(0, 60),
    venue: clean(listOf(w['container-title'])[0]),
    notices,
    noticeOf: about ? doiOf(about.DOI) : null,
    published: doiOf(listOf(w.relation?.['is-preprint-of']).find((r) => r?.['id-type'] === 'doi')?.id),
  };
}

/** The entries of arXiv's answer. */
export function readAtom(xml: string): Paper[] {
  const one = (part: string, tag: string) => clean(new RegExp(`<${tag}(?:\\s[^>]*)?>([^]*?)</${tag}>`).exec(part)?.[1]);
  return [...xml.matchAll(/<entry(?:\s[^>]*)?>([^]*?)<\/entry>/g)].flatMap(([, part]) => {
    const at = one(part, 'id');
    if (/\/api\/errors/.test(at)) throw new Error(one(part, 'summary') || 'arXiv did not understand the search');
    const id = /arxiv\.org\/abs\/([\w./-]+?)(?:v\d+)?$/.exec(at)?.[1];
    if (!id) return [];
    const names = [...part.matchAll(/<author(?:\s[^>]*)?>([^]*?)<\/author>/g)].map((m) => one(m[1], 'name').replace(/[{}]/g, ''));
    return [
      {
        id: `arXiv:${id}`,
        title: one(part, 'title'),
        authors: shortAuthors(names.join(' and ')),
        year: one(part, 'published').slice(0, 4),
        venue: one(part, 'arxiv:journal_ref') || `arXiv ${id}`,
        retracted: false,
      },
    ];
  });
}
