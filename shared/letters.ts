import * as Y from 'yjs';
import type { Deletion, Mark, Run } from './tracking.js';
import { isMark, isSign, lastOf, valueOf, Walk, walkOf } from './walk.js';
export { isMark };

/**
 * The letters of a document as Yjs knows them. Each has a number of its own, also after it was deleted, and all of them
 * stand in one order that is the same for everybody. A suggested deletion says which letters it took out. So when two
 * people strike the same words at the same time, they are still the same words, and what comes back goes where it was.
 *
 * Yjs brings no letter back. It makes a new one. Which letter that was is written down beside the deletions, so that a
 * strike made at the same time by somebody who didn't know still means the same word.
 */
export type Stretch = [client: number, clock: number, length: number];
export type Id = [client: number, clock: number];
/** New letters and the ones they stand for. */
export type Row = [client: number, clock: number, length: number, wasClient: number, wasClock: number];
interface Again {
  was: Row[];
}
/**
 * Letters that should be back in the text as soon as nobody has them struck any more: one of several people gave them back,
 * or brought them back without knowing of the others. Two people can give the same letters back at the same moment, each
 * leaving it to the other, so it has to be written down.
 */
interface Left {
  left: { at: Stretch; s: string; ins?: Mark }[];
}
/** Letters that stay out, since somebody accepted that they are deleted. */
interface Took {
  took: Stretch[];
}
/** New words that somebody accepted, letter by letter. What the author typed into them at that moment nobody has accepted. */
interface Yes {
  yes: Stretch[];
}
/** Whether something in the map of deletions is no suggested deletion, but says something of letters. */
export const isNote = (key: string) => /^(again|left|took|yes)-/.test(key);

/**
 * Yjs takes out marks that it holds for needless whenever somebody else's change comes in. The end of a suggestion is one
 * of them when another one begins right there. If a word is typed between the two at the same moment, the mark of the first
 * spreads over it, and rejecting that suggestion then deletes the word. So here marks are only ever added.
 */
const proto = Y.Text.prototype as unknown as { _callObserver(tr: Y.Transaction, keys: Set<string | null>): void; keepsMarks?: true };
if (!proto.keepsMarks) {
  const call = proto._callObserver;
  proto.keepsMarks = true;
  proto._callObserver = function (tr, keys) {
    call.call(this, tr, keys);
    (tr as unknown as { _needFormattingCleanup: boolean })._needFormattingCleanup = false;
  };
}

export const sameMark = (a?: Mark, b?: Mark) => a?.id === b?.id && a?.u === b?.u;

export function joinStretches(a: Stretch[], b: Stretch[]): Stretch[] {
  const out = a.map((s): Stretch => [...s]);
  for (const s of b) {
    const last = out.at(-1);
    if (last && last[0] === s[0] && last[1] + last[2] === s[1]) last[2] += s[2];
    else out.push([...s]);
  }
  return out;
}

const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
/** Whether a run says of each of its letters which one it is. Those from before 0.3 don't. */
export const known = (r: Run) =>
  Array.isArray(r.at) &&
  r.at.every((s) => Array.isArray(s) && s.length === 3 && s.every(whole) && s[2] > 0) &&
  r.at.reduce((n, s) => n + s[2], 0) === r.s.length;

const from = ([client, clock]: Id, n: number): Id => [client, clock + n];
const sameId = (a: Id, b: Id) => a[0] === b[0] && a[1] === b[1];

