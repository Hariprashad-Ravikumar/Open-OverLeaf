import * as Y from 'yjs';
import { adopt } from '../../shared/adopt.js';
import {
  entriesOf,
  erase,
  idOf,
  isMark,
  isNote,
  known,
  Letters,
  mend,
  noteAgain,
  noteLeft,
  putBack,
  type Gone,
  type Id,
  type Piece,
  type Row,
  type State,
  type Stretch,
} from '../../shared/letters.js';
import { deletionMap, newMarkId, othersIn, runsOf, shownWithout, type Deletion, type Mark } from '../../shared/tracking.js';
import { isSign, valueOf } from '../../shared/walk.js';

type Entries = Map<string, Y.Item>;
const entriesIn = (doc: Y.Doc) => (deletionMap(doc) as unknown as { _map: Entries })._map;
const inText = (doc: Y.Doc, item: Y.Item) => item.parent === doc.getText('content') && item.parentSub === null;
const inMap = (doc: Y.Doc, item: Y.Item) => item.parent === (deletionMap(doc) as unknown) && item.parentSub !== null;
/** Yjs learns only here what kinds of things these are. */
const kinds = (doc: Y.Doc) => [doc.getText('content'), deletionMap(doc)];
const say = (m: unknown) => JSON.stringify(m ?? null);

/**
 * Who writes with which number. Every window has one, and Yjs takes what comes under a number only once. So whoever writes
 * under the number of somebody else's window, while that one has no connection, pushes out what was typed there. It is kept
 * beside the document, since a window can come back long after the server was started anew.
 */
export class Owners {
  private list: Map<number, string>;
  constructor(
    rows: unknown = [],
    private keep: () => void = () => {},
  ) {
    const fine = (r: unknown): r is [number, string] => Array.isArray(r) && Number.isSafeInteger(r[0]) && typeof r[1] === 'string';
    this.list = new Map(Array.isArray(rows) ? rows.filter(fine) : []);
  }
  of = (client: number) => this.list.get(client);
  /** The first one to have it keeps it. */
  claim(clients: Iterable<number>, userId: string) {
    let more = false;
    for (const c of clients) if (!this.list.has(c)) more = !!this.list.set(c, userId);
    if (more) this.keep();
  }
  /** All that wrote something, and some of the others: the newest of each person, and as many for everybody when there are far too many. */
  rows(doc: Y.Doc): [number, string][] {
    const idle = new Map<string, number>();
    for (const [c, who] of this.list) if (!doc.store.clients.has(c)) idle.set(who, (idle.get(who) ?? 0) + 1);
    let left = MANY;
    let each = Infinity;
    // Those with few keep all of theirs, and the ones with many share the rest.
    const counts = [...idle.values()].sort((a, b) => a - b);
    for (const [i, n] of counts.entries()) {
      const share = Math.floor(left / (counts.length - i));
      if (n > share) {
        each = share;
        break;
      }
      left -= n;
    }
    return [...this.list].filter(([c, who]) => {
      if (doc.store.clients.has(c)) return true;
      const more = idle.get(who)!;
      idle.set(who, more - 1);
      return more <= each;
    });
  }
}
/** How many numbers to remember that never wrote anything. */
const MANY = 5000;

/**
 * Looks at what somebody sent who may only suggest, on a copy of the document.
 *
 * This is all that it may hold. Anything else is turned down, whatever it would do:
 * 1. Things under the number of a window of theirs, about letters and entries that are there.
 * 2. Things put between two others that were next to each other, for somebody who had not heard of what is between them now.
 *    Otherwise Yjs would put them at another place in one window than in the next.
 * 3. New letters under a mark of their own. The mark ends where they end, also for a word that somebody else types at that
 *    place at the same moment. No mark of anybody else is new, moved or gone.
 * 4. Letters that go: their own, or ones that an entry of theirs strikes.
 * 5. New letters in the place of ones that they struck, when they take that back: the same letters with the same mark, right
 *    behind the old ones. Where they are not right there, the server takes them out and puts its own there.
 * 6. Entries of their own in the map of deletions, new, changed or gone. Each names letters that are in the document, as they
 *    read there, each letter once.
 * 7. Notes of which new letters stand for which old ones. An editor sends them, and the server only looks up in them what to
 *    compare. It takes all of them out and writes its own, from what it has seen itself. No other note may be there.
 *
 * And after all of it, the text without their suggestions is what it was, letter by letter: the text as it is now, and
 * every suggestion of somebody else in it.
 */
export class Trial {
  private copy: Y.Doc | null = null;
  /** What the new words of reviewers said, letter by letter. An undo makes new letters, and only the same ones are taken for them. */
  private said = new Map<string, string>();
  /** Letters that the server took out, and the ones that a window has them for. It can name them in what it sends next. */
  private known = new Map<string, Id>();
  constructor(
    private doc: Y.Doc,
    private owners = new Owners(),
  ) {
    kinds(doc);
  }

