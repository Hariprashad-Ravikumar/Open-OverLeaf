import * as Y from 'yjs';
import { adopt } from '../../shared/adopt.js';
import { entriesOf, isMark, isNote, Letters, mend, noteAgain, noteLeft, takeBackLeft, type Id, type Row, type Stretch } from '../../shared/letters.js';
import { deletionMap, othersIn, readRuns, shownWithout } from '../../shared/tracking.js';

type Entries = Map<string, Y.Item>;
const entriesIn = (doc: Y.Doc) => (deletionMap(doc) as unknown as { _map: Entries })._map;

/**
 * Looks at what somebody sent who may only suggest. `trial` is a copy of the document where it is tried first.
 * Answers with what goes into the document, or null when something else would change than their own suggestions.
 *
 * The rule: without their suggestions, the text before and the text after are the same, letter by letter. That is the text
 * as it is now, and every suggestion of somebody else in it. What is written down beside the deletions about which letters
 * are the same ones shows in no text, and works only later, in somebody else's hands. So nothing of that is taken from
 * them. The server writes it itself, and it knows, since the two texts are the same: the letter that now stands at a place
 * is the one that stood there.
 */
export function suggested(doc: Y.Doc, trial: Y.Doc, update: Uint8Array, userId: string): Uint8Array | null {
  const made: Uint8Array[] = [];
  const keep = (u: Uint8Array) => void made.push(u);
  trial.on('update', keep);
  try {
    return look(doc, trial, update, userId) ? Y.mergeUpdates(made) : null;
  } finally {
    trial.off('update', keep);
  }
}

function look(doc: Y.Doc, trial: Y.Doc, update: Uint8Array, userId: string): boolean {
  Y.applyUpdate(trial, update);
  if (trial.store.pendingStructs || trial.store.pendingDs) return false;
  const [had, has] = [entriesIn(doc), entriesIn(trial)];
  const rows = [...has].flatMap(([key, item]) => {
    const old = had.get(key);
    return isNote(key) && !(old && Y.compareIDs(old.id, item.id) && old.deleted === item.deleted) ? [key] : [];
  });
  adopt(trial, 'server');
  mend(trial, 'server');
  if (othersIn(trial, userId) !== othersIn(doc, userId) || !ownNames(trial, userId)) return false;

  const [before, after] = [new Letters(doc), new Letters(trial)];
  if (after.foreign || after.twice().length || !honest(before, after, userId)) return false;
  const links = sameText(doc, before, after, userId);
  if (!links) return false;

  const left = givenBack(before, after, userId);
  const again = struckAgain(doc, trial, userId);
  if (!rows.length && !links.length && !left.length && !again.length) return true;
  trial.transact(() => {
    const map = deletionMap(trial) as Y.Map<unknown>;
    for (const key of rows) {
      const old = deletionMap(doc).get(key);
      if (old) map.set(key, old);
      else if (map.has(key)) map.delete(key);
    }
    noteAgain(trial, links);
    for (const x of again) takeBackLeft(trial, after, x.id, x.at);
    for (const x of left) noteLeft(trial, x.key, x.id, x.rows);
  }, 'server');
  // Nothing they wrote beside the deletions is there any more. It still has to be the same text.
  const now = new Letters(trial);
  return !now.twice().length && !now.owed().length && !!sameText(doc, before, now, userId);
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

type LeftRows = Parameters<typeof noteLeft>[3];
/** Letters that they gave back while others still have them struck. */
function givenBack(before: Letters, after: Letters, userId: string): { key: string; id: string; rows: LeftRows }[] {
  const out = new Map<string, { key: string; id: string; rows: LeftRows }>();
  for (const g of before.gone)
    for (const b of g.by) {
      if (b.u !== userId || g.by.length < 2) continue;
      for (let i = 0; i < g.s.length;) {
        const p = after.state([g.at[0], g.at[1] + i], g.s.length - i);
        const n = p?.n ?? 1;
        if (p?.by.length && !p.by.some((c) => c.u === userId)) {
          const x = out.get(b.key) ?? { key: b.key, id: b.id, rows: [] };
          out.set(b.key, x);
          x.rows.push({ at: [g.at[0], g.at[1] + i, n], s: g.s.slice(i, i + n), ...(g.ins && { ins: g.ins }), by: p.by.map((c) => c.key) });
        }
        i += n;
      }
    }
  return [...out.values()];
}

/** Suggestions of theirs that are new here. One can be there again after an undo. */
function struckAgain(doc: Y.Doc, trial: Y.Doc, userId: string): { id: string; at: Stretch[] }[] {
  const gave = new Set([...deletionMap(doc).entries()].flatMap(([key, v]) => (key.startsWith('left-') ? [String(v?.id)] : [])));
  if (!gave.size) return [];
  const old = new Set(entriesOf(doc).map(([key]) => key));
  return entriesOf(trial).flatMap(([key, d]) =>
    d.u === userId && !old.has(key) && gave.has(d.id) ? [{ id: d.id, at: d.runs.flatMap((r) => r.at ?? []) }] : [],
  );
}