/** The last in a sorted list that begins at `x` or before it, as a number in the list, or -1. */
export function lastAt<T>(list: T[], x: number, start: (t: T) => number): number {
  let [lo, hi] = [-1, list.length - 1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (start(list[mid]) <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
const clockOf = (x: { clock: number }) => x.clock;
/** Stretches of letters, none over another, to find the one that a letter is in. */
class Spans<T extends { clock: number; n: number }> {
  readonly by = new Map<number, T[]>();
  /** All letters that are in any of these stretches. */
  static over(list: { client: number; clock: number; n: number }[]) {
    const spans = new Spans<{ clock: number; n: number }>();
    for (const { client, clock, n } of [...list].sort((a, b) => a.client - b.client || a.clock - b.clock)) {
      const last = spans.by.get(client)?.at(-1);
      if (last && last.clock + last.n >= clock) last.n = Math.max(last.n, clock + n - last.clock);
      else spans.add(client, { clock, n });
    }
    return spans;
  }
  /** They come sorted by their clocks. */
  add(client: number, x: T) {
    const list = this.by.get(client);
    if (list) list.push(x);
    else this.by.set(client, [x]);
  }
  /** The stretch that a letter is in, and how many letters from there on are in the same one, or in none. */
  at([client, clock]: Id): { x?: T; off: number; n: number } {
    const list = this.by.get(client);
    if (!list) return { off: 0, n: Infinity };
    const i = lastAt(list, clock, clockOf);
    const x = list[i];
    if (x && clock < x.clock + x.n) return { x, off: clock - x.clock, n: x.clock + x.n - clock };
    return { off: 0, n: list[i + 1] ? list[i + 1].clock - clock : Infinity };
  }
}

interface Copy {
  clock: number;
  n: number;
  to: Id;
  /** The first letters that these go back to, piece by piece. */
  parts: { clock: number; n: number; root: Id }[] | null;
}
interface Group {
  clock: number;
  n: number;
  copies: Id[];
  /** By how far into it, since somebody can have written down thousands of copies of one letter. */
  ids: Map<number, Id[]>;
}
/** Where some letters stand that belong together. */
interface Place {
  /** How many of them do. */
  n: number;
  /** The newest of the letters that are the same one. It says where they stand. */
  newest: Id;
  rank: number;
  /** Where they are in the text. More than one is a mistake that `mend` puts right. */
  live: Id[];
  /** Somebody accepted them, so no suggestion has them any more. */
  yes: boolean;
}

/**
 * Which letters are the same one, by what is written down beside the deletions. Everything here takes time in step with the
 * number of letters that were brought back, whatever somebody wrote down.
 */
class Same {
  private copies = new Spans<Copy>();
  private groups = new Spans<Group>();
  /** Letters that a newer one stands for. */
  private older = new Spans<{ clock: number; n: number }>();
  /** Every row was about letters that are there. What was left out can come true later. */
  readonly full: boolean = true;

  constructor(doc: Y.Doc, rows: Row[]) {
    const there = (client: number, clock: number) => Y.getState(doc.store, client) >= clock;
    // What nobody has written yet is made up, or on its way.
    const all = rows.filter((r) => Array.isArray(r) && r.length === 5 && r.every(whole) && r[2] && there(r[0], r[1] + r[2]) && there(r[3], r[4] + r[2]));
    this.full = all.length === rows.length;
    if (!all.length) return;
    all.sort((a, b) => a[0] - b[0] || a[1] - b[1] || b[2] - a[2] || a[3] - b[3] || a[4] - b[4]);
    // A letter stands for one other at most.
    for (const [client, clock, n, wasClient, wasClock] of all) {
      const last = this.copies.by.get(client)?.at(-1);
      const skip = last ? Math.max(0, last.clock + last.n - clock) : 0;
      if (skip < n) this.copies.add(client, { clock: clock + skip, n: n - skip, to: [wasClient, wasClock + skip], parts: null });
    }
    this.older = Spans.over([...this.copies.by.values()].flatMap((l) => l.map(({ to, n }) => ({ client: to[0], clock: to[1], n }))));
    const found = new Map<number, { clock: number; n: number; id: Id }[]>();
    for (const [client, list] of this.copies.by)
      for (const c of list) {
        this.follow(c);
        for (const p of c.parts!) {
          const x = { clock: p.root[1], n: p.n, id: [client, p.clock] as Id };
          const row = found.get(p.root[0]);
          if (row) row.push(x);
          else found.set(p.root[0], [x]);
        }
      }
    for (const [client, list] of found) {
      const cuts = [...new Set(list.flatMap((x) => [x.clock, x.clock + x.n]))].sort((a, b) => a - b);
      const at = new Map(cuts.map((c, i) => [c, i]));
      const made: Id[][] = cuts.map(() => []);
      for (const x of list) for (let i = at.get(x.clock)!; cuts[i] < x.clock + x.n; i++) made[i].push(from(x.id, cuts[i] - x.clock));
      for (const [i, copies] of made.entries())
        if (copies.length) this.groups.add(client, { clock: cuts[i], n: cuts[i + 1] - cuts[i], copies, ids: new Map() });
    }
  }

  /** Finds the first letters that a stretch goes back to, step by step. */
  private follow(first: Copy) {
    const busy = new Set<Copy>();
    const todo = [first];
    while (todo.length) {
      const c = todo.at(-1)!;
      if (c.parts) {
        todo.pop();
        continue;
      }
      const seen = busy.has(c);
      busy.add(c);
      const parts: NonNullable<Copy['parts']> = [];
      let waits = false;
      for (let i = 0; i < c.n;) {
        const id = from(c.to, i);
        const { x, off, n } = this.copies.at(id);
        // Somebody can write down a circle. It ends where it began.
        if (x && !x.parts && !busy.has(x)) {
          todo.push(x);
          waits = true;
        }
        const k = x?.parts ? x.parts[lastAt(x.parts, x.clock + off, clockOf)] : undefined;
        const step = Math.min(c.n - i, k ? k.clock + k.n - x!.clock - off : n);
        parts.push({ clock: c.clock + i, n: step, root: k ? from(k.root, x!.clock + off - k.clock) : id });
        i += step;
      }
      if (waits && !seen) continue;
      c.parts = parts;
      todo.pop();
    }
  }

  /** The letters that are the same as this one, and for how many letters from there on that is so. */
  of(id: Id): { ids: Id[]; n: number; group?: Group; off: number } {
    const c = this.copies.at(id);
    let [root, n] = [id, c.n];
    if (c.x) {
      const k = c.x.parts![lastAt(c.x.parts!, id[1], clockOf)];
      [root, n] = [from(k.root, id[1] - k.clock), k.clock + k.n - id[1]];
    }
    const g = this.groups.at(root);
    n = Math.min(n, g.n);
    if (!g.x) return { ids: [root], n, off: 0 };
    let ids = g.x.ids.get(g.off);
    if (!ids) g.x.ids.set(g.off, (ids = [root, ...g.x.copies.map((x) => from(x, g.off))]));
    return { ids, n, group: g.x, off: g.off };
  }
  isOld = (id: Id) => !!this.older.at(id).x;
  /** All letters that were brought back, by the first one they go back to. */
  *all(): Generator<{ id: Id; n: number }> {
    for (const [client, list] of this.groups.by) for (const g of list) yield { id: [client, g.clock], n: g.n };
  }
}

/** Letters that stand together, with one mark. */
export interface Piece {
  rank: number;
  s: string;
  ins?: Mark;
  at: Stretch;
}
/** What one entry says of some letters. */
export interface Claim {
  key: string;
  /** The suggestion that the entry belongs to. */
  id: string;
  u: string;
  s: string;
  ins?: Mark;
}
/** Letters that one or more suggestions took out. */
export interface Gone extends Piece {
  by: Claim[];
  /** Where they stand in the text all the same, since somebody brought them back who didn't know of the suggestion. */
  live: Id[];
}
/** What is the case with a letter, and with how many behind it. */
export interface State {
  n: number;
  newest: Id;
  rank: number;
  live: Id[];
  /** The mark on it, where it is in the text. */
  ins?: Mark;
  by: Claim[];
  yes: boolean;
}

/** The suggestion that an entry belongs to. Up to one that was undone and done again, the key is its name. */
export const idOf = (key: string, d: Deletion) => (typeof d.id === 'string' ? d.id : key);
export const entriesOf = (doc: Y.Doc) =>
  [...doc.getMap<Deletion>('deletions').entries()].filter(
    ([key, d]) => Array.isArray(d?.runs) && d.runs.every((r) => typeof r?.s === 'string') && !/^(again|left)-/.test(key),
  );
const looked = new WeakSet<Y.Text>();
/** Whether anybody ever marked anything in this text. Yjs knows, except of what came before somebody asked for the text. */
export function hasMarks(text: Y.Text): boolean {
  const t = text as unknown as { _hasFormatting: boolean; _searchMarker: unknown[] | null };
  if (!t._hasFormatting && !looked.has(text)) {
    looked.add(text);
    for (let item = text._start; item && !t._hasFormatting; item = item.right) if (isSign(item)) t._hasFormatting = true;
    // As Yjs does it with a mark that comes in later. From a place that it remembers it doesn't know which mark is open there.
    if (t._hasFormatting) t._searchMarker = null;
  }
  return t._hasFormatting;
}

/** The letters of a document as they are now. It doesn't notice what changes later. */
export class Letters {
  /** What was taken out, in the order in which it stands. */
  readonly gone: Gone[] = [];
  /** Entries from before suggestions said which letters they took out. `adopt` changes that. */
  readonly strange: string[] = [];
  readonly walk: Walk;
  private places = new Map<Group, Map<number, Place | null>>();
  readonly length: number;
  /** Something is in the text that is no letter. */
  readonly foreign: boolean;
  private same: Same;
  private yes = new Spans<{ clock: number; n: number }>();
  /** Everything that was accepted is there. */
  private full = true;

  /** `notes` is what is written down of which letters are the same, and stays as long as nothing else is. */
  private static last = new WeakMap<Y.Doc, { now: Letters | null; notes: { same: Same; yes: Letters['yes'] } | null }>();
  /** `rows` are letters that only this window knows to be the same. The letters as they are now, without another walk through the text when nothing has changed since the last one. */
  static of(doc: Y.Doc, rows: Row[] = []): Letters {
    let last = Letters.last.get(doc);
    if (!last) {
      const made: { now: Letters | null; notes: null } = (last = { now: null, notes: null });
      Letters.last.set(doc, made);
      const map = doc.getMap('deletions') as never;
      const forget = (tr: Y.Transaction) => {
        made.now = null;
        if (tr.changed.has(map)) made.notes = null;
      };
      doc.on('beforeObserverCalls', forget);
      // Yjs joins pieces of text at the very end.
      doc.on('afterTransactionCleanup', forget);
    }
    const tr = doc._transaction;
    // In the middle of a change nothing is kept, and what there is counts only as long as that one has done nothing, not even
    // cut a piece of text in two. The same goes for a change that somebody made while they heard of another one.
    const busy = tr && (tr.changed.size || tr.deleteSet.clients.size || tr._mergeStructs.length);
    if (busy || doc._transactionCleanups.length > 1) return new Letters(doc, rows);
    if (rows.length) return new Letters(doc, rows, walkOf(doc));
    if (last.now) return last.now;
    const l = new Letters(doc, [], walkOf(doc), last.notes);
    last.notes = l.same.full && l.full ? { same: l.same, yes: l.yes } : null;
    return (last.now = l);
  }

  constructor(
    readonly doc: Y.Doc,
    more: Row[] = [],
    walk?: Walk,
    notes?: { same: Same; yes: Letters['yes'] } | null,
  ) {
    if (notes) [this.same, this.yes] = [notes.same, notes.yes];
    else {
      const rows = [...more];
      for (const [key, v] of doc.getMap<Partial<Again>>('deletions').entries())
        if (key.startsWith('again-') && Array.isArray(v?.was)) for (const r of v.was) rows.push(r);
      this.same = new Same(doc, rows);
      this.yes = this.roots('yes');
    }
    this.walk = walk ?? Walk.whole(doc.getText('content'));
    this.length = this.walk.length;
    this.foreign = this.walk.strangers > 0;
    this.claims();
  }

  /** Stretches that somebody wrote down, by the first letters that they go back to. `now` leaves out those that came back since. */
  private roots(prefix: 'yes' | 'took', now = false) {
    const all: { client: number; clock: number; n: number }[] = [];
    for (const [key, v] of this.doc.getMap<Partial<Yes & Took>>('deletions').entries()) {
      const list = key.startsWith(`${prefix}-`) ? v?.[prefix] : undefined;
      if (!Array.isArray(list)) continue;
      for (const at of list) {
        if (!Array.isArray(at) || !at.every(whole)) continue;
        if (Y.getState(this.doc.store, at[0]) < at[1] + at[2]) {
          this.full = false;
          continue;
        }
        for (let i = 0; i < at[2];) {
          const id: Id = [at[0], at[1] + i];
          const { ids, n } = this.same.of(id);
          const step = Math.min(n, at[2] - i);
          if (!now || !this.same.isOld(id)) all.push({ client: ids[0][0], clock: ids[0][1], n: step });
          i += step;
        }
      }
    }
    return Spans.over(all);
  }

  private claims() {
    const found: (Claim & { rank: number; n: number; newest: Id; live: Id[] })[] = [];
    for (const [key, d] of entriesOf(this.doc)) {
      if (!d.runs.every((r) => !r.s || known(r))) {
        this.strange.push(key);
        continue;
      }
      const [id, u] = [idOf(key, d), String(d.u)];
      for (const r of d.runs) {
        let done = 0;
        for (const [client, clock, n] of r.s ? r.at! : [])
          for (let i = 0; i < n;) {
            const p = this.place([client, clock + i]);
            const k = p ? Math.min(p.n, n - i) : 1;
            // Without a place the words are still on their way.
            if (p)
              found.push({
                key,
                id,
                u,
                s: r.s.slice(done, done + k),
                ins: isMark(r.ins) && !p.yes ? r.ins : undefined,
                rank: p.rank,
                n: k,
                newest: p.newest,
                live: p.live,
              });
            i += k;
            done += k;
          }
      }
    }
    this.sort(found);
  }
  /** Cuts where any of them begins or ends, so that each piece is the same letters for all that took it. */
  private sort(found: (Claim & { rank: number; n: number; newest: Id; live: Id[] })[]) {
    const cuts = [...new Set(found.flatMap((f) => [f.rank, f.rank + f.n]))].sort((a, b) => a - b);
    const at = new Map(cuts.map((c, i) => [c, i]));
    const pieces: Gone[] = [];
    for (const f of found.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)))
      for (let i = at.get(f.rank)!; cuts[i] < f.rank + f.n; i++) {
        const [a, b] = [cuts[i] - f.rank, cuts[i + 1] - f.rank];
        const claim: Claim = { key: f.key, id: f.id, u: f.u, s: f.s.slice(a, b), ins: f.ins };
        const g = pieces[i];
        if (!g) pieces[i] = { rank: cuts[i], s: claim.s, ins: f.ins, at: [...from(f.newest, a), b - a], live: f.live.map((l) => from(l, a)), by: [claim] };
        else if (g.by.at(-1)!.key !== f.key) g.by.push(claim);
      }
    for (const g of pieces) if (g) this.gone.push(g);
  }

  private find([client, clock]: Id): { item: Y.Item; rank: number } | null {
    if (Y.getState(this.doc.store, client) <= clock) return null;
    const item = Y.getItem(this.doc.store, Y.createID(client, clock)) as Y.Item | Y.GC;
    const line = item instanceof Y.Item && item.parent === this.doc.getText('content') ? this.walk.lineOf(item) : -1;
    return line < 0 ? null : { item: item as Y.Item, rank: this.walk.ranks[line] + clock - item.id.clock };
  }
  private place(id: Id): Place | null {
    const { ids, group, off, ...same } = this.same.of(id);
    let places = group && this.places.get(group);
    if (group && !places) this.places.set(group, (places = new Map()));
    const seen = places?.get(off);
    if (seen !== undefined) return seen && { ...seen, n: Math.min(seen.n, same.n) };
    const yes = this.yes.at(ids[0]);
    let n = Math.min(same.n, yes.n);
    const live: Id[] = [];
    let best: { id: Id; rank: number; old: boolean } | null = null;
    for (const x of ids) {
      const p = this.find(x);
      if (!p) continue;
      n = Math.min(n, p.item.length - (x[1] - p.item.id.clock));
      if (!p.item.deleted) live.push(x);
      const { rank } = p;
      const old = this.same.isOld(x);
      if (!best || (best.old && !old) || (best.old === old && rank > best.rank)) best = { id: x, rank, old };
    }
    const place: Place | null = best && { n, newest: best.id, rank: best.rank, live, yes: !!yes.x };
    places?.set(off, place);
    return place;
  }

  /** What is the case with a letter that somebody knew, and with those behind it, `most` at most. Null while it is on its way. */
  state(id: Id, most = Infinity): State | null {
    const p = this.place(id);
    if (!p) return null;
    let n = Math.min(p.n, most);
    const i = lastAt(this.gone, p.rank, (g) => g.rank);
    const g = this.gone[i];
    const struck = g && p.rank < g.rank + g.s.length;
    n = Math.min(n, struck ? g.rank + g.s.length - p.rank : this.gone[i + 1] ? this.gone[i + 1].rank - p.rank : Infinity);
    const off = struck ? p.rank - g.rank : 0;
    return {
      ...p,
      n,
      ...(p.live.length && !p.yes && { ins: this.markOf(p.live[0]) }),
      by: struck ? g.by.map((c) => (off || n < c.s.length ? { ...c, s: c.s.slice(off, off + n) } : c)) : [],
    };
  }

  /**
   * Letters that are in the text more than once, without the last copy. Letters that come back together stand behind the last
   * of them. So the last copy of each is the one that stands in its order among the others.
   */
  twice(): Stretch[] {
    const out: Stretch[] = [];
    for (const x of this.same.all())
      for (let i = 0; i < x.n;) {
        const p = this.place(from(x.id, i));
        const n = Math.min(p?.n ?? 1, x.n - i);
        if (p && p.live.length > 1) {
          const last = p.live.reduce((a, b) => (this.rankOf(a) > this.rankOf(b) ? a : b));
          for (const l of p.live) if (l !== last) out.push([...l, n]);
        }
        i += n;
      }
    return out;
  }

  private *left(): Generator<Left['left'][number]> {
    for (const [key, v] of this.doc.getMap<Partial<Left>>('deletions').entries())
      if (key.startsWith('left-') && Array.isArray(v?.left))
        for (const x of v.left) if (typeof x?.s === 'string' && x.s && known({ s: x.s, at: [x.at] })) yield x;
  }
  /** Letters that should be back in the text, and are not there yet. */
  owed(): Piece[] {
    const out = new Map<number, Piece>();
    let took: Spans<{ clock: number; n: number }> | null = null;
    for (const x of this.left())
      for (let i = 0; i < x.at[2];) {
        const at: Id = [x.at[0], x.at[1] + i];
        const p = this.state(at, x.at[2] - i);
        let n = p?.n ?? 1;
        // One that came back since then has a newer letter.
        if (p && !p.live.length && !p.by.length && !this.same.isOld(at)) {
          const t = (took ??= this.roots('took', true)).at(this.same.of(at).ids[0]);
          n = Math.min(n, t.n);
          const ins = isMark(x.ins) && !p.yes ? x.ins : undefined;
          // One letter at a time, where two of them say it with other ends.
          if (!t.x) for (let k = 0; k < n; k++) out.set(p.rank + k, { rank: p.rank + k, s: x.s[i + k], ins, at: [...from(p.newest, k), 1] });
        }
        i += n;
      }
    return [...out.values()].sort((a, b) => a.rank - b.rank);
  }
  /** What was written down of letters that are in the text by now, and that nobody has struck, and what is left of it. */
  over(): [string, Left | Took | null][] {
    const out: [string, Left | Took | null][] = [];
    for (const [key, v] of this.doc.getMap<Partial<Left & Took>>('deletions').entries()) {
      const left = key.startsWith('left-') && Array.isArray(v?.left) ? v.left : null;
      const took = key.startsWith('took-') && Array.isArray(v?.took) ? v.took : null;
      const stay: Left['left'] = [];
      let less = false;
      for (const x of left ?? took?.map((at) => ({ at, s: '' })) ?? []) {
        if (!Array.isArray(x?.at) || !x.at.every(whole) || typeof x.s !== 'string') continue;
        for (let i = 0; i < x.at[2];) {
          const p = this.state([x.at[0], x.at[1] + i], x.at[2] - i);
          const n = p?.n ?? x.at[2] - i;
          if (p?.live.length && !p.by.length) less = true;
          else {
            const last = stay.at(-1);
            const at: Stretch = [x.at[0], x.at[1] + i, n];
            if (i && last && last.at[1] + last.at[2] === at[1]) [last.at[2], last.s] = [last.at[2] + n, last.s + x.s.slice(i, i + n)];
            else stay.push({ ...x, at, s: x.s.slice(i, i + n) });
          }
          i += n;
        }
      }
      if (less) out.push([key, !stay.length ? null : left ? { left: stay } : { took: stay.map((x) => x.at) }]);
    }
    return out;
  }

  /**
   * Letters whose place is not where they are in the text. Somebody brought them back together with others, and somebody else
   * alone, and the first took them out again. Their place is with the others, or the words are in the wrong order.
   */
  astray(): { piece: Piece; live: Id }[] {
    const out: { piece: Piece; live: Id }[] = [];
    for (const x of this.same.all())
      for (let i = 0; i < x.n;) {
        const p = this.state(from(x.id, i), x.n - i);
        const n = p?.n ?? 1;
        if (p?.live.length === 1 && !p.by.length && !sameId(p.live[0], p.newest)) {
          // Every one of them, also with nothing in between. Its neighbours may be going too.
          const at = this.indexOf(this.rankOf(p.live[0]));
          const [{ s, ins }] = this.text(at, at + n);
          if (s.length === n) out.push({ piece: { rank: p.rank, s, ins, at: [...p.newest, n] }, live: p.live[0] });
        }
        i += n;
      }
    return out;
  }

  /** Every letter that is the same as this one, and this one. The first is the one that all of them go back to. */
  copies = (id: Id): Id[] => this.same.of(id).ids;
  /** Whether this very letter is in the text, and no copy of it. */
  has = (id: Id): boolean => this.find(id)?.item.deleted === false;
  rankOf(id: Id): number {
    return this.find(id)?.rank ?? -1;
  }
  markOf(id: Id): Mark | undefined {
    const rank = this.rankOf(id);
    return this.walk.marks[lastOf(this.walk.signs, rank)];
  }
  /** The mark on a letter, in the text or not, and how many behind it could have the same. */
  mark(id: Id, ins = this.markOf(id)): { ins?: Mark; n: number } {
    const { ids, n } = this.same.of(id);
    const yes = this.yes.at(ids[0]);
    return { ...(!yes.x && { ins }), n: Math.min(n, yes.n) };
  }
  /** How many letters of the text stand before this rank. */
  indexOf(rank: number): number {
    const { items, ranks, starts } = this.walk;
    const i = lastOf(ranks, rank);
    if (i < 0) return 0;
    return starts[i] + (!items[i].deleted && items[i].countable ? Math.min(rank - ranks[i], items[i].length) : 0);
  }

  private joined: Run[] | null = null;
  /** The whole text, cut only where the mark changes. */
  runs(): Run[] {
    if (this.joined) return this.joined;
    const out: Run[] = [];
    let parts: string[] = [];
    let ins: Mark | undefined;
    const end = () => {
      if (parts.length) out.push({ s: parts.join(''), ...(ins && { ins }) });
      parts = [];
    };
    const add = (s: string, mark?: Mark) => {
      if (!sameMark(mark, ins)) end();
      if (!parts.length) ins = mark;
      parts.push(s);
    };
    const { items, ranks, signs, marks } = this.walk;
    for (let [i, k] = [0, -1]; i < items.length; i++) {
      const { deleted, content, id } = items[i];
      while (signs[k + 1] <= ranks[i]) k++;
      if (deleted || !(content instanceof Y.ContentString)) continue;
      const mark = marks[k];
      if (!mark || !this.yes.by.size) add(content.str, mark);
      else
        for (let a = 0; a < content.str.length;) {
          const m = this.mark([id.client, id.clock + a], mark);
          add(content.str.slice(a, a + m.n), m.ins);
          a += m.n;
        }
    }
    end();
    return (this.joined = out);
  }

  /** The text between two places in it. */
  text(a = 0, b = this.length): Piece[] {
    const out: Piece[] = [];
    if (a >= b) return out;
    // Several that are gone can begin at one place.
    const { items, ranks, starts, signs, marks } = this.walk;
    let i = Math.max(0, lastOf(starts, a));
    let k = lastOf(signs, ranks[i] ?? 0);
    for (; i < items.length; i++) {
      const [item, rank, index] = [items[i], ranks[i], starts[i]];
      if (index >= b) break;
      while (signs[k + 1] <= rank) k++;
      if (item.deleted || !item.countable || !(item.content instanceof Y.ContentString)) continue;
      const [x, y] = [Math.max(0, a - index), Math.min(item.length, b - index)];
      const ins = marks[k];
      for (let i = x; i < y;) {
        const at: Id = [item.id.client, item.id.clock + i];
        // Where nothing is marked nothing was accepted.
        const same = ins && this.yes.by.size ? this.same.of(at) : null;
        const yes = same ? this.yes.at(same.ids[0]) : null;
        const n = Math.min(y - i, same?.n ?? Infinity, yes?.n ?? Infinity);
        out.push({ rank: rank + i, s: item.content.str.slice(i, i + n), ins: yes?.x ? undefined : ins, at: [...at, n] });
        i += n;
      }
    }
    return out;
  }
  /** The words in the text that somebody has suggested. */
  *by(userId: string): Generator<Piece> {
    const { signs, marks } = this.walk;
    for (const [k, m] of marks.entries())
      if (m?.u === userId)
        for (const p of this.text(this.indexOf(signs[k]), k + 1 < signs.length ? this.indexOf(signs[k + 1]) : this.length)) if (p.ins) yield p;
  }
  /** The letter at a place in the text. */
  at = (index: number): Piece | undefined => (index < 0 ? undefined : this.text(index, index + 1)[0]);

  /** The last of the letters that are struck between the letter before this place in the text and the one behind it. */
  before(index: number): Id | null {
    // They are sorted, and so are their places.
    let [lo, hi] = [-1, this.gone.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.indexOf(this.gone[mid].rank) <= index) lo = mid;
      else hi = mid - 1;
    }
    for (let g; (g = this.gone[lo]) && this.indexOf(g.rank) === index; lo--) if (!g.live.length) return [g.at[0], g.at[1] + g.at[2] - 1];
    return null;
  }
}