  /** The copy goes along with the document. */
  hear(update: Uint8Array) {
    if (this.copy) Y.applyUpdate(this.copy, update);
  }
  destroy() {
    this.copy?.destroy();
    this.copy = null;
  }

  /** What goes into the document, or null when it holds anything that is not on the list. `also` can turn it down too. */
  take(update: Uint8Array, userId: string, also: (after: Y.Doc) => boolean = () => true): Uint8Array | null {
    for (const isLate of [false, true]) {
      if (!this.copy) {
        this.copy = new Y.Doc();
        Y.applyUpdate(this.copy, Y.encodeStateAsUpdate(this.doc));
        kinds(this.copy);
      }
      const made: Uint8Array[] = [];
      const keep = (u: Uint8Array) => void made.push(u);
      this.copy.on('update', keep);
      let fine = false;
      let look: Look | null = null;
      try {
        look = new Look(this.doc, this.copy, userId, this.owners, this.said, this.known);
        const shape = look.shape(update);
        fine = shape === 'letters' || (shape === 'more' && look.text(isLate) && also(this.copy));
        if (!shape) look = null;
      } catch (e) {
        // No editor sends what can't be read.
        console.error('[suggest]', (e as Error).message);
      }
      this.copy.off('update', keep);
      if (fine) {
        this.owners.claim(look!.numbers, userId);
        this.remember(look!);
        return Y.mergeUpdates(made);
      }
      this.destroy();
      // Another look helps only where the letters were not as they should be.
      if (!look) break;
    }
    return null;
  }

  private remember(look: Look) {
    for (const [id, s] of look.own()) this.said.set(id, s);
    for (const [id, was] of look.dropped()) this.known.set(id, was);
    for (const list of [this.said, this.known])
      for (const key of list.keys()) {
        if (list.size <= MOST) break;
        list.delete(key);
      }
  }
}
/** Letters to remember for as long as a file is open. */
const MOST = 50_000;

/** One look at one update. */
class Look {
  readonly numbers = new Set<number>();
  /** The names of notes that came with it, and what they say of new letters. */
  private notes: string[] = [];
  private rows: Row[] = [];
  private quick: [string, string][] | null = null;

  constructor(
    private doc: Y.Doc,
    private trial: Y.Doc,
    private userId: string,
    private owners: Owners,
    private said: Map<string, string>,
    private known: Map<string, Id>,
  ) {}

  private had = (client: number) => Y.getState(this.doc.store, client);
  private isNew = ([client, clock]: Id) => clock >= this.had(client);
  private isOwn = (m: unknown): m is Mark => isMark(m) && m.u === this.userId;

  // ---------------------------------------------------------------- what kind of things are in it
  /** Puts it into the copy. `letters` when it is nothing but more letters inside a suggestion of theirs, and null when it holds what it may not. */
  shape(update: Uint8Array): 'letters' | 'more' | null {
    const { doc, trial, owners, userId } = this;
    const { structs, ds } = Y.decodeUpdate(update);
    for (const { id, length } of structs) {
      if (id.clock + length <= this.had(id.client) || this.numbers.has(id.client)) continue;
      const owner = owners.of(id.client);
      // One that is in the document, and nobody knows whose it is, is theirs only when the document says so.
      if (owner === undefined ? this.had(id.client) && !this.looksOwn(id.client) : owner !== userId) return null;
      if (id.client === doc.clientID || id.client === trial.clientID) return null;
      this.numbers.add(id.client);
    }
    const gone = this.goes(ds);
    if (gone === null) return null;
    Y.applyUpdate(trial, update);
    // Something in it is about what nobody has written yet.
    if (trial.store.pendingStructs || trial.store.pendingDs) return null;
    let letters: Y.Item[] | null = gone ? null : [];
    for (const client of this.numbers)
      for (let clock = this.had(client); clock < Y.getState(trial.store, client);) {
        const item: Y.Item | Y.GC = Y.getItem(trial.store, Y.createID(client, clock));
        if (!(item instanceof Y.Item)) return null;
        const { content } = item;
        if (inText(trial, item)) {
          if (content instanceof Y.ContentString) {
            // The editor has one letter for the end of a line. With two of them everybody's next words would go to other places.
            if (content.str.includes('\r', clock - item.id.clock)) return null;
            if (item.deleted) letters = null;
            letters?.push(item);
          } else {
            letters = null;
            if (content instanceof Y.ContentFormat) {
              const { key, value } = content as unknown as { key: string; value: unknown };
              if (key !== 'ins' || !(value === null || isMark(value)) || (this.isOwn(value) && !wellMade(value))) return null;
            } else if (!(content instanceof Y.ContentDeleted)) return null;
          }
        } else if (inMap(trial, item)) {
          letters = null;
          if (!(content instanceof Y.ContentDeleted) && !(content instanceof Y.ContentAny && content.arr.length === 1)) return null;
          // Nothing stands behind an entry, and in front of it only an older one of the same name.
          const first = item.origin && Y.getItem(trial.store, item.origin);
          if (item.rightOrigin || (first && (!(first instanceof Y.Item) || !inMap(trial, first) || first.parentSub !== item.parentSub))) return null;
          if (!this.key(item.parentSub!)) return null;
        } else return null;
        clock = item.id.clock + item.length;
      }
    if (letters && this.inside(letters) && this.seats()) return 'letters';
    this.quick = null;
    return 'more';
  }

