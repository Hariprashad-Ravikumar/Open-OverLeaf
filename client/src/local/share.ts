import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { applyAwarenessUpdate, encodeAwarenessUpdate, modifyAwarenessUpdate, removeAwarenessStates, type Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { colorFor } from '../../../shared/colors';
import { CLOSE, idOf, type Refusal } from '../../../shared/relay';
import { fileName, headerOf, Kind, kindOf, open as unseal, openRoom, prove, readOnly, seal, type RoomKeys } from '../../../shared/room';
import { mend } from '../../../shared/letters';
import { linkPath, relayHost, roomAddress } from '../../../shared/sharelink';
import { deletionMap } from '../../../shared/tracking';
import {
  cut,
  glue,
  Manifest,
  packBatch,
  Pieces,
  unpackBatch,
  type Part,
  type SharedComment,
  type SharedFile,
  type SharedMeta,
} from '../../../shared/shared-project';
import { SAY, type Present, type SharingState, type Trouble } from '../../../shared/sharing';
import type { Comment } from '../api';

/**
 * One shared project of the browser edition, between the backend that keeps it here and a relay that passes on what it
 * can't read. Every change waits in this browser until the relay says that it is stored.
 */

/** What is remembered about the room, with the project. */
export interface RoomRecord {
  room: string;
  secret: string;
  address: string;
  /** Came in through a link, so the room had the project before this browser did. */
  joined: boolean;
  /** Which life of the relay `seen` is a number of. */
  epoch: string | null;
  seen: number;
  /** Where each file is here, and what those hold that are no text. */
  at: Record<string, string>;
  blobs: Record<string, string>;
  /** Files that the relay may still have, to tell it which ones nobody uses any more. */
  ever: string[];
  /** Files that the relay doesn't have yet. */
  up: string[];
  /** The ids of files whose contents here are newer than what the others were told. */
  fresh: string[];
  /** Frames that could not be read. */
  broken: number;
}
export const newRecord = (room: string, secret: string, address: string, joined: boolean): RoomRecord => ({
  room,
  secret,
  address,
  joined,
  epoch: null,
  seen: 0,
  at: {},
  blobs: {},
  ever: [],
  up: [],
  fresh: [],
  broken: 0,
});

/** The settings with the path of the main document, as they are on the screen. */
export type Settings = Omit<SharedMeta, 'mainPath'>;

/** What the backend does for a shared project. Everything here happens at once, and is written to the database together. */
export interface Host {
  files(): Map<string, { data: string | Uint8Array }>;
  /** The document of a text file. All of them are open while a project is shared. */
  doc(path: string): Y.Doc | undefined;
  /** Adds an empty text file. */
  addText(path: string): Y.Doc;
  setBlob(path: string, data: Uint8Array): void;
  move(moves: [from: string, to: string][]): void;
  remove(paths: string[], by: string | null): void;
  meta(meta: Settings): void;
  comments(list: Comment[]): void;
  save(changes: Record<string, unknown>): void;
  /** Done when all that was saved is in the database. */
  flush(): Promise<void>;
  /** From now on this tab keeps the project. Before that it only looked at it, and nothing is written. */
  begin(): void;
  tell(event: Record<string, unknown>): void;
  /** Somebody else changed something. */
  changedBy(name: string): void;
}
/** What of it is in the database, by the last part of its key. */
export interface Kept {
  manifest?: Uint8Array;
  out: [doc: string, update: Uint8Array][];
  stray: [doc: string, update: Uint8Array][];
}

const MB = 1024 * 1024;
export const MAX_SHARED_FILE = 50 * MB;
const PART = 1_000_000;
const PAUSE = 500;
const HEARTBEAT = 20_000;
const GONE_AFTER = 50_000;
/** The first letter of what a LIVE frame holds. */
const SAYS = 0;
const CURSORS = 1;

const none = new Uint8Array();
const utf8 = new TextEncoder();
const parse = (s: string | Uint8Array): Record<string, unknown> => {
  try {
    const o = JSON.parse(typeof s === 'string' ? s : new TextDecoder().decode(s));
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
};
const some = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
export const randomId = (n = 12) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => (b % 36).toString(36)).join('');
/** What may be waited for, and what the wait should end with. */
const later = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return t;
};

/** A file whose contents here are newer than what the others were told. */
interface Held {
  file: SharedFile;
  /** What the relay calls the contents it had before. */
  before: string | undefined;
}
/** Changes that are out and not confirmed. */
interface Flight {
  frames: Set<string>;
  changes: [string, Uint8Array][];
  since: number;
  /** Goes out once these are stored. */
  snapshot?: Whole;
}
/** The whole project as it is after everything up to a number, and which files nobody used any more. */
interface Whole {
  upTo: number;
  data: Uint8Array;
  drop: string[];
}

export class Shared {
  readonly manifest = new Manifest();
  private keys!: RoomKeys;
  private texts = new Map<string, { doc: Y.Doc; off: () => void }>();
  private at: Map<string, string>;
  /** Texts in which a suggestion changed. */
  private toMend = new Set<string>();
  /** Files that are being kept here, or whose name for the relay is still being worked out. */
  private held = new Map<string, Held>();
  /** Files that the others were not told of before the page closed. */
  private untold: string[];
  /** Text of files that the manifest doesn't know yet. */
  private strays = new Map<string, Uint8Array>();
  private waiting = new Map<string, Uint8Array[]>();
  private flights = new Set<Flight>();
  private groups = 0;
  private pieces = new Pieces();
  private snapshots = new Pieces();
  /** Frames that came before the ones that belong in front of them, and what to do with each in its turn. Those from here need nothing. */
  private early = new Map<number, (() => void) | null>();
  /** Since when there is a gap in front of them. */
  private gapSince = 0;

  private ws: WebSocket | null = null;
  private running = false;
  private ready = false;
  private editor = false;
  private tries = 0;
  private again: ReturnType<typeof setTimeout> | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private sentAt = 0;
  private turn: Promise<unknown> = Promise.resolve();
  private trouble: Trouble | null = null;
  /** The whole project has to go out: it is new to the relay, or the relay lost it. */
  private whole = false;
  private tidying: { frames: Set<string>; drop: string[]; since: number } | null = null;
  /** The relay asked for a snapshot while something here had not gone out. */
  private snapshotDue = false;
  /** What is left of a snapshot that was turned away. */
  private dropped = new Set<string>();

  private others = new Map<string, Present & { heard: number }>();
  private me = randomId();
  private file: string | null = null;
  private cursors = new Map<string, Awareness>();
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;