/** Yjs remembers where it was last, and that place may be another one now. */
function forgetPlaces(text: Y.Text) {
  const seen = (text as unknown as { _searchMarker: unknown[] | null })._searchMarker;
  if (seen) seen.length = 0;
}

/** Takes letters out of the text, and nothing else. The marks around them stay for the words that somebody types there. */
export function erase(doc: Y.Doc, list: Stretch[]): void {
  if (!list.length) return;
  doc.transact((tr) => {
    for (const [client, clock, n] of list)
      for (let i = 0; i < n;) {
        const item = Y.getItemCleanStart(tr, Y.createID(client, clock + i));
        if (!(item instanceof Y.Item)) break;
        if (item.length > n - i) Y.getItemCleanEnd(tr, doc.store, Y.createID(client, clock + n - 1));
        i += item.length;
        if (!item.deleted) item.delete(tr);
      }
    forgetPlaces(doc.getText('content'));
  });
}

/** The mark that is open behind an item. */
function openAt(text: Y.Text, item: Y.Item | null): Mark | undefined {
  if (!hasMarks(text)) return undefined;
  while (item && !isSign(item)) item = item.left;
  return item ? valueOf(item) : undefined;
}

/** Puts something right behind a letter, or first of all, also when that letter is gone. */
function add(doc: Y.Doc, tr: Y.Transaction, left: Y.ID | null, content: Y.ContentString | Y.ContentFormat): Y.Item {
  const text = doc.getText('content');
  const before = left && Y.getItemCleanEnd(tr, doc.store, left);
  const next = before ? before.right : text._start;
  const id = Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID));
  const item = new Y.Item(id, null, left, null, next && next.id, text, null, content as never);
  item.getMissing(tr, doc.store);
  item.integrate(tr, 0);
  return item;
}
const sign = (ins?: Mark) => new Y.ContentFormat('ins', (ins ?? null) as never);

