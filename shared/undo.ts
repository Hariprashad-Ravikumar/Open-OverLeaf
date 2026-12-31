import * as Y from 'yjs';
import { Letters, noteAgain, noteLeft, piecesOf, putBehind, Spans, takeLetters, type Id, type Stretch } from './letters.js';
import { ACCEPTS, deletionMap, type Deletion, type Mark } from './tracking.js';

/** What the suggestions took out before, by letter: the mark on it, and which of them did. */
type Claimed = Map<string, { ins?: Mark; by: string[] }>;
type Popped = Parameters<Y.UndoManager['emit']>;

/**
 * Undo and redo for a text with suggestions, for one of several people. Yjs brings words back without asking whether
 * somebody else struck them too, or whether a suggestion was decided on meanwhile. Those are taken out again in the same
 * step, so that nobody ever sees them.
 */
export class Undo extends Y.UndoManager {
  private late: Popped[] | null = null;

  constructor(doc: Y.Doc, options: ConstructorParameters<typeof Y.UndoManager>[1] = {}) {
    // What is written down about letters stays true whatever is undone.
    const deleteFilter = (item: Y.Item) => !item.parentSub?.startsWith('again-');
    super([doc.getText('content'), deletionMap(doc)], { deleteFilter, ...options });
    // Which letters each step struck as a suggestion, to tell them from those that were simply deleted.
    const note = ({ stackItem, changedParentTypes }: { stackItem: { meta: Map<unknown, unknown> }; changedParentTypes: Map<unknown, Y.YEvent<never>[]> }) => {
      const map = deletionMap(doc);
      const events = changedParentTypes.get(map);
      if (!events) return;
      const struck = (stackItem.meta.get(Undo) as Set<string> | undefined) ?? new Set<string>();
      stackItem.meta.set(Undo, struck);
      for (const e of events)
        for (const key of (e as unknown as Y.YMapEvent<Deletion>).keysChanged) {
          const runs = map.get(key)?.runs;
          if (Array.isArray(runs)) for (const r of runs) for (const id of (r.at ?? []).flatMap(each)) struck.add(String(id));
        }
    };
    this.on('stack-item-added', note as never);
    this.on('stack-item-updated', note as never);
    // Accepting a suggestion changes its mark, and then the way back does too.
    const accepted = (tr: Y.Transaction) => tr.meta.has(ACCEPTS) && (this.undoing ? this.redoStack : this.undoStack).at(-1)?.meta.set(ACCEPTS, true);
    doc.on('afterTransaction', accepted);
    (this.on as (event: string, fn: () => void) => void).call(this, 'destroy', () => doc.off('afterTransaction', accepted));
  }

  override undo() {
    return this.step('undoing', this.undoStack, () => super.undo());
  }
  override redo() {
    return this.step('redoing', this.redoStack, () => super.redo());
  }
  /** Whoever hears of it finds everything in its place, and not half done. */
  override emit(...args: Popped) {
    if (this.late && args[0] === 'stack-item-popped') this.late.push(args);
    else super.emit(...args);
  }

  private step<T>(which: 'undoing' | 'redoing', stack: Y.UndoManager['undoStack'], fn: () => T): T {
    const map = deletionMap(this.doc);
    // Nobody ever suggested anything here.
    if (!(map as unknown as { _map: Map<string, unknown> })._map.size) return fn();
    const suggested = stack.at(-1)?.meta.get(Undo) as Set<string> | undefined;
    const claimed: Claimed = new Map();
    map.forEach((d, of) => {
      if (Array.isArray(d?.runs))
        for (const r of d.runs)
          for (const id of (r.at ?? []).flatMap(each)) claimed.set(String(id), { ins: r.ins, by: [...(claimed.get(String(id))?.by ?? []), of] });
    });
    const marks = stack.at(-1)?.meta.has(ACCEPTS) ? null : new Marks(this.doc);
    this.late = [];
    try {
      return this.doc.transact((tr) => {
        const from = tr.beforeState.get(this.doc.clientID) ?? 0;
        const res = fn();
        // Yjs looks at this when the transaction ends, to know which stack the way back goes on.
        this[which] = true;
        this.settle(from, claimed, suggested);
        if (marks) marks.keep();
        else tr.meta.set(ACCEPTS, true);
        return res;
      }, this);
    } finally {
      this[which] = false;
      const late = this.late;
      this.late = null;
      for (const args of late) super.emit(...args);
    }
  }

