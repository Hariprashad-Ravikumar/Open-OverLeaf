import type { Passage } from './sentences.js';
import { raisePowers } from './units.js';

/** Longer pieces would tie a number to words that are far away from it. */
const PIECE = 700;
const MOST = 6000;

/** What pdf.js says about a piece of text: `transform` ends with its place, and holds its size. */
export interface Piece {
  str: string;
  transform: number[];
  width: number;
  hasEOL: boolean;
}

/**
 * The text of a page with what is raised and lowered on it, as `T_{c}` and `s^{−1}`. A PDF only knows where its letters
 * stand and how large they are, so smaller letters right behind others that stand a little higher or lower are taken for that.
 */
export function textOfPage(items: Piece[]): string {
  let out = '';
  /** The text on the line that a raised or lowered letter belongs to: its place, its size, and where it ends. */
  let base: { y: number; size: number; end: number } | null = null;
  let sign: '^' | '_' = '^';
  let script = '';
  let end = 0;
  let gap = '';
  const close = () => {
    if (script) out += `${sign}{${script.replace(/\s+/g, '')}}`;
    script = '';
  };
  for (const { str, transform, width, hasEOL } of items) {
    const [a, b, c, d, x, y] = transform;
    const size = Math.hypot(c, d);
    if (str.trim() && size) {
      const upright = Math.abs(b) < 0.01 * Math.abs(a || 1);
      const up: number = base ? (y - base.y) / base.size : 0;
      const small = base && upright && size < base.size * 0.87 && Math.abs(up) > 0.05 && Math.abs(up) < 0.85;
      if (small && x > base!.end - base!.size * 0.3 && x < Math.max(end, base!.end) + base!.size * 0.3) {
        const now = up > 0 ? '^' : '_';
        if (now !== sign) close();
        sign = now;
        script += str;
        gap = '';
      } else {
        close();
        out += gap + str;
        gap = '';
        // Small capitals stand on the same line and carry nothing of their own.
        const same: boolean = !!base && Math.abs(up) <= 0.05 && size < base.size;
        base = { y, size: same ? base!.size : size, end: x + width };
      }
      end = x + width;
    } else if (str) gap ||= ' ';
    if (hasEOL) gap = '\n';
  }
  close();
  return out + gap;
}

/** Letters that a PDF writes with another sign than LaTeX does here. */
const plain = (text: string) =>
  text
    .replace(/[\u{1d400}-\u{1d7ff}\ufb00-\ufb04\u2126\u212a\u212b\u210e]/gu, (c) => c.normalize('NFKC'))
    .replace(/\u2206/g, 'Δ')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/[\u2217\u204e]/g, '*')
    .replace(/[˚◦∘](?= ?C(?!\p{L}))/gu, '°')
    .replace(/[˚](?=A(?!\p{L}))A|(?<=\d ?)A˚/gu, 'Å')
    .replace(/(?<=\d ?|\) ?)[◦∘]/g, '°')
    .replace(/\^\{[◦∘°]\}/g, '°')
    .replace(/M(?:_\{)?[⊙☉]\}?/g, 'M_⊙');

/**
 * The text of a PDF as passages. Where the raised and lowered letters stand on the line, as in `0.71+0.05−0.03`, they are
 * put in their place again where that is certain. Everything else that a PDF loses stays lost.
 */
export function passagesOfPdf(pages: string[]): Passage[] {
  const out: Passage[] = [];
  pages.forEach((page, n) => {
    const text = raisePowers(
      plain(page.slice(0, 80_000))
        .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1')
        .replace(/\s+/g, ' ')
        .replace(/(\d)\s?\+\s?(\d*\.\d+)\s?[−–-]\s?(\d*\.\d+)(?!\d|\.\d)/g, '$1^{+$2}_{-$3}')
        .replace(/(\d)\+(\d{1,4}) ?−(\d{1,4})(?!\d|\.\d)(?= ?[\p{L}.,;])/gu, '$1^{+$2}_{-$3}')
        .replace(/([×·]\s?10)\s?[−–-]\s?(\d{1,2})(?!\d)/g, '$1^{-$2}')
        .replace(/([×·]\s?10)([1-9]\d?)(?!\d|\.\d)/g, '$1^{$2}')
        .replace(/(\.\d+)\s\((\d{1,4})\)/g, '$1($2)')
        .replace(/_\{([\p{L}\p{N}])\}/gu, '_$1'),
    ).trim();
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
