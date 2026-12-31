import * as Y from 'yjs';
import { cutStretches, isMark, joinStretches, Letters, noteLeft, putBack, putBehind, takeLetters, type Gone, type Piece, type Stretch } from './letters.js';
import { takeOut } from './textdiff.js';

/**
 * Tracked changes on a shared document.
 *
 * The text people see and compile always has every suggestion applied. Suggested insertions
 * are ordinary text carrying an `ins` formatting mark, so Yjs keeps the mark attached while
 * others type around it. Suggested deletions are taken out of the text and kept in a Y.Map,
 * with a position that follows the text, so they can be shown struck through or put back.
 */
export interface Mark {
  id: string;
  /** User id. */
  u: string;
  /** Name at the time, for people who later leave the project. */
  n: string;
  t: number;
}

export interface Run {
  s: string;
  ins?: Mark;
  /** In a deletion: which letters these were. Suggestions from before 0.3 don't have it. */
  at?: Stretch[];
}

export interface Deletion extends Mark {
  pos: unknown;
  runs: Run[];
  /** Other people's suggested deletions that sat inside this one: [id, offset in the removed text]. */
  inner?: [string, number][];
}

export interface TrackedUser {
  id: string;
  name: string;
}

export interface Change {
  /** The insertion and deletion ids this entry covers. */
  ids: string[];
  kind: 'insert' | 'delete' | 'replace';
  from: number;
  to: number;
  inserted: string;
  deleted: string;
  user: string;
  name: string;
  time: number;
}

export interface Edit {
  from: number;
  to: number;
  insert: string;
}

const content = (doc: Y.Doc) => doc.getText('content');
/** Stands on a transaction in which suggested words became ordinary ones. */
export const ACCEPTS = 'accepts';
export const deletionMap = (doc: Y.Doc) => doc.getMap<Deletion>('deletions');

const newMarkId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function push(runs: Run[], s: string, ins?: Mark, at?: Stretch[]) {
  if (!s) return;
  const last = runs[runs.length - 1];
  if (last && last.ins?.id === ins?.id && last.ins?.u === ins?.u) {
    last.s += s;
    if (last.at && at) last.at = joinStretches(last.at, at);
    else delete last.at;
  } else runs.push({ s, ...(ins && { ins }), ...(at && { at }) });
}

/** The text as runs that share the same insertion mark. */
export function readRuns(doc: Y.Doc): Run[] {
  const runs: Run[] = [];
  for (const d of content(doc).toDelta() as { insert: unknown; attributes?: { ins?: Mark } }[]) {
    if (typeof d.insert === 'string') push(runs, d.insert, isMark(d.attributes?.ins) ? d.attributes.ins : undefined);
  }
  return runs;
}

export function hasInsertions(doc: Y.Doc): boolean {
  return readRuns(doc).some((r) => r.ins);
}

interface Struck {
  id: string;
  index: number;
  del: Deletion;
}

/** Suggested deletions with their current place in the text, in reading order. */
export function readDeletions(doc: Y.Doc): Struck[] {
  const out: (Struck & { rank: number })[] = [];
  const letters = deletionMap(doc).size ? Letters.of(doc) : null;
  if (letters) {
    const first = new Map<string, number>();
    for (const g of letters.gone) for (const { id } of g.by) if (!first.has(id)) first.set(id, g.rank);
    for (const [id, rank] of first) out.push({ id, del: deletionMap(doc).get(id)!, index: letters.indexOf(rank), rank });
    // Yjs keeps them in the order of their ranks for everybody. Two that begin with the same letter go by their names.
    return out.sort((x, y) => x.rank - y.rank || (x.id < y.id ? -1 : 1)).map(({ id, index, del }) => ({ id, index, del }));
  }
  const place = deletionMap(doc).size > 1 ? placer(doc) : (pos: unknown) => ({ index: placeOf(doc, pos), rank: 0 });
  deletionMap(doc).forEach((del, id) => {
    if (!del || !Array.isArray(del.runs) || !del.runs.every((r) => typeof r?.s === 'string')) return;
    out.push({ id, del, ...place(del.pos) });
  });
  return out.sort((a, b) => a.index - b.index || a.rank - b.rank || (a.id < b.id ? -1 : 1)).map(({ id, index, del }) => ({ id, index, del }));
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

/** Where a position that follows the text is now. */
export function placeOf(doc: Y.Doc, pos: unknown): number {
  try {
    const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(pos), doc);
    return abs ? Math.min(abs.index, content(doc).length) : 0;
  } catch {
    return 0;
  }
}

