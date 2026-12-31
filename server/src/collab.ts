import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import type { WebSocket } from 'ws';
import type { Role } from './db.js';
import { diskTrouble, walk, writeFileAtomic } from './fsutil.js';
import { Follow } from './follow.js';
import { Owners, Trial } from './reviewer.js';
import { newId } from './security.js';
import { HttpError } from '../../shared/errors.js';
import { decodeText, inUtf8, isOldName, namedEncoding, projectEncoding, sameLines, sayUtf8, texReads, type Decoded } from '../../shared/encoding.js';
import { adopt } from '../../shared/adopt.js';
import { entriesOf, idOf, mend } from '../../shared/letters.js';
import { COPY_NOTE } from '../../shared/linked.js';
import { isPaperFile, notWithALink } from '../../shared/paperfiles.js';
import { applyTextDiff } from '../../shared/textdiff.js';
import { keep, verdict, type Kept } from '../../shared/outcome.js';
import { isGuestName } from '../../shared/people.js';
import {
  applyPlain,
  applyTracked,
  deletionMap,
  evenLines,
  hasInsertions,
  listChanges,
  namesOf,
  settle,
  type Change,
  type Edit,
  type TrackedUser,
} from '../../shared/tracking.js';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_QUERY_AWARENESS = 3;
/** A client asks when everything it sent is on disk. The answer is its number, or 0 when its changes were not taken. */
const MSG_STORED = 4;

/** After a write that failed, the next try comes this much later. */
const RETRY = 3000;

/** Close codes the client understands. */
export const CLOSE_DOC_GONE = 4404;
export const CLOSE_DOC_REPLACED = 4409;
export const CLOSE_FORBIDDEN = 4403;
export const CLOSE_SUGGEST_ONLY = 4410;
/** The reason that goes with it when the change came with the first words of a connection. See `NOT_YET` in client/src/texts.ts. */
const NOT_YET = 'Not yet';

export interface ConnUser {
  id: string;
  name: string;
  canWrite: boolean;
  /** May change the text only through suggestions. */
  canSuggest?: boolean;
  /** Has no account, so the name on their cursor and suggestions is checked. */
  guest?: boolean;
}

/** What each role may do to the text of an open file. */
export const rights = (role: Role) => ({ canWrite: role === 'owner' || role === 'editor', canSuggest: role === 'reviewer' });

interface Conn {
  ws: WebSocket;
  user: ConnUser;
  awarenessIds: Set<number>;
  /** An update of theirs was turned away. */
  refused?: boolean;
  /** What their window had before it connected is in. */
  caughtUp?: boolean;
}

export interface DocHooks {
  projectDir(projectId: string): string;
  stateDir(projectId: string): string;
  mainFile(projectId: string): string;
  /** Asks for a point in the history and then for `inUtf8`. Until then nothing is written over a file in an old encoding. */
  toUtf8(projectId: string): void;
  /** Called after a user edit, so the project can schedule a history snapshot. */
  onEdit(projectId: string, userId: string): void;
  /** Called when the undecided suggestions of a file changed: how many each person has there, and who made new ones. */
  onSuggestions(projectId: string, relPath: string, waiting: Map<string, number>, fresh: Set<string>): void;
  /** Says something to one person who has a file of this project open. */
  tell(projectId: string, userId: string, text: string, kind: 'info' | 'error'): void;
  /** Called when somebody decided on suggestions, and when ones that were gone are back. */
  onDecided?(projectId: string, relPath: string, by: string, decided: { change: Change; accepted: boolean }[], back: Set<string>): void;
  /** Whether somebody else in the project has this name. */
  nameTaken?(projectId: string, userId: string, name: string): boolean;
  /** True while a git operation owns the project folder; disk writes wait. */
  writesPaused(projectId: string): boolean;
  /** True for a file that is a copy from elsewhere and only changes when it is fetched again. */
  locked(projectId: string, relPath: string): boolean;
}

function sayStored(ws: WebSocket, n: number) {
  if (ws.readyState !== ws.OPEN) return;
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_STORED);
  encoding.writeVarUint(enc, n);
  ws.send(encoding.toUint8Array(enc), { binary: true });
}

