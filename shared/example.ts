import * as Y from 'yjs';
import { applyTracked } from './tracking.js';

/** Who suggests and comments in the example paper. It is nobody's account. */
export const GUIDE = { id: 'open-overleaf', name: 'Open-OverLeaf' };

const SUGGESTION = { from: 'gets cold rather quickly at first', to: 'loses half of its extra warmth in the first 23 minutes' };
const REMARKS = [
  {
    quote: 'most people like to drink it between 60 and 45',
    body: 'This is a comment. Whoever reads your paper selects some words and writes what they think, and it stays beside those words. Write an answer, or press Resolve when you have dealt with it.',
  },
  {
    quote: 'Isaac Newton',
    body: 'In the sentence before this one there is a suggestion: the struck words would go and the underlined ones would come in. Accept it and the text changes, reject it and nothing does. Co-authors can work like this too, so that you decide about each edit.',
  },
];

export interface GuideNote {
  body: string;
  quote: string;
  anchor: string;
}

/** Puts a suggestion into the example paper, and gives the comments that go beside it. */
export function guideNotes(doc: Y.Doc): GuideNote[] {
  const text = doc.getText('content');
  const place = (words: string) => {
    const at = text.toString().indexOf(words);
    if (at < 0) throw new Error(`The example has no "${words}"`);
    return at;
  };
  const at = place(SUGGESTION.from);
  doc.transact(() => applyTracked(doc, [{ from: at, to: at + SUGGESTION.from.length, insert: SUGGESTION.to }], GUIDE));
  const point = (index: number, assoc?: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, assoc));
  return REMARKS.map(({ quote, body }) => {
    const from = place(quote);
    return { body, quote, anchor: JSON.stringify({ from: point(from), to: point(from + quote.length, -1) }) };
  });
}