/**
 * The same for many positions, with a single walk through the text. Good until the text changes.
 * `rank` counts the letters that are gone too, so it tells the order of what stands at one place.
 */
function placer(doc: Y.Doc): (pos: unknown) => { index: number; rank: number } {
  const starts = new Map<Y.Item, { at: number; rank: number }>();
  let [at, rank] = [0, 0];
  for (let item = content(doc)._start; item; item = item.right) {
    starts.set(item, { at, rank });
    if (!item.deleted && item.countable) at += item.length;
    rank += item.length;
  }
  return (pos) => {
    let id = (pos as { item?: { client: number; clock: number } } | null)?.item;
    const far = () => ({ index: placeOf(doc, pos), rank: 0 });
    if (!id || Y.getState(doc.store, id.client) <= id.clock) return far();
    for (;;) {
      const item: Y.Item | Y.GC = Y.getItem(doc.store, Y.createID(id.client, id.clock));
      const start = item instanceof Y.Item ? starts.get(item) : undefined;
      if (start === undefined) return far();
      const off: number = id.clock - item.id.clock;
      // Words that an undo brought back are other letters, and the old ones say which.
      const again = (item as Y.Item).redone;
      if (again) {
        id = { client: again.client, clock: again.clock + off };
        continue;
      }
      const past = off + ((pos as { assoc?: number }).assoc! < 0 ? 1 : 0);
      return { index: Math.min(at, start.at + (item.deleted || !(item as Y.Item).countable ? 0 : past)), rank: start.rank + past };
    }
  };
}

/** Makes positions that follow the text, many of them with a single walk through it. */
export function pinner(doc: Y.Doc): (index: number, assoc: number) => Y.RelativePosition {
  const items: { start: number; item: Y.Item }[] = [];
  let at = 0;
  for (let item = content(doc)._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    items.push({ start: at, item });
    at += item.length;
  }
  return (index, assoc) => {
    const i = assoc < 0 ? index - 1 : index;
    if (i < 0 || i >= at) return Y.createRelativePositionFromTypeIndex(content(doc), index, assoc);
    let [lo, hi] = [0, items.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (items[mid].start <= i) lo = mid;
      else hi = mid - 1;
    }
    const { client, clock } = items[lo].item.id;
    return Y.createRelativePositionFromJSON({ tname: 'content', item: { client, clock: clock + i - items[lo].start }, assoc });
  };
}

/** Sticks to the character on the left, so a replacement typed here lands after the struck text. */
const anchorAt = (doc: Y.Doc, index: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(content(doc), index, -1));

const joinRuns = (runs: Run[]) => runs.map((r) => r.s).join('');
const lengthOf = (runs: Run[]) => runs.reduce((n, r) => n + r.s.length, 0);

/** Sticks to what is right before the character at `index`, also when that is gone. An undo can bring it back. */
function anchorBehind(doc: Y.Doc, index: number) {
  let at = 0;
  let last: { client: number; clock: number } | null = null;
  for (let item = content(doc)._start; item; item = item.right) {
    if (!item.deleted && !item.countable) continue;
    const take = item.deleted ? item.length : Math.min(item.length, index - at);
    if (take) last = { client: item.id.client, clock: item.id.clock + take - 1 };
    if (!item.deleted && (at += item.length) > index) break;
  }
  return last ? { tname: 'content', item: last, assoc: -1 } : anchorAt(doc, index);
}

function sliceRuns(runs: Run[], from: number, to: number): Run[] {
  const out: Run[] = [];
  let i = 0;
  for (const r of runs) {
    const a = Math.max(from, i);
    const b = Math.min(to, i + r.s.length);
    if (a < b) push(out, r.s.slice(a - i, b - i), r.ins, r.at && cutStretches(r.at, a - i, b - i));
    i += r.s.length;
    if (i >= to) break;
  }
  return out;
}

