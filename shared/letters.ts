import * as Y from 'yjs';
import { takeOut } from './textdiff.js';
import type { Deletion, Mark, Run } from './tracking.js';

/**
 * The letters of a document as Yjs knows them. Each has a number of its own, also after it was deleted, and all of them
 * stand in one order that is the same for everybody. A suggested deletion says which letters it took out. So when two
 * people strike the same words at the same time, they are still the same words, and what comes back goes where it was.
 *
 * Yjs brings no letter back. It makes a new one. Which letter that was is written down beside the deletions, so that a
 * strike made at the same time by somebody who didn't know still means the same word.
 */
export type Stretch = [client: number, clock: number, length: number];
/**
 * Letters that a suggestion gave back while others still had them struck. Two people can do that at the same moment, each
 * leaving it to the other. So it is written down, and once all of them have, the letters come back.
 */
interface Left {
  left: { at: Stretch; s: string; ins?: Mark; by: string[] }[];
}
/** New letters and the ones they stand for. */
interface Again {
  was: [client: number, clock: number, length: number, wasClient: number, wasClock: number][];
}

/** A mark as this program writes it. Whoever may write can put anything there, and what is none counts as plain text. */
export const isMark = (m: unknown): m is Mark => !!m && typeof (m as Mark).id === 'string' && typeof (m as Mark).u === 'string';

export function joinStretches(a: Stretch[], b: Stretch[]): Stretch[] {
  const out = a.map((s): Stretch => [...s]);
  for (const s of b) {
    const last = out.at(-1);
    if (last && last[0] === s[0] && last[1] + last[2] === s[1]) last[2] += s[2];
    else out.push([...s]);
  }
  return out;
}
export function cutStretches(list: Stretch[], from: number, to: number): Stretch[] {
  const out: Stretch[] = [];
  let i = 0;
  for (const [client, clock, n] of list) {
    const a = Math.max(from, i);
    const b = Math.min(to, i + n);
    if (a < b) out.push([client, clock + a - i, b - a]);
    i += n;
  }
  return out;
}

const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
/** Whether a run says of each of its letters which one it is. Those from before 0.3 don't. */
const known = (r: Run) =>
  Array.isArray(r.at) && r.at.every((s) => Array.isArray(s) && s.length === 3 && s.every(whole)) && r.at.reduce((n, s) => n + s[2], 0) === r.s.length;

export type Id = [client: number, clock: number];
interface Line {
  item: Y.Item;
  rank: number;
  /** How many letters are in the text before it. */
  index: number;
}
/** Letters in the text, with one mark. */
export interface Piece {
  rank: number;
  s: string;
  ins?: Mark;
  at: Stretch[];
}
/** Letters that one or more suggestions took out. */
export interface Gone extends Piece {
  /** Every suggestion that did, with the words it says these are. */
  by: { id: string; s: string; ins?: Mark }[];
  /** Where they stand in the text all the same, since somebody brought them back who didn't know of the suggestion. */
  live: Id[];
}

/** Stretches of letters, to find those that a letter is in. */
export class Spans<T extends { from: Id; n: number }> {
  private by = new Map<number, { list: T[]; ends: number[] }>();
  constructor(all: T[]) {
    for (const x of all) {
      const c = this.by.get(x.from[0]);
      if (c) c.list.push(x);
      else this.by.set(x.from[0], { list: [x], ends: [] });
    }
    for (const c of this.by.values()) {
      c.list.sort((x, y) => x.from[1] - y.from[1]);
      let end = 0;
      c.ends = c.list.map((x) => (end = Math.max(end, x.from[1] + x.n)));
    }
  }
  /** Those that a letter is in, and how many letters from there on are in the same ones. */
  at([client, clock]: Id): { list: T[]; n: number } {
    const c = this.by.get(client);
    if (!c) return { list: [], n: Infinity };
    let [lo, hi] = [-1, c.list.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c.list[mid].from[1] <= clock) lo = mid;
      else hi = mid - 1;
    }
    let n = lo + 1 < c.list.length ? c.list[lo + 1].from[1] - clock : Infinity;
    const list: T[] = [];
    for (let i = lo; i >= 0 && c.ends[i] > clock; i--) {
      const left = c.list[i].from[1] + c.list[i].n - clock;
      if (left > 0) (list.push(c.list[i]), (n = Math.min(n, left)));
    }
    return { list, n };
  }
}
const from = ([client, clock]: Id, n: number): Id => [client, clock + n];

