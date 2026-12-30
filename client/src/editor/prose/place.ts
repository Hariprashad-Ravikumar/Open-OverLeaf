import type { PaperMark } from './lint.js';

/**
 * Where the words of a mark stand in a text that may have changed since it was read, or -1 when they are gone. Of several
 * places with the same words it is the one with the same text around it, and then the nearest.
 */
export function whereNow(text: string, { from, source: [before, words, after] }: Pick<PaperMark, 'from' | 'source'>): number {
  let best = -1;
  let most = -1;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    let same = 0;
    while (same < before.length && text[at - 1 - same] === before[before.length - 1 - same]) same++;
    const front = same;
    while (same - front < after.length && text[at + words.length + same - front] === after[same - front]) same++;
    if (same > most || (same === most && Math.abs(at - from) < Math.abs(best - from))) [best, most] = [at, same];
  }
  return best;
}
