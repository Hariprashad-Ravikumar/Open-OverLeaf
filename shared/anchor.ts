import * as Y from 'yjs';

/** The place of a comment in a shared document. It stays on its words while others type around it. */
export function anchorAt(doc: Y.Doc, from: number, to: number): string {
  const text = doc.getText('content');
  const point = (index: number, assoc?: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, assoc));
  return JSON.stringify({ from: point(from), to: point(to, -1) });
}

/** Where an anchor is now. Null when it can't be read. */
export function readAnchor(doc: Y.Doc, anchor: string): { from: number; to: number } | null {
  try {
    const place = (json: unknown) => Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc)?.index;
    const { from, to } = JSON.parse(anchor);
    const [a, b] = [place(from), place(to)];
    return a === undefined || b === undefined ? null : { from: a, to: Math.max(a, b) };
  } catch {
    return null;
  }
}
