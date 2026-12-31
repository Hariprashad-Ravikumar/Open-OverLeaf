import * as Y from 'yjs';
import { applyTextDiff, takeOut } from '../../shared/textdiff.js';
import { applyTracked, wordEdits, type TrackedUser } from '../../shared/tracking.js';
import { ApiError, isOffline } from './api.js';
import type { DocLink } from './live.js';
import type { Store } from './local/store.js';

/**
 * What someone types stays on their device until the server has it on disk. The records of a person begin with
 * their id and the project:
 *
 *   s/<doc>         the text as the server had it, and its path
 *   u/<doc>/<any>   a change since then. These are only added and deleted, so that two tabs can't write over each other.
 *                   The name ends with the numbers under which Yjs knows this person's own letters in it
 *   p/<path>        which document a file is
 *   a/<point>       an answer to a reviewer
 */
interface Base {
  path: string;
  state: Uint8Array;
}
export interface KeptAnswer {
  answer: string;
  /** The answer it was typed over. */
  seen: string;
}

/** What is asked of the server, so that tests can put something else there. */
export interface TextServer {
  /** Finds the document of a file. `doc` is what it was before, in case the file has another name now. */
  find(projectId: string, path: string, doc?: string): Promise<{ docId: string; path: string; suggest?: boolean }>;
  link(projectId: string, docId: string, ydoc: Y.Doc): DocLink;
  /** The projects that this person can open. */
  mine(): Promise<string[]>;
}

export interface Ears {
  onStatus?: (connected: boolean) => void;
  /** The file can't stay open. */
  onGone?: (reason: string) => void;
  /** The document was replaced, or the server refused a change. Opening the file again brings in what was typed. */
  onAgain?: (refused: boolean) => void;
}

interface Options {
  user: TrackedUser;
  /** The browser's database. False when it is only memory, which ends with the tab. */
  lasts?: boolean;
  /** Text that the server won't take: its file was deleted, or this person may no longer change it. True lets it go. */
  onStranded?: (path: string, text: string) => Promise<boolean>;
}

/** The server's reason when a reviewer's window brings words that the server doesn't have, and that are not the reviewer's. */
const NOT_YET = 'Not yet';
/** How long to wait then for the people who wrote them to come back, each time. */
const WAITS = [2000, 4000, 8000];
/** How long to wait for the server before showing the text as it was last seen. */
const PATIENCE = 2500;
const KEPT = 'kept';
const textOf = (doc: Y.Doc) => doc.getText('content');
const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** The database may hand out bytes of its own kind. */
const bytes = (u: Uint8Array) => (u instanceof Uint8Array ? u : new Uint8Array(u));

/** Both changes to a text that two sides made apart from each other. */
export function mergeTexts(before: string, ours: string, theirs: string): string {
  if (before === theirs) return ours;
  const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
  const [base, a, b] = docs;
  textOf(base).insert(0, before);
  for (const d of [a, b]) Y.applyUpdate(d, Y.encodeStateAsUpdate(base));
  a.transact(() => applyTextDiff(textOf(a), before, ours));
  b.transact(() => applyTextDiff(textOf(b), before, theirs));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const text = textOf(b).toString();
  for (const d of docs) d.destroy();
  return text;
}