  /**
   * Whether all that was written with a number are suggestions of theirs. After a power cut, or when an old version made the
   * document, that is all there is to go by. Nobody else begins a suggestion in their name.
   */
  private looksOwn(client: number): boolean {
    const { doc } = this;
    const l = Letters.of(doc);
    let any = false;
    for (let clock = 0; clock < this.had(client);) {
      const item = Y.getItem(doc.store, Y.createID(client, clock)) as Y.Item | Y.GC;
      if (item instanceof Y.Item && !item.deleted) {
        const [value] = item.content instanceof Y.ContentAny ? item.content.arr : [];
        if (inMap(doc, item)) {
          if (isNote(item.parentSub!) || value?.u !== this.userId) return false;
          any = true;
        } else if (isSign(item)) {
          if (this.isOwn(valueOf(item))) any = true;
        } else if (!inText(doc, item) || !this.isOwn(l.markOf([client, clock]))) return false;
      }
      clock = item.id.clock + item.length;
    }
    return any;
  }

  /** Whether they may write under this name in the map of deletions. */
  private key(key: string): boolean {
    const before = entriesIn(this.doc).get(key);
    if (isNote(key)) {
      if (before || !/^(again|left)-/.test(key)) return false;
      if (!this.notes.includes(key)) this.notes.push(key);
      return true;
    }
    return !before || this.owners.of(before.id.client) === this.userId;
  }

  /** Whether anything goes that was there, or null when it is something that may not. */
  private goes(ds: ReturnType<typeof Y.decodeUpdate>['ds']): boolean | null {
    const { doc } = this;
    let any = false;
    for (const [client, list] of ds.clients)
      for (const { clock: from, len } of list)
        for (let clock = from; clock < Math.min(from + len, this.had(client));) {
          const item: Y.Item | Y.GC = Y.getItem(doc.store, Y.createID(client, clock));
          clock = item.id.clock + item.length;
          if (item.deleted) continue;
          any = true;
          if (!(item instanceof Y.Item)) return null;
          if (inText(doc, item) ? !(item.content instanceof Y.ContentString) : !inMap(doc, item)) return null;
          if (!inMap(doc, item)) continue;
          const [value] = (item.content as Y.ContentAny).arr ?? [];
          if (isNote(item.parentSub!) || value?.u !== this.userId) return null;
        }
    return any;
  }

  /** Whether these letters are all inside a suggestion of theirs. That is so for most of what they type, and then nothing else can have changed. */
  private inside(letters: Y.Item[]): boolean {
    const out: [string, string][] = [];
    for (const item of letters) {
      const { client, clock } = item.id;
      const off = Math.max(0, this.had(client) - clock);
      let sign: Y.Item | null = item;
      while (sign && !isSign(sign)) sign = sign.left;
      if (!sign || !this.isOwn(valueOf(sign))) return false;
      // Between the two halves of one sign, both would be lost.
      const [left, right] = [off ? null : item.left, item.right].map((x) => (x?.content instanceof Y.ContentString ? x.content.str : ''));
      if (left.endsWith('\ufffd') || right.startsWith('\ufffd')) return false;
      const { str } = item.content as Y.ContentString;
      for (let i = off; i < str.length; i++) out.push([`${client},${clock + i}`, str[i]]);
    }
    this.quick = out;
    return true;
  }

  /** Their new words as they are now, letter by letter. */
  *own(): Generator<[string, string]> {
    if (this.quick) return yield* this.quick;
    for (const p of Letters.of(this.trial).by(this.userId)) for (let i = 0; i < p.s.length; i++) yield [`${p.at[0]},${p.at[1] + i}`, p.s[i]];
  }

  /** Copies that they made and that count as none. */
  *dropped(): Generator<[string, Id]> {
    if (this.quick || !this.rows.length) return;
    const now = Letters.of(this.trial);
    for (const [c, k, n, d, l] of this.rows)
      for (let i = 0; i < n; i++) if (this.isNew([c, k + i]) && now.copies([c, k + i]).length === 1) yield [`${c},${k + i}`, [d, l + i]];
  }