/** The same from the front to the back, piece by piece, without starting over for each. */
function slicer(runs: Run[]): (from: number, to: number) => Run[] {
  let [k, at] = [0, 0];
  return (from, to) => {
    for (; k < runs.length && at + runs[k].s.length <= from; k++) at += runs[k].s.length;
    const out: Run[] = [];
    for (let [j, i] = [k, at]; j < runs.length && i < to; i += runs[j++].s.length) {
      const r = runs[j];
      push(out, r.s.slice(Math.max(0, from - i), to - i), r.ins);
    }
    return out;
  };
}

const markAt = (runs: Run[], index: number) => (index < 0 ? undefined : sliceRuns(runs, index, index + 1)[0]?.ins);

/** Inserts text with exactly the given mark. Without attributes Yjs would copy the neighbour's. */
const put = (text: Y.Text, index: number, s: string, ins?: Mark) => text.insert(index, s, ins ? { ins } : {});

/** Text with a mark of its own. The mark is set in a second step so that its end belongs to it, and not to a suggestion next to it that an undo can take away. */
function putNew(text: Y.Text, index: number, s: string, ins: Mark) {
  text.insert(index, s, {});
  text.format(index, s.length, { ins });
}

/** Applies plain edits. Typing inside someone's insertion stays part of that insertion. */
export function applyPlain(doc: Y.Doc, edits: Edit[], marked: boolean): void {
  const text = content(doc);
  const mark = marked ? markFinder(readRuns(doc)) : null;
  // From the end, so that places further up stay where they are.
  for (const e of edits.toReversed()) {
    if (e.to > e.from) takeOut(text, e.from, e.to - e.from);
    if (!e.insert) continue;
    const left = mark?.(e.from - 1);
    put(text, e.from, e.insert, left && left.id === mark?.(e.to)?.id ? left : undefined);
  }
}

/** Looks up the mark at a place in text that stays as it is. */
function markFinder(runs: Run[]): (index: number) => Mark | undefined {
  const starts: number[] = [];
  let at = 0;
  for (const r of runs) {
    starts.push(at);
    at += r.s.length;
  }
  return (index) => {
    if (index < 0 || index >= at) return undefined;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return runs[lo].ins;
  };
}

/** Which letters stand between two places, in text that stays as it is. */
function lettersOf(doc: Y.Doc): (from: number, to: number) => Stretch[] | undefined {
  // Beside suggestions from before 0.3 the new ones are like those, until all of them are decided.
  if (!Letters.of(doc)) return () => undefined;
  const items: { start: number; client: number; clock: number; length: number }[] = [];
  let at = 0;
  for (let item = content(doc)._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    items.push({ start: at, client: item.id.client, clock: item.id.clock, length: item.length });
    at += item.length;
  }
  return (from, to) => {
    let [lo, hi] = [0, items.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (items[mid].start <= from) lo = mid;
      else hi = mid - 1;
    }
    let out: Stretch[] = [];
    for (; lo < items.length && items[lo].start < to; lo++) {
      const { start, client, clock, length } = items[lo];
      const [a, b] = [Math.max(from - start, 0), Math.min(to - start, length)];
      if (a < b) out = joinStretches(out, [[client, clock + a, b - a]]);
    }
    return out;
  };
}

/** Pieces in the order in which they stand, as runs. */
function inOrder(pieces: Piece[]): Run[] {
  const runs: Run[] = [];
  for (const p of [...pieces].sort((a, b) => a.rank - b.rank)) push(runs, p.s, p.ins, p.at);
  return runs;
}

