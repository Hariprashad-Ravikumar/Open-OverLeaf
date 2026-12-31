import * as Y from 'yjs';
import type { Mark } from './tracking.js';

/** A mark as this program writes it. Whoever may write can put anything there, and what is none counts as plain text. */
export const isMark = (m: unknown): m is Mark => !!m && typeof (m as Mark).id === 'string' && typeof (m as Mark).u === 'string';
export const isSign = (item: Y.Item) => !item.deleted && item.content instanceof Y.ContentFormat && item.content.key === 'ins';
export const valueOf = (item: Y.Item) => {
  const { value } = item.content as unknown as { value: unknown };
  return isMark(value) ? value : undefined;
};

/** The last number in a sorted list that is `x` or less, by its place in the list, or -1. */
export function lastOf(list: number[], x: number): number {
  let [lo, hi] = [-1, list.length - 1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** An item says at which place it was in which walk, since a map from one to the other takes longer than the walk itself. */
type Seen = Y.Item & { line?: number; walk?: number };
/** Items of the walk before, from one place to another, that gave way to so many others. */
interface Swap {
  from: number;
  to: number;
  count: number;
}
type Range = [client: number, clock: number, length: number];

/** Each walk that is made from another one has the next number, and a new one begins at the next thousand. */
let chains = 0;
/** So many changes are followed one by one, and more of them take longer than another walk. */
const MOST = 60;
const FAR = 2000;

/**
 * What the text of a document is made of, one item after the other, and where each stands. It never changes. The next one
 * is made from it, with a look only at what the last changes touched: in a long paper that saves most of the time that a
 * letter takes.
 */
export class Walk {
  /** Items with the rank of each, and how many letters are in the text before it. */
  items: Seen[] = [];
  ranks: number[] = [];
  starts: number[] = [];
  /** Where a mark begins, and which. */
  signs: number[] = [];
  marks: (Mark | undefined)[] = [];
  length = 0;
  /** The rank behind the last one. */
  private end = 0;
  /** How many things are in the text that are no letters. */
  strangers = 0;
  private number = 0;
  private swaps: Swap[][] = [];
  private first = 0;
  private map: Map<Y.Item, number> | null = null;

  static whole(text: Y.Text): Walk {
    const w = new Walk();
    w.first = w.number = 1000 * ++chains;
    for (let item = text._start as Seen | null; item; item = item.right as Seen | null) w.push(item);
    return w;
  }

  private push(item: Seen) {
    [item.line, item.walk] = [this.items.length, this.number];
    this.items.push(item);
    this.ranks.push(this.end);
    this.starts.push(this.length);
    if (!item.deleted) {
      if (isSign(item)) {
        this.signs.push(this.end);
        this.marks.push(valueOf(item));
      } else if (item.countable) {
        this.length += item.length;
        if (!(item.content instanceof Y.ContentString)) this.strangers++;
      }
    }
    this.end += item.length;
  }

  /** Where an item is in this walk, or -1. */
  lineOf(item: Y.Item): number {
    const line = this.near(item);
    if (line >= 0) return line;
    this.map ??= new Map(this.items.map((x, i) => [x, i]));
    return this.map.get(item) ?? -1;
  }
  /** The same without looking everywhere: -1 also when that can't be told so quickly. */
  private near(item: Seen): number {
    let { line } = item;
    const { walk } = item;
    if (line === undefined || walk === undefined || walk < this.first || walk > this.number) return -1;
    for (let k = walk - this.first; k < this.swaps.length && line >= 0; k++) {
      let by = 0;
      for (const { from, to, count } of this.swaps[k]) {
        if (line < from) break;
        if (line < to) return -1;
        by += count - (to - from);
      }
      line += by;
    }
    return this.items[line] === item ? line : -1;
  }

  /** The walk after some changes, or null when there were too many. */
  next(doc: Y.Doc, touched: Range[]): Walk | null {
    if (touched.length > MOST || this.swaps.length > MOST) return null;
    const text = doc.getText('content');
    const news = new Set<Seen>();
    for (const [client, from, n] of touched)
      for (let clock = from; clock < from + n;) {
        if (clock >= Y.getState(doc.store, client)) return null;
        const item = Y.getItem(doc.store, Y.createID(client, clock)) as Seen | Y.GC;
        if (item instanceof Y.Item && item.parent === text) news.add(item);
        else if (!(item instanceof Y.Item)) return null;
        clock = item.id.clock + item.length;
        if (news.size > MOST * 4) return null;
      }
    /** The place it had, when it is as it was. */
    const stayed = (item: Seen) => {
      const line = news.has(item) ? -1 : this.near(item);
      if (line < 0) return -1;
      const end = line + 1 < this.items.length ? this.ranks[line + 1] : this.end;
      return end - this.ranks[line] === item.length ? line : -1;
    };
    const found: (Swap & { items: Seen[] })[] = [];
    const seen = new Set<Seen>();
    for (const item of news) {
      if (seen.has(item)) continue;
      let start = item;
      let [from, to] = [0, this.items.length];
      for (let left = item.left as Seen | null, k = 0; left; left = left.left as Seen | null) {
        const line = stayed(left);
        if (line >= 0) {
          from = line + 1;
          break;
        }
        start = left;
        if (k++ > FAR) return null;
      }
      const items: Seen[] = [];
      for (let x: Seen | null = start; x; x = x.right as Seen | null) {
        const line = stayed(x);
        if (line >= 0) {
          to = line;
          break;
        }
        seen.add(x);
        items.push(x);
        if (items.length > FAR) return null;
      }
      if (to < from) return null;
      found.push({ from, to, count: items.length, items });
    }
    found.sort((a, b) => a.from - b.from || a.to - b.to);
    for (let i = 1; i < found.length; i++) if (found[i].from < found[i - 1].to) return null;

    const w = new Walk();
    w.number = this.number + 1;
    w.first = this.first;
    w.swaps = [...this.swaps, found.map(({ from, to, count }) => ({ from, to, count }))];
    let done = 0;
    const same = (to: number) => {
      if (to <= done) return;
      const [rank, start] = [this.ranks[done], this.starts[done]];
      const [up, on] = [w.end - rank, w.length - start];
      const last = to < this.items.length ? this.ranks[to] : this.end;
      if (!done && !w.items.length) [w.items, w.ranks, w.starts] = [this.items.slice(0, to), this.ranks.slice(0, to), this.starts.slice(0, to)];
      else
        for (let i = done; i < to; i++) {
          w.items.push(this.items[i]);
          w.ranks.push(this.ranks[i] + up);
          w.starts.push(this.starts[i] + on);
        }
      for (let k = lastOf(this.signs, rank - 1) + 1; k < this.signs.length && this.signs[k] < last; k++) {
        w.signs.push(this.signs[k] + up);
        w.marks.push(this.marks[k]);
      }
      w.end += last - rank;
      w.length += (to < this.items.length ? this.starts[to] : this.length) - start;
      done = to;
    };
    // Hardly ever is anything there that is no letter, and then all of it is counted anew.
    if (this.strangers) return null;
    for (const { from, to, items } of found) {
      same(from);
      for (const x of items) w.push(x);
      done = to;
    }
    same(this.items.length);
    return w;
  }
}

interface Kept {
  walk: Walk | null;
  /** What changed since. */
  touched: Range[];
}
const kept = new WeakMap<Y.Doc, Kept>();

/** What a change did to the items: new ones, deleted ones, and ones that were cut in two or joined. */
function touch(k: Kept, tr: Y.Transaction) {
  if (!k.walk) return;
  tr.afterState.forEach((end, client) => {
    const start = tr.beforeState.get(client) ?? 0;
    if (end > start) k.touched.push([client, start, end - start]);
  });
  tr.deleteSet.clients.forEach((list, client) => {
    for (const { clock, len } of list) k.touched.push([client, clock, len]);
  });
  for (const { id } of tr._mergeStructs) {
    k.touched.push([id.client, id.clock, 1]);
    // It was cut off from the one before.
    if (id.clock) k.touched.push([id.client, id.clock - 1, 1]);
  }
  if (k.touched.length > 4 * MOST) [k.walk, k.touched] = [null, []];
}

/** The walk through a document as it is now. Not for the middle of a change. */
export function walkOf(doc: Y.Doc): Walk {
  let k = kept.get(doc);
  if (!k) {
    const made: Kept = (k = { walk: null, touched: [] });
    kept.set(doc, made);
    // Yjs joins pieces of text at the very end, and people look at the text before that too.
    doc.on('beforeObserverCalls', (tr: Y.Transaction) => touch(made, tr));
    doc.on('afterTransactionCleanup', (tr: Y.Transaction) => touch(made, tr));
  }
  if (!k.walk || k.touched.length) {
    const list = [...new Map(k.touched.map((r) => [r.join(), r])).values()];
    k.walk = (k.walk && k.walk.next(doc, list)) ?? Walk.whole(doc.getText('content'));
    k.touched = [];
  }
  return k.walk;
}