  // ---------------------------------------------------------------- what it does to the text
  /** Whether the text without their suggestions is what it was, and everything stands where it should. */
  text(isLate: boolean): boolean {
    const { doc, trial, userId } = this;
    const map = deletionMap(trial);
    trial.transact(() => {
      // Before anybody goes by them.
      for (const key of this.notes) {
        const { was } = (map.get(key) ?? {}) as { was?: unknown };
        for (const r of Array.isArray(was) ? was : []) this.rows.push(...this.about(r));
        if (map.has(key)) map.delete(key);
      }
    }, 'server');
    if (this.known.size) {
      const old = [...this.known].map(([id, was]): Row => [...(id.split(',').map(Number) as Id), 1, ...was]);
      this.rows.push(...old);
      const l = Letters.of(trial, old);
      trial.transact(() => this.named(l, this.known), 'server');
    }
    const from = Y.getState(trial.store, trial.clientID);
    adopt(trial, 'server');
    const adopted = Y.getState(trial.store, trial.clientID);
    const before = Letters.of(doc);
    // What they say of their copies is needed once more, for their own words.
    const claimed = Letters.of(trial, this.rows);
    if (isLate) {
      trial.transact(() => late(doc, trial, before, claimed, userId), 'server');
      mend(trial, 'server');
    }
    if (othersIn(trial, userId) !== othersIn(doc, userId) || !this.ownNames()) return false;

    const after = Letters.of(trial);
    // A strike whose words are still in the text shows other words than the ones it is about.
    if (after.foreign || after.twice().length || after.gone.some((g) => g.live.length) || !honest(before, after, userId)) return false;
    const same = sameText(doc, before, after, userId);
    if (!same) return false;
    const isAdopted = (id: Id) => id[0] === trial.clientID && id[1] >= from && id[1] < adopted;
    const spare: Stretch[] = [];
    const links = [...same.filter((r) => !isAdopted([r[0], r[1]])), ...ownWords(doc, before, after, claimed, userId, this.said, spare)];
    const left = givenBack(before, after, userId);
    trial.transact(() => {
      const rows = same.filter((r) => isAdopted([r[0], r[1]]));
      this.named(after, new Map(rows.flatMap(([c, k, n, d, l]) => Array.from({ length: n }, (_, i): [string, Id] => [`${c},${k + i}`, [d, l + i]]))));
      noteAgain(trial, links);
      noteLeft(trial, left);
      erase(trial, spare);
    }, 'server');
    mend(trial, 'server');
    // With the notes of the server. It still has to be the same text.
    const now = Letters.of(trial);
    if (now.twice().length || now.owed().length || now.gone.some((g) => g.live.length)) return false;
    if (now !== after && !sameText(doc, before, now, userId)) return false;
    return this.seats() && this.entries(before, now) && this.places(before, now);
  }

  /** What a row of theirs says of new letters. Of letters that were here before, the server knows that already. */
  private about(r: unknown): Row[] {
    if (!Array.isArray(r) || r.length !== 5 || !r.every((n) => Number.isSafeInteger(n) && n >= 0)) return [];
    const [client, clock, n, wasClient, wasClock] = r as Row;
    const skip = Math.max(0, this.had(client) - clock);
    return skip < n ? [[client, clock + skip, n - skip, wasClient, wasClock + skip]] : [];
  }

  /**
   * Has an entry name letters that are here. A window from before 0.3 doesn't say which ones it struck, and the two texts do.
   * And one can name a copy of its own that the server took out.
   */
  private named(l: Letters, is: Map<string, Id>) {
    if (!is.size) return;
    const map = deletionMap(this.trial);
    for (const [key, d] of entriesOf(this.trial)) {
      if (d.u !== this.userId || !d.runs.every((r) => known(r))) continue;
      let changed = false;
      const pieces = d.runs.flatMap((r) => {
        let i = 0;
        return r.at!.flatMap(([c, k, n]) =>
          Array.from({ length: n }, (_, j): Piece => {
            const was = is.get(`${c},${k + j}`);
            changed ||= !!was;
            const at = was ?? [c, k + j];
            return { rank: l.rankOf(at), s: r.s[i++], ins: r.ins, at: [...at, 1] };
          }),
        );
      });
      if (!changed) continue;
      map.delete(key);
      map.set(`${idOf(key, d)}~${newMarkId()}`, { ...d, id: idOf(key, d), ...runsOf(pieces) });
    }
  }

  /** Whether every suggestion of theirs has a name that nobody else's has or had. One that hides behind another would be accepted with it. */
  private ownNames(): boolean {
    const { doc, trial, userId } = this;
    const names = (d: Y.Doc) => {
      const [own, others] = [new Set<string>(), new Set<string>()];
      const see = (m: unknown) => void (isMark(m) && (m.u === userId ? own : others).add(m.id));
      // Also of what is decided by now. An undo brings that back.
      for (const m of Letters.of(d).walk.marks) see(m);
      for (const [key, x] of entriesOf(d)) {
        (x.u === userId ? own : others).add(idOf(key, x));
        for (const r of x.runs) see(r.ins);
      }
      return { own, others };
    };
    const [was, is] = [names(doc), names(trial)];
    for (const id of is.own) {
      if (is.others.has(id)) return false;
      const first = was.own.has(id) ? undefined : entriesIn(doc).get(id);
      if (first && this.owners.of(first.id.client) !== userId) return false;
    }
    return true;
  }