/** Many edits at once, as a replacement in a whole file makes them. The same result as one after the other. */
function applyTrackedMany(doc: Y.Doc, edits: Edit[], user: TrackedUser, now: number): void {
  const text = content(doc);
  const map = deletionMap(doc);
  const runs = readRuns(doc);
  const mark = markFinder(runs);
  const plain = text.toString();
  const struck = readDeletions(doc).map((d) => d.index);
  const pieces = lettersOf(doc);
  const starts: number[] = [];
  let at = 0;
  for (const r of runs) {
    starts.push(at);
    at += r.s.length;
  }
  // Next to other suggestions there is more to think about.
  const alone = edits.map(
    (e, i) =>
      e.to > e.from &&
      !mark(e.from - 1) &&
      !mark(e.from) &&
      !mark(e.to) &&
      !starts.some((s) => s > e.from && s < e.to) &&
      !struck.some((p) => p >= e.from && p <= e.to) &&
      edits[i + 1]?.from !== e.to &&
      edits[i - 1]?.to !== e.from,
  );
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i];
    if (!alone[i]) {
      const last = i;
      while (i > 0 && !alone[i - 1]) i--;
      let adj = 0;
      for (const { from, to, insert } of edits.slice(i, last + 1)) {
        applyTracked(doc, [{ from: from + adj, to: to + adj, insert }], user, now);
        adj += insert.length - (to - from);
      }
      continue;
    }
    takeOut(text, e.from, e.to - e.from);
    const id = newMarkId();
    map.set(id, { id, u: user.id, n: user.name, t: now, pos: anchorAt(doc, e.from), runs: [{ s: plain.slice(e.from, e.to), at: pieces(e.from, e.to) }] });
    if (e.insert) putNew(text, e.from, e.insert, { id: newMarkId(), u: user.id, n: user.name, t: now });
  }
}

/** Applies edits as suggestions by `user`. */
export function applyTracked(doc: Y.Doc, edits: Edit[], user: TrackedUser, now = Date.now()): void {
  if (edits.length > 1) return applyTrackedMany(doc, edits, user, now);
  const text = content(doc);
  const map = deletionMap(doc);
  for (const { from, to, insert } of edits) {
    let struck: Deletion | null = null;
    if (to > from) {
      const runs = readRuns(doc);
      const removed = sliceRuns(runs, from, to);
      if (removed.some((r) => r.ins?.u !== user.id)) {
        // Neighbouring deletions by the same person become one, in reading order.
        const all = readDeletions(doc);
        const letters = Letters.of(doc);
        const { roots, inside } = nesting(letters ? [] : all);
        const mine = letters ? all.filter((d) => d.del.u === user.id && d.index >= from && d.index <= to).map((d) => d.id) : [];
        const kept: Run[] = letters
          ? inOrder([
              ...letters.text(from, to).filter((p) => p.ins?.u !== user.id),
              // One that somebody brought back meanwhile is in the text, and there already.
              ...letters.gone.filter((g) => !g.live.length && g.by.some((b) => mine.includes(b.id))),
            ])
          : [];
        const which = letters ? null : lettersOf(doc);
        const inner: [string, number][] = [];
        const size = () => lengthOf(kept);
        let i = from;
        const takeUpTo = (end: number) => {
          // Someone's own suggested text just goes away.
          let at = i;
          for (const r of sliceRuns(runs, i, end)) {
            if (r.ins?.u !== user.id) push(kept, r.s, r.ins, which!(at, at + r.s.length));
            at += r.s.length;
          }
          i = Math.max(i, end);
        };
        const take = (d: Struck) => {
          // One that sits inside someone else's struck text can't be merged; it stays its own entry.
          if (d.del.u !== user.id) return void inner.push([d.id, size()]);
          mine.push(d.id);
          let done = 0;
          for (const [other, off] of inside(d)) {
            for (const r of sliceRuns(d.del.runs, done, off)) push(kept, r.s, r.ins, r.at);
            done = Math.max(done, off);
            take(other);
          }
          for (const r of sliceRuns(d.del.runs, done, Infinity)) push(kept, r.s, r.ins, r.at);
        };
        for (const d of roots) {
          if (d.index < from || d.index > to) continue;
          takeUpTo(d.index);
          take(d);
        }
        if (!letters) takeUpTo(to);
        // Beside words that someone else struck, it keeps its side of them when they come back.
        const beside = roots.some((d) => d.index === from && d.del.u !== user.id);
        const pos = beside ? anchorBehind(doc, from) : anchorAt(doc, from);
        takeOut(text, from, to - from);
        const id = mine[0] ?? newMarkId();
        for (const other of mine.slice(1)) map.delete(other);
        struck = { id, u: user.id, n: user.name, t: now, pos, runs: kept, ...(inner.length ? { inner } : {}) };
        map.set(id, struck);
      } else {
        takeOut(text, from, to - from);
      }
    }
    if (insert) {
      const runs = readRuns(doc);
      const left = markAt(runs, from - 1);
      const right = markAt(runs, from);
      const own = left?.u === user.id ? left : right?.u === user.id ? right : null;
      const mark = own ?? { id: newMarkId(), u: user.id, n: user.name, t: now };
      // The new words belong behind the struck ones.
      const letters = map.size ? Letters.of(doc) : null;
      const gap = letters?.before(from);
      if (gap) putBehind(doc, gap.after, insert, mark);
      else if (own) put(text, from, insert, own);
      else putNew(text, from, insert, mark);
      if (!letters && struck && placeOf(doc, struck.pos) !== from) map.set(struck.id, { ...struck, pos: anchorAt(doc, from) });
    }
  }
}

