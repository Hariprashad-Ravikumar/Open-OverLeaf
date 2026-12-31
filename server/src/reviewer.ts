import * as Y from 'yjs';
import { adopt } from '../../shared/adopt.js';
import {
  entriesOf,
  erase,
  idOf,
  isMark,
  isNote,
  Letters,
  mend,
  noteAgain,
  noteLeft,
  putBack,
  type Id,
  type Piece,
  type Row,
  type State,
  type Stretch,
} from '../../shared/letters.js';
import { deletionMap, newMarkId, othersIn, readRuns, runsOf, shownWithout } from '../../shared/tracking.js';

type Entries = Map<string, Y.Item>;
const entriesIn = (doc: Y.Doc) => (deletionMap(doc) as unknown as { _map: Entries })._map;

/**
 * Looks at what somebody sent who may only suggest, on a copy of the document.
 *
 * The rule: without their suggestions, the text before and the text after are the same, letter by letter. That is the text
 * as it is now, and every suggestion of somebody else in it. What is written down beside the deletions about which letters
 * are the same ones shows in no text, and works only later, in somebody else's hands. So nothing of that is taken from
 * them. The server writes it itself, and it knows, since the two texts are the same: the letter that now stands at a place
 * is the one that stood there.
 */
export class Trial {
  private copy: Y.Doc | null = null;
  /** What the new words of reviewers said, letter by letter. An undo makes new letters, and only the same ones are taken for them. */
  private said = new Map<string, string>();
  constructor(private doc: Y.Doc) {}

  /** The copy goes along with the document. */
  hear(update: Uint8Array) {
    if (this.copy) Y.applyUpdate(this.copy, update);
  }
  destroy() {
    this.copy?.destroy();
    this.copy = null;
  }

  /** What goes into the document, or null when something else would change than their own suggestions. `also` can turn it down too. */
  take(update: Uint8Array, userId: string, also: (after: Y.Doc) => boolean = () => true): Uint8Array | null {
    for (const late of [false, true]) {
      if (!this.copy) {
        this.copy = new Y.Doc();
        Y.applyUpdate(this.copy, Y.encodeStateAsUpdate(this.doc));
      }
      const made: Uint8Array[] = [];
      const keep = (u: Uint8Array) => void made.push(u);
      this.copy.on('update', keep);
      let fine = false;
      try {
        fine = look(this.doc, this.copy, update, userId, late, this.said) && also(this.copy);
      } catch (e) {
        // No editor sends what can't be read.
        console.error('[suggest]', (e as Error).message);
      }
      this.copy.off('update', keep);
      if (fine) {
        this.remember(userId);
        return Y.mergeUpdates(made);
      }
      this.destroy();
    }
    return null;
  }

  private remember(userId: string) {
    for (const p of Letters.of(this.copy!).text())
      for (let i = 0; p.ins?.u === userId && i < p.s.length; i++) this.said.set(`${p.at[0]},${p.at[1] + i}`, p.s[i]);
    for (const key of this.said.keys()) {
      if (this.said.size <= MOST) break;
      this.said.delete(key);
    }
  }
}
/** Letters to remember for as long as a file is open. */
const MOST = 50_000;

function look(doc: Y.Doc, trial: Y.Doc, update: Uint8Array, userId: string, isLate: boolean, said: Map<string, string>): boolean {
  Y.applyUpdate(trial, update);
  if (trial.store.pendingStructs || trial.store.pendingDs) return false;
  const [had, has] = [entriesIn(doc), entriesIn(trial)];
  const rows = [...has].flatMap(([key, item]) => {
    const old = had.get(key);
    return isNote(key) && !(old && Y.compareIDs(old.id, item.id) && old.deleted === item.deleted) ? [key] : [];
  });
  // Only somebody who decides writes these.
  if (rows.some((key) => /^(yes|took)-/.test(key))) return false;
  const forget = () => {
    const map = deletionMap(trial) as Y.Map<unknown>;
    for (const key of rows.splice(0)) {
      const old = deletionMap(doc).get(key);
      if (old) map.set(key, old);
      else if (map.has(key)) map.delete(key);
    }
  };
  trial.transact(() => onlyNew(doc, trial, rows), 'server');
  adopt(trial, 'server');
  const before = Letters.of(doc);
  // What they say of their copies is needed once more, for their own words.
  const claimed = Letters.of(trial);
  if (isLate) trial.transact(() => (late(doc, trial, before, claimed, userId), forget()), 'server');
  mend(trial, 'server');
  if (othersIn(trial, userId) !== othersIn(doc, userId) || !ownNames(trial, userId)) return false;

  const after = Letters.of(trial);
  // A strike whose words are still in the text shows other words than the ones it is about.
  if (after.foreign || after.twice().length || after.gone.some((g) => g.live.length) || !honest(before, after, userId)) return false;
  const links = sameText(doc, before, after, userId);
  if (!links) return false;
  links.push(...ownWords(doc, before, after, claimed, userId, said));
  const left = givenBack(before, after, userId);
  if (!rows.length && !links.length && !left.length) return true;
  trial.transact(() => {
    forget();
    noteAgain(trial, links);
    noteLeft(trial, left);
  }, 'server');
  mend(trial, 'server');
  // Nothing they wrote beside the deletions is there any more. It still has to be the same text.
  const now = Letters.of(trial);
  return !now.twice().length && !now.owed().length && !!sameText(doc, before, now, userId);
}