  /** The newest of the letters that were here before and are the same as this one. */
  private before(before: Letters, now: Letters, id: Id): State | null {
    const old = now.copies(id).find((x) => !this.isNew(x));
    return old ? before.state(old, 1) : null;
  }

  /** Whether each new entry of theirs is made as an editor makes it, and names letters that were here, each once, with the mark that they had. */
  private entries(before: Letters, now: Letters): boolean {
    const [was, is] = [entriesIn(this.doc), entriesIn(this.trial)];
    for (const [key, d] of entriesOf(this.trial)) {
      const [old, item] = [was.get(key), is.get(key)!];
      if (d.u !== this.userId || (old && Y.compareIDs(old.id, item.id))) continue;
      if (!isEntry(key, d)) return false;
      const seen = new Set<string>();
      for (const r of d.runs)
        for (const [c, k, n] of r.at!)
          for (let i = 0; i < n; i++) {
            const id: Id = [c, k + i];
            const p = this.before(before, now, id);
            const root = String(now.copies(id)[0]);
            if (!p || seen.has(root)) return false;
            seen.add(root);
            const marks = [p.ins, before.markOf(p.newest), ...p.by.map((b) => b.ins)];
            if (!marks.some((m) => say(m) === say(r.ins))) return false;
          }
    }
    // Two entries of theirs that name the same letter agree on what it is.
    return now.gone.every((g) => {
      const [first, ...rest] = g.by.filter((b) => b.u === this.userId);
      return rest.every((b) => b.s === first.s && say(b.ins) === say(first.ins));
    });
  }

  /** Whether each new thing in the text was put between two that can have been next to each other. */
  private seats(): boolean {
    const { trial } = this;
    let steps = 0;
    for (const client of this.numbers)
      for (let clock = this.had(client); clock < Y.getState(trial.store, client);) {
        const item = Y.getItem(trial.store, Y.createID(client, clock)) as Y.Item;
        if (inText(trial, item)) {
          const others: [item: Y.Item, from: number, to: number][] = [];
          const { rightOrigin: right } = item;
          const left = clock > item.id.clock ? Y.createID(client, clock - 1) : item.origin;
          /** Goes one way to where it says that it stands, and takes down what it finds on the way. */
          const go = (end: Y.ID | null, way: 'left' | 'right'): boolean => {
            for (let x = item[way]; x; x = x[way]) {
              if (++steps > FAR) return false;
              const has = !!end && x.id.client === end.client && x.id.clock <= end.clock && end.clock < x.id.clock + x.length;
              const at = has ? end.clock - x.id.clock : 0;
              const [from, to] = !has ? [0, x.length] : way === 'left' ? [at + 1, x.length] : [0, at];
              if (from < to) {
                if (x.id.client === client) {
                  // They knew of all that they had put there before.
                  if (x.id.clock + from < clock) return false;
                } else others.push([x, from, to]);
              }
              if (has) return true;
            }
            return !end;
          };
          if ((clock === item.id.clock && !go(left, 'left')) || !go(right, 'right')) return false;
          if (others.length) {
            const known = this.behind([left, right]);
            if (others.some(([x, from]) => (known.get(x) ?? -1) >= from)) return false;
          }
        }
        clock = item.id.clock + item.length;
      }
    return true;
  }
  /** All that somebody knew who knew these: what each was put between, what those were put between, and so on. Of each piece up to which letter. */
  private behind(ids: (Y.ID | null)[]): Map<Y.Item, number> {
    const out = new Map<Y.Item, number>();
    const todo = [...ids];
    while (todo.length) {
      const id = todo.pop();
      if (!id) continue;
      const item = Y.getItem(this.trial.store, id) as Y.Item;
      const [was, now] = [out.get(item), id.clock - item.id.clock];
      if (was === undefined) todo.push(item.origin, item.rightOrigin);
      out.set(item, Math.max(was ?? 0, now));
    }
    return out;
  }