class SharedDoc {
  readonly ydoc = new Y.Doc();
  readonly text: Y.Text;
  readonly awareness: awarenessProtocol.Awareness;
  readonly conns = new Map<WebSocket, Conn>();
  /** Text last written to or read from disk. */
  diskText = '';
  /** The file on disk is in an encoding from before UTF-8. */
  old = false;
  /** Doc state at the moment diskText was synced, for three-way updates from git. */
  baseUpdate: Uint8Array = new Uint8Array();
  writeTimer: NodeJS.Timeout | null = null;
  persistTimer: NodeJS.Timeout | null = null;
  firstDirtyAt = 0;
  /** The suggestions that were there at the last look. */
  private suggestions = new Set<string>();
  /** The same, with what it takes to tell later whether they were accepted. */
  private kept: Kept[] = [];
  /** Whose edits came in since the last look. Null for a change that no person made. */
  private by: string | null = null;
  private lookTimer: NodeJS.Timeout | null = null;
  private follow: Follow;
  closed = false;
  /** When the people in the file last heard that it is not saved, or 0 while all is well. */
  private troubleAt = 0;
  private owners: Owners;
  private trial: Trial;
  private toMend = false;
  /** Who wants to know when the text so far is on disk, and the number to answer with. */
  private waiting = new Map<WebSocket, number>();

