import * as Y from 'yjs';
import { adopt, ADOPTED } from './adopt.js';
import {
  accept,
  entriesOf,
  erase,
  forgetTook,
  hasMarks,
  idOf,
  isMark,
  Letters,
  MARKED,
  putBack,
  sameMark,
  suggestAgain,
  type Claim,
  type Id,
  type Marked,
  type Piece,
  type Row,
  type State,
  type Stretch,
} from './letters.js';
import { deletionMap, giveBack, newMarkId, runsOf, type Deletion, type Mark } from './tracking.js';

/** Letters that a step did something with, and the mark that they had. */
interface Bit {
  at: Stretch;
  s: string;
  ins?: Mark;
}
/** Letters that a suggestion struck or gave back. */
interface Struck extends Bit {
  of: Mark;
}
/** What one step did. No letter is in it twice, so each can be turned round without a thought for the others. */
interface Act {
  typed: Bit[];
  deleted: Bit[];
  /** `gone` when it was not in the text before, since this took back that the suggestion was accepted. */
  struck: (Struck & { gone: boolean })[];
  /** Struck no more. `back` when that was a rejection, and not an acceptance. */
  freed: (Struck & { back: boolean })[];
  marked: Marked[];
}
type Popped = Parameters<Y.UndoManager['emit']>;
const ACTS = 'acts';

/**
 * Undo and redo for a text with suggestions, for one of several people. Yjs would take back what it did to the document,
 * and that is not what somebody did to the words: undoing a rejection deletes words, for one, and somebody else may have
 * struck, rejected or accepted them since. So each step says what it did to which letters, and only letters that are
 * still as the step left them are turned round. What somebody else has decided meanwhile stays.
 *
 * No step can take a word away that it didn't type itself, unless a suggestion says so.
 */
export class Undo extends Y.UndoManager {
  /** Letters that this window brought back. A server doesn't take a reviewer's word for that. */
  private rows = new Map<string, Row[]>();
  private added: { meta: Map<unknown, unknown>; fresh: boolean } | null = null;

  constructor(doc: Y.Doc, options: ConstructorParameters<typeof Y.UndoManager>[1] = {}) {
    super([doc.getText('content'), deletionMap(doc)], options);
    this.on('stack-item-added', ({ stackItem }: { stackItem: { meta: Map<unknown, unknown> } }) => (this.added = { meta: stackItem.meta, fresh: true }));
    this.on('stack-item-updated', ({ stackItem }: { stackItem: { meta: Map<unknown, unknown> } }) => (this.added = { meta: stackItem.meta, fresh: false }));
    const note = (tr: Y.Transaction) => {
      const { added } = this;
      this.added = null;
      if (!added) return;
      const act = this.look(tr);
      const acts = (added.fresh ? undefined : added.meta.get(ACTS)) as Act[] | undefined;
      if (acts && !join(acts.at(-1)!, act)) acts.push(act);
      if (!acts) added.meta.set(ACTS, [act]);
    };
    doc.on('afterTransaction', note);
    (this.on as (event: string, fn: () => void) => void).call(this, 'destroy', () => doc.off('afterTransaction', note));
  }

  override undo() {
    return this.step('undoing', this.undoStack);
  }
  override redo() {
    return this.step('redoing', this.redoStack);
  }

  private step(which: 'undoing' | 'redoing', stack: Y.UndoManager['undoStack']) {
    for (let item; (item = stack.pop());) {
      const acts = (item.meta.get(ACTS) as Act[] | undefined) ?? [];
      let done = false;
      let types: unknown;
      this[which] = true;
      try {
        this.doc.transact((tr) => {
          for (const act of acts.toReversed()) this.turnRound(act);
          types = tr.changedParentTypes;
          done = tr.changed.size > 0;
        }, this);
      } finally {
        this[which] = false;
      }
      if (!done) continue;
      const type = which === 'undoing' ? 'undo' : 'redo';
      this.emit(...(['stack-item-popped', [{ stackItem: item, type, origin: this, changedParentTypes: types }, this]] as unknown as Popped));
      return item;
    }
    return null;
  }

  private letters(): Letters {
    const map = deletionMap(this.doc);
    const gone = [...this.rows].flatMap(([key, rows]) => (map.has(key) ? [] : rows));
    return gone.length ? new Letters(this.doc, gone) : Letters.of(this.doc);
  }

