import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { anchorAt, anchorsIn, readAnchor } from '../../shared/anchor.js';
import { HttpError } from '../../shared/errors.js';
import {
  keptFor,
  keptSpot,
  pagesOld,
  placeOld,
  pointed,
  lineAt,
  newText,
  placing,
  Paper,
  type Finished,
  type Message,
  type Note,
  type NotesAnswer,
  type PagesAge,
  type PaperBuild,
  type Placed,
  type Pointed,
} from '../../shared/notes.js';
import { notesMarkdown } from '../../shared/notelist.js';
import { filesInOrder, type OutlineEntry } from '../../shared/outline.js';
import { mentionedIn, keepMentions } from '../../shared/people.js';
import { reading, type Sync } from '../../shared/synctex.js';
import { listChanges, wordEdits, type Change } from '../../shared/tracking.js';
import { filesRead, madeFile, type Made } from './compile.js';
import type { DB, Role, UserRow } from './db.js';
import { rmrf } from './fsutil.js';
import { annotate, type AnnotateInput } from './notespdf.js';
import { KeyedMutex } from './mutex.js';
import { newId } from './security.js';
import { colorIn } from './colors.js';
import { versionAt } from './git.js';
import { inTurns, pause } from './turns.js';
import { cleanRelPath, isTextPath } from './paths.js';
import type { Workspace } from './service.js';

/** How many projects keep their pages in memory, and for how long nobody may look. */
const KEEP = 6;
const IDLE = 20 * 60_000;

interface Held {
  paper: Paper;
  /** The compile that is in memory. */
  stamp: string;
  gz: Buffer | null;
  used: number;
  loading: Promise<void> | null;
}