/** Every suggestion in reading order. A deletion with the same person's text right after it reads as one replacement. */
export function listChanges(doc: Y.Doc): Change[] {
  const inserts = new Map<string, Change>();
  let i = 0;
  for (const r of readRuns(doc)) {
    if (r.ins) {
      const c = inserts.get(r.ins.id);
      if (c) {
        c.to = i + r.s.length;
        c.inserted += r.s;
      } else
        inserts.set(r.ins.id, {
          ids: [r.ins.id],
          kind: 'insert',
          from: i,
          to: i + r.s.length,
          inserted: r.s,
          deleted: '',
          user: r.ins.u,
          name: r.ins.n,
          time: r.ins.t,
        });
    }
    i += r.s.length;
  }
  const out: Change[] = [];
  const startsAt = new Map<number, Change[]>();
  for (const c of inserts.values()) startsAt.set(c.from, [...(startsAt.get(c.from) ?? []), c]);
  for (const { id, index, del } of readDeletions(doc)) {
    const next = startsAt.get(index)?.find((c) => c.kind === 'insert' && c.user === del.u);
    if (next) {
      next.kind = 'replace';
      next.ids.unshift(id);
      next.deleted = joinRuns(del.runs);
      next.time = Math.max(next.time, del.t);
    } else out.push({ ids: [id], kind: 'delete', from: index, to: index, inserted: '', deleted: joinRuns(del.runs), user: del.u, name: del.n, time: del.t });
  }
  return [...out, ...inserts.values()].sort((a, b) => a.from - b.from);
}

/** Makes every line end one letter, in the text and in what is struck. Everything else keeps its place. */
export function evenLines(doc: Y.Doc, origin: unknown): void {
  const text = content(doc);
  const map = deletionMap(doc);
  const s = text.toString();
  const all = [...map.entries()].filter(([, d]) => Array.isArray(d?.runs));
  if (!s.includes('\r') && !all.some(([, d]) => joinRuns(d.runs).includes('\r'))) return;
  const mark = markFinder(readRuns(doc));
  doc.transact(() => {
    // From the end, so that places further up stay where they are.
    for (let i = s.lastIndexOf('\r'); i >= 0; i = i ? s.lastIndexOf('\r', i - 1) : -1) {
      if (s[i + 1] !== '\n') put(text, i + 1, '\n', mark(i));
      takeOut(text, i, 1);
    }
    for (const [id, d] of all) {
      const whole = joinRuns(d.runs);
      const gone = [...whole.matchAll(/\r\n/g)].map((m) => m.index);
      let at = 0;
      const runs = d.runs.map((r) => {
        const kept = r.s
          .split('')
          .filter((_c, i) => !gone.includes(at + i))
          .join('');
        at += r.s.length;
        const { at: _gone, ...rest } = r;
        return { ...rest, s: kept.replace(/\r/g, '\n') };
      });
      const inner = d.inner?.map(([k, off]): [string, number] => [k, off - gone.filter((g) => g < off).length]);
      map.set(id, { ...d, runs: runs.filter((r) => r.s), ...(inner ? { inner } : {}) });
    }
  }, origin);
}

/**
 * The same where every suggestion says which letters it took out. Words that somebody else struck too stay out of the text
 * when one of the two is rejected, and nobody else's suggestion is touched.
 */
