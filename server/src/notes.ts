import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { anchorAt, readAnchor } from '../../shared/anchor.js';
import { HttpError } from '../../shared/errors.js';
import {
  lineAt,
  notesOf,
  Paper,
  type Finished,
  type Message,
  type Note,
  type NotesAnswer,
  type PaperBuild,
  type Placed,
  type Pointed,
} from '../../shared/notes.js';
import { notesMarkdown } from '../../shared/notelist.js';
import { filesInOrder, type OutlineEntry } from '../../shared/outline.js';
import { closest } from '../../shared/passage.js';
import { mentionedIn, keepMentions } from '../../shared/people.js';
import { reading, type Sync } from '../../shared/synctex.js';
import { listChanges, wordEdits, type Change } from '../../shared/tracking.js';
import { madeFile, type Made } from './compile.js';
import type { DB, Role, UserRow } from './db.js';
import { rmrf } from './fsutil.js';
import { annotate } from './notespdf.js';
import { newId } from './security.js';
import { colorFor } from './events.js';
import { cleanRelPath, isTextPath } from './paths.js';
import type { Workspace } from './service.js';

/** How many projects keep their pages in memory, and for how long nobody may look. */
const KEEP = 6;
const IDLE = 20 * 60_000;
const LONGEST = 200_000;

interface Held {
  paper: Paper;
  /** The compile that is in memory. */
  stamp: string;
  gz: Buffer | null;
  used: number;
  loading: Promise<void> | null;
}

const version = (text: string) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
const number = (v: unknown): number | undefined => (typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : undefined);
const words = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : undefined);

/** What someone points at, as a request says it. Null when it names no place. */
function pointed(q: Record<string, unknown>): Pointed | null {
  const said = { quote: words(q.quote, 20_000), before: words(q.before, 500), after: words(q.after, 500) };
  if (typeof q.file === 'string' && q.file) {
    const line = number(q.line) ?? 1;
    if (!Number.isInteger(line) || line < 1) throw new HttpError(400, 'The line has to be a number');
    return { file: cleanRelPath(q.file), line, ...said };
  }
  if (q.page === undefined || q.page === null || q.page === '') return null;
  const [page, x, y] = [number(q.page), number(q.x), number(q.y)];
  if (![page, x, y].every((n) => Number.isFinite(n))) throw new HttpError(400, 'The place on the page has to be numbers');
  return { page, x, y, ...said };
}

/** Remarks and suggested changes on the page: where each one is in the PDF, and where a place in the PDF is in the source. */
export class Notes {
  private held = new Map<string, Held>();

  constructor(
    private db: DB,
    private core: Workspace,
  ) {}

  // ---------------------------------------------------------------- the paper and its pages
  /** The paper with its last compile. Good until the next wait, since people go on typing. */
  async paper(id: string): Promise<Paper> {
    const now = Date.now();
    for (const [k, h] of this.held) if (now - h.used > IDLE) this.held.delete(k);
    let h = this.held.get(id);
    if (!h) {
      let texts = new Map<string, string | null>();
      let files: string[] | null = null;
      const paper = new Paper(
        (rel) => {
          let t = texts.get(rel);
          if (t === undefined) texts.set(rel, (t = isTextPath(rel) ? this.core.docs.readText(id, rel) : null));
          return t;
        },
        () => (files ??= this.core.tree(id).flatMap((e) => (e.type === 'file' && e.text && e.size < 5_000_000 ? [e.path] : []))),
      );
      const refresh = paper.refresh.bind(paper);
      // What was read is good for one question. The next one reads again.
      paper.refresh = () => {
        texts = new Map();
        files = null;
        refresh();
      };
      this.held.set(id, (h = { paper, stamp: '', gz: null, used: now, loading: null }));
      while (this.held.size > KEEP) this.held.delete([...this.held].reduce((a, b) => (a[1].used <= b[1].used ? a : b))[0]);
    }
    h.used = now;
    const file = madeFile(this.core.buildDir(id), this.core.project(id).main_file);
    for (;;) {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      const stamp = st ? `${file} ${st.mtimeMs} ${st.size} ${st.ino}` : '';
      if (stamp === h.stamp && !h.loading) break;
      const held = h;
      h.loading ??= this.load(held, file, stamp, id).finally(() => (held.loading = null));
      await h.loading;
    }
    h.paper.refresh();
    return h.paper;
  }