  private fetching: { id: string; parts: Uint8Array[]; at: number } | null = null;
  /** Files that the relay didn't have, how often it was asked, and when it is asked again. */
  private lacking = new Map<string, { tries: number; until: number }>();
  private uploading = false;
  private uploads = new Map<string, Set<string>>();
  private asked: string[] = [];
  /** When the relay last said something, and how much was still to be sent at the last look. */
  private heardAt = 0;
  private toSend = 0;
  private pingedAt = 0;

  private waiters: { done: () => void; fail: (e: Error) => void }[] = [];

  constructor(
    private host: Host,
    readonly projectId: string,
    readonly record: RoomRecord,
    private person: { id: string; name: string },
  ) {
    this.at = new Map(Object.entries(record.at));
    this.untold = [...record.fresh];
  }

  get canWrite() {
    return this.record.secret.startsWith('w.');
  }
  get role(): SharingState['role'] {
    return !this.canWrite ? 'viewer' : this.record.joined ? 'editor' : 'owner';
  }
  /** Goes on with the key to write, for someone who could only read. */
  async upgrade(secret: string) {
    if (this.canWrite || !secret.startsWith('w.')) return;
    this.keys = await openRoom(this.record.room, secret);
    this.record.secret = secret;
    this.keep();
    this.say();
    // The relay lets someone in as one or the other.
    if (this.running) (this.ws?.close(), this.lost(0), this.wake());
  }

  async load(kept: Kept) {
    this.keys = await openRoom(this.record.room, this.record.secret);
    if (kept.manifest) Y.applyUpdate(this.manifest.doc, kept.manifest, 'kept');
    this.manifest.doc.on('update', (u: Uint8Array, origin: unknown) => {
      this.host.save({ [`manifest/${this.projectId}`]: Y.encodeStateAsUpdate(this.manifest.doc) });
      if (origin !== 'remote') this.out('', u);
    });
    for (const [doc, u] of kept.stray) this.strays.set(doc, u);
    const files = this.host.files();
    const texts = new Set([...this.list().values()].filter((f) => f.kind === 'text').map((f) => f.id));
    for (const [id, path] of [...this.at]) {
      const doc = this.host.doc(path);
      if (files.has(path) && (doc || !texts.has(id))) {
        if (doc && texts.has(id)) this.attach(id, doc);
        continue;
      }
      // The disk had no room for it, or lost it. It is fetched again, and for a text the relay has to send everything again.
      this.at.delete(id);
      delete this.record.blobs[id];
      if (texts.has(id)) this.record.seen = 0;
    }
    // The others don't know these yet, so they are on no list.
    for (const id of this.untold) {
      const path = this.at.get(id);
      if (path !== undefined && files.get(path)?.data instanceof Uint8Array)
        this.held.set(id, { file: { id, path, kind: 'blob' }, before: this.record.blobs[id] });
    }
    for (const [doc, u] of kept.out) this.waiting.set(doc === '-' ? '' : doc, [u]);
    this.groups = kept.out.length;
    this.reconcile(null);
  }
  /** The page closed before the others were told of these. */
  private tellRest() {
    const files = this.host.files();
    const fresh = this.untold.splice(0).flatMap((id) => {
      const path = this.at.get(id);
      const data = path === undefined ? undefined : files.get(path)?.data;
      return data instanceof Uint8Array ? [this.hold(path!, data)] : [];
    });
    const known = new Set(this.at.values());
    if (this.manifest.meta().name)
      for (const [path, { data }] of [...files]) {
        if (known.has(path)) continue;
        if (typeof data === 'string') this.putText(path);
        else fresh.push(this.hold(path, data));
      }
    for (const f of fresh) void f.done();
  }

  /** Fills a new room with the project as it is. */
  async fill(meta: Settings, comments: Comment[]) {
    for (const [path, { data }] of [...this.host.files()]) {
      if (typeof data === 'string') this.putText(path);
      else await this.hold(path, data).done();
    }
    this.manifest.change(() => {
      this.meta(meta);
      this.comments(comments);
    });
    this.introduce();
    this.whole = true;
  }

  // ---------------------------------------------------------------- what is changed here
  private attach(id: string, doc: Y.Doc) {
    this.texts.get(id)?.off();
    const fn = (u: Uint8Array, origin: unknown) => origin !== 'remote' && this.out(id, u);
    doc.on('update', fn);
    const struck = deletionMap(doc);
    const changed = () => void this.toMend.add(id);
    struck.observe(changed);
    this.texts.set(id, { doc, off: () => (doc.off('update', fn), struck.unobserve(changed)) });
  }
  private detach(id: string) {
    this.texts.get(id)?.off();
    this.texts.delete(id);
  }
  private list(): Map<string, SharedFile> {
    // Its name is what everybody calls it, and its contents are the ones here.
    const held = [...this.held.values()].map(({ file }): SharedFile => ({ ...file, path: this.manifest.pathOf(file.id) ?? file.path }));
    const list = this.manifest.list(held);
    if (!this.manifest.doc.store.pendingStructs) return list;
    // Somebody kept back a change that another one goes on from. A new name that is not here yet must not take the file away.
    const files = this.host.files();
    const half = [...this.at].filter(([id]) => !list.has(id) && this.manifest.has(id));
    if (!half.length) return list;
    return this.manifest.list([
      ...held,
      ...half.map(([id, path]): SharedFile => ({ id, path, kind: typeof files.get(path)?.data === 'string' ? 'text' : 'blob' })),
    ]);
  }
  private idAt(path: string): SharedFile | undefined {
    for (const f of this.list().values()) if (f.path === path) return f;
    return undefined;
  }

  /** The id of the file that is at this path here, to tell later whether it is still the same one. */
  idHere(path: string): string | undefined {
    for (const [id, p] of this.at) if (p === path) return id;
    return undefined;
  }
  /** Every file at this path or in this folder, also those that haven't arrived yet. */
  under(rel: string): Set<string> {
    return new Set([...this.list().values()].filter((f) => f.path === rel || f.path.startsWith(`${rel}/`)).map((f) => f.id));
  }

  /** A text is new here. What changes in one that was there comes through its document. */
  putText(path: string) {
    const was = this.idHere(path);
    if (was !== undefined && this.texts.has(was)) return;
    // Two people who turn a picture into text would both begin its document, and then it would be there twice.
    if (was !== undefined) this.forget(was);
    const id = randomId();
    const doc = this.host.doc(path)!;
    this.at.set(id, path);
    this.manifest.change(() => this.manifest.set({ id, path, kind: 'text' }));
    this.out(id, Y.encodeStateAsUpdate(doc));
    this.attach(id, doc);
    this.reconcile(null);
  }