/** One file with its connection. It lives on after its editor until the server has everything. */
export class OpenText {
  readonly ydoc = new Y.Doc();
  readonly ytext = textOf(this.ydoc);
  link!: DocLink;
  ears: Ears | null = null;
  /** Editors that have it open. */
  users = 0;
  connected = false;
  gone = false;
  /** Nothing of it may stay on this device. */
  forgotten = false;
  /** There was a copy on this device to begin with. */
  known = false;
  /** Changes are numbered. These are the last one made here, the last one in the browser's database, and the last one on the server's disk. */
  private made = 0;
  private kept = 0;
  private stored = 0;
  /** Updates that no record holds yet. */
  private since: Uint8Array[] = [];
  /** The records of this document, with the last change in each. */
  private records = new Map<string, number>();
  private baseVector: Uint8Array | undefined;
  private turn: Promise<void> = Promise.resolve();
  /** How often the server said "not yet" since it last took something. */
  private notYet = 0;
  private askTimer: ReturnType<typeof setTimeout> | undefined;
  private baseTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private owner: Texts,
    readonly projectId: string,
    readonly docId: string,
    public path: string,
  ) {}

  get unsent() {
    return this.stored < this.made;
  }
  /** Closing the tab now would lose something. */
  get atRisk() {
    return this.unsent && (!this.owner.lasts || this.kept < this.made);
  }
  /** The text is safe here, and the page that shows it can't load again without a connection. */
  get cutOff() {
    return this.unsent && !this.connected;
  }

  /** `fresh` leaves out what is on this device, because the server refused it. */
  async start(server: TextServer, fresh: boolean) {
    const key = this.owner.key(this.projectId);
    if (!fresh) {
      const { base, changes } = await this.owner.read(this.projectId, this.docId);
      if (base) {
        this.known = true;
        Y.applyUpdate(this.ydoc, base.state, KEPT);
        this.baseVector = Y.encodeStateVector(this.ydoc);
      }
      for (const [k, u] of changes) {
        Y.applyUpdate(this.ydoc, u, KEPT);
        this.records.set(k, 1);
      }
      if (changes.length) this.made = this.kept = 1;
    }
    this.link = server.link(this.projectId, this.docId, this.ydoc);
    this.ydoc.on('update', (u: Uint8Array, origin: unknown) => origin !== KEPT && this.changed(u, origin === this.link));
    this.link.on('status', ({ status }: { status: string }) => {
      this.connected = status === 'connected';
      this.ears?.onStatus?.(this.connected);
    });
    if (!this.link.ask) return;
    this.link.on('stored', (n: number) => this.answered(n));
    this.link.on('connection-close', (e: CloseEvent | null) => e && this.closed(e));
    const synced = () => {
      this.link.once('sync', synced);
      if (!this.link.synced) return;
      this.askSoon(0);
      void this.owner.save({ [`${key}p/${this.path}`]: this.docId }).catch(() => {});
      if (this.known) this.restSoon();
      else {
        this.known = true;
        void this.rest();
      }
    };
    if (this.link.synced) synced();
    else this.link.once('sync', synced);
  }

  /** Done when there is a text to show: the server's, or the one on this device when the server doesn't answer. */
  async ready(offline: boolean) {
    const synced = this.link.synced ? Promise.resolve() : new Promise<void>((r) => this.link.once('sync', r));
    if (!this.known) return synced;
    if (!offline) await Promise.race([synced, later(PATIENCE)]);
  }

  private changed(update: Uint8Array, theirs: boolean) {
    if (!this.link.ask) return;
    this.since.push(update);
    if (!theirs) {
      this.made++;
      this.askSoon(250);
    }
    // While something is unsent, what others write goes along, since a later change can build on it.
    if (this.unsent) void this.write();
    else this.restSoon();
  }

  /** Records what isn't recorded yet. Changes that come while this runs go together into the next record. */
  private write() {
    return this.inTurn(async () => {
      if (!this.since.length || this.forgotten) return;
      const updates = this.since;
      const upTo = this.made;
      this.since = [];
      // Two hours offline make thousands of records. Every now and then one takes the place of all.
      const all = this.records.size >= 200;
      const old = all ? [...this.records.keys()] : [];
      const key = this.owner.changeKey(this.projectId, this.docId, [this.ydoc.clientID, ...old.flatMap(ownIn)]);
      const update = all ? Y.encodeStateAsUpdate(this.ydoc, this.baseVector) : Y.mergeUpdates(updates);
      try {
        await this.owner.save({ [key]: update, ...Object.fromEntries(old.map((k) => [k, undefined])) });
        for (const k of old) this.records.delete(k);
        this.records.set(key, upTo);
        this.kept = Math.max(this.kept, upTo);
      } catch {
        // The browser refused, for example because the disk is full. The next change tries again.
        this.since.unshift(...updates);
      }
    });
  }

  /** Puts the text as the server has it in place of the changes, once it has them all. */
  private rest() {
    clearTimeout(this.baseTimer);
    this.baseTimer = undefined;
    return this.inTurn(async () => {
      if (this.unsent || this.gone || !this.known) return;
      const since = this.since;
      const old = [...this.records.keys()];
      const vector = Y.encodeStateVector(this.ydoc);
      const base: Base = { path: this.path, state: Y.encodeStateAsUpdate(this.ydoc) };
      this.since = [];
      await this.owner
        .save({ [`${this.owner.key(this.projectId)}s/${this.docId}`]: base, ...Object.fromEntries(old.map((k) => [k, undefined])) })
        .then(() => {
          this.baseVector = vector;
          for (const k of old) this.records.delete(k);
        })
        .catch(() => void this.since.unshift(...since));
    });
  }
  private restSoon() {
    this.baseTimer ??= setTimeout(() => void this.rest(), 2000);
  }

  private inTurn(fn: () => Promise<void>) {
    return (this.turn = this.turn.then(fn));
  }
  /** Done when all that was typed so far is on this device. */
  settled = () => this.turn;

  private askSoon(ms: number) {
    this.askTimer ??= setTimeout(() => {
      this.askTimer = undefined;
      if (this.unsent && this.link.synced) this.link.ask?.(this.made);
    }, ms);
  }
  private answered(n: number) {
    // Not a matter of how the change was made, so there is no second try.
    if (!n) return this.restart(2);
    this.owner.taken(this);
    this.notYet = 0;
    this.stored = Math.max(this.stored, n);
    if (this.unsent) this.askSoon(250);
    else if (this.users) this.restSoon();
    else void this.end();
  }

  private closed(e: CloseEvent) {
    // y-websocket doesn't come back by itself after a 44xx.
    if (e.code === 4409) void this.again();
    else if (e.code === 4410 && e.reason === NOT_YET) void this.waitForOthers();
    else if (e.code === 4410) this.restart(1);
    else if (e.code === 4403) {
      this.over((ears) => ears?.onGone?.(e.reason || 'You no longer have access'));
      void this.owner.forget(this.projectId);
    } else if (e.code === 4404)
      this.over((ears) => {
        void this.owner.lost(this.projectId, this.docId, this.path);
        ears?.onGone?.(e.reason || 'This file was deleted');
      });
  }
  /** The server restarted and hasn't loaded this file yet. Ask it to, then go on with the same document. */
  private async again() {
    while (!this.gone) {
      try {
        const at = await this.owner.server.find(this.projectId, this.path, this.docId);
        if (this.gone) return;
        this.path = at.path;
        if (at.docId === this.docId) return this.link.connect();
        return this.restart(0);
      } catch (e) {
        if (!isOffline(e) && (e as ApiError).status < 500)
          return this.over((ears) => {
            void this.owner.lost(this.projectId, this.docId, this.path);
            ears?.onGone?.((e as Error).message);
          });
        await later(3000);
      }
    }
  }
  /**
   * The server was cut off and lost the last moments of typing. This window has them, the words of others too, which only
   * they can bring back. So it tries again with the same document, and starts over when they don't come.
   */
  private async waitForOthers() {
    const wait = WAITS[this.notYet++];
    if (wait === undefined) return this.restart(1, false);
    await later(wait);
    if (!this.gone) this.link.connect();
  }
  /** Starts over with the document of the server, which then gets what was typed here. */
  private restart(refusals: number, say = refusals > 0) {
    // To have waited in vain says nothing about the next try.
    if (say) this.owner.refuse(this, refusals);
    else if (refusals) this.owner.setAside(this);
    this.over((ears) => {
      if (ears?.onAgain) ears.onAgain(say);
      else void this.owner.send(this.projectId, this.docId, this.path);
    });
  }
  /** Ends it, and says so when all that was typed is on this device. */
  private over(tell: (ears: Ears | null) => void) {
    const ears = this.ears;
    this.destroy();
    void this.turn.then(() => tell(ears));
  }

  leave() {
    this.users--;
    if (this.users > 0) return;
    this.ears = null;
    this.link.awareness.setLocalState(null);
    if (!this.unsent) void this.end();
  }
  private async end() {
    if (this.baseTimer || this.records.size) await this.rest();
    if (!this.users && !this.unsent) this.destroy();
  }
  destroy() {
    if (this.gone) return;
    this.gone = true;
    clearTimeout(this.askTimer);
    clearTimeout(this.baseTimer);
    this.owner.drop(this);
    this.link.destroy();
    this.ydoc.destroy();
  }
}

