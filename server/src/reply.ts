import fs from 'node:fs';
import path from 'node:path';
import { textOf } from '../../shared/encoding.js';
import { isLetter, letterInput, letterMarkdown, letterTex, refreshLinks } from '../../shared/letter.js';
import { flatten } from '../../shared/project.js';
import { passagesOf, ReplyBook, type GonePoint, type Passage, type ReplyPoint } from '../../shared/reply.js';
import { listChanges } from '../../shared/tracking.js';
import { compile, madeFile, outputBase, servedDir, type Made } from './compile.js';
import type { Config } from './config.js';
import type { DB, UserRow } from './db.js';
import { rmrf, writeFileAtomic } from './fsutil.js';
import { newId } from './security.js';
import { HttpError, type Workspace } from './service.js';

interface Row extends Omit<ReplyPoint, 'links' | 'by'> {
  links: string;
  by_name: string | null;
}

/** Deleted points can come back for this long. */
const KEEP_GONE = 30 * 24 * 3600_000;
const COLUMNS = 'id, reviewer, part, label, text, answer, state, links, version, by_name, at';
const pointOf = ({ by_name, links, ...r }: Row): ReplyPoint => ({ ...r, by: by_name, links: JSON.parse(links) });

/** More than this in a list, and nobody finds anything in it. */
const MOST = 400;

/** The answers to the reviewers, kept with the project. The rules are in shared/reply.ts. */
export class Replies {
  constructor(
    private config: Config,
    private db: DB,
    private core: Workspace,
  ) {}