  /**
   * A file that is no text is new here, or has other contents. From now on it is this one, whatever others do with its name.
   * They hear of it with `done`, once it is kept here and has a name for the relay.
   */
  hold(path: string, data: Uint8Array): { done(): Promise<void>; refused(): void } {
    const was = this.idHere(path);
    if (was !== undefined && this.texts.has(was)) this.forget(was);
    const id = was !== undefined && this.at.has(was) ? was : randomId();
    const before = this.held.get(id)?.before ?? this.record.blobs[id];
    this.host.begin();
    const mine: Held = { file: { id, path, kind: 'blob' }, before };
    this.at.set(id, path);
    this.held.set(id, mine);
    // What is here is no longer what the others know it as.
    delete this.record.blobs[id];
    this.reconcile(null);
    return {
      done: async () => {
        const blob = await fileName(this.keys, data);
        // It may be gone or have been replaced meanwhile.
        if (this.held.get(id) !== mine) return;
        this.held.delete(id);
        this.record.blobs[id] = blob;
        this.upload(blob);
        this.manifest.change(() => {
          if (this.manifest.has(id)) this.manifest.fill(id, blob, data.length);
          else this.manifest.set({ id, path: this.at.get(id)!, kind: 'blob', blob, size: data.length });
        });
        this.reconcile(null);
      },
      refused: () => {
        if (this.held.get(id) !== mine) return;
        this.held.delete(id);
        if (before === undefined) this.at.delete(id);
        else this.record.blobs[id] = before;
        this.reconcile(null);
      },
    };
  }
  private forget(id: string) {
    this.detach(id);
    this.at.delete(id);
    delete this.record.blobs[id];
    this.held.delete(id);
    this.manifest.change(() => this.manifest.remove(id));
  }
  /** A file or a folder was deleted, with what in it hasn't arrived yet. */
  drop(ids: Set<string>) {
    this.manifest.change(() => {
      for (const id of ids) this.forget(id);
    });
    this.reconcile(null);
  }
  /** A file or a folder got another name. What was in it but hasn't arrived yet moves along. */
  rename(from: string, to: string) {
    this.manifest.change(() => {
      for (const f of this.list().values()) {
        if (f.path !== from && !f.path.startsWith(`${from}/`)) continue;
        const path = to + f.path.slice(from.length);
        const held = this.held.get(f.id);
        if (held) held.file = { ...held.file, path };
        this.manifest.move(f.id, path);
        if (this.at.has(f.id)) this.at.set(f.id, path);
        if (this.manifest.meta().main === f.id) this.manifest.setMeta({ mainPath: path });
      }
    });
    this.reconcile(null);
  }
  meta({ main, ...meta }: Settings) {
    this.manifest.change(() => this.manifest.setMeta({ ...meta, main: this.idAt(main)?.id ?? '', mainPath: main }));
  }
  comments(list: Comment[]) {
    const ids = new Map([...this.at].map(([id, path]) => [path, id]));
    const known = new Map(this.manifest.comments().map((c) => [c.id, c.fileId]));
    this.manifest.change(() =>
      this.manifest.setComments(
        list.map((c) => {
          const { names: _names, ...rest } = c;
          return { ...rest, fileId: ids.get(c.file) ?? known.get(c.id) ?? '' } as SharedComment;
        }),
      ),
    );
  }
  /** Puts this person on the list. Someone who may only read can't, and shows only while they are here. */
  introduce(name = this.person.name) {
    this.person.name = name;
    if (this.canWrite) this.manifest.change(() => this.manifest.setPerson(this.person.id, name));
    this.sayHere();
  }

  members(): { id: string; name: string }[] {
    const all = new Map(this.manifest.people().map((p) => [p.id, p.name]));
    for (const p of this.others.values()) if (!all.has(p.id)) all.set(p.id, p.name);
    all.set(this.person.id, this.person.name);
    return [...all].map(([id, name]) => ({ id, name }));
  }

  // ---------------------------------------------------------------- what others changed
  /** Brings what is here in line with the manifest. */
  private reconcile(by: string | null) {
    const list = this.list();
    const gone = [...this.at].filter(([id]) => !list.has(id));
    if (gone.length) {
      for (const [id] of gone) {
        this.detach(id);
        this.at.delete(id);
        delete this.record.blobs[id];
        if (this.waiting.delete(id)) this.keepOut(id);
      }
      this.host.remove(
        gone.map(([, path]) => path),
        by,
      );
    }
    const moves: [string, string][] = [];
    for (const [id, path] of this.at) {
      const to = list.get(id)!.path;
      if (to === path) continue;
      moves.push([path, to]);
      this.at.set(id, to);
      const held = this.held.get(id);
      if (held) held.file = { ...held.file, path: to };
    }
    if (moves.length) this.host.move(moves);
    for (const f of list.values()) {
      if (f.kind !== 'text' || this.at.has(f.id)) continue;
      const doc = this.host.addText(f.path);
      this.at.set(f.id, f.path);
      this.attach(f.id, doc);
      const stray = this.strays.get(f.id);
      if (stray) {
        this.come(f.id, doc, stray);
        this.setStray(f.id, undefined);
      }
    }
    for (const f of list.values()) if (f.blob && !this.record.ever.includes(f.blob)) this.record.ever.push(f.blob);
    this.refresh();
    this.keep();
    this.fetch();
  }

  /** The settings and the comments, as everybody has them now. */
  private refresh() {
    if (this.empty) return;
    const { main, mainPath, ...meta } = this.manifest.meta();
    const list = this.list();
    this.host.meta({ ...meta, main: list.get(main)?.path ?? mainPath });
    this.host.comments(this.manifest.comments().map(({ fileId, ...c }) => ({ ...c, file: list.get(fileId)?.path ?? c.file })));
  }

  private setStray(doc: string, update: Uint8Array | undefined) {
    if (update) this.strays.set(doc, update);
    else this.strays.delete(doc);
    this.host.save({ [`stray/${this.projectId}/${doc}`]: update });
  }

  /**
   * Takes in what others changed. A change that goes on from one that isn't here yet waits inside the document, and nothing
   * is told of it. It counts as seen, so it is written down like the others, or it would be gone with the page.
   */
  private come(id: string, doc: Y.Doc, update: Uint8Array) {
    Y.applyUpdate(doc, update, 'remote');
    if (!doc.store.pendingStructs && !doc.store.pendingDs) return;
    const key = id ? `doc/${this.projectId}/${this.at.get(id)}` : `manifest/${this.projectId}`;
    this.host.save({ [key]: Y.encodeStateAsUpdate(doc) });
  }