  private settle(from: number, claimed: Claimed, suggested: Set<string> | undefined) {
    const { doc } = this;
    const text = doc.getText('content');
    const back: { item: Y.Item; to: Id }[] = [];
    for (let item = text._start; item; item = item.right) {
      const to = item.redone;
      if (to && to.client === doc.clientID && to.clock >= from && item.countable) back.push({ item, to: [to.client, to.clock] });
    }
    if (!back.length) return;
    const now = Letters.of(doc);
    if (!now) {
      noteAgain(
        doc,
        back.map(({ item, to }) => [...to, item.length, item.id.client, item.id.clock]),
      );
      return;
    }
    // Yjs puts single words before the place where they were, and so out of their order when there are several. They are
    // put in again letter by letter behind the newest letter that they stand for.
    const { same } = now;
    const struck = new Map(
      now.gone.flatMap((g) => g.at.flatMap(each).flatMap((id) => same.all(...id).map((x) => [String(x), g.by.map((b) => b.id)] as const))),
    );
    const left: Parameters<typeof noteLeft>[1] = new Map();
    const fresh = back.flatMap(({ item, to }) => each([...to, item.length]));
    const wanted: { rank: number; behind: Id; was: Id; c: string; ins?: Mark }[] = [];
    for (const { item, to } of back) {
      const words = now.says(to, item.length);
      const mark = now.markOf(to);
      for (let i = 0; i < words.length; i++) {
        const was: Id = [item.id.client, item.id.clock + i];
        const all = same.all(...was);
        // Somebody else struck it too, or brought it back already.
        const known = all.find((id) => claimed.has(String(id)));
        const { ins, by = [] } = claimed.get(String(known)) ?? {};
        const others = all.map((id) => struck.get(String(id))).find(Boolean);
        if (others) {
          const { id } = now.newest(was)!;
          for (const b of by) if (!others.includes(b)) left.set(b, [...(left.get(b) ?? []), { at: [...id, 1], s: words[i], ...(ins && { ins }), by: others }]);
          continue;
        }
        if (now.indexes(all).length) continue;
        // It was struck as a suggestion, and nobody suggests that any more: somebody has decided.
        if (!known && !mark && all.some((id) => suggested?.has(String(id)))) continue;
        const { id: behind, rank } = now.newest(was)!;
        wanted.push({ rank, behind, was, c: words[i], ins: known ? ins : mark });
      }
    }
    wanted.sort((a, b) => a.rank - b.rank);
    takeLetters(doc, now, fresh);
    const rows: Parameters<typeof noteAgain>[1] = [];
    for (let i = 0; i < wanted.length;) {
      let j = i + 1;
      while (wanted[j] && wanted[j].rank === wanted[j - 1].rank + 1 && wanted[j].ins?.id === wanted[i].ins?.id) j++;
      const row = wanted.slice(i, j);
      const [client, clock] = putBehind(doc, row.at(-1)!.behind, row.map((x) => x.c).join(''), row[0].ins);
      row.forEach(({ was }, k) => {
        const last = rows.at(-1);
        if (last && last[0] === client && last[1] + last[2] === clock + k && last[3] === was[0] && last[4] + last[2] === was[1]) last[2]++;
        else rows.push([client, clock + k, 1, ...was]);
      });
      i = j;
    }
    noteAgain(doc, rows);
    noteLeft(doc, left);
    // The next undo follows these words through what Yjs had made of them.
    const made = new Map(rows.flatMap(([c, k, n, wc, wk]) => Array.from({ length: n }, (_, i) => [`${wc},${wk + i}`, [c, k + i] as Id] as const)));
    doc.transact((tr) => {
      for (const { item, to } of back)
        for (let i = 0; i < item.length;) {
          const next = made.get(`${item.id.client},${item.id.clock + i}`);
          let n = 1;
          for (; next && i + n < item.length; n++) {
            const then = made.get(`${item.id.client},${item.id.clock + i + n}`);
            if (then?.[0] !== next[0] || then[1] !== next[1] + n) break;
          }
          if (next) {
            if (i + n < item.length) Y.getItemCleanStart(tr, Y.createID(to[0], to[1] + i + n));
            Y.getItemCleanStart(tr, Y.createID(to[0], to[1] + i)).redone = Y.createID(...next);
          }
          i += n;
        }
    });
  }
}

const each = ([client, clock, n]: Stretch): Id[] => Array.from({ length: n }, (_, i): Id => [client, clock + i]);

/** The marks of the letters that are in the text now. An undo takes the end of one away when the next one began right there, and then it spreads. */
class Marks {
  private were: Spans<{ from: Id; n: number; ins?: Mark }>;
  constructor(private doc: Y.Doc) {
    this.were = new Spans(piecesOf(doc).map(({ at: [[client, clock, n]], ins }) => ({ from: [client, clock], n, ins })));
  }
  keep() {
    const text = this.doc.getText('content');
    const wrong: { from: number; to: number; ins: Mark | null }[] = [];
    let at = 0;
    for (const {
      at: [[client, clock, length]],
      ins,
    } of piecesOf(this.doc))
      for (let i = 0; i < length;) {
        const { list, n } = this.were.at([client, clock + i]);
        const step = Math.min(n, length - i);
        if (list[0] && list[0].ins?.id !== ins?.id) wrong.push({ from: at, to: at + step, ins: list[0].ins ?? null });
        at += step;
        i += step;
      }
    for (const w of wrong) text.format(w.from, w.to - w.from, { ins: w.ins });
  }
}