/** The files one person has open, and what of them the server doesn't have yet. */
export class Texts {
  private open_ = new Map<string, OpenText>();
  private starting = new Map<string, Promise<void>>();
  /** Documents whose changes the server refused, and how often. */
  private refusals = new Map<string, number>();

  constructor(
    private store: Store,
    readonly server: TextServer,
    private who: Options,
  ) {}

  get lasts() {
    return this.who.lasts !== false;
  }
  key = (projectId: string) => `${this.who.user.id}/${projectId}/`;
  changeKey = (projectId: string, docId: string, own: number[]) =>
    `${this.key(projectId)}u/${docId}/${Date.now().toString(36)}${Math.random().toString(36).slice(2)}.${[...new Set(own)].join('-')}`;
  save = (changes: Record<string, unknown>) => this.store.save(changes);
  drop = (t: OpenText) => void this.open_.delete(`${t.projectId}/${t.docId}`);

  async read(projectId: string, docId: string) {
    const base = await this.store.get<Base>(`${this.key(projectId)}s/${docId}`).catch(() => undefined);
    const changes = await this.store.list<Uint8Array>(`${this.key(projectId)}u/${docId}/`).catch(() => []);
    return { base: base && { path: base.path, state: bytes(base.state) }, changes: changes.map(([k, u]) => [k, bytes(u)] as const) };
  }