  private apply(plain: Uint8Array) {
    const { who, changes, parts } = unpackBatch(plain);
    const by = who === this.person.id ? null : (this.members().find((m) => m.id === who)?.name ?? 'somebody');
    const first = changes.filter(([doc]) => !doc);
    for (const [, u] of first) this.come('', this.manifest.doc, u);
    if (first.length) this.reconcile(by);
    for (const [doc, u] of changes) {
      if (!doc) continue;
      const text = this.texts.get(doc);
      if (text) {
        this.toMend.delete(doc);
        this.come(doc, text.doc, u);
        // Two people can bring the same words back at once, or each leave it to the other.
        if (this.toMend.delete(doc) && this.canWrite) mend(text.doc, 'here');
      } else if (!this.manifest.gone(doc) && /^[\w-]{1,64}$/.test(doc)) {
        const before = this.strays.get(doc);
        this.setStray(doc, before ? Y.mergeUpdates([before, u]) : u);
      }
    }
    if (by) this.host.changedBy(by);
    return parts ?? [];
  }

  // ---------------------------------------------------------------- on its way out
  private out(doc: string, update: Uint8Array) {
    if (!this.canWrite) return;
    this.host.begin();
    const list = this.waiting.get(doc);
    if (list) list.push(update);
    else this.waiting.set(doc, [update]);
    if (list && list.length > 50) this.waiting.set(doc, [Y.mergeUpdates(list)]);
    this.keepOut(doc);
    if (!this.sendTimer) {
      this.groups++;
      // The first change goes at once, and what follows is collected for a moment.
      this.sendTimer = later(() => ((this.sendTimer = null), void this.send()), Math.max(0, this.sentAt + PAUSE - Date.now()));
    }
  }
  /** Writes down what the relay doesn't have yet of one document. */
  private keepOut(doc: string) {
    const all = [...this.flights].flatMap((f) => f.changes.filter(([d]) => d === doc).map(([, u]) => u)).concat(this.waiting.get(doc) ?? []);
    this.host.save({ [`out/${this.projectId}/${doc || '-'}`]: all.length ? Y.mergeUpdates(all) : undefined });
  }
  private get online() {
    return this.ready && this.editor && this.ws?.readyState === 1;
  }

  private async send() {
    // One after the other. If the relay turned one away and took the next, others would have changes without what they go on from.
    if (!this.online || this.flights.size) return this.say();
    if (this.whole) {
      // Everything, in place of single changes that somebody would lack the start of.
      this.whole = false;
      this.waiting.set('', [Y.encodeStateAsUpdate(this.manifest.doc)]);
      for (const [id, { doc }] of this.texts) this.waiting.set(id, [Y.encodeStateAsUpdate(doc)]);
      for (const [id, u] of this.strays) this.waiting.set(id, [u]);
      for (const doc of this.waiting.keys()) this.keepOut(doc);
      for (const blob of new Set(Object.values(this.record.blobs))) this.upload(blob);
    }
    if (!this.waiting.size) return;
    const ws = this.ws!;
    const flight: Flight = { frames: new Set(), changes: [...this.waiting].map(([doc, list]) => [doc, Y.mergeUpdates(list)]), since: Date.now() };
    this.waiting.clear();
    this.flights.add(flight);
    if (this.snapshotDue) flight.snapshot = this.everything();
    this.snapshotDue = false;
    this.sentAt = Date.now();
    const parts = cut(packBatch({ who: this.person.id, changes: flight.changes }), PART);
    const id = randomId();
    const frames: Uint8Array[] = [];
    for (const [part, data] of parts.entries())
      frames.push(await seal(this.keys, Kind.LOG, parts.length > 1 ? utf8.encode(JSON.stringify({ id, part, of: parts.length })) : none, data));
    if (this.ws !== ws || !this.flights.has(flight)) return this.back(flight);
    for (const f of frames) flight.frames.add(idOf(f));
    for (const f of frames) ws.send(f as Uint8Array<ArrayBuffer>);
    this.say();
  }
  /** It was not stored, so it waits again. */
  private back(flight: Flight) {
    if (!this.flights.delete(flight)) return;
    if (flight.snapshot) this.snapshotDue = true;
    for (const [doc, u] of flight.changes) this.waiting.set(doc, [u, ...(this.waiting.get(doc) ?? [])]);
  }

  private stored(ids: string[]) {
    for (const id of ids) {
      for (const flight of [...this.flights]) {
        if (!flight.frames.delete(id) || flight.frames.size) continue;
        this.flights.delete(flight);
        for (const [doc] of flight.changes) this.keepOut(doc);
        if (flight.snapshot) void this.sendSnapshot(flight.snapshot);
      }
      for (const [blob, frames] of this.uploads) {
        if (!frames.delete(id) || frames.size) continue;
        this.uploads.delete(blob);
        this.record.up = this.record.up.filter((b) => b !== blob);
        void this.live({ have: blob });
        this.uploading = false;
        this.sendFiles();
      }
      if (this.tidying?.frames.delete(id) && !this.tidying.frames.size) {
        const { drop } = this.tidying;
        this.record.ever = this.record.ever.filter((b) => !drop.includes(b));
        this.tidying = null;
        // There may be room again.
        if (this.trouble === 'full') ((this.editor = this.canWrite), this.sending());
      }
    }
    if (!this.flights.size && !this.waiting.size) {
      this.groups = 0;
      if (this.trouble === 'full' || this.trouble === 'spent') this.trouble = null;
    } else if (!this.flights.size && !this.sendTimer) void this.send();
    this.keep();
    this.say();
  }

  private upload(blob: string) {
    if (this.canWrite && !this.record.up.includes(blob)) this.record.up.push(blob);
    this.sendFiles();
  }
  /** Sends one file that the relay lacks, then the next. */
  private sendFiles() {
    if (!this.online || this.uploading || !this.record.up.length) return;
    this.uploading = true;
    this.asked = this.record.up.slice(0, 200);
    this.ask({ ask: this.asked });
  }
  private async lacks(ids: unknown[]) {
    this.uploading = false;
    this.record.up = this.record.up.filter((b) => ids.includes(b) || !this.asked.includes(b) || this.uploads.has(b));
    const blob = this.record.up.find((b) => !this.uploads.has(b));
    this.keep();
    if (!blob) return this.say();
    const data = this.contents(blob);
    const ws = this.ws;
    this.uploading = true;
    // The relay takes a file by the name it is sent with, and can't see whether that is the right one.
    const right = !!data && (await fileName(this.keys, data)) === blob;
    if (this.ws !== ws || !ws) return;
    if (!right) {
      this.uploading = false;
      this.record.up = this.record.up.filter((b) => b !== blob);
      return this.sendFiles();
    }
    const parts = cut(data, PART);
    const frames: Uint8Array[] = [];
    for (const [part, d] of parts.entries())
      frames.push(await seal(this.keys, Kind.BLOB, utf8.encode(JSON.stringify({ id: blob, part, of: parts.length })), d));
    if (this.ws !== ws || !ws) return;
    this.uploads.set(blob, new Set(frames.map(idOf)));
    for (const f of frames) ws.send(f as Uint8Array<ArrayBuffer>);
  }
  private contents(blob: string): Uint8Array | null {
    const id = Object.keys(this.record.blobs).find((k) => this.record.blobs[k] === blob);
    const data = id && this.host.files().get(this.at.get(id) ?? '')?.data;
    return data instanceof Uint8Array ? data : null;
  }