  private async load(h: Held, file: string, stamp: string, id: string) {
    let build: PaperBuild | null = null;
    if (stamp)
      try {
        const made = JSON.parse(await fs.promises.readFile(file, 'utf8')) as Made;
        const gz = await fs.promises.readFile(file.replace(/\.made\.json$/, '.synctex.gz')).catch(() => null);
        // A compile that changed nothing on the pages leaves the same file.
        const same = gz && h.gz?.equals(gz) ? h.paper.build?.sync : null;
        build = { ...made, sync: same ?? (gz ? await this.parse(gz, this.core.dir(id)) : null) };
        h.gz = gz;
      } catch (e) {
        console.error('[notes]', (e as Error).message);
      }
    h.paper.use(build);
    h.stamp = stamp;
  }

  /** Reads a SyncTeX file with pauses, so that a long thesis holds up nobody else. */
  private async parse(gz: Buffer, dir: string): Promise<Sync> {
    const text = (await promisify(gunzip)(gz, { maxOutputLength: 400_000_000 })).toString('latin1');
    // File names are the only thing in it that can have other letters.
    const root = Buffer.from(fs.realpathSync(dir)).toString('latin1');
    const steps = reading(text, root);
    for (let since = performance.now(); ;) {
      const r = steps.next();
      if (r.done) {
        for (const [k, name] of r.value.files) r.value.files.set(k, Buffer.from(name, 'latin1').toString('utf8'));
        return r.value;
      }
      if (performance.now() - since > 20) {
        await new Promise((go) => setImmediate(go));
        since = performance.now();
      }
    }
  }

