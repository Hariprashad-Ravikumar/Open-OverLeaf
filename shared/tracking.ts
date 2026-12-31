import * as Y from 'yjs';
import { adopt } from './adopt.js';
import {
  accept,
  entriesOf,
  erase,
  hasMarks,
  idOf,
  joinStretches,
  lastAt,
  Letters,
  noteLeft,
  noteTook,
  putBack,
  putBehind,
  sameMark,
  type Claim,
  type Gone,
  type Id,
  type Piece,
  type Stretch,
} from './letters.js';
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

/**
 * One entry in the map of deletions. Only the window that made an entry ever writes it again. Everybody else can take it out,
 * and puts what should be there in its place under a name of its own. So nobody's words are lost when two do that at once.
 */
export interface Deletion extends Mark {
  /** A letter that the first struck word goes with, for windows from before 0.3. */
  pos: unknown;
  runs: Run[];
  /** Before 0.3: other people's suggested deletions that sat inside this one: [id, offset in the removed text]. */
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

export const newMarkId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** The letters to read a document by. One that still has suggestions from before 0.3 is read in a copy that has them as they are now. */
function lettersOf(doc: Y.Doc): Letters {
  const l = Letters.of(doc);
  if (!l.strange.length) return l;
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  adopt(copy);
  return Letters.of(copy);
}

function push(runs: Run[], s: string, ins?: Mark, at?: Stretch) {
  if (!s) return;
  const last = runs[runs.length - 1];
  if (last && sameMark(last.ins, ins)) {
    last.s += s;
    if (last.at && at) last.at = joinStretches(last.at, [at]);
    else delete last.at;
  } else runs.push({ s, ...(ins && { ins }), ...(at && { at: [at] }) });
}

/** The text as runs that share the same insertion mark. */
export function readRuns(doc: Y.Doc): Run[] {
  if (hasMarks(content(doc))) return Letters.of(doc).runs();
  const s = content(doc).toString();
  return s ? [{ s }] : [];
}

export function hasInsertions(doc: Y.Doc): boolean {
  return readRuns(doc).some((r) => r.ins);
}

/** What one person struck at one place. Several entries can be behind it, from several windows or steps. */
export interface Struck {
  /** The suggestions it belongs to. */
  ids: string[];
  index: number;
  del: Mark & { pos: unknown; runs: Run[] };
}

/** Suggested deletions with their current place in the text, in reading order. */
export function readDeletions(doc: Y.Doc): Struck[] {
  if (!deletionMap(doc).size) return [];
  const l = lettersOf(doc);
  let list = struckIn.get(l);
  if (!list) struckIn.set(l, (list = struckOf(l)));
  return list;
}
const struckIn = new WeakMap<Letters, Struck[]>();
function struckOf(l: Letters): Struck[] {
  if (!l.gone.length) return [];
  const entries = new Map(entriesOf(l.doc));
  interface Group {
    keys: Set<string>;
    pieces: Piece[];
    rank: number;
    index: number;
    into?: Group;
  }
  const all: Group[] = [];
  // One suggestion is one thing to decide on, also where words of others stand between its parts.
  const byId = new Map<string, Group>();
  const beside = new Map<string, { index: number; group: Group }>();
  const top = (g: Group): Group => (g.into ? top(g.into) : g);
  for (const g of l.gone) {
    const index = l.indexOf(g.rank);
    for (const u of new Set(g.by.map((b) => b.u))) {
      const claims = g.by.filter((b) => b.u === u);
      const near = beside.get(u);
      const has = [...(near?.index === index ? [near.group] : []), ...claims.flatMap((c) => byId.get(c.id) ?? [])].map(top);
      const group = has[0] ?? { keys: new Set<string>(), pieces: [], rank: g.rank, index };
      if (!has.length) all.push(group);
      for (const other of new Set(has)) {
        if (other === group) continue;
        for (const k of other.keys) group.keys.add(k);
        group.pieces.push(...other.pieces);
        if (other.rank < group.rank) [group.rank, group.index] = [other.rank, other.index];
        other.into = group;
      }
      group.pieces.push({ rank: g.rank, s: claims[0].s, ins: claims[0].ins, at: g.at });
      for (const c of claims) (group.keys.add(c.key), byId.set(c.id, group));
      beside.set(u, { index, group });
    }
  }
  return all
    .filter((g) => !g.into)
    .sort((a, b) => a.rank - b.rank)
    .map((g) => {
      const dels = [...g.keys].map((k): [string, Deletion] => [k, entries.get(k)!]);
      const first = dels[0][1];
      const runs: Run[] = [];
      for (const p of g.pieces.sort((a, b) => a.rank - b.rank)) push(runs, p.s, p.ins, p.at);
      const ids = [...new Set(dels.map(([k, d]) => idOf(k, d)))];
      return { ids, index: g.index, del: { id: ids[0], u: first.u, n: first.n, t: Math.max(...dels.map(([, d]) => d.t)), pos: first.pos, runs } };
    });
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

const joinRuns = (runs: Run[]) => runs.map((r) => r.s).join('');

/** Applies plain edits. Typing inside someone's insertion stays part of that insertion. */
export function applyPlain(doc: Y.Doc, edits: Edit[], marked: boolean): void {
  const text = content(doc);
  doc.transact(() => {
    if (!hasMarks(text) && !deletionMap(doc).size) return typeOver(doc, edits);
    const l = Letters.of(doc);
    const plan = edits.map((e) => {
      const [left, right] = marked && e.insert ? [l.at(e.from - 1), l.at(e.to)] : [];
      return {
        out: l.text(e.from, e.to).map((p) => p.at),
        behind: behind(l, e),
        s: e.insert,
        mark: left && right && sameMark(left.ins, right.ins) ? left.ins : undefined,
      };
    });
    write(doc, plan);
  });
}

/** Puts new words in and takes old ones out. From the end, so that several at one place come in their order. */
function write(doc: Y.Doc, plan: { out: Stretch[]; behind: Id | null; s: string; mark?: Mark }[]): void {
  const last: Id[] = [];
  for (const p of plan.toReversed()) {
    if (p.s) {
      const [client, clock] = putBehind(doc, p.behind, p.s, p.mark);
      last.push([client, clock + p.s.length - 1]);
    }
    erase(doc, p.out);
  }
  typed.set(doc, last);
}

/** The same in a text where nobody ever suggested anything, with a single walk through it. */
function typeOver(doc: Y.Doc, edits: Edit[]): void {
  let [at, item] = [0, content(doc)._start];
  const plan = edits.map((e) => {
    const out: Stretch[] = [];
    let behind: Id | null = null;
    for (; item; item = item.right) {
      if (item.deleted || !item.countable) continue;
      const { client, clock } = item.id;
      const [a, b] = [Math.max(e.from - at, 0), Math.min(e.to - at, item.length)];
      if (a < b) out.push([client, clock + a, b - a]);
      const last = Math.min(Math.max(e.from, e.to) - at, item.length);
      if (last > 0) behind = [client, clock + last - 1];
      // The next one can begin in the same piece.
      if (at + item.length >= e.to) break;
      at += item.length;
    }
    return { out, behind, s: e.insert };
  });
  write(doc, plan);
}

/** The last letters that a window typed. The next one goes on from there, also when a struck word stands right behind them. */
const typed = new WeakMap<Y.Doc, Id[]>();

/** The letter that new words go behind: the last one that they take the place of, or that is struck there, or the one before. */
function behind(l: Letters, { from, to }: Edit): Id | null {
  const last = l.at(to - 1);
  const id: Id | null = last ? [last.at[0], last.at[1]] : null;
  if (id && (from < to || typed.get(l.doc)?.some(([c, k]) => c === id[0] && k === id[1]))) return id;
  return l.before(to) ?? id;
}

/** Applies edits as suggestions by `user`. All of them say where they are in the text as it is now, in order. */
export function applyTracked(doc: Y.Doc, edits: Edit[], user: TrackedUser, now = Date.now()): void {
  if (!edits.length) return;
  const map = deletionMap(doc);
  doc.transact(() => {
    adopt(doc);
    const l = Letters.of(doc);
    const mine = (p?: Piece) => p?.ins?.u === user.id;
    // What this window struck before goes on where it is struck further.
    const open = new Map<string, Piece[]>();
    const near = new Map<number, string>();
    const made = (map as unknown as { _map: Map<string, Y.Item> })._map;
    const here = new Set(entriesOf(doc).flatMap(([key, d]) => (d.u === user.id && made.get(key)?.id.client === doc.clientID ? [key] : [])));
    if (here.size)
      for (const g of l.gone)
        for (const b of g.by) {
          if (!here.has(b.key)) continue;
          const piece = { rank: g.rank, s: b.s, ins: b.ins, at: g.at };
          const list = open.get(b.key);
          if (list) list.push(piece);
          else open.set(b.key, [piece]);
          const index = l.indexOf(g.rank);
          if (!near.has(index)) near.set(index, b.key);
        }
    const places = [...near.keys()].sort((a, b) => a - b);
    const written = new Map<string, Piece[]>();
    let before: { to: number; mark?: Mark } | null = null;
    const plan = edits.map((e) => {
      const removed = l.text(e.from, e.to);
      // Someone's own suggested text just goes away.
      const struck = removed.filter((p) => !mine(p));
      if (struck.length) {
        const next = places[lastAt(places, e.from - 1, (x) => x) + 1];
        const key = (next <= e.to ? near.get(next) : undefined) ?? newMarkId();
        written.set(key, [...(written.get(key) ?? open.get(key) ?? []), ...struck]);
      }
      const [left, right] = e.insert ? [l.at(e.from - 1), l.at(e.to)] : [];
      const mark: Mark | undefined = !e.insert
        ? undefined
        : mine(left)
          ? left!.ins
          : before?.to === e.from && before.mark
            ? before.mark
            : mine(right)
              ? right!.ins
              : { id: newMarkId(), u: user.id, n: user.name, t: now };
      before = { to: e.to, mark };
      return { out: removed.map((p) => p.at), behind: behind(l, e), s: e.insert, mark };
    });
    write(doc, plan);
    for (const [key, pieces] of written) {
      const was = open.has(key) ? map.get(key) : undefined;
      map.set(key, { id: was ? idOf(key, was) : key, u: user.id, n: user.name, t: now, ...runsOf(pieces) });
    }
  });
}

/** Pieces in the order in which they stand, as an entry holds them. */
export function runsOf(pieces: Piece[]): Pick<Deletion, 'pos' | 'runs'> {
  const runs: Run[] = [];
  const all = [...pieces].sort((a, b) => a.rank - b.rank);
  for (const p of all) push(runs, p.s, p.ins, p.at);
  const [client, clock] = all[0].at;
  return { pos: { tname: 'content', item: { client, clock }, assoc: -1 }, runs };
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
  for (const { ids, index, del } of readDeletions(doc)) {
    const next = startsAt.get(index)?.find((c) => c.kind === 'insert' && c.user === del.u);
    if (next) {
      next.kind = 'replace';
      next.ids.unshift(...ids);
      next.deleted = joinRuns(del.runs);
      next.time = Math.max(next.time, del.t);
    } else out.push({ ids, kind: 'delete', from: index, to: index, inserted: '', deleted: joinRuns(del.runs), user: del.u, name: del.n, time: del.t });
  }
  return [...out, ...inserts.values()].sort((a, b) => a.from - b.from);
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

/** Makes every line end one letter, in the text and in what is struck. Everything else keeps its place. */
export function evenLines(doc: Y.Doc, origin: unknown): void {
  const text = content(doc);
  const map = deletionMap(doc);
  const s = text.toString();
  const all = entriesOf(doc).filter(([, d]) => joinRuns(d.runs).includes('\r'));
  if (!s.includes('\r') && !all.length) return;
  const mark = markFinder(readRuns(doc));
  doc.transact(() => {
    // From the end, so that places further up stay where they are.
    for (let i = s.lastIndexOf('\r'); i >= 0; i = i ? s.lastIndexOf('\r', i - 1) : -1) {
      if (s[i + 1] !== '\n') text.insert(i + 1, '\n', mark(i) ? { ins: mark(i) } : {});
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

/** Puts back what these claims took out, unless somebody else struck it too, or it stays out with `drop`. Nobody else's suggestion is touched. */
export function giveBack(doc: Y.Doc, list: { g: Gone; freed: Claim[]; drop?: boolean }[]): void {
  const [back, left]: [Piece[], Piece[]] = [[], []];
  const [out, took]: [Stretch[], Stretch[]] = [[], []];
  for (const { g, freed, drop } of list) {
    // Somebody may have brought it back without knowing that it was struck. A new copy stays whoever takes that one out now.
    for (const id of g.live) out.push([...id, g.s.length]);
    if (drop) took.push(g.at);
    else (g.by.length > freed.length ? left : back).push(g);
  }
  putBack(doc, back);
  erase(doc, out);
  noteTook(doc, took);
  noteLeft(
    doc,
    left.map((g) => ({ at: g.at, s: g.s, ...(g.ins && { ins: g.ins }) })),
  );
}

/** Accepts or rejects suggestions. Pass null for all of them. */
export function settle(doc: Y.Doc, ids: string[] | null, yes: boolean): void {
  const map = deletionMap(doc);
  const want = ids && new Set(ids);
  const wanted = (id: string) => !want || want.has(id);
  doc.transact(() => {
    adopt(doc);
    const l = Letters.of(doc);
    const words = l.text().filter((p) => p.ins && wanted(p.ins.id));
    const struck = l.gone.flatMap((g) => {
      const freed = g.by.filter((b) => wanted(b.id));
      // Rejecting both the deletion and the insertion it removed leaves nothing to put back.
      return freed.length ? [{ g, freed, drop: yes || !!(g.ins && wanted(g.ins.id)) }] : [];
    });
    for (const [key, d] of entriesOf(doc)) if (wanted(idOf(key, d))) map.delete(key);
    if (yes) accept(doc, words);
    else
      erase(
        doc,
        words.map((p) => p.at),
      );
    giveBack(doc, struck);
  });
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

/** Letters of the text as it is without one person's suggestions, and what else is said of them. */
export interface Shown {
  s: string;
  tag: string;
  at: Stretch;
}
/** `from` and `to` are ranks, for a part of the text. */
export function shownWithout(l: Letters, userId: string, from = 0, to = Infinity): Shown[] {
  const out: Shown[] = [];
  const add = (p: Piece, tag = '') => {
    if (p.ins?.u !== userId) out.push({ s: p.s, tag: p.ins ? JSON.stringify([p.ins.id, p.ins.u, tag]) : tag, at: p.at });
  };
  const text = l.text(l.indexOf(from), to === Infinity ? l.length : l.indexOf(to));
  const others = [...l.owed(), ...l.gone].filter((p) => p.rank >= from && p.rank < to);
  for (const piece of [...text, ...others].sort((a, b) => a.rank - b.rank)) {
    if (!('by' in piece)) {
      add(piece);
      continue;
    }
    const g = piece as Gone;
    if (g.live.length) continue;
    // What others struck stands in the text too, with the name of the entry, so that it shows when it was moved.
    const theirs = g.by.filter((b) => b.u !== userId);
    // Words that are no longer what they were would come back as others when this suggestion is rejected.
    for (const b of g.by)
      if (b.u === userId && theirs.length && (b.s !== theirs[0].s || !sameMark(b.ins, theirs[0].ins))) out.push({ s: b.s, tag: 'not true', at: g.at });
    if (theirs.length) add({ ...g, s: theirs[0].s, ins: theirs[0].ins }, theirs.map((b) => b.key).join());
    else add(g);
  }
  return out;
}
/** What others suggested to strike, and whatever else is in the document. */
export const othersIn = (doc: Y.Doc, userId: string): string =>
  JSON.stringify([
    entriesOf(doc)
      .filter(([, d]) => d.u !== userId)
      .map(([key, { pos: _pos, inner: _inner, ...rest }]) => [key, rest] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    [...doc.share.keys()].filter((k) => k !== 'content' && k !== 'deletions'),
  ]);

/**
 * The document as it would read without this user's own suggestions. Nothing that a reviewer does may change it. See
 * server/src/reviewer.ts for how the server looks at what they send.
 */
export function viewWithout(doc: Y.Doc, userId: string): string {
  const l = lettersOf(doc);
  if (l.foreign) return 'embedded object';
  const out: [string, string][] = [];
  for (const p of shownWithout(l, userId)) {
    const last = out.at(-1);
    if (last && last[1] === p.tag) last[0] += p.s;
    else out.push([p.s, p.tag]);
  }
  return JSON.stringify([out, othersIn(doc, userId), l.twice().length]);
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
  const l = lettersOf(doc);
  return [...l.text(), ...l.owed(), ...l.gone.filter((g) => !g.live.length)]
    .sort((a, b) => a.rank - b.rank)
    .map((p) => (p.ins ? '' : p.s))
    .join('');
}
