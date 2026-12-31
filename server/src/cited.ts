import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { findingQuestions, Judge } from '../../shared/claims/judge.js';
import type { Library } from '../../shared/claims/own.js';
import { passagesOfPdf } from '../../shared/claims/pdf.js';
import { checkingClaims, claimsWork, entriesOf, type ClaimsInput, type ClaimsReport, type PaperText } from '../../shared/claims/report.js';
import { readingPassages, type SourceFile } from '../../shared/claims/sentences.js';
import { textOf } from '../../shared/encoding.js';
import { pickMainFile } from '../../shared/project.js';
import type { Papers } from './crossref.js';
import { rmrf, writeFileAtomic } from './fsutil.js';
import { cleanRelPath } from './paths.js';
import { HttpError, type Workspace } from './service.js';
import { inTurns } from './turns.js';

/** How large the source of a paper may be, with its pictures, as it comes and unpacked. */
const PACKED = 60_000_000;
const UNPACKED = 200_000_000;
/** How much LaTeX of it is read. A thesis has about one million letters. */
const TEXT = 4_000_000;
const MOST_FILES = 2000;
const LARGEST = 5_000_000;

const unzip = promisify(gunzip);

/** The LaTeX files in a tar archive. Links, devices and names that lead out of it are passed over, and nothing is written to disk. */
export function texInTar(tar: Buffer): SourceFile[] {
  const out: SourceFile[] = [];
  let size = 0;
  let long = '';
  for (let at = 0, n = 0; at + 512 <= tar.length && n < MOST_FILES; n++) {
    const head = tar.subarray(at, at + 512);
    if (!head[0]) break;
    const field = (from: number, to: number) => head.subarray(from, to).toString('latin1').replace(/\0.*$/s, '');
    const length = parseInt(field(124, 136).trim() || '0', 8);
    if (!Number.isSafeInteger(length) || length < 0 || at + 512 + length > tar.length) break;
    const data = tar.subarray(at + 512, at + 512 + length);
    at += 512 + Math.ceil(length / 512) * 512;
    const kind = field(156, 157) || '0';
    if (kind === 'L') long = data.toString('utf8').replace(/\0.*$/s, '');
    else if (kind === 'x') long = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(data.toString('utf8'))?.[1] ?? '';
    else {
      const name = long || (field(257, 262) === 'ustar' && field(345, 500) ? `${field(345, 500)}/` : '') + field(0, 100);
      long = '';
      if (kind !== '0' || !/\.(tex|ltx|sty|cls|bbl|txt)$/i.test(name) || (size += length) > TEXT) continue;
      try {
        out.push({ path: cleanRelPath(name), src: textOf(data) });
      } catch {
        // A name that no file of a project may have.
      }
    }
  }
  return out;
}

/** The LaTeX of what arXiv sent: a packed archive, one packed file, or a PDF. */
export async function texOf(sent: Buffer): Promise<SourceFile[]> {
  let data = sent;
  if (data[0] === 0x1f && data[1] === 0x8b)
    data = await unzip(data, { maxOutputLength: UNPACKED }).catch((e: NodeJS.ErrnoException) => {
      throw new HttpError(502, e.code === 'ERR_BUFFER_TOO_LARGE' ? 'Its source is too large to read here' : 'Its source came broken. Try again.');
    });
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') throw new HttpError(404, 'arXiv has only a PDF of it. Get the PDF and drop it here.');
  const files =
    data.subarray(257, 262).toString('latin1') === 'ustar' || /^[0-7]{6,7}[ \0]/.test(data.subarray(100, 108).toString('latin1')) ? texInTar(data) : [];
  if (files.length || data.length > TEXT) return files;
  const text = textOf(data);
  return /\\(documentclass|documentstyle|begin|input|magnification|section)/.test(text) ? [{ path: 'main.tex', src: text }] : [];
}

export interface FetchState {
  running: boolean;
  done: number;
  total: number;
  failed: { key: string; name: string; why: string }[];
}
interface Job extends FetchState {
  stop: boolean;
}

const SOURCE = /\.(tex|ltx|rnw|rtex|bbl|tikz|inc|bib|sty|cls|def)$/i;

/** Reads the papers that a project cites, and compares its sentences with them. Their text is kept beside the project and never in it. */
export class Cited {
  private jobs = new Map<string, Job>();
  private checks = new Map<string, ReturnType<Cited['check']>>();
  private read = new Map<string, { stamp: number; text: PaperText }>();
  private numbers = new WeakMap<PaperText, Library>();
  readonly judge = new Judge();

  constructor(
    private core: Workspace,
    private papers: Papers,
  ) {}

  private dir = (projectId: string) => path.join(this.core.stateDir(projectId), 'cited');
  private fileOf = (projectId: string, kind: 'arxiv' | 'pdf', id: string) =>
    path.join(this.dir(projectId), `${kind}-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)}.json`);

  /** What is kept in a file, parsed once as long as it doesn't change. */
  private open(file: string): PaperText | null {
    try {
      const stamp = fs.statSync(file).mtimeMs;
      const known = this.read.get(file);
      if (known?.stamp === stamp) return known.text;
      const text = JSON.parse(fs.readFileSync(file, 'utf8')) as PaperText;
      this.read.delete(file);
      this.read.set(file, { stamp, text });
      if (this.read.size > 200) this.read.delete(this.read.keys().next().value!);
      return text;
    } catch {
      return null;
    }
  }
  /** The newer one, when someone dropped a PDF of a paper that arXiv has too. */
  private paper(projectId: string, key: string, arxiv: string | null): PaperText | null {
    const [a, b] = [this.open(this.fileOf(projectId, 'pdf', key)), arxiv ? this.open(this.fileOf(projectId, 'arxiv', arxiv)) : null];
    return a && b ? (a.at > b.at ? a : b) : (a ?? b);
  }