function settleLetters(doc: Y.Doc, letters: Letters, want: Set<string> | null, accept: boolean): void {
  const map = deletionMap(doc);
  const wanted = (id: string) => !want || want.has(id);
  const mine = letters.gone.filter((g) => g.by.some((b) => wanted(b.id)));
  map.forEach((d, id) => {
    if (Array.isArray(d?.runs) && wanted(id)) map.delete(id);
  });
  if (accept) {
    // Somebody may have brought them back without knowing that they were struck.
    return takeLetters(
      doc,
      letters,
      mine.flatMap((g) => g.live.flatMap(([c, k]) => Array.from(g.s, (_, i): [number, number] => [c, k + i]))),
    );
  }
  // Rejecting both the deletion and the insertion it removed leaves nothing to put back.
  const back = mine.filter((g) => !g.live.length && g.by.every((b) => wanted(b.id)) && !(g.ins && wanted(g.ins.id)));
  const left = new Map<string, Parameters<typeof noteLeft>[1] extends Map<string, infer L> ? L : never>();
  for (const g of mine) {
    const others = g.by.filter((b) => !wanted(b.id)).map((b) => b.id);
    if (g.live.length || !others.length || (g.ins && wanted(g.ins.id))) continue;
    let done = 0;
    for (const at of g.at) {
      const row = { at, s: g.s.slice(done, (done += at[2])), ...(g.ins && { ins: g.ins }), by: others };
      for (const b of g.by) if (wanted(b.id)) left.set(b.id, [...(left.get(b.id) ?? []), row]);
    }
  }
  putBack(doc, back);
  noteLeft(doc, left);
}

/** Accepts or rejects suggestions. Pass null for all of them. */
export function settle(doc: Y.Doc, ids: string[] | null, accept: boolean): void {
  const text = content(doc);
  const map = deletionMap(doc);
  const want = ids && new Set(ids);
  // Work from the end, so earlier positions stay valid.
  const spans: { from: number; to: number }[] = [];
  let i = 0;
  for (const r of readRuns(doc)) {
    if (r.ins && (!want || want.has(r.ins.id))) spans.push({ from: i, to: i + r.s.length });
    i += r.s.length;
  }
  if (accept && spans.length) doc.transact((tr) => void tr.meta.set(ACCEPTS, true));
  if (accept) for (const s of spans) text.format(s.from, s.to - s.from, { ins: null });
  else for (const s of spans.reverse()) takeOut(text, s.from, s.to - s.from);
  const letters = Letters.of(doc);
  if (letters) return settleLetters(doc, letters, want, accept);
  if (accept && !want) return [...map.entries()].forEach(([id, d]) => Array.isArray(d?.runs) && map.delete(id));
  const todo = new Set([...map.keys()].filter((id) => !want || want.has(id)));
  for (;;) {
    const all = readDeletions(doc);
    const { roots, parent, inside } = nesting(all);
    const waits = (d: Struck | undefined): boolean => !!d && (todo.has(d.id) || waits(parent(d.id)));
    // A deletion made around another one goes first, so the inner one finds its place again. What stands last goes first too.
    const d = all.findLast((x) => todo.has(x.id) && !waits(parent(x.id)));
    if (!d) break;
    todo.delete(d.id);
    map.delete(d.id);
    // Rejecting both the deletion and the insertion it removed leaves nothing to put back.
    const back = (runs: Run[]) => (accept ? [] : runs.filter((r) => !(r.ins && (!want || want.has(r.ins.id)))));
    const kept = back(d.del.runs);
    const held = inside(d).map(([x, off]): [Struck, number] => [x, lengthOf(back(sliceRuns(d.del.runs, 0, off)))]);
    // At the edge of what someone else struck it stands next to that, and their deletion moves to its own side.
    let [left, right]: Struck[][] = [[], []];
    let [at, outer] = [d, parent(d.id)];
    const freed = new Set([d.id]);
    for (; outer; at = outer, outer = parent(outer.id)) {
      const list = inside(outer);
      const k = list.findIndex(([x]) => x === at);
      const first = list[k][1] <= 0;
      if (!first && list[k][1] < lengthOf(outer.del.runs)) break;
      const out = (first ? list.slice(0, k) : list.slice(k + 1)).map(([x]) => x);
      if (first)
        [left, right] = [
          [...out, ...left],
          [...right, outer],
        ];
      else
        [left, right] = [
          [outer, ...left],
          [...right, ...out],
        ];
      for (const x of [...out, at]) freed.add(x.id);
      map.set(outer.id, { ...outer.del, inner: (outer.del.inner ?? []).filter(([id]) => !freed.has(id)) });
    }
    // Struck by someone else around it too: the text goes back into their deletion, in its place.
    if (outer) {
      const spot = outer.del.inner!.find(([id]) => id === at.id)![1];
      const joined: Run[] = [];
      for (const r of [...sliceRuns(outer.del.runs, 0, spot), ...kept, ...sliceRuns(outer.del.runs, spot, Infinity)]) push(joined, r.s, r.ins);
      const row: [string, number][] = [
        ...left.map((x): [string, number] => [x.id, spot]),
        ...held.map(([x, o]): [string, number] => [x.id, spot + o]),
        ...right.map((x): [string, number] => [x.id, spot + lengthOf(kept)]),
      ];
      const inner: [string, number][] = [];
      let passed = false;
      for (const [id, off] of outer.del.inner!) {
        if (id !== at.id) inner.push([id, passed ? off + lengthOf(kept) : off]);
        else if (!passed) {
          inner.push(...row);
          passed = true;
        }
      }
      map.set(outer.id, { ...outer.del, runs: joined, inner });
      continue;
    }
    const start = at.index;
    let end = start;
    for (const r of kept) {
      put(text, end, r.s, r.ins);
      end += r.s.length;
    }
    // What was struck at the same place keeps its side of the text that is back.
    const here = roots.filter((x) => x.index === start);
    const k = here.indexOf(at);
    const rows = new Map<number, Struck[]>();
    const stand = (x: Struck, index: number) => rows.set(index, [...(rows.get(index) ?? []), x]);
    for (const x of [...here.slice(0, k), ...left]) stand(x, start);
    for (const [x, off] of held) stand(x, start + off);
    for (const x of [...right, ...here.slice(k + 1)]) stand(x, end);
    const pin = (x: Struck, pos: unknown, before?: Struck) => {
      const now = map.get(x.id)!;
      // Two at one letter keep their order: the second holds the first, as if it had been struck after it.
      const inner = [...(before ? [[before.id, 0] as [string, number]] : []), ...(now.inner ?? []).filter(([id]) => id !== before?.id)];
      map.set(x.id, { ...now, pos, inner });
      for (const [y] of inside(x)) if (!freed.has(y.id)) pin(y, pos);
    };
    for (const [index, row] of rows)
      if (row.some((x) => !here.includes(x) || placeOf(doc, x.del.pos) !== index)) row.forEach((x, n) => pin(x, anchorAt(doc, index), row[n - 1]));
  }
}