  /**
   * Goes from one thing that was here before to the next, and looks at what is new in between. Whatever somebody else is
   * typing there at this moment comes to stand before it, behind it, or between two parts of it that don't belong together.
   * At each of these places the mark has to be the one that was open there. And a letter that stands for an old one stands
   * right behind that one, or somebody's undo would find it in another place.
   */
  private places(before: Letters, now: Letters): boolean {
    const theirs = new Set(before.walk.marks.map(say));
    for (const g of before.gone) for (const b of g.by) theirs.add(say(b.ins));
    let [base, open] = [say(null), say(null)];
    let gap = new Map<number, [from: number, to: number][]>();
    /** The old letters that new ones here stand for. */
    let copies: Id[] = [];
    /** The last thing before the gap that was here before, and how many of its letters were. */
    let last: { item: Y.Item; n: number } | null = null;
    const isIn = (id: Y.ID | null) => !!id && !!gap.get(id.client)?.some(([a, b]) => a <= id.clock && id.clock < b);
    const close = (): boolean => {
      if (open !== base) return false;
      let { item, n } = last ?? { item: null, n: 0 };
      for (const old of copies.toReversed()) {
        // A mark that ends or begins right behind the old one may come first.
        while (item && (!n || isSign(item))) {
          item = item.left;
          n = item?.length ?? 0;
          if (item && this.isNew([item.id.client, item.id.clock + n - 1])) return false;
        }
        if (!item || item.id.client !== old[0] || item.id.clock + n - 1 !== old[1]) return false;
        n--;
      }
      return true;
    };
    for (const item of now.walk.items) {
      const { client, clock } = item.id;
      const off = this.numbers.has(client) || client === this.trial.clientID ? Math.min(item.length, Math.max(0, this.had(client) - clock)) : item.length;
      if (off) {
        if (gap.size) {
          if (!close()) return false;
          [gap, copies] = [new Map(), []];
        }
        last = { item, n: off };
        if (isSign(item)) base = open = say(valueOf(item));
      }
      if (off === item.length) continue;
      if ((off || !isIn(item.origin)) && open !== base) return false;
      gap.set(client, [...(gap.get(client) ?? []), [clock + off, clock + item.length]]);
      if (isSign(item)) {
        const mark = valueOf(item);
        open = say(mark);
        if (mark && !this.isOwn(mark) && !theirs.has(open)) return false;
        continue;
      }
      const isText = !item.deleted && item.content instanceof Y.ContentString;
      const own = this.isOwn(JSON.parse(open));
      for (let i = off; i < item.length; i++) {
        const id: Id = [client, clock + i];
        const p = this.before(before, now, id);
        // Every new letter is a suggestion of theirs, or an old one that is back.
        if (
          isText &&
          !own &&
          (!p || (say(before.markOf(p.newest)) !== open && say(p.ins ?? before.mark(p.newest).ins) !== open && !p.by.some((b) => say(b.ins) === open)))
        )
          return false;
        if (p && String(now.state(id, 1)?.newest) === String(id)) copies.push(p.newest);
      }
    }
    return close();
  }
}

/** Nobody types so much between two letters while somebody else has no connection. */
const FAR = 500_000;
const short = (s: unknown, most = 200): s is string => typeof s === 'string' && s.length <= most;
const only = (x: object, keys: string[]) => Object.keys(x).every((k) => keys.includes(k));
/** A mark as the editor makes it, and nothing more. */
const wellMade = (m: Mark, more: string[] = []) => !!m.id && short(m.id) && short(m.n) && Number.isFinite(m.t) && only(m, ['id', 'u', 'n', 't', ...more]);
/** Where windows from before 0.3 put it. */
function isPlace(pos: unknown): boolean {
  if (pos === null || pos === undefined) return true;
  if (typeof pos !== 'object' || !only(pos, ['type', 'tname', 'item', 'assoc'])) return false;
  const { item, tname, type, assoc } = pos as { item?: { client: number; clock: number } | null; tname?: unknown; type?: unknown; assoc?: unknown };
  const isId = (x: unknown) =>
    x === null || x === undefined || (typeof x === 'object' && only(x, ['client', 'clock']) && Object.values(x).every((n) => Number.isSafeInteger(n)));
  return isId(item) && isId(type) && (tname === null || tname === undefined || tname === 'content') && (assoc === undefined || Number.isSafeInteger(assoc));
}
function isEntry(key: string, d: Deletion): boolean {
  return (
    wellMade(d, ['pos', 'runs']) &&
    short(key) &&
    (key === d.id || key.startsWith(`${d.id}~`)) &&
    isPlace(d.pos) &&
    d.runs.length > 0 &&
    d.runs.every((r) => r.s.length > 0 && only(r, ['s', 'ins', 'at']) && known(r) && (r.ins === undefined || isMark(r.ins)))
  );
}

/**
 * Makes what they did fit when others changed the same words before they heard of it. What others decided stays: a strike of
 * words that are deleted by now says nothing any more, words that they brought back stay out, and new words of theirs that
 * somebody accepted are struck when they take them away. And their copies of old letters give way to those letters, or to
 * copies right beside them, since somebody can have typed between the two. What they say of their copies is believed here,
 * and whatever comes of that still has to be the same text.
 */