  private input(projectId: string): ClaimsInput {
    const files = this.core
      .tree(projectId)
      .filter((e) => e.text && e.size <= LARGEST && SOURCE.test(e.path))
      .map((e) => ({ path: e.path, text: this.core.docs.readText(projectId, e.path) ?? '' }));
    const suggestions = this.core.docs
      .pendingChanges(projectId)
      .filter((c) => SOURCE.test(c.path))
      .reduce((n, c) => n + c.count, 0);
    return { main: this.core.project(projectId).main_file, files, suggestions, canFetch: true, paper: (key, arxiv) => this.paper(projectId, key, arxiv) };
  }

  /** Two people who ask at once get the same answer. */
  check(projectId: string): Promise<ClaimsReport & { fetching: FetchState }> {
    const running = this.checks.get(projectId);
    if (running) return running;
    const mine = this.compare(projectId).finally(() => this.checks.delete(projectId));
    this.checks.set(projectId, mine);
    return mine;
  }
  private async compare(projectId: string): Promise<ClaimsReport & { fetching: FetchState }> {
    const input = this.input(projectId);
    const labels = new Map(this.core.symbols(projectId).labels.map((l) => [l.name, l.number]));
    const report = await inTurns(checkingClaims({ ...input, label: (l) => labels.get(l), cache: this.numbers }));
    return { ...report, fetching: this.progress(projectId) };
  }

  /** The line about numbers in the check of the whole paper. That check goes on without it. */
  async work(projectId: string) {
    try {
      return claimsWork(await inTurns(checkingClaims({ ...this.input(projectId), paper: () => null })));
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------- papers from arXiv
  progress(projectId: string): FetchState {
    const { running = false, done = 0, total = 0, failed = [] } = this.jobs.get(projectId) ?? {};
    return { running, done, total, failed };
  }

  /** Asks arXiv for the source of these papers, one after the other. The answer says how far it is, and the rest goes on by itself. */
  fetch(projectId: string, asked: unknown): FetchState {
    if (this.jobs.get(projectId)?.running) return this.progress(projectId);
    const entries = entriesOf(this.input(projectId).files);
    const todo = new Map<string, { key: string; name: string }>();
    for (const key of (Array.isArray(asked) ? asked : []).map(String).slice(0, 500)) {
      const e = entries.get(key);
      if (e?.arxiv && !this.paper(projectId, key, e.arxiv)) todo.set(e.arxiv, { key, name: e.name });
    }
    if (!todo.size) throw new HttpError(400, 'None of these papers has an arXiv number in the bibliography');
    const job: Job = { running: true, stop: false, done: 0, total: todo.size, failed: [] };
    this.jobs.set(projectId, job);
    void this.bring(projectId, job, todo);
    return this.progress(projectId);
  }
  stopFetch(projectId: string): FetchState {
    const job = this.jobs.get(projectId);
    if (job) job.stop = true;
    return this.progress(projectId);
  }

  private async bring(projectId: string, job: Job, todo: Map<string, { key: string; name: string }>) {
    for (const [id, paper] of todo) {
      if (job.stop) break;
      try {
        const sent = await this.papers.source(id, PACKED);
        if (!sent) throw new HttpError(404, 'arXiv has no source for this number');
        const files = await texOf(sent);
        const main = pickMainFile(
          files.map((f) => f.path).filter((p) => /\.(tex|ltx)$/i.test(p)),
          (rel) => files.find((f) => f.path === rel)!.src,
        );
        const passages = await inTurns(readingPassages(files.sort((a, b) => Number(b.path === main) - Number(a.path === main))));
        if (!passages.length) throw new HttpError(404, 'There is no text in its source. It may have been withdrawn.');
        this.keep(projectId, this.fileOf(projectId, 'arxiv', id), { from: 'arXiv', at: Date.now(), passages });
      } catch (e) {
        job.failed.push({ ...paper, why: e instanceof HttpError ? e.message : `arXiv could not be reached: ${(e as Error).message}` });
        // When arXiv asks to wait, asking for the next one makes it longer.
        if (e instanceof HttpError && e.status === 503) break;
      }
      job.done++;
    }
    job.running = false;
  }

  private keep(projectId: string, file: string, text: PaperText) {
    this.checks.delete(projectId);
    // The project may have been deleted in the meantime.
    if (fs.existsSync(this.core.dir(projectId))) writeFileAtomic(file, JSON.stringify(text));
  }

  // ---------------------------------------------------------------- papers from a PDF
  /** Keeps the text of a PDF. The browser of the person has read it, and the file itself is not sent. */
  pdf(projectId: string, key: string, pages: unknown) {
    if (!key || key.length > 300) throw new HttpError(400, 'Which paper is it?');
    if (!Array.isArray(pages) || pages.length > 2000) throw new HttpError(400, 'The PDF could not be read');
    const passages = passagesOfPdf(pages.map(String));
    if (passages.reduce((n, p) => n + p.text.length, 0) < 200) throw new HttpError(400, 'There is no text in this PDF. It may be a scan.');
    this.keep(projectId, this.fileOf(projectId, 'pdf', key), { from: 'PDF', at: Date.now(), passages });
    return { ok: true };
  }
  /** Forgets the text of a paper, for example of a wrong PDF. */
  forget(projectId: string, key: string) {
    this.checks.delete(projectId);
    rmrf(this.fileOf(projectId, 'pdf', key));
    const id = entriesOf(this.input(projectId).files).get(key)?.arxiv;
    if (id) rmrf(this.fileOf(projectId, 'arxiv', id));
    return { ok: true };
  }

  // ---------------------------------------------------------------- with a model
  questions = (projectId: string) => inTurns(findingQuestions(this.input(projectId)));
}