/** Puts words right behind a letter, with exactly this mark. What stands behind them keeps the one it has. `quiet` leaves marks alone, for words that go at once. */
export function putBehind(doc: Y.Doc, behind: Id | null, s: string, want: Mark | undefined, quiet = false): Id {
  const text = doc.getText('content');
  return doc.transact((tr) => {
    let left = behind && Y.createID(...behind);
    const before = left && Y.getItemCleanEnd(tr, doc.store, left);
    let open = openAt(text, before);
    // Where a suggestion ends or begins right here, the words go on the side where they belong.
    if (quiet) open = want;
    if (!sameMark(open, want))
      for (let item = before ? before.right : text._start; item && isSign(item); item = item.right)
        if (sameMark(valueOf(item), want)) {
          [left, open] = [item.id, want];
          break;
        }
    const other = !sameMark(open, want);
    if (other) left = add(doc, tr, left, sign(want)).id;
    const words = add(doc, tr, left, new Y.ContentString(s));
    const made: Id = [words.id.client, words.id.clock];
    if (other) add(doc, tr, words.lastId, sign(open));
    forgetPlaces(text);
    return made;
  });
}

/** Which words stopped to be suggested, or began to be, for the way back. */
export const MARKED = 'marked';
export interface Marked {
  at: Stretch;
  was?: Mark;
  now?: Mark;
}
/** Gives letters that are in the text another mark, or none. */
export function remark(doc: Y.Doc, list: Stretch[], want: Mark | undefined): void {
  if (!list.length) return;
  const text = doc.getText('content');
  doc.transact((tr) => {
    let ends: Y.Item | null = null;
    for (const [client, clock, n] of list)
      for (let i = 0; i < n;) {
        const item = Y.getItemCleanStart(tr, Y.createID(client, clock + i));
        if (!(item instanceof Y.Item)) break;
        if (item.length > n - i) Y.getItemCleanEnd(tr, doc.store, Y.createID(client, clock + n - 1));
        i += item.length;
        const open = openAt(text, item);
        if (item.deleted || sameMark(open, want)) continue;
        // Behind a piece that has just got the same mark, it goes on.
        const before = item.left;
        if (before && before === ends && sameMark(valueOf(before), open)) before.delete(tr);
        else add(doc, tr, before && before.lastId, sign(want));
        ends = add(doc, tr, item.lastId, sign(open));
      }
    forgetPlaces(text);
  });
}

