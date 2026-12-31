import * as Y from 'yjs';
import { entriesOf, erase, Letters, putBehind, type Id, type Stretch } from './letters.js';
import type { Deletion, Run } from './tracking.js';

/** Stands on a transaction, with the entries that got letters in it. Whoever did something else in the same one didn't strike them. */
export const ADOPTED = 'adopted';

/** Up to 0.2 a suggested deletion held its words and a place in the text, and not which letters they were. */
interface Struck {
  id: string;
  index: number;
  del: Deletion;
  /** The letter that it stood behind, or null at the start. */
  behind: Id | null;
}

/** All suggested deletions by the place that they hold, in reading order. */
function byPlace(doc: Y.Doc): Struck[] {
  const starts = new Map<Y.Item, { at: number; rank: number }>();
  const live: { at: number; item: Y.Item }[] = [];
  let [at, rank] = [0, 0];
  for (let item = doc.getText('content')._start; item; item = item.right) {
    starts.set(item, { at, rank });
    if (!item.deleted && item.countable) {
      live.push({ at, item });
      at += item.length;
    }
    rank += item.length;
  }
  const letter = (index: number): Id | null => {
    const l = live.findLast((x) => x.at < index);
    return l ? [l.item.id.client, l.item.id.clock + index - 1 - l.at] : null;
  };
  const place = (pos: unknown): { index: number; rank: number; behind: Id | null } => {
    let id = (pos as { item?: { client: number; clock: number } } | null)?.item;
    const far = () => {
      let index = 0;
      try {
        index = Math.min(at, Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(pos), doc)?.index ?? 0);
      } catch {
        // Whoever may write can put anything there.
      }
      return { index, rank: 0, behind: letter(index) };
    };
    if (!Number.isSafeInteger(id?.client) || !Number.isSafeInteger(id?.clock) || Y.getState(doc.store, id!.client) <= id!.clock) return far();
    for (;;) {
      const item = Y.getItem(doc.store, Y.createID(id!.client, id!.clock)) as Y.Item | Y.GC;
      const start = item instanceof Y.Item ? starts.get(item) : undefined;
      if (!start) return far();
      const off: number = id!.clock - item.id.clock;
      // Words that an undo brought back are other letters, and the old ones say which.
      const again = (item as Y.Item).redone;
      if (again) {
        id = { client: again.client, clock: again.clock + off };
        continue;
      }
      const past = off + ((pos as { assoc?: number }).assoc! < 0 ? 1 : 0);
      const index = Math.min(at, start.at + ((item as Y.Item).deleted || !(item as Y.Item).countable ? 0 : past));
      return { index, rank: start.rank + past, behind: past > off ? [id!.client, id!.clock] : letter(index) };
    }
  };
  return entriesOf(doc)
    .map(([id, del]) => ({ id, del, ...place(del.pos) }))
    .sort((a, b) => a.index - b.index || a.rank - b.rank || (a.id < b.id ? -1 : 1));
}

/**
 * Which deletion sits inside which. Each has one place at most: where two hold the same one, the inner of the two counts,
 * and of deletions that hold each other, as edits made at the same time can leave them, the first in reading order is the outer one.
 */
