import type { Passage } from './sentences.js';

/** Longer pieces would tie a number to words that are far away from it. */
const PIECE = 700;
const MOST = 6000;

/**
 * The text of a PDF as passages. What is raised or lowered on the page comes out on the line, so `0.71+0.05−0.03` is
 * put together again where that is certain. Everything else that a PDF loses stays lost.
 */
export function passagesOfPdf(pages: string[]): Passage[] {
  const out: Passage[] = [];
  pages.forEach((page, n) => {
    const text = page
      .slice(0, 60_000)
      .replace(/\ufb01/g, 'fi')
      .replace(/\ufb02/g, 'fl')
      .replace(/\ufb00/g, 'ff')
      .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1')
      .replace(/\s+/g, ' ')
      .replace(/(\d)\s?\+\s?(\d*\.\d+)\s?[−–-]\s?(\d*\.\d+)(?![\d.])/g, '$1^{+$2}_{-$3}')
      .replace(/([×·]\s?10)\s?[−–-]\s?(\d{1,2})(?!\d)/g, '$1^{-$2}')
      .replace(/(\.\d+)\s\((\d{1,4})\)/g, '$1($2)')
      // 9.81 m/s2 and 5 cm−2
      .replace(
        /(\d\)?\s?(?:[kmµnfcMGT]?(?:m|eV|s|g|K|Pa|b|pc|mol)|kg)(?:\s?[/·]\s?(?:[kmµnfcMGT]?(?:m|eV|s|g|K|mol|pc)))?)([−–-]?[1-4])(?![\d.])/g,
        (_, unit, power) => `${unit}^{${power.replace(/[−–]/, '-')}}`,
      )
      .trim();
    let from = 0;
    for (let k = 1; from < text.length && out.length < MOST; k++) {
      let to = Math.min(text.length, from + PIECE);
      if (to < text.length) {
        // At the end of a sentence, or else between two words.
        const stop = [text.lastIndexOf('. ', to), text.lastIndexOf(' ', to)].find((at) => at > from + PIECE / 2);
        if (stop) to = stop + 1;
      }
      out.push({ id: `page ${n + 1}, ${k}`, text: text.slice(from, to).trim(), kind: 'text', page: n + 1 });
      from = to;
    }
  });
  return out.filter((p) => p.text);
}