/** A name that nobody else can take, for something written beside the deletions. */
const fresh = (doc: Y.Doc) => `${doc.clientID.toString(36)}-${Y.getState(doc.store, doc.clientID).toString(36)}`;

/** Writes down that some new letters are old ones. */
export function noteAgain(doc: Y.Doc, rows: Row[]): void {
  const was: Row[] = [];
  for (const [client, clock, n, wasClient, wasClock] of rows) {
    const last = was.at(-1);
    const goesOn = last && last[0] === client && last[1] + last[2] === clock && last[3] === wasClient && last[4] + last[2] === wasClock;
    if (goesOn) last[2] += n;
    else was.push([client, clock, n, wasClient, wasClock]);
  }
  if (was.length) doc.getMap<unknown>('deletions').set(`again-${fresh(doc)}`, { was } satisfies Again);
}
/** Writes down that some letters come back once nobody has them struck any more. */
export function noteLeft(doc: Y.Doc, left: Left['left']): void {
  if (left.length) doc.getMap<unknown>('deletions').set(`left-${fresh(doc)}`, { left } satisfies Left);
}
/** Writes down that some letters stay out of the text. */
export function noteTook(doc: Y.Doc, took: Stretch[]): void {
  if (took.length) doc.getMap<unknown>('deletions').set(`took-${fresh(doc)}`, { took: joinStretches([], took) } satisfies Took);
}
/** Takes letters out of what was written down before. `which` says of a letter whether it goes. */
function forget(doc: Y.Doc, prefix: 'yes' | 'took', which: (id: Id) => boolean, own: boolean): void {
  const map = doc.getMap<Partial<Yes & Took>>('deletions');
  const made = (map as unknown as { _map: Map<string, Y.Item> })._map;
  for (const [key, v] of [...map.entries()]) {
    if (!key.startsWith(`${prefix}-`) || !Array.isArray(v?.[prefix]) || (own && made.get(key)?.id.client !== doc.clientID)) continue;
    const stay: Stretch[] = [];
    let less = false;
    for (const [c, k, n] of v[prefix])
      for (let i = 0; i < n; i++) {
        const last = stay.at(-1);
        if (which([c, k + i])) less = true;
        else if (last && last[0] === c && last[1] + last[2] === k + i) last[2]++;
        else stay.push([c, k + i, 1]);
      }
    if (stay.length && less) map.set(key, { [prefix]: stay });
    else if (less) map.delete(key);
  }
}
/** Takes back that this window accepted a deletion. */
export function forgetTook(doc: Y.Doc, l: Letters, list: Stretch[]): void {
  const roots = new Set(list.flatMap(([c, k, n]) => Array.from({ length: n }, (_, i) => String(l.copies([c, k + i])[0]))));
  forget(doc, 'took', (id) => roots.has(String(l.copies(id)[0])), true);
}