  /** Whether a file can be opened without the server. */
  knows = async (projectId: string, path: string) => !!(await this.store.get(`${this.key(projectId)}p/${path}`).catch(() => undefined));

  /** Opens a file, from this device when the server doesn't answer. */
  async open(projectId: string, path: string, ears: Ears = {}, knownDoc?: string): Promise<OpenText> {
    const known = knownDoc ?? (await this.store.get<string>(`${this.key(projectId)}p/${path}`).catch(() => undefined));
    let at = { docId: known ?? '', path, suggest: false } as Awaited<ReturnType<TextServer['find']>>;
    let offline = false;
    try {
      const found = this.server.find(projectId, path, knownDoc);
      // A lost network may not say so for minutes.
      at = known ? await Promise.race([found, later(PATIENCE * 2).then(() => Promise.reject(new ApiError('', 0)))]) : await found;
    } catch (e) {
      if (!isOffline(e)) throw e;
      if (!known) throw new ApiError(`${path} was never open on this device, so it needs the server. Open it again when the connection is back.`, 0);
      offline = true;
    }
    const id = `${projectId}/${at.docId}`;
    const refused = this.refusals.get(id) ?? 0;
    await this.starting.get(id);
    let text = this.open_.get(id);
    if (!text) {
      text = new OpenText(this, projectId, at.docId, at.path);
      this.open_.set(id, text);
      const start = text.start(this.server, refused > 0);
      this.starting.set(id, start);
      await start.finally(() => this.starting.delete(id));
    }
    text.users++;
    text.path = at.path;
    text.ears = ears;
    if (text.connected) ears.onStatus?.(true);
    else if (offline) ears.onStatus?.(false);
    await text.ready(offline);
    if (!offline && refused) await this.moveOver(projectId, at.docId, text, true, refused > 1);
    if (!offline && known && known !== at.docId) await this.moveOver(projectId, known, text, !!at.suggest);
    return text;
  }

  /** Brings what was typed in a document that is gone, or was refused, into the one that is there now. */
  private async moveOver(projectId: string, from: string, to: OpenText, suggest: boolean, giveUp = false) {
    if (giveUp) return this.strand(projectId, from, to.path);
    await onlyOnce(`open-overleaf/${from}`, async () => {
      const { before, ours, forget } = await this.unsentOf(projectId, from, suggest);
      if (from !== to.docId) forget[`${this.key(projectId)}s/${from}`] = undefined;
      if (before !== ours) {
        const theirs = to.ytext.toString();
        const merged = mergeTexts(before, ours, theirs);
        to.ydoc.transact(() => {
          if (suggest) applyTracked(to.ydoc, wordEdits(theirs, merged), this.who.user);
          else applyTextDiff(to.ytext, theirs, merged);
        }, 'moved');
        await to.settled();
      }
      await this.save(forget).catch(() => {});
    });
  }
  /**
   * A file as the server had it, with what was typed since, and the records to delete once that has a place.
   * `own` leaves out the new words of others. They bring these themselves, and here they would look like this person's.
   */
  private async unsentOf(projectId: string, docId: string, own = false) {
    const { base, changes } = await this.read(projectId, docId);
    const doc = new Y.Doc();
    if (base) Y.applyUpdate(doc, base.state);
    const before = textOf(doc).toString();
    const known = Y.encodeStateVector(doc);
    for (const [, u] of changes) Y.applyUpdate(doc, u);
    if (own) dropOthers(doc, known, new Set(changes.flatMap(([k]) => ownIn(k))));
    const ours = textOf(doc).toString();
    doc.destroy();
    return { before, ours, forget: Object.fromEntries(changes.map(([k]) => [k, undefined])) as Record<string, undefined> };
  }

  refuse(t: OpenText, by: number) {
    const id = `${t.projectId}/${t.docId}`;
    this.refusals.set(id, (this.refusals.get(id) ?? 0) + by);
  }
  setAside(t: OpenText) {
    const id = `${t.projectId}/${t.docId}`;
    this.refusals.set(id, this.refusals.get(id) || 1);
  }
  taken = (t: OpenText) => void this.refusals.delete(`${t.projectId}/${t.docId}`);

