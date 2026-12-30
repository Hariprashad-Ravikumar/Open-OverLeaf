/** Finds words in the text of a PDF page. The text comes in pieces, broken wherever TeX broke it. */
export interface Spot {
  piece: number;
  offset: number;
}
export interface Found {
  from: Spot;
  /** Behind the last letter. */
  to: Spot;
}

const SKIP = /[\s\u00ad\u2010-\u2015\u2212-]/;
/** One letter as it counts for the search: no accent, no ligature, no case. Spaces, hyphens and loose accents are nothing. */
function plain(c: string): string {
  if (SKIP.test(c) || /[\u00a8\u00af\u00b4\u00b8\u02c6\u02c7\u02d8-\u02dd`^~]/.test(c)) return '';
  // Fonts made of dots don't say which letters they hold, and their ligatures come as these codes.
  const joined = ['ff', 'fi', 'fl', 'ffi', 'ffl'][c.charCodeAt(0) - 0x1b];
  if (joined) return joined;
  return c
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .toLowerCase();
}
const bare = (s: string) => [...s].map(plain).join('');

interface Flat {
  text: string;
  /** Where each letter of `text` comes from. */
  at: Spot[];
}

export function flatten(pieces: string[]): Flat {
  let text = '';
  const at: Spot[] = [];
  pieces.forEach((s, piece) => {
    let offset = 0;
    for (const c of s) {
      const p = plain(c);
      text += p;
      for (let k = 0; k < p.length; k++) at.push({ piece, offset });
      offset += c.length;
    }
  });
  return { text, at };
}

function places({ text, at }: Flat, needle: string, pieces: string[]): Found[] {
  const out: Found[] = [];
  for (let i = needle ? text.indexOf(needle) : -1; i >= 0; i = text.indexOf(needle, i + needle.length)) {
    const last = at[i + needle.length - 1];
    const size = String.fromCodePoint(pieces[last.piece].codePointAt(last.offset)!).length;
    out.push({ from: at[i], to: { piece: last.piece, offset: last.offset + size } });
  }
  return out;
}

/** Every place the words stand. When the page has something between them, a number or a formula, the longest part that fits counts. */
export function findWords(pieces: string[], words: string, flat = flatten(pieces)): Found[] {
  const whole = places(flat, bare(words), pieces);
  if (whole.length) return whole;
  const list = words
    .split(/\s+/)
    .filter((w) => bare(w))
    .slice(0, 40);
  for (let n = list.length - 1; n >= Math.max(2, Math.ceil(list.length * 0.4)); n--)
    for (let i = 0; i + n <= list.length; i++) {
      const needle = bare(list.slice(i, i + n).join(''));
      if (needle.length < 6) continue;
      const found = places(flat, needle, pieces);
      if (found.length) return found;
    }
  return [];
}

/** The text between two spots, and some of what stands before and after. `ends` says which pieces end a line. */
export function textBetween(pieces: string[], ends: boolean[], from: Spot, to: Spot, around = 80) {
  const starts: number[] = [];
  let all = '';
  pieces.forEach((s, i) => {
    starts.push(all.length);
    all += s;
    if (ends[i] && !/\s$/.test(all)) all += ' ';
  });
  const a = (starts[from.piece] ?? all.length) + from.offset;
  const b = (starts[to.piece] ?? all.length) + to.offset;
  const tidy = (s: string) => s.replace(/\s+/g, ' ');
  return { quote: tidy(all.slice(a, b)).trim(), before: tidy(all.slice(Math.max(0, a - around), a)), after: tidy(all.slice(b, b + around)) };
}