/** Puts letters back into the text, each where it was. */
export function putBack(doc: Y.Doc, list: Piece[]): void {
  if (!list.length) return;
  const back = [...list].sort((a, b) => a.rank - b.rank);
  doc.transact(() => {
    const was: Row[] = [];
    for (let i = 0; i < back.length;) {
      let j = i + 1;
      while (back[j] && back[j].rank === back[j - 1].rank + back[j - 1].s.length && sameMark(back[j].ins, back[i].ins)) j++;
      const row = back.slice(i, j);
      const [client, clock, n] = row.at(-1)!.at;
      let [to, at] = putBehind(doc, [client, clock + n - 1], row.map((g) => g.s).join(''), row[0].ins);
      for (const s of row.reduce((all: Stretch[], g) => joinStretches(all, [g.at]), [])) {
        was.push([to, at, s[2], s[0], s[1]]);
        at += s[2];
      }
      i = j;
    }
    noteAgain(doc, was);
  });
}

/** Accepts new words, these letters and no others. */
export function accept(doc: Y.Doc, list: Piece[]): void {
  if (!list.length) return;
  doc.transact((tr) => {
    const done: Marked[] = tr.meta.get(MARKED) ?? [];
    tr.meta.set(MARKED, done);
    for (const { at, ins } of list) done.push({ at, was: ins });
    doc.getMap<unknown>('deletions').set(`yes-${fresh(doc)}`, { yes: list.reduce((all: Stretch[], p) => joinStretches(all, [p.at]), []) } satisfies Yes);
  });
}
/** Takes back that this window accepted new words. They are suggested again, unless somebody else has accepted them too. */
export function suggestAgain(doc: Y.Doc, l: Letters, list: { at: Stretch; ins?: Mark }[]): void {
  if (!list.length) return;
  const roots = new Set(list.flatMap(({ at: [c, k, n] }) => Array.from({ length: n }, (_, i) => String(l.copies([c, k + i])[0]))));
  doc.transact((tr) => {
    forget(doc, 'yes', (id) => roots.has(String(l.copies(id)[0])), true);
    const done: Marked[] = tr.meta.get(MARKED) ?? [];
    tr.meta.set(MARKED, done);
    for (const { at, ins } of list) {
      done.push({ at, now: ins });
      // Words that were struck and came back since have no mark of their own any more.
      remark(doc, [at], ins);
    }
  });
}