  /** The server won't take what was typed in this file, now or later. */
  private async strand(projectId: string, docId: string, path: string) {
    const { before, ours, forget } = await this.unsentOf(projectId, docId);
    if (before === ours || (await this.who.onStranded?.(path, ours))) await this.save(forget).catch(() => {});
  }
  /** A file is not there any more. When the whole project isn't, nothing of it stays here. */
  async lost(projectId: string, docId: string, path: string) {
    // Without an answer nothing is deleted.
    const mine = await this.server.mine().catch(() => null);
    if (mine && !mine.includes(projectId)) await this.forget(projectId);
    else await this.strand(projectId, docId, path);
  }

  /** Files with text that the server doesn't have, whether or not they are open. */
  async waiting(): Promise<{ projectId: string; docId: string }[]> {
    const start = `${this.who.user.id}/`;
    const found = new Map<string, { projectId: string; docId: string }>();
    for (const k of await this.store.keys(start).catch(() => [])) {
      const [projectId, kind, docId] = k.slice(start.length).split('/');
      if (kind === 'u') found.set(`${projectId}/${docId}`, { projectId, docId });
    }
    return [...found.values()];
  }

  /** Sends what an earlier visit left behind, and clears projects that this person lost since. */
  async sendWaiting() {
    const start = `${this.who.user.id}/`;
    const here = new Set((await this.store.keys(start).catch(() => [])).map((k) => k.slice(start.length).split('/')[0]));
    const mine = here.size ? await this.server.mine().catch(() => null) : null;
    if (mine) for (const id of here) if (!mine.includes(id)) await this.forget(id);
    for (const { projectId, docId } of await this.waiting()) {
      if (this.open_.has(`${projectId}/${docId}`)) continue;
      const path = (await this.read(projectId, docId)).base?.path;
      if (path) await this.send(projectId, docId, path).catch(() => {});
    }
  }
  async send(projectId: string, docId: string, path: string) {
    try {
      (await this.open(projectId, path, {}, docId)).leave();
    } catch (e) {
      if (isOffline(e) || (e as ApiError).status >= 500) return;
      await this.lost(projectId, docId, path);
    }
  }

  /** Whether something typed would be lost if the page closed now. */
  atRisk = () => [...this.open_.values()].some((t) => t.atRisk);
  /** Someone who closes the tab now should be asked first. */
  askToStay = () => [...this.open_.values()].some((t) => t.atRisk || t.cutOff);

  /** Deletes what this device holds of one project, or of all of them. */
  async forget(projectId?: string) {
    for (const t of [...this.open_.values()]) {
      if (projectId && t.projectId !== projectId) continue;
      t.forgotten = true;
      t.destroy();
      await t.settled();
    }
    const keys = await this.store.keys(projectId ? this.key(projectId) : `${this.who.user.id}/`);
    await this.save(Object.fromEntries(keys.map((k) => [k, undefined])));
  }

  // Answers to reviewers are small and have a version of their own, so the last one typed is all there is to keep.
  keepAnswer = (projectId: string, point: string, answer: KeptAnswer | undefined) => this.save({ [`${this.key(projectId)}a/${point}`]: answer });
  async answers(projectId: string): Promise<Map<string, KeptAnswer>> {
    const start = `${this.key(projectId)}a/`;
    return new Map((await this.store.list<KeptAnswer>(start).catch(() => [])).map(([k, a]) => [k.slice(start.length), a]));
  }
}

/** The numbers of this person's letters, from the name of a record. */
const ownIn = (key: string) => (key.split('.')[1] ?? '').split('-').filter(Boolean).map(Number);

/** Takes out what others wrote since the text was as in `known`. */
function dropOthers(doc: Y.Doc, known: Uint8Array, own: Set<number>) {
  const had = Y.decodeStateVector(known);
  const spans: [number, number][] = [];
  let at = 0;
  for (let item = textOf(doc)._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const { client, clock } = item.id;
    const old = Math.min(item.length, Math.max(0, (had.get(client) ?? 0) - clock));
    if (!own.has(client) && old < item.length) spans.push([at + old, item.length - old]);
    at += item.length;
  }
  for (const [from, size] of spans.reverse()) takeOut(textOf(doc), from, size);
}

/** Two tabs that find the same text must not both put it in. */
async function onlyOnce(name: string, fn: () => Promise<void>) {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  await (locks ? locks.request(name, fn) : fn());
}