  // ---------------------------------------------------------------- files that are no text, on their way in
  private missing = () => [...this.list().values()].filter((f) => f.blob && this.record.blobs[f.id] !== f.blob);
  private fetch() {
    if (!this.ready || this.fetching || this.ws?.readyState !== 1) return;
    for (const f of this.missing()) {
      const here = this.contents(f.blob!);
      if (here) return this.arrived(f.blob!, here);
      if ((this.lacking.get(f.blob!)?.until ?? 0) > Date.now()) continue;
      this.fetching = { id: f.blob!, parts: [], at: Date.now() };
      return this.ask({ get: f.blob });
    }
  }
  /** Whoever has it says so when it is there, but that can get lost. So it is asked for again soon, and then less and less often. */
  private notThere(id: string) {
    const tries = (this.lacking.get(id)?.tries ?? 0) + 1;
    this.lacking.set(id, { tries, until: Date.now() + Math.min(60_000, 2000 * 2 ** tries) });
  }
  private async part(frame: Uint8Array) {
    const now = this.fetching;
    const { id, part, of } = parse(headerOf(frame));
    if (!now || kindOf(frame) !== Kind.BLOB || id !== now.id || part !== now.parts.length || !Number.isInteger(of) || (of as number) > 64) return;
    const data = await unseal(this.keys, frame, Kind.BLOB);
    if (data) now.parts.push(data);
    now.at = Date.now();
    if (data && now.parts.length < (of as number)) return;
    this.fetching = null;
    const whole = glue(now.parts);
    // The relay could have given any other file of this room.
    if (data && (await fileName(this.keys, whole)) === now.id) this.arrived(now.id, whole);
    else {
      this.notThere(now.id);
      this.fetch();
    }
  }
  private arrived(blob: string, data: Uint8Array) {
    if (!this.running) return;
    for (const f of this.missing()) {
      if (f.blob !== blob) continue;
      const path = this.at.get(f.id) ?? f.path;
      this.record.blobs[f.id] = blob;
      this.at.set(f.id, path);
      this.host.setBlob(path, data);
    }
    this.lacking.delete(blob);
    this.keep();
    this.say();
    this.fetch();
  }

  // ---------------------------------------------------------------- the connection
  start() {
    if (this.running) return;
    this.running = true;
    this.host.begin();
    if (this.canWrite) this.tellRest();
    globalThis.addEventListener?.('online', this.wake);
    globalThis.document?.addEventListener('visibilitychange', this.wake);
    this.beat = setInterval(() => this.tick(), 5000);
    (this.beat as { unref?: () => void }).unref?.();
    this.connect();
  }
  stop() {
    if (!this.running) return;
    const bye = this.live({ bye: true });
    this.running = false;
    globalThis.removeEventListener?.('online', this.wake);
    globalThis.document?.removeEventListener('visibilitychange', this.wake);
    if (this.beat) clearInterval(this.beat);
    if (this.again) clearTimeout(this.again);
    if (this.answering) clearTimeout(this.answering);
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = this.again = null;
    // What was typed in the last moment goes out before the door closes, if it can.
    const ws = this.ws;
    for (const a of this.cursors.values()) a.off('update', this.moved);
    this.cursors.clear();
    for (const f of [...this.flights]) this.back(f);
    void Promise.all([bye, this.send()]).finally(() => ws?.close());
    this.waiters.splice(0).forEach((w) => w.fail(new Error('Stopped')));
  }
  private wake = () => {
    if (!this.running || this.ws || globalThis.document?.visibilityState === 'hidden') return;
    if (this.again) clearTimeout(this.again);
    this.connect();
  };