/**
 * An undo says of the letters it makes which ones they stand for. Of letters that were here before, the server knows that
 * already. So whatever they say of those goes before anybody goes by it, and what the server wrote down itself stays.
 */
function onlyNew(doc: Y.Doc, trial: Y.Doc, rows: string[]): void {
  const map = deletionMap(trial) as Y.Map<unknown>;
  for (const key of rows) {
    if (!key.startsWith('again-')) continue;
    const old = deletionMap(doc).get(key);
    const { was } = (map.get(key) ?? {}) as { was?: Row[] };
    const stay = (Array.isArray(was) ? was : []).flatMap((r): Row[] => {
      if (!Array.isArray(r) || r.length !== 5 || !r.every((n) => Number.isSafeInteger(n) && n >= 0)) return [];
      const [client, clock, n, wasClient, wasClock] = r;
      const skip = Math.max(0, Y.getState(doc.store, client) - clock);
      return skip < n ? [[client, clock + skip, n - skip, wasClient, wasClock + skip]] : [];
    });
    if (old) map.set(key, old);
    else if (stay.length) map.set(key, { was: stay });
    else if (map.has(key)) map.delete(key);
  }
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
      // Somebody else has it struck, or brought it back already.
      if (p.by.some((b) => b.u !== userId) || after.state(p.newest, 1)?.live.some((x) => String(x) === String(p.newest))) continue;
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

/** Whether every suggestion of theirs has a name that nobody else's has. One that hides behind another would be accepted with it. */
function ownNames(doc: Y.Doc, userId: string): boolean {
  const [own, others] = [new Set<string>(), new Set<string>()];
  const see = (m: unknown) => void (isMark(m) && (m.u === userId ? own : others).add(m.id));
  for (const r of readRuns(doc)) see(r.ins);
  for (const [key, d] of entriesOf(doc)) {
    (d.u === userId ? own : others).add(typeof d.id === 'string' ? d.id : key);
    for (const r of d.runs) see(r.ins);
  }
  for (const id of own) if (others.has(id)) return false;
  return true;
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

/** Goes through both texts side by side. Answers which new letters stand for which old ones, or null when the texts differ. */
function sameText(doc: Y.Doc, before: Letters, after: Letters, userId: string): Row[] | null {
  const [was, is] = [shownWithout(before, userId), shownWithout(after, userId)];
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
function ownWords(doc: Y.Doc, before: Letters, after: Letters, claimed: Letters, userId: string, said: Map<string, string>): Row[] {
  const out: Row[] = [];
  const isNew = ([c, k]: Id) => k >= Y.getState(doc.store, c);
  for (const g of before.gone)
    for (let i = 0; g.ins?.u === userId && i < g.s.length; i++) {
      const at: Id = [g.at[0], g.at[1] + i];
      const there = after.copies(at);
      for (const x of claimed.copies(at)) if (isNew(x) && (there.some((y) => String(y) === String(x)) || after.has(x))) out.push([...x, 1, ...at]);
    }
  if (!said.size) return out;
  for (const p of after.text())
    for (let i = 0; p.ins?.u === userId && i < p.s.length; i++) {
      const at: Id = [p.at[0], p.at[1] + i];
      const old = isNew(at) && claimed.copies(at).find((x) => !isNew(x) && said.get(String(x)) === p.s[i]);
      const was = old && before.state(old, 1);
      // Somebody else can have brought it back at the same moment. As long as it is still their suggestion, one of the two goes.
      if (was && !was.yes && !was.by.length && (!was.live.length || was.ins?.u === userId)) out.push([...at, 1, ...old]);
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
