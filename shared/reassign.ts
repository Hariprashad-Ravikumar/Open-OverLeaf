import * as Y from 'yjs';
import { entriesOf, idOf, Letters, remark } from './letters.js';
import { deletionMap, newMarkId, type Mark, type Run, type TrackedUser } from './tracking.js';

/** Gives one person's suggestions to another. The text and the suggestions stay as they are. */
export function reassign(doc: Y.Doc, from: string, to: TrackedUser): void {
  const theirs = { u: to.id, n: to.name };
  const map = deletionMap(doc);
  const own = (m?: Mark) => m?.u === from;
  doc.transact(() => {
    for (const p of new Letters(doc).text()) if (own(p.ins)) remark(doc, [p.at], { ...p.ins!, ...theirs });
    const runs = (list: Run[]) => list.map((r) => (own(r.ins) ? { ...r, ins: { ...r.ins!, ...theirs } } : r));
    for (const [key, d] of entriesOf(doc)) {
      if (d.u !== from && !d.runs.some((r) => own(r.ins))) continue;
      // Under a new name. Whoever made it may be striking more at this moment, and that has to stay too.
      map.delete(key);
      map.set(`${idOf(key, d)}~${newMarkId()}`, { ...d, id: idOf(key, d), ...(d.u === from && theirs), runs: runs(d.runs) });
    }
  });
}