function late(doc: Y.Doc, trial: Y.Doc, before: Letters, after: Letters, userId: string): void {
  /** The letter that one was here, and what was the case with it. */
  const known = new Map<Id[], State | null>();
  const old = (id: Id): State | null => {
    const copies = after.copies(id);
    let was = known.get(copies);
    if (was === undefined) {
      const x = copies.find(([c, k]) => k < Y.getState(doc.store, c) && before.state([c, k], 1));
      known.set(copies, (was = x ? before.state(x, 1) : null));
    }
    return was;
  };
  const gone = (p: State) => !p.live.length && !p.by.length;

  const entries = new Map<string, Piece[]>();
  const changed = new Set<string>();
  for (const g of after.gone)
    for (const b of g.by) {
      if (b.u !== userId) continue;
      const list = entries.get(b.key) ?? [];
      entries.set(b.key, list);
      for (let i = 0; i < g.s.length; i++) {
        const at: Id = [g.at[0], g.at[1] + i];
        const p = old(at);
        if (p && (gone(p) || String(p.newest) !== String(at))) changed.add(b.key);
        if (!p || !gone(p)) list.push({ rank: g.rank + i, s: b.s[i], ins: b.ins, at: [...(p?.newest ?? at), 1] });
      }
    }

  const [out, back]: [Stretch[], Piece[]] = [[], []];
  for (const t of after.text())
    for (let i = 0; t.ins?.u !== userId && i < t.s.length; i++) {
      const at: Id = [t.at[0], t.at[1] + i];
      const p = at[1] < Y.getState(doc.store, at[0]) ? null : old(at);
      if (!p) continue;
      out.push([...at, 1]);
      const now = after.state(p.newest, 1);
      // Somebody has it struck all the same, or brought it back already.
      if (now?.by.length || now?.live.some((x) => String(x) === String(p.newest))) continue;
      if (!gone(p)) back.push({ rank: after.rankOf(p.newest), s: t.s[i], ins: t.ins, at: [...p.newest, 1] });
    }

  const own: Piece[] = [];
  let name = '';
  for (const p of before.text()) {
    const mark = before.markOf([p.at[0], p.at[1]]);
    if (p.ins || mark?.u !== userId) continue;
    name = mark.n;
    for (let i = 0; i < p.s.length; i++) {
      const q = after.state([p.at[0], p.at[1] + i], 1);
      if (q && gone(q)) own.push({ rank: q.rank, s: p.s[i], at: [p.at[0], p.at[1] + i, 1] });
    }
  }

  const map = deletionMap(trial);
  for (const key of changed) {
    const [d, pieces] = [map.get(key)!, entries.get(key)!];
    map.delete(key);
    // Under a name of its own, since they can be writing it anew at this moment.
    if (pieces.length) map.set(`${idOf(key, d)}~${newMarkId()}`, { ...d, id: idOf(key, d), ...runsOf(pieces) });
  }
  if (own.length) {
    const id = newMarkId();
    map.set(id, { id, u: userId, n: name, t: Date.now(), ...runsOf(own) });
  }
  putBack(trial, back);
  erase(trial, out);
}

/** Their own new words are never struck, they just go. A strike that says so shows nowhere, and would be there to do harm later. */
function honest(before: Letters, after: Letters, userId: string): boolean {
  for (const g of after.gone)
    for (const b of g.by) {
      if (b.u !== userId || b.ins?.u !== userId) continue;
      for (let i = 0; i < g.s.length;) {
        const p = before.state([g.at[0], g.at[1] + i], g.s.length - i);
        if (!p?.by.some((c) => c.key === b.key && c.s === b.s.slice(i, i + p.n) && c.ins?.id === b.ins!.id)) return false;
        i += p.n;
      }
    }
  return true;
}

/**
 * The part of both texts that isn't the very same letters in the same state, by their ranks. Only that has to be compared,
 * and in a long paper it is a few letters of a few hundred thousand.
 */
function differ(before: Letters, after: Letters): { from: number; to: number; end: number } {
  const [a, b] = [before.walk, after.walk];
  /** How many letters are the same from one end on. */
  const along = (ahead: boolean): number => {
    const step = ahead ? 1 : -1;
    let i = ahead ? 0 : a.items.length - 1;
    let j = ahead ? 0 : b.items.length - 1;
    // Most of it is the same piece by piece. `doneA` and `doneB` are for one that is cut in two in one of them.
    let doneA = 0;
    let doneB = 0;
    let all = 0;
    while (i >= 0 && j >= 0 && i < a.items.length && j < b.items.length) {
      const x = a.items[i];
      const y = b.items[j];
      const p = ahead ? x.id.clock + doneA : x.id.clock + x.length - doneA;
      const q = ahead ? y.id.clock + doneB : y.id.clock + y.length - doneB;
      if (p !== q || x.id.client !== y.id.client || x.deleted !== y.deleted) break;
      const n = Math.min(x.length - doneA, y.length - doneB);
      all += n;
      doneA += n;
      doneB += n;
      if (doneA === x.length) {
        i += step;
        doneA = 0;
      }
      if (doneB === y.length) {
        j += step;
        doneB = 0;
      }
    }
    return all;
  };
  const claims = (g: Gone) => JSON.stringify([g.s, g.at, g.live, g.ins, g.by]);
  let [from, back] = [along(true), along(false)];
  const [g, h] = [before.gone, after.gone];
  for (let k = 0; k < g.length || k < h.length; k++) {
    const first = Math.min(g[k]?.rank ?? Infinity, h[k]?.rank ?? Infinity);
    if (first >= from) break;
    if (g[k]?.rank === h[k]?.rank && claims(g[k]) === claims(h[k])) continue;
    from = first;
    break;
  }
  for (let k = 1; k <= g.length || k <= h.length; k++) {
    const [x, y] = [g[g.length - k], h[h.length - k]];
    const [p, q] = [x ? a.end - x.rank - x.s.length : Infinity, y ? b.end - y.rank - y.s.length : Infinity];
    if (Math.min(p, q) >= back) break;
    if (x && y && p === q && x.s.length === y.s.length && claims(x) === claims(y)) continue;
    back = Math.min(back, p, q);
    break;
  }
  // Where something came in between the two halves of one sign, Yjs has other letters now on both sides of it.
  [from, back] = [Math.max(0, from - 2), Math.max(0, back - 2)];
  return { from, to: Math.max(from, a.end - back), end: Math.max(from, b.end - back) };
}