/** Which letters are the same one, by what is written down beside the deletions. */
class Same {
  readonly size: number;
  private older: Spans<{ from: Id; n: number; to: Id }>;
  private newer: Spans<{ from: Id; n: number; to: Id }>;
  /** For each letter that never stood for another one, all that stand for it. */
  readonly copies: { from: Id; n: number; to: Id }[] = [];
  private stands: Spans<{ from: Id; n: number; to: Id }>;

  constructor(doc: Y.Doc, map: Y.Map<unknown>) {
    const there = ([client, clock]: Id, n: number) => Y.getState(doc.store, client) >= clock + n;
    const rows: { from: Id; n: number; to: Id }[] = [];
    map.forEach((v) => {
      const was = (v as Partial<Again> | undefined)?.was;
      if (!Array.isArray(was)) return;
      for (const row of was) {
        if (!Array.isArray(row) || row.length !== 5 || !row.every(whole) || !row[2]) continue;
        const x = { from: [row[0], row[1]] as Id, n: row[2], to: [row[3], row[4]] as Id };
        // What nobody has written yet is made up, or on its way.
        if (there(x.from, x.n) && there(x.to, x.n)) rows.push(x);
      }
    });
    this.size = rows.length;
    this.older = new Spans(rows);
    this.newer = new Spans(rows.map(({ from, n, to }) => ({ from: to, n, to: from })));
    for (const x of rows)
      for (let i = 0; i < x.n;) {
        const root = this.root(from(x.from, i));
        const n = Math.min(root.n, x.n - i);
        this.copies.push({ from: root.id, n, to: from(x.from, i) });
        i += n;
      }
    this.stands = new Spans(this.copies);
  }

  /** The first letter that this one goes back to, and for how many letters from there on that is so. */
  private root(id: Id): { id: Id; n: number } {
    let n = Infinity;
    // Somebody can write down a circle, and that must come to an end too.
    for (let k = 0; k < 1000; k++) {
      const at = this.older.at(id);
      n = Math.min(n, at.n);
      const up = at.list[0];
      if (!up) break;
      id = from(up.to, id[1] - up.from[1]);
    }
    return { id, n };
  }
  /** Whether a newer letter stands for this one. */
  isOld = (id: Id) => this.newer.at(id).list.length > 0;

  /** Every letter that is the same as this one, and this one, and for how many letters from there on that is so. */
  run(id: Id): { ids: Id[]; n: number } {
    if (!this.size) return { ids: [id], n: Infinity };
    const root = this.root(id);
    const { list, n } = this.stands.at(root.id);
    return { ids: [root.id, ...list.map((x) => from(x.to, root.id[1] - x.from[1]))], n: Math.min(root.n, n) };
  }
  all = (client: number, clock: number): Id[] => this.run([client, clock]).ids;
}

export class Letters {
  /** What was taken out, in the order in which it stands. */
  readonly gone: Gone[] = [];
  private lines: Line[] = [];
  private places = new Map<Y.Item, Line>();
  private marks: { rank: number; ins?: Mark }[] = [];
  private length = 0;

  /** Null when a suggestion is there from before suggestions said which letters they took out. */
  static of(doc: Y.Doc): Letters | null {
    const map = doc.getMap<Deletion>('deletions');
    const l = new Letters(doc, new Same(doc, map as Y.Map<unknown>));
    return l.claims(map) ? l : null;
  }

  private constructor(
    private doc: Y.Doc,
    readonly same: Same,
  ) {
    let rank = 0;
    for (let item = doc.getText('content')._start; item; item = item.right) {
      const line = { item, rank, index: this.length };
      this.lines.push(line);
      this.places.set(item, line);
      if (!item.deleted) {
        if (item.countable) this.length += item.length;
        else if (item.content instanceof Y.ContentFormat && item.content.key === 'ins')
          this.marks.push({ rank, ins: isMark(item.content.value) ? item.content.value : undefined });
      }
      rank += item.length;
    }
  }