  list(projectId: string): ReplyPoint[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS} FROM reply_points WHERE project_id = ? AND gone IS NULL ORDER BY ord`).all(projectId);
    return (rows as unknown as Row[]).map(pointOf);
  }
  private gone(projectId: string): GonePoint[] {
    const rows = this.db.prepare(`SELECT ${COLUMNS}, ord FROM reply_points WHERE project_id = ? AND gone IS NOT NULL ORDER BY ord`).all(projectId);
    return (rows as unknown as (Row & { ord: number })[]).map(({ ord, ...r }) => ({ point: pointOf(r), ord }));
  }

  /** Runs a change on all points and writes down what is different. Nothing else happens in between, since none of it waits. */
  edit(projectId: string, user: UserRow, fn: (book: ReplyBook, by: string) => unknown): { points: ReplyPoint[] } {
    const before = new Map(this.list(projectId).map((p, ord) => [p.id, { p, ord }]));
    const book = new ReplyBook(
      [...before.values()].map((x) => x.p),
      () => newId(9),
      Date.now,
      this.gone(projectId),
    );
    fn(book, user.name || user.username);
    this.db.exec('BEGIN');
    try {
      const put = this.db.prepare(
        `INSERT INTO reply_points (id, project_id, ord, reviewer, part, label, text, answer, state, links, version, by_name, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET ord = excluded.ord, reviewer = excluded.reviewer, part = excluded.part, label = excluded.label, text = excluded.text,
           answer = excluded.answer, state = excluded.state, links = excluded.links, version = excluded.version, by_name = excluded.by_name, at = excluded.at, gone = NULL`,
      );
      for (const [ord, p] of book.points.entries()) {
        const old = before.get(p.id);
        before.delete(p.id);
        if (old?.p === p && old.ord === ord) continue;
        put.run(p.id, projectId, ord, p.reviewer, p.part, p.label, p.text, p.answer, p.state, JSON.stringify(p.links), p.version, p.by, p.at);
      }
      const deleted = new Map(book.gone.map((g) => [g.point.id, g.ord]));
      const mark = this.db.prepare('UPDATE reply_points SET gone = ?, ord = ? WHERE project_id = ? AND id = ?');
      const remove = this.db.prepare('DELETE FROM reply_points WHERE project_id = ? AND id = ?');
      for (const id of before.keys()) {
        if (deleted.has(id)) mark.run(Date.now(), deleted.get(id)!, projectId, id);
        else remove.run(projectId, id);
      }
      this.db.prepare('DELETE FROM reply_points WHERE project_id = ? AND gone < ?').run(projectId, Date.now() - KEEP_GONE);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.core.events.emit(projectId, { type: 'reply' });
    return { points: book.points };
  }

  // ---------------------------------------------------------------- what a point can be linked to
  /** Suggestions that wait for a decision, in all files. */
  changes(projectId: string): (Passage & { by: string })[] {
    const out: (Passage & { by: string })[] = [];
    for (const { path: file } of this.core.docs.pendingChanges(projectId)) {
      const doc = this.core.docs.open(projectId, file);
      const text = doc.text.toString();
      for (const c of listChanges(doc.ydoc)) out.push({ file, line: text.slice(0, c.from).split('\n').length, quote: c.inserted, was: c.deleted, by: c.name });
    }
    return out.filter((c) => c.quote.trim() || c.was.trim()).slice(0, MOST);
  }

  /** What is different in the text since a version. */
  async passages(projectId: string, from: string): Promise<Passage[]> {
    const files = await this.core.changedSince(projectId, from).catch((e) => {
      throw e instanceof HttpError ? e : new HttpError(400, 'There is no such version');
    });
    // What the paper doesn't print can't answer anyone, and the letter must not quote itself.
    const paper = this.core.paperFiles(projectId);
    const renamed = await this.core.renamedSince(projectId, from);
    const out: Passage[] = [];
    for (const { path: file } of files) {
      if (out.length >= MOST) break;
      if (!/\.(tex|ltx)$/i.test(file) || !paper.has(file) || isLetter(this.core.docs.readText(projectId, file) ?? '')) continue;
      out.push(...passagesOf(file, await this.core.diff(projectId, from, 'WORKTREE', file, false, renamed.get(file))));
    }
    return out.slice(0, MOST);
  }

  // ---------------------------------------------------------------- the letter
  private letter(projectId: string) {
    const project = this.core.project(projectId);
    const list = this.list(projectId);
    if (!list.length) throw new HttpError(400, 'Paste the decision letter first');
    const read = (rel: string) => this.core.docs.readText(projectId, rel);
    const files = this.core.tree(projectId).filter((e) => e.text && e.size < 2_000_000 && /\.(tex|ltx|sty|cls|bib)$/i.test(e.path));
    const tex = files.filter((e) => /\.(tex|ltx)$/i.test(e.path)).map((e) => e.path);
    const { points, stale } = refreshLinks(list, tex, read);
    const macros = files
      .filter((e) => !/\.bib$/i.test(e.path))
      .map((e) => read(e.path) ?? '')
      .filter((text) => !isLetter(text));
    let main = '';
    try {
      main = flatten(project.main_file, read);
    } catch {
      // Chapters that hold each other. The name of the project will do for a title.
    }
    return { points, stale, input: letterInput(project.name, main, macros, this.made(projectId, project.main_file)) };
  }

  /** What the last compile knows about citations and labels. */
  private made(projectId: string, mainFile: string): { aux: string[]; bbl: string | null } | undefined {
    const dir = this.core.buildDir(projectId);
    try {
      const { aux } = JSON.parse(fs.readFileSync(madeFile(dir, mainFile), 'utf8')) as Made;
      const bbl = path.join(dir, `${outputBase(mainFile)}.bbl`);
      return { aux, bbl: fs.existsSync(bbl) ? textOf(fs.readFileSync(bbl)) : null };
    } catch {
      return undefined;
    }
  }

  markdown(projectId: string): string {
    const { points, input } = this.letter(projectId);
    return letterMarkdown(points, input);
  }

  async exportTex(projectId: string, user: UserRow, file: string, replace: boolean): Promise<{ path: string; open: number; stale: string[] }> {
    if (!/\.tex$/i.test(file)) throw new HttpError(400, 'The file name has to end in .tex');
    if (file === this.core.project(projectId).main_file) throw new HttpError(400, `${file} is the paper itself. Choose another name.`);
    const { points, stale, input } = this.letter(projectId);
    const there = this.core.docs.readText(projectId, file) !== null;
    if (there && !replace) throw new HttpError(409, `${file} is already there`);
    if (there) await this.core.takeSnapshot(projectId, `Before writing ${file} again`);
    this.core.upload(projectId, user, file, Buffer.from(letterTex(points, input)));
    return { path: file, open: points.filter((p) => !p.answer.trim()).length, stale };
  }

  /** The letter as a PDF, set in a folder of its own. */
  async pdf(projectId: string): Promise<Buffer> {
    const { points, input } = this.letter(projectId);
    const work = path.join(this.config.dataDir, 'builds', `${projectId}-letter-${newId(6)}`);
    const [src, out] = [path.join(work, 'src'), path.join(work, 'out')];
    try {
      writeFileAtomic(path.join(src, 'response.tex'), letterTex(points, input));
      const r = await this.core.compileSlot(
        (signal) =>
          compile(
            {
              projectDir: src,
              buildDir: out,
              mainFile: 'response.tex',
              engine: 'pdflatex',
              timeoutSec: this.config.compileTimeout,
              shellEscape: false,
              once: true,
            },
            signal,
          ),
        projectId,
      );
      if (!r.pdf) throw new HttpError(400, `The letter did not compile. ${r.entries.find((e) => e.severity === 'error')?.message ?? ''}`.trim());
      return fs.readFileSync(path.join(servedDir(out), 'response.pdf'));
    } finally {
      rmrf(work);
    }
  }
}