  // ---------------------------------------------------------------- the list
  private messages(id: string, resolved: boolean, thread?: string): Message[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.thread_id AS threadId, c.file, c.quote, c.body, c.created_at AS createdAt, c.resolved, u.id AS userId, u.name AS userName
         FROM comments c JOIN users u ON u.id = c.user_id
         WHERE c.project_id = ? AND (? OR c.resolved = 0) AND (? IS NULL OR c.thread_id = ?) ORDER BY c.created_at, c.rowid`,
      )
      .all(id, resolved ? 1 : 0, thread ?? null, thread ?? null) as unknown as Message[];
    const names = this.core.waiting.names(rows.map((r) => r.body));
    return rows.map((r) => ({ ...r, names: Object.fromEntries(mentionedIn(r.body).flatMap((x) => (names[x] ? [[x, names[x]]] : []))) }));
  }

  private changes(id: string): { file: string; list: Change[] }[] {
    const out: { file: string; list: Change[] }[] = [];
    for (const { path } of this.core.docs.pendingChanges(id))
      try {
        out.push({ file: path, list: listChanges(this.core.docs.open(id, path).ydoc) });
      } catch {
        // The file went away a moment ago.
      }
    return out;
  }

  private notesIn(id: string, paper: Paper, messages: Message[], changes: { file: string; list: Change[] }[], since: number | null): Placed[] {
    const anchors = this.db.prepare('SELECT file, anchor FROM comments WHERE project_id = ? AND id = ?');
    return notesOf({
      paper,
      messages,
      changes,
      since,
      color: colorFor,
      order: filesInOrder(this.core.project(id).main_file, (rel) => this.core.docs.readText(id, rel)),
      anchor: (thread) => {
        const row = anchors.get(id, thread) as { file: string; anchor: string } | undefined;
        try {
          return row?.file && isTextPath(row.file) ? readAnchor(this.core.docs.open(id, row.file).ydoc, row.anchor) : null;
        } catch {
          return null;
        }
      },
    });
  }

  async list(id: string, user: UserRow, all = false): Promise<NotesAnswer> {
    const paper = await this.paper(id);
    const last = this.db.prepare('SELECT at FROM finished WHERE project_id = ? AND user_id = ?').get(id, user.id) as { at: number } | undefined;
    return { build: paper.build?.id ?? null, notes: this.notesIn(id, paper, this.messages(id, all), this.changes(id), last?.at ?? null).map((n) => n.note) };
  }

  // ---------------------------------------------------------------- a new remark
  async add(id: string, user: UserRow, body: Record<string, unknown>): Promise<{ note: Note; exact: boolean }> {
    if (!String(body.body ?? '').trim()) throw new HttpError(400, 'Write a remark first');
    const at = pointed(body);
    let paper = await this.paper(id);
    const found = at && paper.find(at);
    const quote = at?.quote?.replace(/\s+/g, ' ').trim() ?? '';
    let thread: string;
    if (found) {
      const doc = this.core.docs.open(id, found.file).ydoc;
      const place = { file: found.file, anchor: anchorAt(doc, found.from, found.to), quote: quote || paper.place(found.file, found.from, found.to).quote };
      ({ threadId: thread } = this.core.addComment(id, user, { body: body.body, ...place }));
    } else {
      if (at?.file !== undefined) throw new HttpError(404, `There is no ${at.file} in this project`);
      // Nobody loses what they wrote because the page came from somewhere else than the source.
      ({ threadId: thread } = this.core.addComment(id, user, { body: body.body, quote }, true));
    }
    paper = await this.paper(id);
    return { note: this.notesIn(id, paper, this.messages(id, true, thread), [], null)[0].note, exact: found?.exact ?? !at };
  }

  // ---------------------------------------------------------------- the source of a paragraph
  async paragraph(id: string, query: Record<string, unknown>) {
    const at = pointed(query);
    if (!at) throw new HttpError(400, 'Say which place: a page with x and y, or a file with a line');
    const paper = await this.paper(id);
    const p = paper.passage(at);
    if (!p) throw new HttpError(404, 'The source of this place was not found. Compile again, or open the text in Write.');
    return { ...p, version: version(this.core.docs.readText(id, p.file) ?? '') };
  }

  /** Puts another text in place of a paragraph: a few words at a time, and as suggestions for whoever may only suggest. */
  async rewrite(id: string, user: UserRow, role: Role, body: Record<string, unknown>) {
    const file = cleanRelPath(body.file);
    const { old, text } = body;
    if (typeof old !== 'string' || !old || typeof text !== 'string') throw new HttpError(400, 'The old or the new text is missing');
    if (old.length > LONGEST || text.length > LONGEST) throw new HttpError(413, 'That is too long for one paragraph. Change it in Write.');
    const near = number(body.from);
    const find = () => {
      const now = isTextPath(file) ? this.core.docs.readText(id, file) : null;
      if (now === null) throw new HttpError(404, `There is no ${file} in this project any more`);
      const at = closest(now, old, Number.isFinite(near) ? near! : 0);
      if (at < 0)
        throw new HttpError(409, 'Someone changed this paragraph while you were writing. Copy your text, open the paragraph again and put your change in.');
      return at;
    };
    let at = find();
    let suggested = role === 'reviewer' || !!this.core.project(id).track_all || !!body.suggest;
    if (text !== old) {
      if (!suggested) {
        await this.core.takeSnapshot(id, `Before a change in ${file}`);
        at = find();
      }
      suggested = this.core.editFiles(id, user, role, new Map([[file, wordEdits(old, text, at)]]), !!body.suggest);
    }
    const now = this.core.docs.readText(id, file) ?? '';
    return { file, line: lineAt(now, at), from: at, to: at + text.length, text, version: version(now), suggested };
  }

  // ---------------------------------------------------------------- "I have read it"
  finish(id: string, user: UserRow, typed: unknown): Finished {
    const body = keepMentions(
      String(typed ?? '')
        .trim()
        .slice(0, 5000),
      (x) => !!this.core.role(id, x),
    );
    const last = (this.db.prepare('SELECT at FROM finished WHERE project_id = ? AND user_id = ?').get(id, user.id) as { at: number } | undefined)?.at ?? 0;
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND user_id = ? AND created_at > ?').get(id, user.id, last) as {
      n: number;
    };
    const remarks = n + this.changes(id).reduce((sum, c) => sum + c.list.filter((x) => x.user === user.id && x.time > last).length, 0);
    // What they say about the whole paper stands with the other remarks, so that it can be answered.
    if (body) this.core.addComment(id, user, { body }, true);
    const at = Date.now();
    this.db
      .prepare(
        `INSERT INTO finished (project_id, user_id, at, remarks, body) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, user_id) DO UPDATE SET at = excluded.at, remarks = excluded.remarks, body = excluded.body`,
      )
      .run(id, user.id, at, remarks, body);
    this.core.waiting.add(this.core.project(id).owner_id, id, 'finished', user.id, { text: body, count: remarks });
    this.core.events.emit(id, { type: 'finished' });
    return { user: { id: user.id, name: user.name || user.username, color: colorFor(user.id) }, at, remarks, body };
  }

  finished(id: string): Finished[] {
    const rows = this.db
      .prepare(
        `SELECT f.user_id AS user, u.name, f.at, f.remarks, f.body FROM finished f JOIN users u ON u.id = f.user_id
         JOIN members m ON m.project_id = f.project_id AND m.user_id = f.user_id WHERE f.project_id = ? ORDER BY f.at DESC`,
      )
      .all(id) as { user: string; name: string; at: number; remarks: number; body: string }[];
    return rows.map((r) => ({ user: { id: r.user, name: r.name, color: colorFor(r.user) }, at: r.at, remarks: r.remarks, body: r.body }));
  }

  // ---------------------------------------------------------------- contents
  async outline(id: string): Promise<OutlineEntry[]> {
    return (await this.paper(id)).outline(this.core.project(id).main_file);
  }

  // ---------------------------------------------------------------- to take along
  async markdown(id: string): Promise<string> {
    const paper = await this.paper(id);
    const { name, main_file } = this.core.project(id);
    return notesMarkdown(
      name,
      this.notesIn(id, paper, this.messages(id, false), this.changes(id), null).map((n) => n.note),
      paper.outline(main_file),
    );
  }

  /** The finished PDF with every open remark and suggestion as a highlight, and a list of them behind the last page. */
  async pdf(id: string): Promise<Buffer> {
    const paper = await this.paper(id);
    const { name, main_file } = this.core.project(id);
    const file = this.core.pdfPath(id);
    if (!fs.existsSync(file)) throw new HttpError(404, 'There is no PDF yet. Compile first.');
    const data = fs.readFileSync(file);
    const placed = this.notesIn(id, paper, this.messages(id, false), this.changes(id), null);
    if (!placed.length) return data;
    // Everything that depends on the text as it is now comes before the first wait.
    const notes = placed.map(({ note, from, to }) => ({ note, guess: note.file && note.boxes.length ? paper.boxes(note.file, from, to, true) : [] }));
    const input = { name, notes, outline: paper.outline(main_file), pages: Math.max(0, ...(paper.build?.sync?.pages.keys() ?? [])) };
    const work = path.join(this.core.config.dataDir, 'builds', `${id}-notes-${newId(6)}`);
    try {
      return await this.core.compileSlot(() => annotate(work, data, input, this.core.config.compileTimeout));
    } finally {
      rmrf(work);
    }
  }

  forget(id: string) {
    this.held.delete(id);
  }
}