  private claims(map: Y.Map<Deletion>): boolean {
    const found: (Omit<Gone, 'by'> & { by: string })[] = [];
    let old = false;
    map.forEach((del, by) => {
      if (old || !Array.isArray(del?.runs)) return;
      for (const r of del.runs) {
        if (typeof r?.s !== 'string') return void (old = true);
        if (!r.s) continue;
        if (!known(r)) return void (old = true);
        let done = 0;
        for (const [client, clock, n] of r.at!)
          for (let i = 0; i < n;) {
            const p = this.place(client, clock + i, n - i);
            if (!p) return void (old = true);
            found.push({
              by,
              s: r.s.slice(done, done + p.length),
              ins: isMark(r.ins) ? r.ins : undefined,
              rank: p.rank,
              at: [[...p.id, p.length]],
              live: p.live,
            });
            i += p.length;
            done += p.length;
          }
      }
    });
    if (old) return false;
    // Cut where any of them begins or ends, so that each piece is the same letters for all that took it.
    const cuts = [...new Set(found.flatMap((f) => [f.rank, f.rank + f.s.length]))].sort((a, b) => a - b);
    const at = new Map(cuts.map((c, i) => [c, i]));
    const pieces = new Map<number, Gone>();
    for (const f of found.sort((a, b) => (a.by < b.by ? -1 : a.by > b.by ? 1 : 0)))
      for (let i = at.get(f.rank)!; cuts[i] < f.rank + f.s.length; i++) {
        const [from, to] = [cuts[i] - f.rank, cuts[i + 1] - f.rank];
        const s = f.s.slice(from, to);
        const by = { id: f.by, s, ins: f.ins };
        const known = pieces.get(cuts[i]);
        if (!known)
          pieces.set(cuts[i], { rank: cuts[i], s, ins: f.ins, at: cutStretches(f.at, from, to), live: f.live.map(([c, k]): Id => [c, k + from]), by: [by] });
        else if (!known.by.some((b) => b.id === f.by)) known.by.push(by);
      }
    this.gone.push(...[...pieces.values()].sort((a, b) => a.rank - b.rank));
    return true;
  }

  private find([client, clock]: Id): { line: Line; off: number } | null {
    if (Y.getState(this.doc.store, client) <= clock) return null;
    const item = Y.getItem(this.doc.store, Y.createID(client, clock));
    const line = item instanceof Y.Item ? this.places.get(item) : undefined;
    return line ? { line, off: clock - line.item.id.clock } : null;
  }
  /** Where some letters stand that belong together, how many of them do, and where they are in the text all the same. */
  private place(client: number, clock: number, most: number): { id: Id; rank: number; length: number; live: Id[] } | null {
    if (!this.find([client, clock])) return null;
    const same = this.same.run([client, clock]);
    let n = Math.min(most, same.n);
    // The newest of the same letters says where they stand now: those that came back together are together.
    const live: Id[] = [];
    let best: { id: Id; rank: number } | null = null;
    for (const id of same.ids) {
      const p = this.find(id);
      if (!p) continue;
      n = Math.min(n, p.line.item.length - p.off);
      if (!p.line.item.deleted) live.push(id);
      if (!best || p.line.rank + p.off > best.rank) best = { id, rank: p.line.rank + p.off };
    }
    return best && { ...best, length: n, live };
  }

  /** Letters that are in the text more than once, without the last copy. That one stands in its order among the others that came back. */
  twice(): Id[] {
    const out: Id[] = [];
    const seen = new Set<string>();
    for (const x of this.same.copies)
      for (let i = 0; i < x.n;) {
        const id = from(x.from, i);
        const p = this.place(...id, x.n - i);
        const n = p?.length ?? 1;
        if (p && p.live.length > 1 && !seen.has(String(id))) {
          seen.add(String(id));
          const there = p.live.map((l) => ({ id: l, index: this.indexes([l])[0] })).sort((a, b) => b.index - a.index);
          for (const { id: l } of there.slice(1)) for (let k = 0; k < n; k++) out.push(from(l, k));
        }
        i += n;
      }
    return out;
  }

  /** Letters that everybody who had struck them gave back, and that are not in the text yet. One at a time, in their order. */
  owed(): Piece[] {
    const map = this.doc.getMap<unknown>('deletions');
    const rows: { id: Id; s: string; ins?: Mark; by: string[] }[] = [];
    const given = new Map<string, Set<string>>();
    for (const [key, v] of map.entries()) {
      const left = (v as Partial<Left> | undefined)?.left;
      if (!key.startsWith('left-') || !Array.isArray(left)) continue;
      const of = key.slice(5);
      const letters = new Set<string>();
      given.set(of, letters);
      for (const x of left) {
        if (!x || typeof x.s !== 'string' || !Array.isArray(x.by) || !known({ s: x.s, at: [x.at] })) continue;
        for (let i = 0; i < x.s.length; i++) {
          const id: Id = [x.at[0], x.at[1] + i];
          letters.add(String(id));
          rows.push({ id, s: x.s[i], ins: isMark(x.ins) ? x.ins : undefined, by: x.by });
        }
      }
    }
    const out = new Map<number, Piece>();
    if (!rows.length) return [];
    const struck = new Set(this.gone.flatMap((g) => g.at.flatMap(([c, k, n]) => Array.from({ length: n }, (_, i) => `${c},${k + i}`))));
    for (const x of rows) {
      if (!x.by.length || struck.has(String(x.id)) || !x.by.every((id) => given.get(id)?.has(String(x.id))) || this.same.isOld(x.id)) continue;
      const p = this.find(x.id);
      if (p?.line.item.deleted) out.set(p.line.rank + p.off, { rank: p.line.rank + p.off, s: x.s, ins: x.ins, at: [[...x.id, 1]] });
    }
    return [...out.values()].sort((a, b) => a.rank - b.rank);
  }