  /** Done when everything the relay had is here, and what was here is there. */
  settled(ms = 20_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => w.fail(new Error('The relay does not answer. Check the connection and try again.')), ms);
      const w = {
        done: () => (clearTimeout(timer), (this.waiters = this.waiters.filter((x) => x !== w)), resolve()),
        fail: (e: Error) => (clearTimeout(timer), (this.waiters = this.waiters.filter((x) => x !== w)), reject(e)),
      };
      this.waiters.push(w);
      this.say();
    });
  }

  private connect() {
    this.again = null;
    this.reset();
    const { epoch, address, room } = this.record;
    const from = this.pieces.first() === null ? this.record.seen : Math.min(this.record.seen, this.pieces.first()! - 1);
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${roomAddress(address, room)}?from=${from}${epoch ? `&epoch=${encodeURIComponent(epoch)}` : ''}`);
    } catch {
      return this.lost(0);
    }
    this.ws = ws;
    this.say();
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (m) => {
      const data = typeof m.data === 'string' ? m.data : new Uint8Array(m.data as ArrayBuffer);
      this.turn = this.turn
        .then(() => (this.ws === ws && this.running ? this.hear(data) : undefined))
        .catch((e) => console.error('[shared]', (e as Error).message));
      this.heardAt = Date.now();
    };
    ws.onclose = (e) => this.ws === ws && this.lost(e.code);
    ws.onerror = () => {};
  }
  /** Forgets what was about one connection. What was out on it waits again. */
  private reset() {
    this.ws = null;
    this.ready = this.editor = this.uploading = false;
    this.fetching = null;
    this.uploads.clear();
    this.tidying = null;
    for (const f of [...this.flights].reverse()) this.back(f);
    this.snapshotDue = false;
    this.others.clear();
  }
  private lost(code: number) {
    this.reset();
    // The project was closed, or is no longer shared. Nobody here waits for news of it.
    if (!this.running) return;
    if (code === CLOSE.people) this.trouble = 'people';
    else if (code === CLOSE.busy) this.trouble = 'busy';
    else if (code === CLOSE.spent) this.trouble = 'spent';
    const wait = code === CLOSE.spent ? 600_000 : code === CLOSE.people || code === CLOSE.busy ? 60_000 : Math.min(30_000, 1000 * 2 ** this.tries++);
    this.again = later(() => this.connect(), wait);
    if (this.trouble && this.trouble !== 'unreadable') this.waiters.slice().forEach((w) => w.fail(new Error(SAY[this.trouble!])));
    this.host.tell({ type: 'presence', users: [] });
    // Where they stand is no longer known.
    for (const a of this.cursors.values())
      removeAwarenessStates(
        a,
        [...a.getStates().keys()].filter((k) => k !== a.clientID),
        'remote',
      );
    this.say();
  }
  private ask(what: object) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(what));
  }

  private async hear(data: string | Uint8Array) {
    if (typeof data === 'string') return this.told(parse(data));
    const type = data[0];
    const n = new DataView(data.buffer, data.byteOffset).getUint32(1);
    const frame = data.slice(5);
    if (type === 3) return this.part(frame);
    const plain = await (type === 2 ? unseal(this.keys, frame, Kind.LIVE) : unseal(this.keys, frame, Kind.LOG, Kind.SNAPSHOT));
    // The project was closed meanwhile, and may be open again already. It asks for this once more.
    if (!this.running) return;
    if (type === 2) {
      try {
        if (plain) this.heard(plain);
      } catch {
        // Whoever has a link can send these, and nothing depends on them.
      }
      return;
    }
    if (type !== 1) return;
    // A snapshot stands for everything before it. A change is taken in only after everything before it. If a file's new name
    // came before something that the same person did earlier, Yjs would take the old name away and let the new one wait, and a
    // file without a name is deleted here.
    if (kindOf(frame) === Kind.SNAPSHOT) this.see(n, this.open(n, frame, plain));
    else this.see(n, 0, () => void this.open(n, frame, plain));
  }
  /** Takes in what a frame holds. For the last part of a snapshot the answer is the number up to which it stands for everything. */
  private open(n: number, frame: Uint8Array, plain: Uint8Array | null): number {
    const kind = kindOf(frame);
    let upTo = 0;
    if (!plain) this.unreadable();
    else {
      try {
        const head = headerOf(frame).length ? parse(headerOf(frame)) : null;
        const as = (id: string): Part => ({ id, part: Number(head!.part), of: Number(head!.of), data: plain });
        const whole = !head
          ? plain
          : kind === Kind.LOG
            ? this.pieces.add(as(some(head.id, 64)), n)
            : this.snapshots.add(as(`${Number(head.upTo)} ${some(head.id, 64)}`), n);
        if (whole && kind === Kind.SNAPSHOT) upTo = Number(head!.upTo) || 0;
        if (whole)
          for (const p of this.apply(whole)) {
            const rest = this.pieces.add(p, n);
            if (rest) this.apply(rest);
          }
      } catch (e) {
        console.error('[shared]', (e as Error).message);
        this.unreadable();
      }
    }
    return upTo;
  }
  /** Counts only what came without a gap, so that what the relay left out is asked for again and never tidied away. */
  private see(n: number, upTo = 0, act: (() => void) | null = null) {
    if (n > this.record.seen) {
      if (this.early.get(n) !== null) this.early.set(n, act);
    } else act?.();
    this.record.seen = Math.max(this.record.seen, upTo);
    for (const k of this.early.keys()) if (k <= this.record.seen) this.early.delete(k);
    for (let next = this.record.seen + 1; this.early.has(next); next++) {
      const now = this.early.get(next);
      this.early.delete(next);
      now?.();
      this.record.seen = next;
    }
    this.gapSince = this.early.size ? this.gapSince || Date.now() : 0;
    this.keep();
  }
  private unreadable() {
    this.record.broken++;
    if (this.record.broken >= 5) this.trouble = 'unreadable';
    this.keep();
    this.say();
  }

  private async told(m: Record<string, unknown>) {
    const hello = m.hello as Record<string, unknown> | undefined;
    if (hello) {
      const epoch = some(hello.epoch, 64);
      if (epoch !== this.record.epoch) {
        // This relay has nothing of what was sent before, unless somebody else sent it again.
        if (this.record.epoch !== null || !this.record.joined) this.whole = this.canWrite;
        Object.assign(this.record, { epoch, seen: 0 });
        this.pieces.clear();
      }
      // Everything from the first gap on comes again.
      this.early.clear();
      this.gapSince = 0;
      this.snapshots.clear();
      if (this.trouble !== 'unreadable' && this.trouble !== 'key') this.trouble = null;
      const nonce = some(hello.nonce, 200);
      this.ask(this.canWrite ? { edit: await prove(this.keys, nonce), readers: this.keys.readers } : { read: await prove(this.keys, nonce, 'read') });
    } else if (typeof m.ready === 'number') {
      this.ready = true;
      this.tries = 0;
      this.lacking.clear();
      if (this.canWrite && !this.manifest.people().some((p) => p.id === this.person.id && p.name === this.person.name) && this.manifest.meta().name)
        this.introduce();
      else this.sayHere();
      this.fetch();
      this.sending();
    } else if (m.editor === true) {
      this.editor = true;
      this.sending();
    } else if (Array.isArray(m.stored)) {
      const ids = m.stored.map(String);
      // Only for a change is this its own number. Beside anything else it can be one of a change that is still on its way here.
      if (typeof m.last === 'number' && [...this.flights].some((f) => ids.some((id) => f.frames.has(id)))) this.see(m.last);
      this.stored(ids);
    } else if (Array.isArray(m.lacks)) await this.lacks(m.lacks);
    else if (typeof m.tidy === 'number') await this.snapshot();
    else if (typeof m.none === 'string') {
      if (this.fetching?.id !== m.none) return;
      this.fetching = null;
      this.notThere(m.none);
      void this.live({ want: m.none });
      this.fetch();
      this.say();
    } else if (typeof m.no === 'string') this.refused(m.no as Refusal, some(m.id, 64));
  }
  private sending() {
    if (!this.online) return this.say();
    void this.send();
    this.sendFiles();
    this.say();
  }
  private refused(why: Refusal, id: string) {
    if (why === 'other-key') {
      // The room is there, and what is in it can't be read with this link.
      this.trouble = 'key';
      this.waiters.slice().forEach((w) => w.fail(new Error(SAY.key)));
      return this.say();
    }
    if (this.dropped.delete(id)) return;
    for (const f of [...this.flights]) if (f.frames.has(id)) this.back(f);
    for (const [blob, frames] of this.uploads)
      if (frames.has(id)) {
        this.uploads.delete(blob);
        this.uploading = false;
      }
    if (this.tidying?.frames.has(id)) {
      // Somebody else is making one, or this one came too late. The rest of it is turned away too.
      this.dropped = this.tidying.frames;
      this.dropped.delete(id);
      return void (this.tidying = null);
    }
    this.trouble = why === 'full' || why === 'spent' ? why : 'busy';
    this.waiters
      .slice()
      .forEach((w) =>
        w.fail(new Error(why === 'too-many-rooms' ? 'This relay takes no more new projects for now. Try again in an hour.' : SAY[this.trouble!])),
      );
    // Tried again later, and not with every letter.
    this.editor = false;
    later(() => this.ws && ((this.editor = this.canWrite), this.sending()), why === 'spent' ? 600_000 : 60_000);
    this.say();
  }

  /**
   * Puts one snapshot in the place of the log, but only from someone who could read all of it. Whoever has what it stands for
   * doesn't look at it, so it may hold nothing that never was in the log: with a change from here that is lost on its way,
   * those who join later would have another text than the others.
   */
  private async snapshot() {
    if (!this.maySnapshot()) return;
    if (!this.waiting.size && !this.flights.size) return this.sendSnapshot(this.everything());
    if (this.editor) {
      if (this.waiting.size) this.snapshotDue = true;
      else for (const f of this.flights) f.snapshot = this.everything();
      return;
    }
    // Nothing goes out any more until this makes room. What is in it from here is written down first, and follows later.
    const all = this.everything();
    await this.host.flush();
    return this.sendSnapshot(all);
  }
  private maySnapshot() {
    // An answer that never comes must not be the end of all snapshots.
    const busy = this.tidying && Date.now() - this.tidying.since < 60_000;
    // This has to work when nothing else is taken any more, because it is what makes room.
    return !busy && !this.record.broken && this.canWrite && this.ready && this.ws?.readyState === 1 && this.record.seen > 0;
  }
  private everything(): Whole {
    const changes: [string, Uint8Array][] = [['', Y.encodeStateAsUpdate(this.manifest.doc)]];
    for (const [id, { doc }] of this.texts) changes.push([id, Y.encodeStateAsUpdate(doc)]);
    for (const s of this.strays) changes.push(s);
    return { upTo: this.record.seen, data: packBatch({ who: this.person.id, changes, parts: this.pieces.rest() }), drop: this.unused(this.record.ever) };
  }
  private unused(blobs: string[]) {
    const used = new Set([...this.list().values()].map((f) => f.blob));
    return blobs.filter((b) => !used.has(b)).slice(0, 1000);
  }
  private async sendSnapshot({ upTo, data, drop: before }: Whole) {
    const parts = cut(data, PART);
    if (!this.maySnapshot() || parts.length > 30 || parts.length > upTo) return;
    const ws = this.ws!;
    // Somebody may have taken one of them again since.
    const drop = this.unused(before);
    const id = randomId();
    const frames: Uint8Array[] = [];
    for (const [part, d] of parts.entries())
      frames.push(await seal(this.keys, Kind.SNAPSHOT, utf8.encode(JSON.stringify({ upTo, part, of: parts.length, id, drop: part ? undefined : drop })), d));
    if (this.ws !== ws) return;
    this.tidying = { frames: new Set(frames.map(idOf)), drop, since: Date.now() };
    for (const f of frames) ws.send(f as Uint8Array<ArrayBuffer>);
  }

  // ---------------------------------------------------------------- who is here
  private live(what: object) {
    return this.whisper((enc, n) => {
      encoding.writeVarUint(enc, SAYS);
      encoding.writeVarString(enc, JSON.stringify({ ...what, from: this.me, n }));
    });
  }
  private said = 0;
  private whispers: Promise<unknown> = Promise.resolve();
  /** One after the other, each with a number, so that nobody can say again later what was said here. */
  private whisper(write: (enc: encoding.Encoder, n: number) => void) {
    const ws = this.ws;
    if (!ws || !this.ready || ws.readyState !== 1) return Promise.resolve();
    const enc = encoding.createEncoder();
    write(enc, ++this.said);
    const next = this.whispers.then(async () => {
      const frame = await seal(this.keys, Kind.LIVE, none, encoding.toUint8Array(enc));
      if (ws.readyState === 1) ws.send(frame);
    });
    this.whispers = next.catch(() => {});
    return next;
  }
  /** The last number of everybody who was heard here, also of those who left. */
  private numbers = new Map<string, number>();
  private isNew(from: string, n: unknown): boolean {
    if (!from || from === this.me || !Number.isSafeInteger(n) || (n as number) <= (this.numbers.get(from) ?? 0)) return false;
    if (this.numbers.size > 1000) for (const k of this.numbers.keys()) if (!this.others.has(k)) this.numbers.delete(k);
    this.numbers.set(from, n as number);
    return true;
  }
  private saidAt = 0;
  private sayHere() {
    this.saidAt = Date.now();
    void this.live({ here: true, id: this.person.id, name: this.person.name, file: this.file });
  }
  private answering: ReturnType<typeof setTimeout> | null = null;
  private answeredAt = 0;
  /** Tells somebody new who is here. However many come, once in a while is enough. */
  private answer() {
    this.answering ??= later(
      () => {
        this.answering = null;
        this.answeredAt = Date.now();
        this.sayHere();
        this.sendCursors(true);
      },
      Math.max(0, this.answeredAt + 3000 - Date.now()),
    );
  }
  focus(file: string | null) {
    if (file === this.file) return;
    this.file = file;
    this.sayHere();
  }
  private tick() {
    const now = Date.now();
    let left = false;
    for (const [k, p] of this.others) if (now - p.heard > GONE_AFTER) left = this.others.delete(k);
    if (left) this.sayPresence();
    // With nobody else here the relay can sleep.
    if (this.others.size && now - this.saidAt > HEARTBEAT) this.sayHere();
    // A line that is dead says nothing of it.
    // Keeps the line open, and finds out when it is dead: a relay answers this at once.
    if (this.ready && now - this.heardAt > 45_000 && now - this.pingedAt > 45_000) {
      this.pingedAt = now;
      this.ws?.send('ping');
    }
    if (this.ready && now - this.heardAt > 110_000) {
      const ws = this.ws;
      this.lost(0);
      return ws?.close();
    }
    const toSend = this.ws?.bufferedAmount ?? 0;
    const slow = (ms: number) => [...this.flights].some((f) => now - f.since > ms);
    if (now - this.heardAt > 30_000 && toSend >= this.toSend && slow(30_000)) this.ws?.close();
    // Everything is out, others are heard, and no word of this change. What follows waits for that, so it is sent again.
    else if (!toSend && !this.toSend && slow(60_000)) this.ws?.close();
    this.toSend = toSend;
    // Something was left out on the way. Whoever comes back gets it.
    if (this.gapSince && now - this.gapSince > 30_000) this.ws?.close();
    if (this.fetching && now - this.fetching.at > 60_000) {
      this.notThere(this.fetching.id);
      this.fetching = null;
    }
    if (this.missing().length) this.fetch();
  }
  private heard(plain: Uint8Array) {
    const dec = decoding.createDecoder(plain);
    const type = decoding.readVarUint(dec);
    if (type === CURSORS) {
      const from = some(decoding.readVarString(dec), 40);
      if (!this.isNew(from, decoding.readVarUint(dec))) return;
      const awareness = this.cursors.get(decoding.readVarString(dec));
      if (awareness) applyAwarenessUpdate(awareness, tame(decoding.readVarUint8Array(dec), awareness), 'remote');
      return;
    }
    if (type !== SAYS) return;
    const m = parse(decoding.readVarString(dec));
    const key = some(m.from, 40);
    if (!this.isNew(key, m.n)) return;
    if (m.here) {
      const id = some(m.id, 64);
      const name = some(m.name, 80).trim();
      if (!id || !name || (this.others.size > 60 && !this.others.has(key))) return;
      const known = this.others.get(key);
      const list = this.list();
      const file = list.has(some(m.file, 64)) ? list.get(some(m.file, 64))!.path : undefined;
      this.others.set(key, { id, name, color: colorFor(id), file, heard: Date.now() });
      if (!known) this.answer();
      if (!known || known.file !== file || known.name !== name) this.sayPresence();
    } else if (m.bye) {
      if (this.others.delete(key)) this.sayPresence();
    } else if (typeof m.want === 'string') {
      // Several people may have it. The first one to send it saves the others the trouble.
      const blob = m.want;
      if (this.canWrite && this.contents(blob)) later(() => this.upload(blob), Math.random() * 2000);
    } else if (typeof m.have === 'string') {
      this.lacking.delete(m.have);
      this.fetch();
    }
  }
  private present(): Present[] {
    const seen = new Map<string, Present>();
    for (const { heard: _heard, ...p } of this.others.values()) if (p.id !== this.person.id) seen.set(p.id, p);
    return [...seen.values()];
  }
  private sayPresence() {
    this.host.tell({ type: 'presence', users: this.present() });
    this.host.tell({ type: 'members' });
    this.say();
  }

  /** Lets others see the cursor in an open file, and shows theirs in it. */
  watch(doc: Y.Doc, awareness: Awareness) {
    const id = [...this.texts].find(([, t]) => t.doc === doc)?.[0];
    if (!id || this.cursors.get(id) === awareness) return;
    this.cursors.set(id, awareness);
    awareness.on('update', this.moved);
    this.sendCursors();
  }
  private moved = (_change: unknown, origin: unknown) => origin !== 'remote' && this.sendCursors();
  unwatch(awareness: Awareness) {
    for (const [id, a] of this.cursors) {
      if (a !== awareness) continue;
      // The cursor leaves with the editor.
      awareness.setLocalState(null);
      this.sendCursors(true);
      this.cursors.delete(id);
    }
    awareness.off('update', this.moved);
  }
  /** The name of the file that somebody has open, as others know it. */
  idOf = (path: string | null) => (path === null ? null : ([...this.at].find(([, p]) => p === path)?.[0] ?? null));
  private sendCursors(now = false) {
    if (!this.others.size) return;
    if (!now) {
      this.cursorTimer ??= later(() => ((this.cursorTimer = null), this.sendCursors(true)), 200);
      return;
    }
    for (const [id, awareness] of this.cursors) {
      if (!awareness.meta.has(awareness.clientID)) continue;
      void this.whisper((enc, n) => {
        encoding.writeVarUint(enc, CURSORS);
        encoding.writeVarString(enc, this.me);
        encoding.writeVarUint(enc, n);
        encoding.writeVarString(enc, id);
        encoding.writeVarUint8Array(enc, encodeAwarenessUpdate(awareness, [awareness.clientID]));
      });
    }
  }

  // ---------------------------------------------------------------- what the screen shows
  private keep() {
    this.host.save({ [`room/${this.projectId}`]: this.kept() });
  }
  /** What is written down about the room. */
  kept(): RoomRecord {
    const first = this.pieces.first() ?? this.snapshots.first();
    const seen = first === null ? this.record.seen : Math.min(this.record.seen, first - 1);
    this.record.at = Object.fromEntries(this.at);
    this.record.fresh = [...new Set([...this.untold, ...this.held.keys()])];
    return { ...this.record, seen, blobs: { ...this.record.blobs }, up: [...this.record.up], ever: [...this.record.ever] };
  }

  state(): SharingState {
    const { room, secret, address } = this.record;
    const link = (s: string) => linkPath({ room, secret: s, address });
    return {
      role: this.role,
      state: this.ready ? 'shared' : this.ws ? 'connecting' : 'offline',
      trouble: this.trouble,
      host: relayHost(address),
      edit: this.canWrite ? link(secret) : null,
      read: link(readOnly(secret)),
      waiting: this.waiting.size || this.flights.size ? Math.max(1, this.groups) : 0,
      missing: this.missing().length,
      here: this.present(),
    };
  }
  private last = '';
  private say() {
    if (!this.running) return;
    const state = this.state();
    const now = JSON.stringify(state);
    if (now !== this.last) this.host.tell({ type: 'sharing', state });
    this.last = now;
    if (this.waiters.length && this.ready && !this.whole && !this.waiting.size && !this.flights.size) this.waiters.slice().forEach((w) => w.done());
  }

  /** For a project that is shared for the first time or opened from a link: whether the room holds anything. */
  get empty() {
    return !this.manifest.meta().name;
  }
}

/** Takes out of somebody else's cursor what only looks like one. Names and colors end up on the page. */
function tame(update: Uint8Array, { clientID: mine, doc }: Awareness): Uint8Array {
  /** The editor breaks on a place that is none. */
  const place = (p: unknown) => {
    try {
      const at = p && typeof p === 'object' ? Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(p), doc) : null;
      return at?.type === doc.getText('content');
    } catch {
      return false;
    }
  };
  const dec = decoding.createDecoder(update);
  // Nobody else moves the cursor of this person.
  for (let n = decoding.readVarUint(dec); n > 0; n--) {
    const client = decoding.readVarUint(dec);
    decoding.readVarUint(dec);
    decoding.readVarString(dec);
    if (client === mine) throw new Error('Not a cursor');
  }
  return modifyAwarenessUpdate(update, (state) => {
    if (!state || typeof state !== 'object') return null;
    const color = /^#[0-9a-f]{6}$/i.test(state.user?.color) ? state.user.color : '#4353d9';
    return {
      ...(place(state.cursor?.anchor) && place(state.cursor?.head) && { cursor: { anchor: state.cursor.anchor, head: state.cursor.head } }),
      user: { name: some(state.user?.name, 80) || 'Somebody', color, colorLight: `${color}33` },
    };
  });
}