  constructor(
    readonly manager: DocManager,
    readonly projectId: string,
    public relPath: string,
    readonly docId: string,
  ) {
    this.text = this.ydoc.getText('content');
    this.owners = new Owners(manager.readOwners(projectId, docId), () => manager.writeOwners(projectId, docId, this.owners.rows(this.ydoc)));
    this.trial = new Trial(this.ydoc, this.owners);
    this.follow = new Follow(this.text);
    const struck = deletionMap(this.ydoc);
    struck.observe((e) => {
      this.toMend = true;
      // Somebody accepted new words.
      if ([...e.keysChanged].some((key) => key?.startsWith('yes-'))) this.follow.news = true;
      // An entry that is written anew can have another name than its suggestion.
      const ids = [...e.changes.keys].flatMap(([key, { oldValue }]) =>
        [oldValue, struck.get(key)].flatMap((d) => (Array.isArray(d?.runs) ? [idOf(key, d)] : [])),
      );
      if (!ids.length) return;
      const there = new Set(entriesOf(this.ydoc).map(([key, d]) => idOf(key, d)));
      this.follow.struck(ids, (id) => there.has(id));
    });
    this.awareness = new awarenessProtocol.Awareness(this.ydoc);
    this.awareness.setLocalState(null);
    this.ydoc.on('update', (update: Uint8Array, origin: unknown) => this.onUpdate(update, origin));
    this.awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changed = added.concat(updated, removed);
      const conn = origin ? this.conns.get(origin as WebSocket) : undefined;
      if (conn) {
        for (const id of added) conn.awarenessIds.add(id);
        this.claim(conn);
        for (const id of removed) conn.awarenessIds.delete(id);
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
      this.broadcast(encoding.toUint8Array(enc));
    });
  }

  private onUpdate(update: Uint8Array, origin: unknown) {
    this.trial.hear(update);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.broadcast(encoding.toUint8Array(enc));
    const conn = origin ? this.conns.get(origin as WebSocket) : undefined;
    if (conn) this.manager.hooks.onEdit(this.projectId, conn.user.id);
    // Suggestions that go with a restore or a change on disk were decided by nobody.
    if (origin === 'disk') this.by = null;
    if (origin !== 'disk') this.scheduleWrite();
    this.schedulePersist();
    this.lookTimer ??= setTimeout(() => this.lookAtSuggestions(), 1500);
  }

  /** Remembers which suggestions there are, so that later ones count as new. */
  watchSuggestions() {
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.lookTimer = null;
    this.kept = keep(this.ydoc, listChanges(this.ydoc));
    this.suggestions = new Set(this.kept.flatMap((k) => k.change.ids));
    this.follow.start(this.kept);
  }

  /** Says whose edit comes next. What was decided before it belongs to the one before. */
  turn(userId: string | null) {
    if (this.by === userId && !this.follow.parted) return;
    if (this.lookTimer && this.follow.news) this.lookAtSuggestions();
    else this.follow.refresh();
    this.by = userId;
  }

  /** Lets go of the suggestions and leaves the text as it reads. It is about to be replaced by one they were not made in. */
  dropSuggestions() {
    this.turn(null);
    this.ydoc.transact(() => settle(this.ydoc, null, true), 'disk');
    this.lookAtSuggestions();
  }

  private lookAtSuggestions() {
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.lookTimer = null;
    const known = this.suggestions;
    const now = new Set<string>();
    const count = new Map<string, number>();
    const fresh = new Set<string>();
    const back = new Set<string>();
    const list = listChanges(this.ydoc);
    for (const c of list) {
      count.set(c.user, (count.get(c.user) ?? 0) + 1);
      for (const id of c.ids) {
        now.add(id);
        if (known.has(id)) continue;
        fresh.add(c.user);
        back.add(id);
      }
    }
    const gone = this.kept.filter((k) => !k.change.ids.some((id) => now.has(id)));
    this.suggestions = now;
    this.kept = keep(this.ydoc, list);
    this.follow.start(this.kept);
    if (!fresh.size && now.size === known.size) return;
    try {
      this.manager.hooks.onSuggestions(this.projectId, this.relPath, count, fresh);
      const decided = this.by ? gone.map((k) => ({ change: k.change, accepted: verdict(this.ydoc, k) })) : [];
      if (decided.length || back.size) this.manager.hooks.onDecided?.(this.projectId, this.relPath, this.by ?? '', decided, back);
    } catch (e) {
      // This runs on a timer, and a line missing from a list is no reason to stop the server.
      console.error('[waiting]', e);
    }
  }

  /** Lets in what somebody sent. False when they may only suggest and it is more than that. */
  take(update: Uint8Array, conn: Conn): boolean {
    const { user, ws } = conn;
    if (user.canWrite) Y.applyUpdate(this.ydoc, update, ws);
    else {
      const named = (after: Y.Doc) => this.named(after, user);
      const next = this.trial.take(update, user.id, named);
      if (!next) return false;
      Y.applyUpdate(this.ydoc, next, ws);
    }
    this.claim(conn);
    this.mend();
    return true;
  }

  /** Whether nobody can take these suggestions for somebody else's, going by the name on them. */
  private named(after: Y.Doc, user: ConnUser): boolean {
    const names = namesOf(after, user.id);
    if (user.guest) return names.every((n) => isGuestName(n));
    const fresh = names.filter((n) => n !== user.name);
    if (!fresh.length) return true;
    const before = new Set(namesOf(this.ydoc, user.id));
    return fresh.every((n) => before.has(n) || !this.manager.hooks.nameTaken?.(this.projectId, user.id, n));
  }

  /**
   * Remembers whose window has which number. After the server was cut off, a window can also bring back what others wrote.
   * Its own number is the one its cursor has. Nobody who may only suggest gets one that is in the document already.
   */
  private claim({ user, awarenessIds }: Conn) {
    this.owners.claim(
      [...awarenessIds].filter((id) => user.canWrite || !this.ydoc.store.clients.has(id)),
      user.id,
    );
  }

  /** Two people can bring the same words back at once, or each leave it to the other. */
  private mend() {
    if (!this.toMend) return;
    // A window from before 0.3 can still be open.
    adopt(this.ydoc, 'server');
    mend(this.ydoc, 'server');
    this.toMend = false;
  }

  broadcast(msg: Uint8Array) {
    for (const { ws } of this.conns.values()) {
      if (ws.readyState === ws.OPEN) ws.send(msg, { binary: true });
    }
  }

  scheduleWrite() {
    const now = Date.now();
    if (!this.firstDirtyAt) this.firstDirtyAt = now;
    if (this.writeTimer) clearTimeout(this.writeTimer);
    // Write after 400 ms of quiet, but never wait more than 2 s while someone types.
    const wait = Math.max(0, Math.min(400, this.firstDirtyAt + 2000 - now));
    this.writeTimer = setTimeout(() => this.tryFlush(), this.troubleAt ? RETRY : wait);
  }

  /** Whether the text has changed since it was last written. */
  get unsaved(): boolean {
    return this.text.toString() !== this.diskText;
  }

  /** Writes the current text to disk. While git or a restore owns the folder nobody does, and the text waits here. */
  flush(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (this.closed) return;
    if (this.manager.hooks.writesPaused(this.projectId)) {
      this.writeTimer = setTimeout(() => this.tryFlush(), 300);
      return;
    }
    const current = this.text.toString();
    if (current !== this.diskText) {
      if (this.manager.needsUtf8(this, current)) return this.manager.hooks.toUtf8(this.projectId);
      this.write(current);
    }
    this.firstDirtyAt = 0;
    this.baseUpdate = Y.encodeStateAsUpdate(this.ydoc);
    if (this.troubleAt) this.tellAll(`${this.relPath} is saved again.`, 'info');
    this.troubleAt = 0;
  }

  write(current = this.text.toString()) {
    writeFileAtomic(path.join(this.manager.hooks.projectDir(this.projectId), this.relPath), current);
    this.diskText = current;
    this.old = false;
    // Save the Yjs state at the same moment, so after a crash the saved state and the file agree.
    this.persist();
    this.baseUpdate = Y.encodeStateAsUpdate(this.ydoc);
  }

  /**
   * The same where nobody waits for the answer: on a timer, or for many files at once. A write that fails is told to
   * the people in the file and tried again, and their text stays here until it works. False when it failed.
   */
  tryFlush(): boolean {
    try {
      this.flush();
      return true;
    } catch (e) {
      this.trouble(e);
      return false;
    }
  }

  trouble(e: unknown) {
    console.error(`[save] ${this.projectId}/${this.relPath}`, (e as Error).message);
    if (Date.now() - this.troubleAt > 60_000) {
      this.troubleAt = Date.now();
      const why = diskTrouble(e) ?? 'something went wrong on the server';
      this.tellAll(`${this.relPath} is not saved, because ${why}. Keep this page open. The server tries again every few seconds.`, 'error');
    }
    this.writeTimer ??= setTimeout(() => this.tryFlush(), RETRY);
    this.tryPersist();
  }

  private tellAll(text: string, kind: 'info' | 'error') {
    for (const id of new Set([...this.conns.values()].map((c) => c.user.id))) this.manager.hooks.tell(this.projectId, id, text, kind);
  }

  schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      // A write that is due in a moment saves the state as well.
      if (this.firstDirtyAt && !this.troubleAt && !this.manager.hooks.writesPaused(this.projectId)) return this.schedulePersist();
      this.tryPersist();
    }, 2000);
  }

  tryPersist() {
    try {
      this.persist();
    } catch (e) {
      console.error(`[save] ${this.projectId}/${this.relPath}`, (e as Error).message);
      this.schedulePersist();
    }
  }

  /**
   * Saves the Yjs state. The saved state always belongs to the text in the file, because that is how `open` tells what
   * changed on disk in the meantime. What is not in the file yet goes beside it.
   */
  persist() {
    if (this.closed) return;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    const state = this.manager.statePath(this.projectId, this.docId);
    const ahead = `${state}.ahead`;
    if (this.unsaved) writeFileAtomic(ahead, Y.encodeStateAsUpdate(this.ydoc));
    else {
      writeFileAtomic(state, Y.encodeStateAsUpdate(this.ydoc));
      fs.rmSync(ahead, { force: true });
    }
    for (const [ws, n] of this.waiting) sayStored(ws, n);
    this.waiting.clear();
  }

  /** Takes in what an earlier run of the server could not write to the file. */
  catchUp() {
    const ahead = `${this.manager.statePath(this.projectId, this.docId)}.ahead`;
    if (fs.existsSync(ahead)) Y.applyUpdate(this.ydoc, fs.readFileSync(ahead));
  }

  /** Tells a client that all it sent up to now is on disk, at once or after the next write. */
  whenStored(ws: WebSocket, n: number) {
    if (this.persistTimer) this.waiting.set(ws, n);
    else sayStored(ws, n);
  }

  /**
   * Brings the doc in line with the file on disk after something other than the editor
   * changed it (a git merge, a restore, an upload). Edits made since the last flush are kept:
   * the disk change is replayed on a copy of the doc as it was at that flush, and the two
   * histories are merged by Yjs.
   */
  reloadFromDisk({ text: newText, old }: Decoded) {
    this.old = old;
    const base = this.diskText;
    if (newText === base) return;
    this.turn(null);
    if (this.text.toString() === base) {
      this.ydoc.transact(() => applyTextDiff(this.text, base, newText), 'disk');
      this.baseUpdate = Y.encodeStateAsUpdate(this.ydoc);
    } else {
      const fork = new Y.Doc();
      Y.applyUpdate(fork, this.baseUpdate);
      const before = Y.encodeStateVector(fork);
      fork.transact(() => applyTextDiff(fork.getText('content'), base, newText));
      Y.applyUpdate(this.ydoc, Y.encodeStateAsUpdate(fork, before), 'disk');
      // This is the one whose text is in the file. What people typed meanwhile is not.
      this.baseUpdate = Y.encodeStateAsUpdate(fork);
      fork.destroy();
    }
    this.diskText = newText;
    // The merged text may differ from disk if users typed meanwhile.
    if (this.text.toString() !== this.diskText) this.scheduleWrite();
  }

  /**
   * Saves at once what came from the file. If the server is stopped before that, it takes the same lines in once more when
   * it opens the file again, and windows that have them already bring them back a second time.
   */
  keepReload() {
    try {
      if (this.unsaved) writeFileAtomic(this.manager.statePath(this.projectId, this.docId), this.baseUpdate);
    } catch (e) {
      console.error(`[save] ${this.projectId}/${this.relPath}`, (e as Error).message);
    }
    this.tryPersist();
  }

  close(code: number, reason: string) {
    if (this.lookTimer && code !== CLOSE_DOC_GONE) this.lookAtSuggestions();
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.closed = true;
    if (this.writeTimer) clearTimeout(this.writeTimer);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    for (const { ws } of this.conns.values()) ws.close(code, reason);
    this.conns.clear();
    this.awareness.destroy();
    this.trial.destroy();
    this.ydoc.destroy();
  }
}