  /** The newest of the letters that are the same as this one. */
  newest = ([client, clock]: Id) => this.place(client, clock, 1);
  markOf(id: Id): Mark | undefined {
    const p = this.find(id);
    return p ? this.markAt(p.line.rank + p.off) : undefined;
  }

  /** The last line or mark that begins at a rank or before it. */
  private last<T extends { rank: number }>(list: T[], rank: number): T | undefined {
    let [lo, hi] = [-1, list.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (list[mid].rank <= rank) lo = mid;
      else hi = mid - 1;
    }
    return list[lo];
  }
  /** How many letters of the text stand before this rank. */
  indexOf(rank: number): number {
    const line = this.last(this.lines, rank);
    if (!line) return 0;
    return line.index + (!line.item.deleted && line.item.countable ? Math.min(rank - line.rank, line.item.length) : 0);
  }
  /** The mark that is open at this rank. */
  markAt = (rank: number) => this.last(this.marks, rank)?.ins;

  /** The text between two places in it. */
  text(from = 0, to = this.length): Piece[] {
    const out: Piece[] = [];
    let k = 0;
    let ins: Mark | undefined;
    for (const { item, rank, index } of this.lines) {
      if (index >= to) break;
      for (; k < this.marks.length && this.marks[k].rank <= rank; k++) ins = this.marks[k].ins;
      if (item.deleted || !item.countable || !(item.content instanceof Y.ContentString)) continue;
      const [a, b] = [Math.max(0, from - index), Math.min(item.length, to - index)];
      if (a < b) out.push({ rank: rank + a, s: item.content.str.slice(a, b), ins, at: [[item.id.client, item.id.clock + a, b - a]] });
    }
    return out;
  }
  /** What some letters of the text say. */
  says([client, clock]: Id, length: number): string {
    const p = this.find([client, clock]);
    return p && p.line.item.content instanceof Y.ContentString ? p.line.item.content.str.slice(p.off, p.off + length) : '';
  }

  /** The last of the letters that were struck between the letter before this place in the text and the one behind it. */
  before(index: number): { after: Id; ins?: Mark } | null {
    const g = this.gone.findLast((x) => !x.live.length && this.indexOf(x.rank) === index);
    if (!g) return null;
    const end = g.at.at(-1)!;
    return { after: [end[0], end[1] + end[2] - 1], ins: this.markAt(g.rank + g.s.length - 1) };
  }

  /** The place in the text of letters that are in it. */
  indexes(ids: Id[]): number[] {
    return ids.flatMap((id) => {
      const p = this.find(id);
      return p && !p.line.item.deleted ? [p.line.index + p.off] : [];
    });
  }
}

/** Takes single letters out of the text, wherever they are. */
export function takeLetters(doc: Y.Doc, letters: Letters, ids: Id[]): void {
  const text = doc.getText('content');
  const at = [...new Set(letters.indexes(ids))].sort((a, b) => b - a);
  for (let i = 0; i < at.length;) {
    let n = 1;
    while (at[i + n] === at[i] - n) n++;
    takeOut(text, at[i] - n + 1, n);
    i += n;
  }
}