/** Goes through both texts side by side. Answers which new letters stand for which old ones, or null when the texts differ. */
function sameText(doc: Y.Doc, before: Letters, after: Letters, userId: string): Row[] | null {
  const { from, to, end } = differ(before, after);
  const [was, is] = [shownWithout(before, userId, from, to), shownWithout(after, userId, from, end)];
  const links: Row[] = [];
  let [i, j, a, b] = [0, 0, 0, 0];
  while (i < was.length && j < is.length) {
    const [x, y] = [was[i], is[j]];
    const n = Math.min(x.s.length - a, y.s.length - b);
    if (x.tag !== y.tag || x.s.slice(a, a + n) !== y.s.slice(b, b + n)) return null;
    const [old, now]: Id[] = [
      [x.at[0], x.at[1] + a],
      [y.at[0], y.at[1] + b],
    ];
    if (old[0] !== now[0] || old[1] !== now[1]) {
      if (now[1] >= Y.getState(doc.store, now[0])) links.push([...now, n, ...old]);
      else for (let k = 0; k < n; k++) if (!before.copies([old[0], old[1] + k]).some(([c, l]) => c === now[0] && l === now[1] + k)) return null;
    }
    if ((a += n) === x.s.length) [i, a] = [i + 1, 0];
    if ((b += n) === y.s.length) [j, b] = [j + 1, 0];
  }
  return i === was.length && j === is.length ? links : null;
}

/**
 * New copies of their own new words. They show in neither text, so it takes something else to know them by: others have them
 * struck, or they say the same as the ones that were here before. Otherwise a decision that somebody makes on the old
 * words at this moment would count for new ones that they haven't seen.
 */
function ownWords(doc: Y.Doc, before: Letters, after: Letters, claimed: Letters, userId: string, said: Map<string, string>, spare: Stretch[]): Row[] {
  const out: Row[] = [];
  const isNew = ([c, k]: Id) => k >= Y.getState(doc.store, c);
  const is = new Map<string, string>();
  for (const p of after.by(userId)) for (let i = 0; i < p.s.length; i++) is.set(`${p.at[0]},${p.at[1] + i}`, p.s[i]);
  for (const g of before.gone)
    for (let i = 0; g.ins?.u === userId && i < g.s.length; i++) {
      const at: Id = [g.at[0], g.at[1] + i];
      for (const x of claimed.copies(at)) if (isNew(x) && is.get(String(x)) === g.s[i]) out.push([...x, 1, ...at]);
    }
  if (!said.size) return out;
  for (const p of after.by(userId))
    for (let i = 0; i < p.s.length; i++) {
      const at: Id = [p.at[0], p.at[1] + i];
      const old = isNew(at) && claimed.copies(at).find((x) => !isNew(x) && said.get(String(x)) === p.s[i]);
      const was = old && before.state(old, 1);
      // Somebody else can have brought it back at the same moment. As long as it is still their suggestion, one of the two goes.
      if (was && !was.yes && !was.by.length && (!was.live.length || was.ins?.u === userId)) out.push([...at, 1, ...old]);
      // Somebody has accepted it meanwhile, and it is there.
      if (was && was.yes && was.live.length) spare.push([...at, 1]);
    }
  return out;
}

/** Letters that they gave back while others still have them struck. */
function givenBack(before: Letters, after: Letters, userId: string): Parameters<typeof noteLeft>[1] {
  const out: Parameters<typeof noteLeft>[1] = [];
  for (const g of before.gone) {
    if (g.by.length < 2 || !g.by.some((b) => b.u === userId)) continue;
    for (let i = 0; i < g.s.length;) {
      const p = after.state([g.at[0], g.at[1] + i], g.s.length - i);
      const n = p?.n ?? 1;
      if (p?.by.length && !p.by.some((c) => c.u === userId)) out.push({ at: [...p.newest, n], s: g.s.slice(i, i + n), ...(g.ins && { ins: g.ins }) });
      i += n;
    }
  }
  return out;
}