/**
 * Takes out what should not be in the text: words that somebody brought back while somebody else struck them, and all but
 * one of the copies when several people brought the same words back. And it brings back what each left to the other.
 * Everybody who does this does the same.
 */
export function mend(doc: Y.Doc, origin: unknown): void {
  if (![...doc.getMap<unknown>('deletions').keys()].some((k) => /^(again|left)-/.test(k))) return;
  let l = Letters.of(doc);
  // Whatever was said of letters that are in the text now is over. Said of one copy, it would come true once another one goes.
  const over = l.over();
  if (over.length) {
    doc.transact(() => {
      const map = doc.getMap<unknown>('deletions');
      for (const [key, v] of over) v ? map.set(key, v) : map.delete(key);
    }, origin);
    l = Letters.of(doc);
  }
  const owed = l.owed();
  if (owed.length) {
    doc.transact(() => putBack(doc, owed), origin);
    l = Letters.of(doc);
  }
  const struck = l.gone.filter((g) => g.live.length);
  const out: Stretch[] = [...struck.flatMap((g) => g.live.map((id): Stretch => [...id, g.s.length])), ...l.twice()];
  if (out.length) {
    doc.transact(() => {
      erase(doc, out);
      // Whoever brought them back doesn't do it again. So they come back once those who have them struck now give them back.
      noteLeft(
        doc,
        struck.map((g) => ({ at: g.at, s: g.s, ...(g.ins && { ins: g.ins }) })),
      );
    }, origin);
    l = Letters.of(doc);
  }
  const astray = l.astray();
  if (!astray.length) return;
  doc.transact(() => {
    putBack(
      doc,
      astray.map((x) => x.piece),
    );
    erase(
      doc,
      astray.map((x): Stretch => [...x.live, x.piece.s.length]),
    );
  }, origin);
}