/** The names on someone's own suggestions. */
export function namesOf(doc: Y.Doc, userId: string): string[] {
  const names = new Set<string>();
  const look = (m?: Mark) => m?.u === userId && names.add(String(m.n));
  for (const r of readRuns(doc)) look(r.ins);
  deletionMap(doc).forEach((d) => {
    if (!Array.isArray(d?.runs)) return;
    look(d);
    for (const r of d?.runs ?? []) look(r.ins);
  });
  return [...names];
}

/**
 * The document as it would read without this user's own suggestions. A reviewer's edits must
 * leave this unchanged; the server compares it before and after each of their updates.
 */
export function viewWithout(doc: Y.Doc, userId: string): string {
  const raw = content(doc).toDelta() as { insert: unknown; attributes?: { ins?: Mark } }[];
  if (raw.some((d) => typeof d.insert !== 'string')) return 'embedded object';
  const letters = Letters.of(doc);
  const slice = slicer(letters ? [] : readRuns(doc));
  const all = readDeletions(doc);
  const { roots, inside } = nesting(letters ? [] : all);
  // What others struck stands in the text too, with the id of the deletion, so that it shows when it was moved.
  const out: (Run & { by?: string })[] = [];
  const add = (rs: Run[], by?: string) => {
    for (const r of rs) {
      if (r.ins?.u === userId) continue;
      const last = out.at(-1);
      if (last && last.by === by && last.ins?.id === r.ins?.id && last.ins?.u === r.ins?.u) last.s += r.s;
      else out.push({ s: r.s, ins: r.ins, by });
    }
  };
  const restore = (d: Struck) => {
    const by = d.del.u === userId ? undefined : d.id;
    let done = 0;
    for (const [other, off] of inside(d)) {
      add(sliceRuns(d.del.runs, done, off), by);
      done = Math.max(done, off);
      restore(other);
    }
    add(sliceRuns(d.del.runs, done, Infinity), by);
  };
  if (letters) {
    const by = new Map(all.map((d) => [d.id, d.del.u]));
    for (const piece of [...letters.text(), ...letters.owed(), ...letters.gone].sort((a, b) => a.rank - b.rank)) {
      if (!('by' in piece)) {
        add([piece]);
        continue;
      }
      const p = piece as Gone;
      const [mine, theirs] = [p.by.filter((b) => by.get(b.id) === userId), p.by.filter((b) => by.get(b.id) !== userId)];
      const s = p.live.length ? letters.says(p.live[0], p.s.length) : theirs[0]?.s;
      // Words that are no longer what they were would come back as others when this suggestion is rejected.
      for (const b of mine) if (s !== undefined && (b.s !== s || (theirs.length && b.ins?.id !== theirs[0].ins?.id))) add([{ s: b.s }], `${b.id} is not true`);
      if (p.live.length) continue;
      if (theirs.length) add([theirs[0]], theirs.map((b) => b.id).join());
      else add([p]);
    }
  } else {
    let i = 0;
    for (const d of roots) {
      add(slice(i, d.index));
      i = d.index;
      restore(d);
    }
    add(slice(i, Infinity));
  }
  // The server takes these out, so nobody may say of somebody else's words that they are there twice.
  if (letters?.twice().length) add([{ s: String(letters.twice().length) }], 'twice');
  const others = all.filter((d) => d.del.u !== userId).map(({ id, del: { pos: _pos, inner: _inner, ...rest } }) => [id, rest] as const);
  others.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return JSON.stringify([out, others, [...doc.share.keys()].filter((k) => k !== 'content' && k !== 'deletions')]);
}

