import * as Y from 'yjs';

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
export const deletionMap = (doc: Y.Doc) => doc.getMap<Deletion>('deletions');

const newMarkId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function push(runs: Run[], s: string, ins?: Mark) {
  if (!s) return;
  const last = runs[runs.length - 1];
  if (last && last.ins?.id === ins?.id && last.ins?.u === ins?.u) last.s += s;
  else runs.push(ins ? { s, ins } : { s });
}

/** The text as runs that share the same insertion mark. */
export function readRuns(doc: Y.Doc): Run[] {
  const runs: Run[] = [];
  for (const d of content(doc).toDelta() as { insert: unknown; attributes?: { ins?: Mark } }[]) {
    if (typeof d.insert === 'string') push(runs, d.insert, d.attributes?.ins ?? undefined);
  }
  return runs;
}

export function hasInsertions(doc: Y.Doc): boolean {
  return readRuns(doc).some((r) => r.ins);
}

/** Suggested deletions with their current place in the text, in reading order. */
export function readDeletions(doc: Y.Doc): { id: string; index: number; del: Deletion }[] {
  const out: { id: string; index: number; del: Deletion }[] = [];
  const place = deletionMap(doc).size > 3 ? placer(doc) : (pos: unknown) => placeOf(doc, pos);
  deletionMap(doc).forEach((del, id) => {
    if (!del || !Array.isArray(del.runs)) return;
    out.push({ id, index: place(del.pos), del });
  });
  return out.sort((a, b) => a.index - b.index || (a.id < b.id ? -1 : 1));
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

/** The same for many positions, with a single walk through the text. Good until the text changes. */
function placer(doc: Y.Doc): (pos: unknown) => number {
  const starts = new Map<Y.Item, number>();
  let at = 0;
  for (let item = content(doc)._start; item; item = item.right) {
    starts.set(item, at);
    if (!item.deleted && item.countable) at += item.length;
  }
  return (pos) => {
    let id = (pos as { item?: { client: number; clock: number } } | null)?.item;
    if (!id || Y.getState(doc.store, id.client) <= id.clock) return placeOf(doc, pos);
    for (;;) {
      const item: Y.Item | Y.GC = Y.getItem(doc.store, Y.createID(id.client, id.clock));
      const start = item instanceof Y.Item ? starts.get(item) : undefined;
      if (start === undefined) return placeOf(doc, pos);
      const off: number = id.clock - item.id.clock;
      // Words that an undo brought back are other letters, and the old ones say which.
      const again = (item as Y.Item).redone;
      if (again) id = { client: again.client, clock: again.clock + off };
      else return Math.min(at, start + (item.deleted || !(item as Y.Item).countable ? 0 : off + ((pos as { assoc?: number }).assoc! < 0 ? 1 : 0)));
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

function sliceRuns(runs: Run[], from: number, to: number): Run[] {
  const out: Run[] = [];
  let i = 0;
  for (const r of runs) {
    const a = Math.max(from, i);
    const b = Math.min(to, i + r.s.length);
    if (a < b) push(out, r.s.slice(a - i, b - i), r.ins);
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

/** Applies plain edits. Typing inside someone's insertion stays part of that insertion. */
export function applyPlain(doc: Y.Doc, edits: Edit[], marked: boolean): void {
  const text = content(doc);
  const mark = marked ? markFinder(readRuns(doc)) : null;
  // From the end, so that places further up stay where they are.
  for (const e of edits.toReversed()) {
    if (e.to > e.from) text.delete(e.from, e.to - e.from);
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

/** Many edits at once, as a replacement in a whole file makes them. The same result as one after the other. */
function applyTrackedMany(doc: Y.Doc, edits: Edit[], user: TrackedUser, now: number): void {
  const text = content(doc);
  const map = deletionMap(doc);
  const runs = readRuns(doc);
  const mark = markFinder(runs);
  const plain = text.toString();
  const struck = readDeletions(doc).map((d) => d.index);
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
    text.delete(e.from, e.to - e.from);
    const id = newMarkId();
    map.set(id, { id, u: user.id, n: user.name, t: now, pos: anchorAt(doc, e.from), runs: [{ s: plain.slice(e.from, e.to) }] });
    if (e.insert) put(text, e.from, e.insert, { id: newMarkId(), u: user.id, n: user.name, t: now });
  }
}

/** Applies edits as suggestions by `user`. */
export function applyTracked(doc: Y.Doc, edits: Edit[], user: TrackedUser, now = Date.now()): void {
  if (edits.length > 1) return applyTrackedMany(doc, edits, user, now);
  const text = content(doc);
  const map = deletionMap(doc);
  for (const { from, to, insert } of edits) {
    if (to > from) {
      const runs = readRuns(doc);
      const removed = sliceRuns(runs, from, to);
      if (removed.some((r) => r.ins?.u !== user.id)) {
        // Neighbouring deletions by the same person become one, in reading order.
        const near = readDeletions(doc).filter((d) => d.index >= from && d.index <= to);
        // One that sits inside someone else's struck text can't be merged; it stays its own entry.
        const nested = new Set(near.flatMap((d) => (d.del.u === user.id ? [] : (d.del.inner ?? []).map(([id]) => id))));
        const mine = near.filter((d) => d.del.u === user.id && !nested.has(d.id));
        const held = new Set(mine.flatMap((d) => (d.del.inner ?? []).map(([id]) => id)));
        const kept: Run[] = [];
        const inner: [string, number][] = [];
        const size = () => kept.reduce((n, r) => n + r.s.length, 0);
        let i = from;
        const takeUpTo = (end: number) => {
          // Someone's own suggested text just goes away.
          for (const r of sliceRuns(runs, i, end)) if (r.ins?.u !== user.id) push(kept, r.s, r.ins);
          i = Math.max(i, end);
        };
        // At one position the person's own struck text comes first, then what others struck later.
        for (const d of [...near].sort((a, b) => a.index - b.index || Number(b.del.u === user.id) - Number(a.del.u === user.id))) {
          if (nested.has(d.id)) continue;
          takeUpTo(d.index);
          if (d.del.u === user.id) {
            const start = size();
            for (const [id, off] of d.del.inner ?? []) inner.push([id, start + off]);
            for (const r of d.del.runs) push(kept, r.s, r.ins);
          } else if (!held.has(d.id)) inner.push([d.id, size()]);
        }
        takeUpTo(to);
        text.delete(from, to - from);
        const id = mine[0]?.id ?? newMarkId();
        for (const d of mine.slice(1)) map.delete(d.id);
        map.set(id, { id, u: user.id, n: user.name, t: now, pos: anchorAt(doc, from), runs: kept, ...(inner.length ? { inner } : {}) });
      } else {
        text.delete(from, to - from);
      }
    }
    if (insert) {
      const runs = readRuns(doc);
      const left = markAt(runs, from - 1);
      const right = markAt(runs, from);
      const own = left?.u === user.id ? left : right?.u === user.id ? right : null;
      put(text, from, insert, own ?? { id: newMarkId(), u: user.id, n: user.name, t: now });
    }
  }
}

const joinRuns = (runs: Run[]) => runs.map((r) => r.s).join('');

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
  const struck = [...map.entries()].filter(([, d]) => Array.isArray(d?.runs) && joinRuns(d.runs).includes('\r'));
  if (!s.includes('\r') && !struck.length) return;
  const mark = markFinder(readRuns(doc));
  doc.transact(() => {
    // From the end, so that places further up stay where they are.
    for (let i = s.lastIndexOf('\r'); i >= 0; i = i ? s.lastIndexOf('\r', i - 1) : -1) {
      if (s[i + 1] !== '\n') put(text, i + 1, '\n', mark(i));
      text.delete(i, 1);
    }
    for (const [id, d] of struck) {
      const whole = joinRuns(d.runs);
      const gone = [...whole.matchAll(/\r\n/g)].map((m) => m.index);
      let at = 0;
      const runs = d.runs.map((r) => {
        const kept = r.s
          .split('')
          .filter((_c, i) => !gone.includes(at + i))
          .join('');
        at += r.s.length;
        return { ...r, s: kept.replace(/\r/g, '\n') };
      });
      const inner = d.inner?.map(([k, off]): [string, number] => [k, off - gone.filter((g) => g < off).length]);
      map.set(id, { ...d, runs: runs.filter((r) => r.s), ...(inner ? { inner } : {}) });
    }
  }, origin);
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
  const dels = readDeletions(doc).filter((d) => !want || want.has(d.id));
  if (accept) {
    for (const s of spans) text.format(s.from, s.to - s.from, { ins: null });
    for (const d of dels) map.delete(d.id);
    return;
  }
  for (const s of spans.reverse()) text.delete(s.from, s.to - s.from);
  const todo = new Set(dels.map((d) => d.id));
  while (todo.size) {
    const left = readDeletions(doc).filter((d) => todo.has(d.id));
    // A deletion made around another one goes back first, so the inner one finds its place again.
    const inside = new Set(left.flatMap((d) => (d.del.inner ?? []).map(([id]) => id)));
    const d = left.find((x) => !inside.has(x.id)) ?? left[0];
    if (!d) break;
    todo.delete(d.id);
    map.delete(d.id);
    // Still struck by someone else around it: the text goes back into their deletion, in its place.
    const outer = readDeletions(doc).find((x) => x.del.inner?.some(([id]) => id === d.id));
    if (outer) {
      const spot = outer.del.inner!.find(([id]) => id === d.id)![1];
      const back = d.del.runs.filter((r) => !(r.ins && (!want || want.has(r.ins.id))));
      const size = joinRuns(back).length;
      const joined: Run[] = [];
      for (const r of [...sliceRuns(outer.del.runs, 0, spot), ...back, ...sliceRuns(outer.del.runs, spot, Infinity)]) push(joined, r.s, r.ins);
      const inner: [string, number][] = [];
      let passed = false;
      for (const [id, off] of outer.del.inner!) {
        if (id === d.id) {
          passed = true;
          for (const [i2, o2] of d.del.inner ?? []) inner.push([i2, spot + Math.min(o2, size)]);
        } else inner.push([id, passed ? off + size : off]);
      }
      map.set(outer.id, { ...outer.del, runs: joined, inner });
      continue;
    }
    let at = d.index;
    let offset = 0;
    const moved: { offset: number; at: number }[] = [];
    for (const r of d.del.runs) {
      moved.push({ offset, at });
      offset += r.s.length;
      // Rejecting both the deletion and the insertion it removed leaves nothing to put back.
      if (r.ins && (!want || want.has(r.ins.id))) continue;
      put(text, at, r.s, r.ins);
      at += r.s.length;
      moved[moved.length - 1].at = at - r.s.length;
    }
    moved.push({ offset, at });
    for (const [id, off] of d.del.inner ?? []) {
      const other = map.get(id);
      if (!other) continue;
      const k = moved.findLastIndex((m) => m.offset <= off);
      const target = Math.min(moved[k].at + (off - moved[k].offset), moved[k + 1]?.at ?? at);
      if (placeOf(doc, other.pos) !== target) map.set(id, { ...other, pos: anchorAt(doc, target) });
    }
  }
}

/** The names on someone's own suggestions. */
export function namesOf(doc: Y.Doc, userId: string): string[] {
  const names = new Set<string>();
  const look = (m?: Mark) => m?.u === userId && names.add(String(m.n));
  for (const r of readRuns(doc)) look(r.ins);
  deletionMap(doc).forEach((d) => {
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
  const slice = slicer(readRuns(doc));
  const all = readDeletions(doc);
  const out: Run[] = [];
  let length = 0;
  const add = (rs: Run[]) => {
    for (const r of rs) {
      if (r.ins?.u === userId) continue;
      push(out, r.s, r.ins);
      length += r.s.length;
    }
  };
  const held = new Map<string, number>();
  const others: [string, number, unknown][] = [];
  const byId = new Map(all.map((d) => [d.id, d.del]));
  // Own deletions that sit inside someone else's, which in turn sits inside an own one.
  const nestedIn = (otherId: string) => (byId.get(otherId)?.inner ?? []).filter(([id]) => byId.get(id)?.u === userId).map(([id]) => id);
  const nested = new Set(all.flatMap((d) => (d.del.u === userId ? (d.del.inner ?? []).flatMap(([id]) => nestedIn(id)) : [])));
  const restore = (del: Deletion) => {
    let done = 0;
    for (const [id, off] of del.inner ?? []) {
      add(sliceRuns(del.runs, done, off));
      done = off;
      held.set(id, length);
      for (const k of nestedIn(id)) restore(byId.get(k)!);
    }
    add(sliceRuns(del.runs, done, Infinity));
  };
  let i = 0;
  for (const d of [...all].sort((a, b) => a.index - b.index || Number(b.del.u === userId) - Number(a.del.u === userId))) {
    if (nested.has(d.id)) continue;
    add(slice(i, d.index));
    i = d.index;
    if (d.del.u === userId) restore(d.del);
    else {
      const { pos: _pos, inner: _inner, ...rest } = d.del;
      others.push([d.id, held.get(d.id) ?? length, rest]);
    }
  }
  add(slice(i, Infinity));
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
  const all = readDeletions(doc);
  const byId = new Map(all.map((d) => [d.id, d.del]));
  const held = new Set(all.flatMap((d) => (d.del.inner ?? []).map(([id]) => id)));
  let out = '';
  const add = (runs: Run[]) => {
    for (const r of runs) if (!r.ins) out += r.s;
  };
  const restore = (del: Deletion) => {
    let done = 0;
    for (const [id, off] of del.inner ?? []) {
      add(sliceRuns(del.runs, done, off));
      done = off;
      const other = byId.get(id);
      byId.delete(id);
      if (other) restore(other);
    }
    add(sliceRuns(del.runs, done, Infinity));
  };
  // At one place, what stands last in the list goes back first.
  const spots = all.filter((d) => !held.has(d.id)).sort((a, b) => a.index - b.index || (a.id < b.id ? 1 : -1));
  let at = 0;
  let next = 0;
  for (const r of readRuns(doc)) {
    let from = at;
    for (; next < spots.length && spots[next].index < at + r.s.length; next++) {
      if (!r.ins) out += r.s.slice(from - at, spots[next].index - at);
      from = spots[next].index;
      restore(spots[next].del);
    }
    if (!r.ins) out += r.s.slice(from - at);
    at += r.s.length;
  }
  for (; next < spots.length; next++) restore(spots[next].del);
  return out;
}
