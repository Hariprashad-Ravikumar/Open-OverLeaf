import * as Y from 'yjs';

/** The place of a comment in a shared document. It stays on its words while others type around it. */
export function anchorAt(doc: Y.Doc, from: number, to: number): string {
  const text = doc.getText('content');
  const point = (index: number, assoc?: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, assoc));
  return JSON.stringify({ from: point(from), to: point(to, -1) });
}

type Range = { from: number; to: number } | null;

/** Where an anchor is now. Null when it can't be read. */
export const readAnchor = (doc: Y.Doc, anchor: string): Range => anchorsIn(doc)(anchor);

/** Finds many anchors in a document that stays as it is meanwhile. Yjs counts from the start of the text for each one, and here that is done once. */
export function anchorsIn(doc: Y.Doc): (anchor: string) => Range {
  let starts: Map<Y.Item, number> | null = null;
  const place = (json: unknown): number | undefined => {
    const at = Y.createRelativePositionFromJSON(json);
    const known = at.item && at.item.clock < Y.getState(doc.store, at.item.client);
    const item = known ? Y.getItem(doc.store, at.item!) : null;
    if (item instanceof Y.Item && !item.redone) {
      if (!starts) {
        starts = new Map();
        let index = 0;
        for (let n = doc.getText('content')._start; n; n = n.right) {
          starts.set(n, index);
          if (!n.deleted && n.countable) index += n.length;
        }
      }
      const start = starts.get(item);
      if (start !== undefined) return start + (item.deleted || !item.countable ? 0 : at.item!.clock - item.id.clock + (at.assoc >= 0 ? 0 : 1));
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