interface DocIndex {
  [relPath: string]: string;
}

export class DocManager {
  private docs = new Map<string, SharedDoc>(); // key: projectId/docId
  private byPath = new Map<string, string>(); // key: projectId\0path -> docId

  private changeCounts = new Map<string, { stamp: number; count: number }>();
  /** The encoding that each project names for its files. */
  private encodings = new Map<string, string | null>();

  constructor(readonly hooks: DocHooks) {}

  statePath(projectId: string, docId: string) {
    return path.join(this.hooks.stateDir(projectId), 'ydocs', `${docId}.bin`);
  }

  readOwners(projectId: string, docId: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(`${this.statePath(projectId, docId)}.owners`, 'utf8'));
    } catch {
      return [];
    }
  }
  /** At once, since a window can go away right after it got its number. */
  writeOwners(projectId: string, docId: string, rows: [number, string][]) {
    try {
      writeFileAtomic(`${this.statePath(projectId, docId)}.owners`, JSON.stringify(rows));
    } catch (e) {
      console.error(`[save] ${projectId}`, (e as Error).message);
    }
  }

  private indexPath(projectId: string) {
    return path.join(this.hooks.stateDir(projectId), 'ydocs', 'index.json');
  }

  private readIndex(projectId: string): DocIndex {
    try {
      return JSON.parse(fs.readFileSync(this.indexPath(projectId), 'utf8'));
    } catch {
      return {};
    }
  }

  private writeIndex(projectId: string, idx: DocIndex) {
    writeFileAtomic(this.indexPath(projectId), JSON.stringify(idx));
  }

  private key(projectId: string, docId: string) {
    return `${projectId}/${docId}`;
  }

  private encoding(projectId: string): string | null {
    let name = this.encodings.get(projectId);
    if (name === undefined) {
      const dir = this.hooks.projectDir(projectId);
      const files = walk(dir).filter((e) => e.type === 'file' && e.size < 1_000_000);
      const read = (rel: string) => {
        try {
          return fs.readFileSync(path.join(dir, rel), 'latin1');
        } catch {
          return null;
        }
      };
      name = projectEncoding(
        this.hooks.mainFile(projectId),
        files.map((e) => e.path),
        read,
      );
      this.encodings.set(projectId, name);
    }
    return name;
  }

  /** A text file as it is on disk. Throws when it isn't there. */
  private read(projectId: string, relPath: string): Decoded {
    const data = fs.readFileSync(path.join(this.hooks.projectDir(projectId), relPath));
    return decodeText(data, () => namedEncoding(data.toString('latin1')) ?? this.encoding(projectId));
  }

  /** The app writes UTF-8 only. In a project that names another encoding, every letter that is not English would then be wrong. */
  needsUtf8(doc: SharedDoc, text: string): boolean {
    if (!texReads(doc.relPath)) return false;
    return doc.old || (/[^\0-\x7f]/.test(text) && isOldName(this.encoding(doc.projectId)));
  }

  /** Whether the project is still in another encoding, as far as its files say. */
  isOld(projectId: string): boolean {
    return isOldName(this.encoding(projectId));
  }

  /** Saves the whole project as UTF-8, and has it say so. Answers the files that named another encoding. */
  inUtf8(projectId: string): string[] {
    const dir = this.hooks.projectDir(projectId);
    const files = new Map<string, Buffer>();
    for (const e of walk(dir)) if (e.type === 'file' && texReads(e.path) && e.size < 20_000_000) files.set(e.path, fs.readFileSync(path.join(dir, e.path)));
    const kept = this.readIndex(projectId);
    const said: string[] = [];
    for (const [rel, text] of inUtf8(this.hooks.mainFile(projectId), files)) {
      if (sayUtf8(files.get(rel)!.toString('latin1')).length) said.push(rel);
      if (!kept[rel]) {
        writeFileAtomic(path.join(dir, rel), text);
        continue;
      }
      const doc = this.open(projectId, rel);
      doc.ydoc.transact(() => applyPlain(doc.ydoc, sayUtf8(doc.text.toString()), hasInsertions(doc.ydoc)), 'server');
      doc.write();
    }
    this.encodings.delete(projectId);
    return said;
  }

  /** Opens (or returns) the live doc for a text file. Returns its docId. */
  open(projectId: string, relPath: string): SharedDoc {
    const known = this.byPath.get(`${projectId}\0${relPath}`);
    if (known) {
      const d = this.docs.get(this.key(projectId, known));
      if (d) return d;
    }
    const file = this.read(projectId, relPath);
    const idx = this.readIndex(projectId);
    let docId = idx[relPath];
    let doc: SharedDoc | null = null;
    if (docId) {
      try {
        const state = fs.readFileSync(this.statePath(projectId, docId));
        doc = new SharedDoc(this, projectId, relPath, docId);
        Y.applyUpdate(doc.ydoc, state, 'disk');
        // Until 0.3 the ends of Windows lines were kept as two letters.
        evenLines(doc.ydoc, 'disk');
        // And suggestions didn't say which letters they took out. All windows have to get the same answer to that.
        const changed = adopt(doc.ydoc, 'disk');
        doc.diskText = doc.text.toString();
        doc.baseUpdate = Y.encodeStateAsUpdate(doc.ydoc);
        if (changed) writeFileAtomic(this.statePath(projectId, docId), Y.encodeStateAsUpdate(doc.ydoc));
        const other = doc.diskText !== file.text;
        doc.reloadFromDisk(file);
        doc.catchUp();
        if (other) doc.keepReload();
      } catch {
        doc = null;
      }
    }
    if (!doc) {
      docId = newId(9);
      doc = new SharedDoc(this, projectId, relPath, docId);
      doc.ydoc.transact(() => doc!.text.insert(0, file.text), 'disk');
      doc.diskText = file.text;
      doc.old = file.old;
      doc.baseUpdate = Y.encodeStateAsUpdate(doc.ydoc);
      idx[relPath] = docId;
      this.writeIndex(projectId, idx);
      doc.persist();
    }
    doc.watchSuggestions();
    this.docs.set(this.key(projectId, doc.docId), doc);
    this.byPath.set(`${projectId}\0${relPath}`, doc.docId);
    return doc;
  }

  /** The file that a document belongs to now, for someone who knew it under an older name. */
  pathOf(projectId: string, docId: string): string | null {
    return Object.entries(this.readIndex(projectId)).find(([, id]) => id === docId)?.[0] ?? null;
  }

  get(projectId: string, docId: string): SharedDoc | undefined {
    return this.docs.get(this.key(projectId, docId));
  }

  loadedDocs(projectId: string): SharedDoc[] {
    return [...this.docs.values()].filter((d) => d.projectId === projectId);
  }

  /** Current text of a file: the live doc if open, otherwise the file on disk. */
  readText(projectId: string, relPath: string): string | null {
    const docId = this.byPath.get(`${projectId}\0${relPath}`);
    const d = docId && this.docs.get(this.key(projectId, docId));
    if (d) return d.text.toString();
    try {
      return this.read(projectId, relPath).text;
    } catch {
      return null;
    }
  }

  /** Before other text is put in the place of a file: what was suggested in it goes, whether or not it is open. */
  dropSuggestions(projectId: string, relPath: string) {
    if (this.readIndex(projectId)[relPath] && this.onDisk(projectId, relPath)) this.open(projectId, relPath).dropSuggestions();
  }

  private onDisk = (projectId: string, relPath: string) => fs.existsSync(path.join(this.hooks.projectDir(projectId), relPath));

  /** Forgets what is left over from files that are gone, so that a new one of the same name starts afresh. */
  clean(projectId: string, relPath?: string) {
    if (this.hooks.writesPaused(projectId)) return;
    for (const [p, docId] of Object.entries(this.readIndex(projectId))) {
      if (relPath !== undefined && p !== relPath) continue;
      if (!this.docs.has(this.key(projectId, docId)) && !this.onDisk(projectId, p)) this.forget(projectId, p);
    }
  }

  /** How many suggestions wait in each file, including files nobody has open. */
  pendingChanges(projectId: string): { path: string; count: number }[] {
    const out: { path: string; count: number }[] = [];
    this.clean(projectId);
    for (const [relPath, docId] of Object.entries(this.readIndex(projectId))) {
      const open = this.docs.get(this.key(projectId, docId));
      let count = 0;
      if (open) count = listChanges(open.ydoc).length;
      else {
        try {
          const file = this.statePath(projectId, docId);
          const stamp = fs.statSync(file).mtimeMs;
          const known = this.changeCounts.get(file);
          if (known?.stamp === stamp) count = known.count;
          else {
            const doc = new Y.Doc();
            Y.applyUpdate(doc, fs.readFileSync(file));
            count = listChanges(doc).length;
            doc.destroy();
            this.changeCounts.set(file, { stamp, count });
          }
        } catch {
          continue;
        }
      }
      if (count) out.push({ path: relPath, count });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Changes a file as this person, whether or not anyone has it open. Positions are in the text as `readText` gives it. */
  edit(projectId: string, relPath: string, wanted: Edit[], user: TrackedUser & { guest?: number | boolean }, suggest: boolean) {
    if (user.guest && !isPaperFile(relPath)) throw new HttpError(403, notWithALink(relPath, false));
    if (this.hooks.locked(projectId, relPath)) throw new HttpError(409, COPY_NOTE);
    const edits = wanted.map((e) => ({ ...e, insert: sameLines(e.insert) }));
    const doc = this.open(projectId, relPath);
    doc.turn(user.id);
    doc.ydoc.transact(
      () => (suggest ? applyTracked(doc.ydoc, edits, { id: user.id, name: user.name }) : applyPlain(doc.ydoc, edits, hasInsertions(doc.ydoc))),
      'server',
    );
    this.hooks.onEdit(projectId, user.id);
  }

  /** Writes every open doc of a project to disk now, or as soon as the folder is free. */
  flushProject(projectId: string) {
    for (const d of this.loadedDocs(projectId)) d.flush();
  }

  /** After the folder changed underneath us, re-read every open doc. Missing files close their doc. */
  reloadProject(projectId: string, onlyPaths?: string[]) {
    this.encodings.delete(projectId);
    for (const d of this.loadedDocs(projectId)) {
      if (onlyPaths && !onlyPaths.includes(d.relPath)) continue;
      let file: Decoded | null = null;
      try {
        file = this.read(projectId, d.relPath);
      } catch {
        // It is gone.
      }
      if (file) {
        const other = d.diskText !== file.text;
        d.reloadFromDisk(file);
        if (other) d.keepReload();
      } else this.forget(projectId, d.relPath, CLOSE_DOC_GONE, 'This file was deleted');
    }
    if (!onlyPaths) this.clean(projectId);
  }

  /** Moves docs when files or folders are renamed. */
  rename(projectId: string, fromPath: string, toPath: string) {
    const idx = this.readIndex(projectId);
    let changed = false;
    for (const [p, docId] of Object.entries(idx)) {
      let next: string | null = null;
      if (p === fromPath) next = toPath;
      else if (p.startsWith(fromPath + '/')) next = toPath + p.slice(fromPath.length);
      if (next === null) continue;
      delete idx[p];
      idx[next] = docId;
      changed = true;
      const d = this.docs.get(this.key(projectId, docId));
      this.byPath.delete(`${projectId}\0${p}`);
      if (d) {
        d.relPath = next;
        this.byPath.set(`${projectId}\0${next}`, docId);
      }
    }
    if (changed) this.writeIndex(projectId, idx);
  }

  /** Drops a doc (file deleted). Clients are told so they close the tab. */
  forget(projectId: string, relPath: string, code = CLOSE_DOC_GONE, reason = 'This file was deleted') {
    const idx = this.readIndex(projectId);
    const prefix = relPath + '/';
    const gone = Object.entries(idx).filter(([p]) => p === relPath || p.startsWith(prefix));
    if (!gone.length) return;
    for (const [p, docId] of gone) {
      delete idx[p];
      const d = this.docs.get(this.key(projectId, docId));
      if (d) {
        d.close(code, reason);
        this.docs.delete(this.key(projectId, docId));
      }
      this.byPath.delete(`${projectId}\0${p}`);
      this.hooks.onSuggestions(projectId, p, new Map(), new Set());
      for (const end of ['', '.ahead', '.owners']) fs.rmSync(this.statePath(projectId, docId) + end, { force: true });
    }
    this.writeIndex(projectId, idx);
  }

  /** The project is about to be deleted, so nothing is written any more. */
  closeProject(projectId: string) {
    for (const d of this.loadedDocs(projectId)) {
      d.close(CLOSE_DOC_GONE, 'Project closed');
      this.docs.delete(this.key(projectId, d.docId));
      this.byPath.delete(`${projectId}\0${d.relPath}`);
    }
  }

  /** Gives someone's open files their new rights, or closes them when they have none left. */
  setRole(projectId: string, userId: string, role: Role | null) {
    for (const d of this.loadedDocs(projectId))
      for (const c of d.conns.values()) {
        if (c.user.id !== userId) continue;
        // The rights go first: what is already on its way is refused too.
        Object.assign(c.user, role ? rights(role) : { canWrite: false, canSuggest: false });
        if (!role) c.ws.close(CLOSE_FORBIDDEN, 'Access removed');
      }
  }

  /** Makes someone's open files connect again, for example under a new name. */
  reconnect(userId: string) {
    for (const d of this.docs.values()) for (const c of d.conns.values()) if (c.user.id === userId) c.ws.close(1012, 'Connect again');
  }

  /** Frees docs nobody is connected to. One that can't be written stays, because its text is only here. */
  sweep() {
    for (const [k, d] of this.docs) {
      if (d.conns.size > 0 || !d.tryFlush() || d.unsaved) continue;
      d.tryPersist();
      d.close(1000, 'idle');
      this.docs.delete(k);
      this.byPath.delete(`${d.projectId}\0${d.relPath}`);
    }
  }

  /** Writes what is open, as far as it goes. */
  saveAll() {
    for (const d of this.docs.values()) d.tryFlush();
  }

  shutdown() {
    for (const d of this.docs.values()) {
      if (d.tryFlush()) d.tryPersist();
      d.close(1001, 'Server is restarting');
    }
    this.docs.clear();
    this.byPath.clear();
  }

  /** Wires a websocket into a doc using the y-websocket protocol. */
  attach(doc: SharedDoc, ws: WebSocket, user: ConnUser) {
    const conn: Conn = { ws, user, awarenessIds: new Set() };
    doc.conns.set(ws, conn);
    ws.binaryType = 'arraybuffer';
    ws.on('message', (data: ArrayBuffer | Buffer) => {
      try {
        const buf = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        this.handleMessage(doc, conn, buf);
      } catch (e) {
        console.error('[collab] bad message', e);
      }
    });
    ws.on('close', () => {
      doc.conns.delete(ws);
      awarenessProtocol.removeAwarenessStates(doc.awareness, [...conn.awarenessIds], null);
    });
    // Start the handshake: send our state vector, and current awareness.
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, doc.ydoc);
    ws.send(encoding.toUint8Array(enc), { binary: true });
    const states = doc.awareness.getStates();
    if (states.size > 0) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MSG_AWARENESS);
      encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(doc.awareness, [...states.keys()]));
      ws.send(encoding.toUint8Array(a), { binary: true });
    }
  }

  /** Whether what somebody types in a file counts. */
  private takes = (doc: SharedDoc, { user }: Conn) =>
    (user.canWrite || user.canSuggest) && !this.hooks.locked(doc.projectId, doc.relPath) && (!user.guest || isPaperFile(doc.relPath));

  private handleMessage(doc: SharedDoc, conn: Conn, buf: Uint8Array) {
    const dec = decoding.createDecoder(buf);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const subtype = decoding.peekVarUint(dec);
      if (subtype === syncProtocol.messageYjsSyncStep1) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.readSyncMessage(dec, enc, doc.ydoc, conn.ws);
        conn.ws.send(encoding.toUint8Array(enc), { binary: true });
        return;
      }
      // Viewers may read but their updates are dropped. Reviewers' updates must be suggestions.
      if (!this.takes(doc, conn)) return;
      doc.turn(conn.user.id);
      decoding.readVarUint(dec);
      const update = decoding.readVarUint8Array(dec);
      if (!conn.user.canWrite && update.length <= 2) conn.caughtUp ||= subtype !== syncProtocol.messageYjsUpdate;
      else if (!doc.take(update, conn)) {
        conn.refused = true;
        // After a power cut a reviewer's window can hold words of others that are gone here. They come back with the others.
        conn.ws.close(CLOSE_SUGGEST_ONLY, conn.caughtUp ? 'Reviewers can only suggest changes' : NOT_YET);
      } else if (subtype !== syncProtocol.messageYjsUpdate) conn.caughtUp = true;
    } else if (type === MSG_AWARENESS) {
      // A cursor carries the name of whoever sends it, not the name they say they have.
      const update = awarenessProtocol.modifyAwarenessUpdate(decoding.readVarUint8Array(dec), (state) =>
        state?.user ? { ...state, user: { ...state.user, name: conn.user.name } } : state,
      );
      awarenessProtocol.applyAwarenessUpdate(doc.awareness, update, conn.ws);
    } else if (type === MSG_QUERY_AWARENESS) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(doc.awareness, [...doc.awareness.getStates().keys()]));
      conn.ws.send(encoding.toUint8Array(enc), { binary: true });
    } else if (type === MSG_STORED) {
      const n = decoding.readVarUint(dec);
      const taken = this.takes(doc, conn);
      if (!conn.refused) doc.whenStored(conn.ws, taken ? n : 0);
    }
  }
}

export type { SharedDoc };