/** Edits that turn one passage into another, word by word, so a rewrite shows as small suggestions. */
export function wordEdits(from: string, to: string, offset = 0): Edit[] {
  const split = (s: string) => s.match(/\\[A-Za-z]+|[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu) ?? [];
  const a = split(from);
  const b = split(to);
  if (a.length * b.length > 4_000_000) return [{ from: offset, to: offset + from.length, insert: to }];
  const w = b.length + 1;
  const best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  const edits: Edit[] = [];
  let pos = offset;
  let open: Edit | null = null;
  const change = (del: number, ins: string) => {
    if (!open) edits.push((open = { from: pos, to: pos, insert: '' }));
    open.to += del;
    open.insert += ins;
    pos += del;
  };
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      // A lone space between two changed words belongs to one change.
      if (open && /^\s+$/.test(a[i]) && i + 1 < a.length && j + 1 < b.length && a[i + 1] !== b[j + 1]) change(a[i].length, b[j]);
      else {
        pos += a[i].length;
        open = null;
      }
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && best[(i + 1) * w + j] >= best[i * w + j + 1])) change(a[i++].length, '');
    else change(0, b[j++]);
  }
  return edits;
}

/** The text as it would be with every suggestion rejected. `settle` gives the same, one after the other and in the document itself. */
export function textBefore(doc: Y.Doc): string {
  const letters = Letters.of(doc);
  if (letters)
    return [...letters.text(), ...letters.owed(), ...letters.gone.filter((g) => !g.live.length)]
      .sort((a, b) => a.rank - b.rank)
      .map((p) => (p.ins ? '' : p.s))
      .join('');
  const { roots: spots, inside } = nesting(readDeletions(doc));
  let out = '';
  const add = (runs: Run[]) => {
    for (const r of runs) if (!r.ins) out += r.s;
  };
  const restore = (d: Struck) => {
    let done = 0;
    for (const [other, off] of inside(d)) {
      add(sliceRuns(d.del.runs, done, off));
      done = Math.max(done, off);
      restore(other);
    }
    add(sliceRuns(d.del.runs, done, Infinity));
  };
  let at = 0;
  let next = 0;
  for (const r of readRuns(doc)) {
    let from = at;
    for (; next < spots.length && spots[next].index < at + r.s.length; next++) {
      if (!r.ins) out += r.s.slice(from - at, spots[next].index - at);
      from = spots[next].index;
      restore(spots[next]);
    }
    if (!r.ins) out += r.s.slice(from - at);
    at += r.s.length;
  }
  for (; next < spots.length; next++) restore(spots[next]);
  return out;
}
