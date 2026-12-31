import type { NoteBox } from '../notes/model';
import { findWords, flatten, textBetween, type Found, type Spot } from './words';

/** The text of a page as pdf.js laid it out: one element for each piece. */
export interface TextPieces {
  divs: HTMLElement[];
  strs: string[];
  /** Pieces that end a line. */
  ends: boolean[];
}
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const nodeOf = (div: HTMLElement) => {
  const walk = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  return walk.nextNode() as Text | null;
};

function rangeOf(t: TextPieces, f: Found): Range | null {
  const a = nodeOf(t.divs[f.from.piece]);
  const b = nodeOf(t.divs[f.to.piece]);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(a, Math.min(f.from.offset, a.length));
  r.setEnd(b, Math.min(f.to.offset, b.length));
  return r;
}

/** The boxes a range covers, from the top left corner of the page. Boxes on one line become one. */
export function rectsIn(range: Range, page: Element): Rect[] {
  const zero = page.getBoundingClientRect();
  const out: Rect[] = [];
  for (const r of range.getClientRects()) {
    if (r.width < 0.5 || r.height < 0.5) continue;
    const next = { left: r.left - zero.left, top: r.top - zero.top, width: r.width, height: r.height };
    const last = out[out.length - 1];
    if (last && Math.abs(last.top + last.height - next.top - next.height) < next.height * 0.4 && next.left - (last.left + last.width) < next.height) {
      const left = Math.min(last.left, next.left);
      const top = Math.min(last.top, next.top);
      Object.assign(last, {
        left,
        top,
        width: Math.max(last.left + last.width, next.left + next.width) - left,
        height: Math.max(last.top + last.height, next.top + next.height) - top,
      });
    } else out.push(next);
  }
  return out;
}

const lettersIn = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
/** A word of one or two letters stands on a page many times. It counts where it is a word of its own in the lines of the note, and only once. */
function shortWord(t: TextPieces, word: string, boxes: NoteBox[], scale: number, page: Element): Rect[] {
  const hits: Rect[][] = [];
  t.strs.forEach((s, piece) => {
    for (const m of s.matchAll(/[\p{L}\p{N}]+/gu)) {
      if (m[0] !== word) continue;
      const range = rangeOf(t, { from: { piece, offset: m.index }, to: { piece, offset: m.index + word.length } });
      const rects = range ? rectsIn(range, page) : [];
      const [r] = rects;
      const inside = (b: NoteBox) => {
        const [x, y] = [(r.left + r.width / 2) / scale, (r.top + r.height / 2) / scale];
        return x > b.h - 3 && x < b.h + b.width + 3 && y > b.v - b.height - 3 && y < b.v + 3;
      };
      if (r && boxes.some(inside)) hits.push(rects);
    }
  });
  return hits.length === 1 ? hits[0] : [];
}

const texts = new WeakMap<TextPieces, ReturnType<typeof flatten>>();

/** The words of a note where they stand on the page, or nothing when they can't be found near its place. */
export function markWords(t: TextPieces, words: string, boxes: NoteBox[], scale: number, page: Element): Rect[] {
  const letters = lettersIn(words);
  if (letters.length < 3) return shortWord(t, letters, boxes, scale, page);
  if (!texts.has(t)) texts.set(t, flatten(t.strs));
  const found = findWords(t.strs, words, texts.get(t));
  let best: Rect[] = [];
  let distance = Infinity;
  for (const f of found.slice(0, 200)) {
    const range = rangeOf(t, f);
    const rects = range ? rectsIn(range, page) : [];
    if (!rects.length) continue;
    // A paragraph has a box for each of its lines.
    const d = Math.min(...boxes.map((b) => Math.abs(rects[0].top + rects[0].height - b.v * scale)));
    if (d < distance) [best, distance] = [rects, d];
  }
  // The same words much further away are other words.
  return distance > 140 * scale ? [] : best;
}

export interface PageWords {
  page: number;
  quote: string;
  before: string;
  after: string;
  /** Where the words start, in points from the top left corner. */
  x: number;
  y: number;
  /** Below the last line, for what opens there. */
  bottom: number;
}

const spot = (t: TextPieces, node: Node, offset: number): Spot | null => {
  const piece = t.divs.findIndex((d) => d.contains(node));
  return piece < 0 ? null : { piece, offset: node.nodeType === 3 ? offset : offset ? t.strs[piece].length : 0 };
};

/** What someone selected on a page. A selection that runs on to the next page ends with this one. */
export function selectedWords(range: Range, t: TextPieces, page: HTMLElement, scale: number): PageWords | null {
  const touched = t.divs.flatMap((d, i) => (range.intersectsNode(d) ? [i] : []));
  if (!touched.length) return null;
  const last = touched[touched.length - 1];
  const from = spot(t, range.startContainer, range.startOffset) ?? { piece: touched[0], offset: 0 };
  const to = spot(t, range.endContainer, range.endOffset) ?? { piece: last, offset: t.strs[last].length };
  const text = textBetween(t.strs, t.ends, from, to);
  if (text.quote.length < 2) return null;
  const mine = rangeOf(t, { from, to });
  const rects = mine ? rectsIn(mine, page) : [];
  const [a, b] = [rects[0], rects[rects.length - 1]];
  return {
    ...text,
    page: Number(page.dataset.page),
    x: (a?.left ?? 0) / scale,
    // The middle of the line is safely in it.
    y: a ? (a.top + a.height / 2) / scale : 0,
    bottom: b ? (b.top + b.height) / scale : 0,
  };
}
