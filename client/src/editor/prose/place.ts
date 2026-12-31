import type { PaperMark } from './lint.js';

const LETTER = /[\p{L}\p{N}]/u;
/** So many letters have to be the same, those of the mark counted: "to" says less about its place than a long word does. */
const SAME = 24;

/**
 * Where the words of a mark stand in a text that may have changed since it was read, or -1 when they are gone. It is a
 * place with whole words and some of the same text around them. Of several it is the one with the most, and then the nearest.
 */
export function whereNow(text: string, { from, source: [before, words, after] }: Pick<PaperMark, 'from' | 'source'>): number {
  let best = -1;
  let most = Math.min(SAME - words.length, before.length + after.length, SAME) - 1;
  /** A letter beside the words makes them a piece of another one, unless it was there before. */
  const cut = (inner: string, now = '', was = '') => LETTER.test(inner) && LETTER.test(now) && now !== was;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    if (cut(words[0], text[at - 1], before.at(-1)) || cut(words.at(-1)!, text[at + words.length], after[0])) continue;
    let same = 0;
    while (same < before.length && text[at - 1 - same] === before[before.length - 1 - same]) same++;
    const front = same;
    while (same - front < after.length && text[at + words.length + same - front] === after[same - front]) same++;
    if (same > most || (same === most && Math.abs(at - from) < Math.abs(best - from))) [best, most] = [at, same];
  }
  return best;
}