  // ---------------------------------------------------------------- what a step did
  private look(tr: Y.Transaction): Act {
    const { doc } = this;
    const text = doc.getText('content');
    const map = deletionMap(doc);
    const act: Act = { typed: [], deleted: [], struck: [], freed: [], marked: tr.meta.get(MARKED) ?? [] };
    // By suggestion, since an entry can be written anew under another name.
    const was = new Map<string, { of: Mark; bits: Bit[] }>();
    const is = new Map<string, { of: Mark; bits: Bit[] }>();
    const read = (into: typeof was, key: string, d: Deletion | undefined) => {
      if (!Array.isArray(d?.runs)) return;
      const id = idOf(key, d);
      const x = into.get(id) ?? { of: { id, u: d.u, n: d.n, t: d.t }, bits: [] };
      into.set(id, x);
      for (const r of d.runs) {
        let done = 0;
        for (const at of r.at ?? []) x.bits.push({ at, s: r.s.slice(done, (done += at[2])), ...(isMark(r.ins) && { ins: r.ins }) });
      }
    };
    for (const e of (tr.changedParentTypes.get(map as never) ?? []) as unknown as Y.YMapEvent<Deletion>[])
      for (const [key, { oldValue }] of e.changes.keys) {
        const now = map.get(key);
        const { was: rows } = (now ?? {}) as { was?: Row[] };
        if (key.startsWith('again-') && Array.isArray(rows)) this.rows.set(key, rows);
        read(was, key, (tr.meta.get(ADOPTED) as Map<string, Deletion> | undefined)?.get(key) ?? (oldValue as Deletion | undefined));
        read(is, key, now);
      }
    const struck = new Set<string>();
    const back = new Set<string>();
    // Letters that are typed or deleted in a piece have one mark.
    const marks = hasMarks(text);
    const l = was.size || is.size || marks ? this.letters() : null;
    if (l && (was.size || is.size)) {
      const each = (bits: Bit[], fn: (p: State, bit: Bit, off: number) => void) => {
        for (const bit of bits)
          for (let i = 0; i < bit.at[2];) {
            const p = l.state([bit.at[0], bit.at[1] + i], bit.at[2] - i);
            if (p) fn(p, bit, i);
            i += p?.n ?? 1;
          }
      };
      const ranks = (bits: Bit[] = []) => {
        const out = new Set<number>();
        each(bits, (p) => {
          for (let k = 0; k < p.n; k++) out.add(p.rank + k);
        });
        return out;
      };
      const only = (list: typeof was, others: typeof was, fn: (x: Struck, p: State) => void) => {
        for (const [id, { of, bits }] of list) {
          const there = ranks(others.get(id)?.bits);
          each(bits, (p, bit, off) => {
            for (let a = 0; a < p.n;) {
              const skip = there.has(p.rank + a);
              let b = a + 1;
              while (b < p.n && there.has(p.rank + b) === skip) b++;
              const at: Stretch = [p.newest[0], p.newest[1] + a, b - a];
              if (!skip) fn({ of, at, s: bit.s.slice(off + a, off + b), ...(bit.ins && { ins: bit.ins }) }, p);
              a = b;
            }
          });
        }
      };
      const old = (id: Id) => id[1] < (tr.beforeState.get(id[0]) ?? 0) && Y.isDeleted(tr.deleteSet, Y.createID(...id));
      only(is, was, (x) => {
        // Piece by piece, since what stands together now may have been apart.
        for (let i = 0; i < x.at[2]; i++) {
          const at: Id = [x.at[0], x.at[1] + i];
          const held = l.state(at, 1)!.by.some((b) => b.id !== x.of.id && (was.has(b.id) || !is.has(b.id)));
          put(act.struck, { ...x, at: [...at, 1], s: x.s[i], gone: !held && !l.copies(at).some(old) }, sameStrike);
        }
      });
      only(was, is, (x, p) => {
        act.freed.push({ ...x, back: p.live.length > 0 || p.by.length > 0 });
        if (p.live.length) for (const id of p.live) note(back, [...id, x.at[2]]);
      });
      const seen = new Set<Id[]>();
      // Words that a suggestion took away are none that were deleted, whichever copy of them it was.
      for (const x of [...act.struck, ...act.freed]) for (let i = 0; i < x.at[2]; i++) seen.add(l.copies([x.at[0], x.at[1] + i]));
      for (const ids of seen) for (const id of ids) struck.add(String(id));
    }
    const bits = (item: Y.Item, except: Set<string>, into: Bit[]) => {
      if (item.parent !== text || !(item.content instanceof Y.ContentString)) return;
      const { str } = item.content;
      const { client, clock } = item.id;
      for (let a = 0; a < str.length;) {
        const skip = except.has(`${client},${clock + a}`);
        const mark = l?.mark([client, clock + a]);
        const end = Math.min(str.length, a + (mark?.n ?? Infinity));
        let b = a + 1;
        while (b < end && except.has(`${client},${clock + b}`) === skip) b++;
        if (!skip) put(into, { at: [client, clock + a, b - a], s: str.slice(a, b), ...(mark?.ins && { ins: mark.ins }) });
        a = b;
      }
    };
    tr.afterState.forEach((end, client) => {
      let clock = tr.beforeState.get(client) ?? 0;
      while (clock < end) {
        const item = Y.getItem(doc.store, Y.createID(client, clock)) as Y.Item | Y.GC;
        if (item instanceof Y.Item && !item.deleted) bits(item, back, act.typed);
        clock = item.id.clock + item.length;
      }
    });
    Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
      // What came and went in one step never was there.
      if (item instanceof Y.Item && item.id.clock < (tr.beforeState.get(item.id.client) ?? 0)) bits(item, struck, act.deleted);
    });
    return act;
  }

  // ---------------------------------------------------------------- the way back
  private turnRound(act: Act) {
    const { doc } = this;
    adopt(doc);
    const l = this.letters();
    const owed = new Set(l.owed().map((p) => p.rank));
    const each = <T extends { at: Stretch }>(list: T[], fn: (x: T, p: State, off: number) => void) => {
      for (const x of list)
        for (let i = 0; i < x.at[2];) {
          const p = l.state([x.at[0], x.at[1] + i], x.at[2] - i);
          if (p) fn(x, p, i);
          i += p?.n ?? 1;
        }
    };
    const out: Stretch[] = [];
    const back: Piece[] = [];
    const again = new Map<string, { of: Mark; pieces: Piece[] }>();
    const free = new Map<string, Map<number, boolean>>();
    const [suggest, yes]: [Piece[], Piece[]] = [[], []];
    const [there, gone] = [(p: State) => p.live.length > 0 && !p.by.length, (p: State) => !p.live.length && !p.by.length];
    /** Nobody brought it back and took it away again since. */
    const same = (p: State, at: Stretch, off: number) => p.newest[0] === at[0] && p.newest[1] === at[1] + off;
    each(act.typed, (x, p) => {
      if (there(p) && sameMark(p.ins, x.ins)) for (const id of p.live) out.push([...id, p.n]);
    });
    each(act.deleted, (x, p, off) => {
      if (gone(p) && same(p, x.at, off) && !owed.has(p.rank)) back.push({ rank: p.rank, s: x.s.slice(off, off + p.n), ins: x.ins, at: [...p.newest, p.n] });
    });
    each(act.marked, (x, p) => {
      if (!there(p) || !sameMark(p.ins, x.now)) return;
      for (const id of p.live) {
        const piece: Piece = { rank: p.rank, s: '', at: [...id, p.n], ins: x.was ?? p.ins };
        (x.was ? suggest : yes).push(piece);
      }
    });
    each(act.freed, (x, p, off) => {
      // They have struck it anew meanwhile.
      if (p.by.some((b) => b.u === x.of.u)) return;
      // Somebody has accepted it as a new word, or taken that back.
      if (there(p) && !sameMark(p.ins, x.ins)) return;
      if (gone(p) && !owed.has(p.rank) && (x.back || !same(p, x.at, off))) return;
      const y = again.get(x.of.id) ?? { of: x.of, pieces: [] };
      again.set(x.of.id, y);
      const s = x.s.slice(off, off + p.n);
      y.pieces.push({ rank: p.rank, s, ins: p.by[0]?.ins ?? (p.live.length ? p.ins : x.ins), at: [...p.newest, p.n] });
      for (const id of p.live) out.push([...id, p.n]);
    });
    each(act.struck, (x, p) => {
      for (const b of p.by) {
        if (b.id !== x.of.id) continue;
        const f = free.get(b.key) ?? new Map<number, boolean>();
        free.set(b.key, f);
        for (let k = 0; k < p.n; k++) f.set(p.rank + k, x.gone);
      }
    });

    const map = deletionMap(doc);
    forgetTook(
      doc,
      l,
      [...again.values()].flatMap((x) => x.pieces.map((p) => p.at)),
    );
    accept(doc, yes);
    suggestAgain(doc, l, suggest);
    const entries = new Map(entriesOf(doc));
    if (free.size) {
      const list: Parameters<typeof giveBack>[1] = [];
      const rest = new Map<string, Piece[]>([...free.keys()].map((key) => [key, []]));
      for (const g of l.gone) {
        const mine = g.by.filter((b) => free.has(b.key));
        for (let a = 0; mine.length && a < g.s.length;) {
          const has = (k: number) => mine.map((b) => free.get(b.key)!.get(g.rank + k)).join();
          let b = a + 1;
          while (b < g.s.length && has(b) === has(a)) b++;
          const cut = (c: { s: string }) => c.s.slice(a, b);
          const at: Stretch = [g.at[0], g.at[1] + a, b - a];
          const freed: Claim[] = [];
          const by = g.by.map((c) => {
            const claim = { ...c, s: cut(c) };
            if (!free.has(c.key)) return claim;
            if (free.get(c.key)!.has(g.rank + a)) freed.push(claim);
            else rest.get(c.key)!.push({ rank: g.rank + a, s: claim.s, ins: c.ins, at });
            return claim;
          });
          if (freed.length)
            list.push({
              g: { rank: g.rank + a, s: cut(g), ins: g.ins, at, by, live: g.live.map(([c, k]): Id => [c, k + a]) },
              freed,
              drop: mine.some((b) => free.get(b.key)!.get(g.rank + a)),
            });
          a = b;
        }
      }
      const made = (map as unknown as { _map: Map<string, Y.Item> })._map;
      for (const [key, pieces] of rest) {
        const d = entries.get(key)!;
        const mine = made.get(key)?.id.client === doc.clientID;
        if (!pieces.length || !mine) map.delete(key);
        if (pieces.length) map.set(mine ? key : `${idOf(key, d)}~${newMarkId()}`, { ...d, id: idOf(key, d), ...runsOf(pieces) });
      }
      giveBack(doc, list);
    }
    for (const { of, pieces } of again.values()) {
      // Under a name of its own. Whoever made the first one may have written it anew at the same moment.
      map.set(`${of.id}~${newMarkId()}`, { ...of, ...runsOf(pieces) });
    }
    putBack(doc, back);
    erase(doc, out);
  }
}

