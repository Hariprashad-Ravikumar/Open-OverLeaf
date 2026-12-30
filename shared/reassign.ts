import type * as Y from 'yjs';
import { deletionMap, readRuns, type Deletion, type Run, type TrackedUser } from './tracking.js';

/** Gives one person's suggestions to another. The text and the suggestions stay as they are. */
export function reassign(doc: Y.Doc, from: string, to: TrackedUser): void {
  const theirs = { u: to.id, n: to.name };
  const text = doc.getText('content');
  let at = 0;
  for (const r of readRuns(doc)) {
    if (r.ins?.u === from) text.format(at, r.s.length, { ins: { ...r.ins, ...theirs } });
    at += r.s.length;
  }
  const map = deletionMap(doc);
  const runs = (list: Run[]) => list.map((r) => (r.ins?.u === from ? { ...r, ins: { ...r.ins, ...theirs } } : r));
  const next: Deletion[] = [];
  map.forEach((d) => {
    if (Array.isArray(d?.runs) && (d.u === from || d.runs.some((r) => r.ins?.u === from))) next.push({ ...d, ...(d.u === from && theirs), runs: runs(d.runs) });
  });
  for (const d of next) map.set(d.id, d);
}