function nesting(all: Struck[]): { roots: Struck[]; parent: (id: string) => Struck | undefined; inside: (d: Struck) => [Struck, number][] } {
  const byId = new Map(all.map((d) => [d.id, d]));
  const holders = new Map<string, string[]>();
  for (const d of all) for (const [id] of d.del.inner ?? []) if (id !== d.id && byId.has(id)) holders.set(id, [...(holders.get(id) ?? []), d.id]);
  const above = (id: string) => {
    const seen = new Set<string>();
    const todo = [id];
    while (todo.length) for (const h of holders.get(todo.pop()!) ?? []) if (!seen.has(h)) todo.push((seen.add(h), h));
    return seen;
  };
  const parent = new Map<string, string>();
  const within = (id: string | undefined, outer: string): boolean => id !== undefined && (id === outer || within(parent.get(id), outer));
  for (const { id } of all.toReversed()) {
    const list = [...new Set(holders.get(id))];
    if (list.length > 1) {
      const over = new Map(list.map((h) => [h, above(h)]));
      const depth = (h: string) => list.filter((o) => over.get(h)!.has(o)).length;
      list.sort((a, b) => depth(b) - depth(a));
    }
    const h = list.find((x) => !within(x, id));
    if (h !== undefined) parent.set(id, h);
  }
  return {
    roots: all.filter((d) => !parent.has(d.id)),
    parent: (id) => byId.get(parent.get(id) ?? ''),
    inside: (d) => {
      const seen = new Set<string>();
      const list = (d.del.inner ?? []).filter(([id]) => parent.get(id) === d.id && !seen.has(id) && seen.add(id));
      return list.map(([id, off]): [Struck, number] => [byId.get(id)!, off]).sort((a, b) => a[1] - b[1]);
    },
  };
}

/** The same, or all of them side by side when somebody wrote down more of them inside each other than there is room to follow. */
function nested(all: Struck[]): Pick<ReturnType<typeof nesting>, 'roots' | 'inside'> {
  try {
    const found = nesting(all);
    const down = (d: Struck, depth: number) => {
      if (depth > 500) throw new RangeError();
      for (const [x] of found.inside(d)) down(x, depth + 1);
    };
    for (const d of found.roots) down(d, 0);
    return found;
  } catch {
    return { roots: all, inside: () => [] };
  }
}

/**
 * Gives letters to the suggested deletions from before 0.3, so that all of them work in one way. Each word is typed and
 * deleted at once where it was, which nobody sees. From then on the entry says which letters it took out.
 * The server does this when it opens a file, before anybody else has it.
 */
export function adopt(doc: Y.Doc, origin?: unknown): boolean {
  const map = doc.getMap<Deletion>('deletions');
  if (!map.size) return false;
  const l = new Letters(doc);
  const old = new Set(l.strange);
  if (!old.size) return false;
  doc.transact((tr) => {
    const adopted: Map<string, Deletion> = tr.meta.get(ADOPTED) ?? new Map();
    tr.meta.set(ADOPTED, adopted);
    const all = byPlace(doc);
    const { roots, inside } = nested(all);
    const found = new Map<string, Run[]>([...old].map((id) => [id, []]));
    const made: Stretch[] = [];
    let last = { index: -1, behind: null as Id | null };
    for (const root of roots) {
      let left: Id | null = last.index === root.index ? last.behind : root.behind;
      const take = (d: Struck, from: number, to: number) => {
        let i = 0;
        for (const r of d.del.runs) {
          const s = r.s.slice(Math.max(0, from - i), Math.max(0, to - i));
          i += r.s.length;
          if (!s) continue;
          if (!old.has(d.id)) {
            // One that knows its letters already. What follows it stands behind them.
            const [c, k, n] = r.at!.at(-1)!;
            if (l.state([c, k + n - 1])) left = [c, k + n - 1];
            continue;
          }
          const [client, clock]: Id = putBehind(doc, left, s, undefined, true);
          left = [client, clock + s.length - 1];
          made.push([client, clock, s.length]);
          found.get(d.id)!.push({ s, ...(r.ins && { ins: r.ins }), at: [[client, clock, s.length]] });
        }
      };
      const walk = (d: Struck) => {
        let done = 0;
        for (const [other, off] of inside(d)) {
          take(d, done, off);
          done = Math.max(done, off);
          walk(other);
        }
        take(d, done, Infinity);
      };
      walk(root);
      last = { index: root.index, behind: left };
    }
    erase(doc, made);
    for (const [id, runs] of found) {
      const { inner: _inner, ...d } = map.get(id)!;
      map.set(id, { ...d, runs });
      adopted.set(id, { ...d, runs });
    }
  }, origin);
  return true;
}