const version = (text: string) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
/** Comments and suggested changes on the page: where each one is in the PDF, and where a place in the PDF is in the source. */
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

  /** One question about a paper at a time, since each of them freezes what was read. */
  private turns = new KeyedMutex();

  /** The paper with these files read already. A long one takes a while, so that happens in turns, and again when someone types meanwhile. */
  private async ready(id: string, files: (paper: Paper) => string[], toFind = false): Promise<Paper> {
    const paper = await this.paper(id);
    for (let i = 0; i < 3; i++) {
      await inTurns(paper.prepare(files(paper), toFind));
      paper.refresh();
      if (paper.prepared(files(paper))) break;
    }
    return paper;
  }
  /** Finding words can mean to look through all of the text. */
  private toFind = (id: string, at: Pointed | null) => this.ready(id, (p) => (at?.quote ? p.texts() : at?.file ? [at.file] : []), !!at?.quote);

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
    const sync = await inTurns(reading(text, root));
    for (const [k, name] of sync.files) sync.files.set(k, Buffer.from(name, 'latin1').toString('utf8'));
    return sync;
  }

  // ---------------------------------------------------------------- the list
  private messages(id: string, resolved: boolean, thread?: string): Message[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.thread_id AS threadId, c.file, c.quote, c.body, c.created_at AS createdAt, c.resolved, c.source, c.spot,
                iif(c.author IS NULL, u.id, '') AS userId, coalesce(c.author, u.name) AS userName
         FROM comments c JOIN users u ON u.id = c.user_id
         WHERE c.project_id = ? AND (? OR c.resolved = 0) AND (? IS NULL OR c.thread_id = ?) ORDER BY c.created_at, c.rowid`,
      )
      .all(id, resolved ? 1 : 0, thread ?? null, thread ?? null) as unknown as Message[];
    const names = this.core.waiting.names(rows.map((r) => r.body));
    return rows.map((r) => ({ ...r, names: Object.fromEntries(mentionedIn(r.body).flatMap((x) => (names[x] ? [[x, names[x]]] : []))) }));
  }

  private changes(id: string, files: string[]): { file: string; list: Change[] }[] {
    const out: { file: string; list: Change[] }[] = [];
    for (const file of files)
      try {
        out.push({ file, list: listChanges(this.core.docs.open(id, file).ydoc) });
      } catch {
        // The file went away a moment ago.
      }
    return out;
  }
  private changed = (id: string) => this.core.docs.pendingChanges(id).map((c) => c.path);

  /** The notes with their places, or those of one thread. */
  private async placed(id: string, { all = false, since = null, thread, me }: { all?: boolean; since?: number | null; thread?: string; me?: string } = {}) {
    const files = (
      this.db
        .prepare('SELECT DISTINCT file FROM comments WHERE project_id = ? AND (? OR resolved = 0) AND (? IS NULL OR thread_id = ?)')
        .all(id, all ? 1 : 0, thread ?? null, thread ?? null) as { file: string }[]
    )
      .map((c) => c.file)
      .filter(Boolean);
    const changed = thread ? [] : this.changed(id);
    await pause();
    const paper = await this.ready(id, () => [...new Set([...files, ...changed])]);
    return { paper, placed: await inTurns(this.placing(id, paper, this.messages(id, all, thread), this.changes(id, changed), since, me)) };
  }

  private placing(id: string, paper: Paper, messages: Message[], changes: { file: string; list: Change[] }[], since: number | null, me?: string) {
    const anchors = this.db.prepare('SELECT file, anchor FROM comments WHERE project_id = ? AND id = ?');
    const readers = new Map<string, ReturnType<typeof anchorsIn>>();
    const reader = (file: string) => {
      if (!readers.has(file)) readers.set(file, anchorsIn(this.core.docs.open(id, file).ydoc));
      return readers.get(file)!;
    };
    return placing({
      paper,
      messages,
      changes,
      since,
      me,
      color: (user) => colorIn(this.core.db, id, user),
      order: filesInOrder(this.core.project(id).main_file, (rel) => this.core.docs.readText(id, rel)),
      anchor: (thread) => {
        const row = anchors.get(id, thread) as { file: string; anchor: string } | undefined;
        try {
          return row?.file && isTextPath(row.file) ? reader(row.file)(row.anchor) : null;
        } catch {
          return null;
        }
      },
    });
  }

  async list(id: string, user: UserRow, all = false): Promise<NotesAnswer> {
    return this.turns.get(id).run(async () => {
      const last = this.db.prepare('SELECT at FROM finished WHERE project_id = ? AND user_id = ?').get(id, user.id) as { at: number } | undefined;
      const { paper, placed } = await this.placed(id, { all, since: last?.at, me: user.id });
      return { build: this.shown(id, paper), notes: placed.map((n) => n.note) };
    });
  }

  /** The compile whose PDF people see. One that made no pages left the PDF before it in place. */
  private shown(id: string, paper: Paper): string | null {
    const [made, last] = [paper.build?.id, this.core.lastResult(id)];
    const started = (b: string) => parseInt(b.split('-')[0], 36);
    return made && last?.pdf && started(last.buildId) > started(made) ? last.buildId : (made ?? null);
  }

  // ---------------------------------------------------------------- a new comment
  async add(id: string, user: UserRow, body: Record<string, unknown>): Promise<{ note: Note; exact: boolean; part?: true }> {
    if (!String(body.body ?? '').trim()) throw new HttpError(400, 'Write a comment first');
    const at = pointed(body);
    return this.turns.get(id).run(async () => {
      const paper = await this.toFind(id, at);
      const found = at && paper.find(at);
      const quote = at?.quote?.replace(/\s+/g, ' ').trim() ?? '';
      let thread: string;
      if (found) {
        const doc = this.core.docs.open(id, found.file).ydoc;
        const place = { file: found.file, anchor: anchorAt(doc, found.from, found.to), quote: quote || paper.place(found.file, found.from, found.to).quote };
        ({ threadId: thread } = this.core.addComment(id, user, { body: body.body, ...place }));
        const spot = keptSpot(at, paper.boxes(found.file, found.from, found.to));
        this.db
          .prepare('UPDATE comments SET source = ?, spot = ? WHERE id = ?')
          .run(keptFor(found, paper.source(found.file, found.from, found.to), quote), spot, thread);
      } else {
        if (at?.file !== undefined) throw new HttpError(404, `There is no ${at.file} in this project`);
        // Nobody loses what they wrote because the page came from somewhere else than the source.
        ({ threadId: thread } = this.core.addComment(id, user, { body: body.body, quote }, true));
      }
      const { placed } = await this.placed(id, { all: true, thread });
      return { note: placed[0].note, exact: found ? found.exact && !found.part : !at, ...(found?.part && { part: true }) };
    });
  }

  // ---------------------------------------------------------------- how old the pages are
  /** When the pages that people see were made, and whether the text is another one by now. */
  async pages(id: string): Promise<PagesAge> {
    return this.turns.get(id).run(async () => {
      const { build } = await this.paper(id);
      const { main_file } = this.core.project(id);
      const pdf = fs.statSync(this.core.pdfPath(id), { throwIfNoEntry: false });
      if (!pdf) return { at: null, old: false };
      const began = (b: string) => parseInt(b.split('-')[0], 36);
      // Pages from before 0.3 don't say what they were made from.
      const at = build ? began(build.id) : pdf.mtimeMs;
      const last = this.core.lastResult(id);
      const since = Math.max(at, last?.pdf && last.status !== 'error' ? began(last.buildId) : 0);
      const read = new Set(filesRead(this.core.dir(id), this.core.buildDir(id), main_file));
      const files = this.core.tree(id).filter((e) => e.type === 'file');
      return { at, old: pagesOld(build?.texts ?? {}, read, (f) => (isTextPath(f) ? this.core.docs.readText(id, f) : null), files, since) };
    });
  }

  /** Where some words of a file stand on the pages now. Null when they are no longer there. */
  async place(id: string, query: Record<string, unknown>) {
    const at = pointed({ file: query.file, quote: query.quote });
    if (!at?.quote?.trim()) throw new HttpError(400, 'Say which words, and in which file');
    return this.turns.get(id).run(async () => (await this.toFind(id, at)).placeOfWords(at.file!, at.quote!));
  }

  /** The version that someone read last, if the text has changed since: when they said they were done, or else at the time they give. */
  async since(id: string, user: UserRow, asked: unknown): Promise<{ version: string; at: number } | null> {
    const done = this.db.prepare('SELECT at, version FROM finished WHERE project_id = ? AND user_id = ?').get(id, user.id) as
      { at: number; version: string | null } | undefined;
    const at = done?.at ?? (Number(asked) || 0);
    if (!at) return null;
    const version = done?.version ?? (await versionAt(this.core.dir(id), at));
    const changed = version ? await this.core.changedSince(id, version).catch(() => []) : [];
    return changed.length ? { version: version!, at } : null;
  }

  // ---------------------------------------------------------------- the source of a paragraph
  async paragraph(id: string, query: Record<string, unknown>) {
    const at = pointed(query);
    if (!at) throw new HttpError(400, 'Say which place: a page with x and y, or a file with a line');
    return this.turns.get(id).run(async () => {
      const p = (await this.toFind(id, at)).passage(at);
      if (!p) throw new HttpError(404, 'The source of this place was not found. Compile again, or open the text in Write.');
      return { ...p, ...this.stand(id, p.file, p.from, p.to) };
    });
  }

  /** What a paragraph is known by when somebody saves it later: its place, which moves with the text, and the file as it is now. */
  private stand(id: string, file: string, from: number, to: number) {
    return { version: version(this.core.docs.readText(id, file) ?? ''), anchor: anchorAt(this.core.docs.open(id, file).ydoc, from, to) };
  }

  /** Puts another text in place of a paragraph: a few words at a time, and as suggestions for whoever may only suggest. */
  async rewrite(id: string, user: UserRow, role: Role, body: Record<string, unknown>) {
    const file = cleanRelPath(body.file);
    const now = () => (isTextPath(file) ? this.core.docs.readText(id, file) : null);
    const find = () => placeOld(now(), file, body, version, (anchor) => readAnchor(this.core.docs.open(id, file).ydoc, anchor));
    let at = find();
    let suggested = role === 'reviewer' || !!this.core.project(id).track_all || !!body.suggest;
    const { old } = body as { old: string };
    const text = newText(body, !!user.guest);
    if (text !== old) {
      if (!suggested) {
        await this.core.takeSnapshot(id, `Before a change in ${file}`);
        at = find();
      }
      suggested = this.core.editFiles(id, user, role, new Map([[file, wordEdits(old, text, at)]]), !!body.suggest);
    }
    const to = at + text.length;
    return { file, line: lineAt(now() ?? '', at), from: at, to, text, ...this.stand(id, file, at, to), suggested };
  }

  // ---------------------------------------------------------------- "I have read it"
  async finish(id: string, user: UserRow, typed: unknown): Promise<Finished> {
    // What they have read is kept as a version, to show them later what changed since.
    const version = (await this.core.history(id, 1).catch(() => []))[0]?.sha ?? null;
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
    // The owner has one line for each reader. What they have not looked at yet still counts.
    const owner = this.core.project(id).owner_id;
    const unseen = this.db
      .prepare("SELECT count FROM waiting WHERE user_id = ? AND project_id = ? AND kind = 'finished' AND who = ? AND seen = 0")
      .get(owner, id, user.id) as { count: number } | undefined;
    const remarks =
      (unseen?.count ?? 0) +
      n +
      this.changes(id, this.changed(id)).reduce((sum, c) => sum + c.list.filter((x) => x.user === user.id && x.time > last).length, 0);
    // What they say about the whole paper stands with the other comments, so that it can be answered.
    if (body) this.db.prepare('UPDATE comments SET closing = 1 WHERE id = ?').run(this.core.addComment(id, user, { body }, true).id);
    const at = Date.now();
    this.db
      .prepare(
        `INSERT INTO finished (project_id, user_id, at, remarks, body, version) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, user_id) DO UPDATE SET at = excluded.at, remarks = excluded.remarks, body = excluded.body, version = excluded.version`,
      )
      .run(id, user.id, at, remarks, body, version);
    // This says how many they left, so nothing else has to.
    this.core.waiting.drop("project_id = ? AND user_id = ? AND who = ? AND kind = 'commented'", id, owner, user.id);
    this.core.waiting.add(owner, id, 'finished', user.id, { text: body, count: remarks });
    this.core.events.emit(id, { type: 'finished' });
    return { user: { id: user.id, name: user.name || user.username, color: colorIn(this.core.db, id, user.id) }, at, remarks, body };
  }

  finished(id: string, me: string): Finished[] {
    const rows = this.db
      .prepare(
        `SELECT f.user_id AS user, u.name, f.at, f.remarks, f.body FROM finished f JOIN users u ON u.id = f.user_id
         JOIN members m ON m.project_id = f.project_id AND m.user_id = f.user_id WHERE f.project_id = ? ORDER BY f.at DESC`,
      )
      .all(id) as { user: string; name: string; at: number; remarks: number; body: string }[];
    return rows.map((r) => ({
      user: { id: r.user, name: r.name, color: colorIn(this.core.db, id, r.user) },
      at: r.at,
      remarks: r.remarks,
      body: r.body,
      ...(r.user === me && { since: this.newSince(id, me, r.at) }),
    }));
  }

  /** Notes and answers that came after a time, from this person and from everybody else. */
  private newSince(id: string, me: string, at: number) {
    const rows = this.db
      .prepare('SELECT user_id AS user, COUNT(*) AS n FROM comments WHERE project_id = ? AND created_at > ? GROUP BY user_id')
      .all(id, at) as {
      user: string;
      n: number;
    }[];
    const changes = this.changes(id, this.changed(id)).flatMap((c) => c.list.filter((x) => x.time > at));
    const own = changes.filter((c) => c.user === me).length;
    const sum = (mine: boolean) => rows.reduce((t, r) => t + ((r.user === me) === mine ? r.n : 0), 0);
    return { own: sum(true) + own, others: sum(false) + changes.length - own };
  }

  // ---------------------------------------------------------------- contents
  async outline(id: string): Promise<OutlineEntry[]> {
    return this.turns.get(id).run(async () => (await this.paper(id)).outline(this.core.project(id).main_file));
  }

  // ---------------------------------------------------------------- to take along
  async markdown(id: string): Promise<string> {
    return this.turns.get(id).run(async () => {
      const { name, main_file } = this.core.project(id);
      const { paper, placed } = await this.placed(id);
      return notesMarkdown(
        name,
        placed.map((n) => n.note),
        paper.outline(main_file),
      );
    });
  }

  /** The finished PDF with every open comment and suggestion marked, and a list of them behind the last page. `range` takes some of the pages. */
  async pdf(id: string, range?: { from: number; to: number }): Promise<Buffer> {
    const file = this.core.pdfPath(id);
    if (!fs.existsSync(file)) throw new HttpError(404, 'There is no PDF yet. Compile first.');
    const { data, input } = await this.turns.get(id).run(async () => {
      const { name, main_file } = this.core.project(id);
      const { paper, placed } = await this.placed(id);
      const guessed = function* () {
        const notes: AnnotateInput['notes'] = [];
        for (const { note, from, to } of placed) {
          notes.push({ note, guess: note.file && note.boxes.length ? paper.boxes(note.file, from, to, true) : [] });
          yield;
        }
        return notes;
      };
      const pages = Math.max(0, ...(paper.build?.sync?.pages.keys() ?? []));
      return { data: await fs.promises.readFile(file), input: { name, notes: await inTurns(guessed()), outline: paper.outline(main_file), pages, range } };
    });
    if (!input.notes.length && !range) return data;
    const work = path.join(this.core.config.dataDir, 'builds', `${id}-notes-${newId(6)}`);
    try {
      return await this.core.compileSlot((signal) => annotate(work, data, input, this.core.config.compileTimeout, signal), id);
    } finally {
      rmrf(work);
    }
  }

  forget(id: string) {
    this.held.delete(id);
  }
}