/** Puts words right behind a letter, also when that one is gone. Yjs itself puts them before all that is gone there. */
export function putBehind(doc: Y.Doc, [client, clock]: Id, s: string, want: Mark | undefined): Id {
  const text = doc.getText('content');
  return doc.transact((tr) => {
    const { store } = doc;
    const before = Y.getItem(store, Y.createID(client, clock)) as Y.Item;
    const next = clock < before.id.clock + before.length - 1 ? Y.createID(client, clock + 1) : (before.right?.id ?? null);
    let left = Y.createID(client, clock);
    let made: Id = [client, clock];
    // A suggestion brings its own mark along. The one around it may be going away with somebody else's change.
    const inside = clock < before.id.clock + before.length - 1 && !before.deleted;
    // A suggestion that begins further on opens by itself. Opened here too, it would spread once somebody takes it back.
    const value = (item: Y.Item) => (item.content instanceof Y.ContentFormat && isMark(item.content.value) ? item.content.value : undefined);
    const marks = (item: Y.Item) => !item.deleted && item.content instanceof Y.ContentFormat && item.content.key === 'ins';
    let start: Y.Item | null = before;
    while (start && !marks(start)) start = start.left;
    const open = start ? value(start) : undefined;
    let then = open;
    if (!inside) {
      let item = before.right;
      for (; item && (item.deleted || !item.countable); item = item.right) if (marks(item)) then = undefined;
      if (!item) then = undefined;
    }
    const other = !!want || !!open || !!then;
    const add = (content: Y.AbstractStruct | object, words = false) => {
      const id = Y.createID(doc.clientID, Y.getState(store, doc.clientID));
      const item = new Y.Item(id, null, left, null, next, text, null, content as never);
      item.getMissing(tr, store);
      item.integrate(tr, 0);
      if (words) made = [id.client, id.clock];
      left = item.lastId;
    };
    if (other) add(new Y.ContentFormat('ins', (want ?? null) as never));
    add(new Y.ContentString(s), true);
    if (other) add(new Y.ContentFormat('ins', (then ?? null) as never));
    // Yjs remembers where it was last, and that place may be another one now.
    const seen = (text as unknown as { _searchMarker: unknown[] | null })._searchMarker;
    if (seen) seen.length = 0;
    return made;
  });
}

/** Writes down that some new letters are old ones. */
export function noteAgain(doc: Y.Doc, was: Again['was']): void {
  if (!was.length) return;
  const map = doc.getMap<unknown>('deletions');
  const [client, clock] = was[0];
  map.set(`again-${client.toString(36)}-${clock.toString(36)}`, { was } satisfies Again);
}

/**
 * Takes out what should not be in the text: words that somebody brought back while somebody else struck them, and all but
 * one of the copies when several people brought the same words back. Everybody who does this does the same.
 */
export function mend(doc: Y.Doc, origin: unknown): void {
  const map = doc.getMap<unknown>('deletions');
  if (![...map.keys()].some((k) => /^(again|left)-/.test(k))) return;
  doc.transact(() => {
    const letters = Letters.of(doc);
    if (letters) putBack(doc, letters.owed());
  }, origin);
  const letters = Letters.of(doc);
  if (!letters) return;
  const out: Id[] = letters.gone.flatMap((g) => g.live.flatMap(([c, k]) => Array.from(g.s, (_, i): Id => [c, k + i])));
  out.push(...letters.twice());
  if (out.length) doc.transact(() => takeLetters(doc, letters, out), origin);
}

/** Puts letters back into the text, each where it was. They come in the order in which they stand. */
export function putBack(doc: Y.Doc, back: Piece[]): void {
  const was: Again['was'] = [];
  for (let i = 0; i < back.length;) {
    let j = i + 1;
    while (back[j] && back[j].rank === back[j - 1].rank + back[j - 1].s.length && back[j].ins?.id === back[i].ins?.id) j++;
    const row = back.slice(i, j);
    const [client, clock, n] = row.at(-1)!.at.at(-1)!;
    let [to, at] = putBehind(doc, [client, clock + n - 1], row.map((g) => g.s).join(''), row[0].ins);
    for (const s of row.reduce((all: Stretch[], g) => joinStretches(all, g.at), [])) {
      was.push([to, at, s[2], s[0], s[1]]);
      at += s[2];
    }
    i = j;
  }
  noteAgain(doc, was);
}
/** Writes down that a suggestion gave some letters back that others still have struck. */
export function noteLeft(doc: Y.Doc, by: Map<string, Left['left']>): void {
  for (const [id, left] of by) doc.getMap<unknown>('deletions').set(`left-${id}`, { left } satisfies Left);
}

/** The text, piece by piece, with the marks on it. */
export function piecesOf(doc: Y.Doc): Omit<Piece, 'rank'>[] {
  const out: Omit<Piece, 'rank'>[] = [];
  let ins: Mark | undefined;
  for (let item = doc.getText('content')._start; item; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentFormat && item.content.key === 'ins') ins = isMark(item.content.value) ? item.content.value : undefined;
    else if (item.content instanceof Y.ContentString) out.push({ s: item.content.str, ins, at: [[item.id.client, item.id.clock, item.length]] });
  }
  return out;
}
