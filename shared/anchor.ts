import * as Y from 'yjs';
import { Letters } from './letters.js';

/** The place of a comment in a shared document. It stays on its words while others type around it. */
export function anchorAt(doc: Y.Doc, from: number, to: number): string {
  const text = doc.getText('content');
  const point = (index: number, assoc?: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, assoc));
  return JSON.stringify({ from: point(from), to: point(to, -1) });
}

type Range = { from: number; to: number } | null;

/** Where an anchor is now. Null when it can't be read. */
export const readAnchor = (doc: Y.Doc, anchor: string): Range => anchorsIn(doc)(anchor);

/**
 * Finds many anchors in a document that stays as it is meanwhile. Words that were deleted and came back are other letters
 * for Yjs. What is written down beside the deletions says which ones, so a comment is on its words again.
 */
export function anchorsIn(doc: Y.Doc): (anchor: string) => Range {
  let l: Letters | null = null;
  const place = (json: unknown): number | undefined => {
    const at = Y.createRelativePositionFromJSON(json);
    let id = at.item;
    while (id && id.clock < Y.getState(doc.store, id.client)) {
      const item: Y.Item | Y.GC = Y.getItem(doc.store, id);
      // Until 0.3 it was Yjs that brought words back, and it wrote down which ones there.
      const again: Y.ID | null = item instanceof Y.Item ? item.redone : null;
      if (again) {
        id = Y.createID(again.client, again.clock + id.clock - item.id.clock);
        continue;
      }
      const p = (l ??= Letters.of(doc)).state([id.client, id.clock], 1);
      if (p) return l.indexOf(l.rankOf(p.live[0] ?? p.newest)) + (p.live.length && at.assoc < 0 ? 1 : 0);
      break;
    }
    return Y.createAbsolutePositionFromRelativePosition(at, doc)?.index;
  };
  return (anchor) => {
    try {
      const { from, to } = JSON.parse(anchor);
      const [a, b] = [place(from), place(to)];
      return a === undefined || b === undefined ? null : { from: a, to: Math.max(a, b) };
    } catch {
      return null;
    }
  };
}