const touches = (a: { at: Stretch }[], b: { at: Stretch }[]) => a.some(({ at: [c, k, n] }) => b.some(({ at: [d, i, m] }) => c === d && k < i + m && i < k + n));

/** Adds letters to a list, and to the last ones in it where they go on from there. */
function put<T extends Bit>(list: T[], x: T, same: (a: T, b: T) => boolean = (a, b) => sameMark(a.ins, b.ins)): void {
  const last = list.at(-1);
  const goesOn = last && last.at[0] === x.at[0] && same(last, x);
  if (goesOn && last.at[1] + last.at[2] === x.at[1]) list[list.length - 1] = { ...last, at: [last.at[0], last.at[1], last.at[2] + x.at[2]], s: last.s + x.s };
  else if (goesOn && x.at[1] + x.at[2] === last.at[1]) list[list.length - 1] = { ...last, at: [x.at[0], x.at[1], last.at[2] + x.at[2]], s: x.s + last.s };
  else list.push(x);
}

const sameStrike = (a: Act['struck'][number], b: Act['struck'][number]) => a.of.id === b.of.id && a.gone === b.gone && sameMark(a.ins, b.ins);

/** Makes one act of two, where the second did nothing to letters of the first but delete what that had typed. */
function join(a: Act, b: Act): boolean {
  const lists = (x: Act) => [x.typed, x.deleted, x.struck, x.freed, x.marked];
  const typed = b.deleted.filter((x) => touches([x], a.typed));
  for (const x of lists(b)) for (const y of lists(a)) if (y !== a.typed || x !== b.deleted) if (touches(x, y)) return false;
  if (typed.length) {
    // All of it, or it stays two.
    const kept: Bit[] = [];
    for (const t of a.typed) {
      let [clock, s] = [t.at[1], t.s];
      const holes = typed.filter((x) => touches([x], [t])).sort((x, y) => x.at[1] - y.at[1]);
      for (const h of holes) {
        if (h.at[1] < clock || h.at[1] + h.at[2] > t.at[1] + t.at[2]) return false;
        const n = h.at[1] - clock;
        if (n) kept.push({ ...t, at: [t.at[0], clock, n], s: s.slice(0, n) });
        s = s.slice(n + h.at[2]);
        clock = h.at[1] + h.at[2];
      }
      if (s) kept.push({ ...t, at: [t.at[0], clock, s.length], s });
    }
    a.typed = kept;
  }
  for (const x of b.typed) put(a.typed, x);
  for (const x of b.deleted) if (!typed.includes(x)) put(a.deleted, x);
  for (const x of b.struck) put(a.struck, x, sameStrike);
  a.freed.push(...b.freed);
  a.marked.push(...b.marked);
  return true;
}

function note(into: Set<string>, [client, clock, n]: Stretch) {
  for (let i = 0; i < n; i++) into.add(`${client},${clock + i}`);
}
