import { closeOf } from './latex.js';
import { parseBib, plain, type BibEntry } from './bibtex.js';
import { flowOf, foldText } from './pagetext.js';

/**
 * The list of references of a finished paper. TeX prints it from the .bbl file, where BibTeX and Biber leave the entries.
 * It says which entry of the .bib file somebody means who selects a few words in the list.
 */
export interface Listed {
  key: string;
  /** Where it stands in the .bbl. */
  from: number;
  to: number;
  /** Its text as the page shows it. Biber leaves only the parts of an entry, so then it is those. */
  text: string;
  letters: string;
  words: Set<string>;
}

/** What a style writes between the parts of an entry says nothing about which one it is. */
const BETWEEN = new Set(
  'and in vol no number pp p pages page et al url doi arxiv ed eds edited by available online visited on accessed the of a phd thesis isbn issn eprint'.split(
    ' ',
  ),
);
/** The label in front of an entry, such as [12] or [Smi+18]. IEEE also prints [Online]. */
const LABEL = /\[(?:\d{1,4}|\p{Lu}[\p{L}+]{0,9}\d{2}[a-z]?)\]/u;
const wordsIn = (s: string) =>
  s
    // A word that was broken at the end of a line.
    .replace(/(\p{L})[-\u2010\u00ad]\s+(?=\p{Ll})/gu, '$1')
    .split(/[^\p{L}\p{N}]+/u)
    .map(foldText)
    .filter(Boolean);

/** The entries of a .bbl file, in the order of the list. */
export function entriesIn(bbl: string): Listed[] {
  const out: Listed[] = [];
  const add = (key: string, from: number, to: number, text: string) =>
    out.push({ key, from, to, text, letters: foldText(text), words: new Set(wordsIn(text)) });
  if (/\\entry\{/.test(bbl)) {
    for (const m of bbl.matchAll(/\\entry\{([^{}]+)\}[^\n]*\n([^]*?)\\endentry/g)) add(m[1], m.index, m.index + m[0].length, partsOf(m[2]));
    return out;
  }
  const starts: { key: string; from: number; text: number }[] = [];
  for (const m of bbl.matchAll(/\\bibitem(?![A-Za-z])\s*/g)) {
    let p = m.index + m[0].length;
    if (bbl[p] === '[') p = closeOf(bbl, p, 20_000);
    if (p < 0) continue;
    while (/[\s%]/.test(bbl[p] ?? '')) p++;
    const shut = bbl[p] === '{' ? closeOf(bbl, p, 1000) : -1;
    if (shut > 0) starts.push({ key: bbl.slice(p + 1, shut - 1).trim(), from: m.index, text: shut });
  }
  const last = bbl.lastIndexOf('\\end{thebibliography}');
  starts.forEach((s, i) => {
    const to = starts[i + 1]?.from ?? (last > s.from ? last : bbl.length);
    add(s.key, s.from, to, printed(bbl.slice(s.text, to)));
  });
  return out;
}

/** An entry that BibTeX wrote, as it reads on the page. */
function printed(tex: string): string {
  const s = tex
    .replace(/\\(?:bibfield|bibinfo)\s*\{[^{}]*\}/g, '')
    .replace(/\\href(?:@noop)?\s*\{[^{}]*\}/g, '')
    .replace(/\\(?:Eprint|eprint)\s*\{[^{}]*\}(?=\s*\{)/g, '')
    .replace(/\\BibitemShut\s*\{\w*\}|\\BibitemOpen|\\newblock(?![A-Za-z])|\\penalty\s*-?\d+/g, ' ')
    .replace(/\\(?:bibnamefont|bibfnamefont|citenamefont|natexlab|enquote)(?![A-Za-z])/g, '');
  return flowOf(s, { macros: {} }).text.replace(/\s+/g, ' ').trim();
}
/** The parts of an entry that Biber wrote: names, title, year and the rest. */
function partsOf(body: string): string {
  const s = body
    .replace(/\\strng\{[^{}]*\}\{[^{}]*\}|\\true\{[^{}]*\}|\\range\{[^{}]*\}\{[^{}]*\}|\\keyw\{[^{}]*\}/g, ' ')
    .replace(/\\field\{(?:sortinit|sortinithash|\w+source|extra\w+)\}\{[^{}]*\}/g, ' ')
    .replace(/\\(?:field|list|name|verb)\{[^{}]*\}/g, ' ')
    .replace(/\\(?:verb|endverb)(?![A-Za-z])/g, ' ')
    .replace(/\bhash=\w+|\b(?:family|given|prefix|suffix|middle)i?=/g, ' ')
    .replace(/\\bib\w+/g, ' ');
  return plain(s);
}

export interface Said {
  quote: string;
  before?: string;
  after?: string;
}
/**
 * The entry that these words of the list belong to. `only` are those that stand on the line where they were selected, as far as
 * TeX says. Null when more than one fits, since a comment on the wrong reference is worse than one without a place.
 */
export function entryOf(list: Listed[], said: Said, only: Listed[] = []): { entry: Listed; part?: true } | null {
  let quote = said.quote.trim();
  let before = said.before ?? '';
  let after = said.after ?? '';
  // A label is the edge between two entries.
  const own = LABEL.exec(quote);
  if (own?.index === 0) {
    quote = quote.slice(own[0].length);
    before = '';
  }
  const next = LABEL.exec(quote);
  const part = !!next && next.index > 0;
  if (next && part) [quote, after] = [quote.slice(0, next.index), ''];
  const edge = LABEL.exec(after);
  if (edge) after = after.slice(0, edge.index);
  for (let m = LABEL.exec(before); m; m = LABEL.exec(before)) before = before.slice(m.index + m[0].length);

  const [words, ahead, behind] = [wordsIn(quote), wordsIn(before).reverse(), wordsIn(after)];
  // What is around the words is cut off anywhere, and so is its last word.
  if (before.length >= 78) ahead.pop();
  if (after.length >= 78) behind.pop();
  const letters = foldText(quote);
  const known = new Set(list.flatMap((e) => [...e.words]));
  const other = (e: Listed, w: string) => !e.words.has(w) && known.has(w) && !BETWEEN.has(w);
  const size = (e: Listed, ws: string[]) => ws.reduce((n, w) => n + (e.words.has(w) && !BETWEEN.has(w) ? w.length : 0), 0);
  const along = (e: Listed, ws: string[]) => {
    const end = ws.findIndex((w) => other(e, w));
    return size(e, end < 0 ? ws : ws.slice(0, end));
  };
  const fits = (e: Listed) => (letters.length > 5 && e.letters.includes(letters)) || !words.some((w) => other(e, w));
  const sure = (entry: Listed, more = part) => ({ entry, ...(more && { part: true as const }) });
  if (only.length === 1) {
    const [e] = only;
    if (fits(e)) return sure(e);
    // It goes on into the next one, in a list without labels.
    const end = words.findIndex((w) => other(e, w));
    return size(e, words.slice(0, end)) >= 4 ? sure(e, true) : null;
  }
  const scored = (only.length ? only : list).filter(fits).map((e) => ({ e, own: size(e, words), ahead: along(e, ahead), behind: along(e, behind) }));
  const all = (x: (typeof scored)[number]) => x.own + x.ahead + x.behind;
  const best = scored.reduce<(typeof scored)[number] | null>((a, b) => (a && all(a) >= all(b) ? a : b), null);
  if (!best || all(best) < 4) return null;
  // One that fits better on either side could be the one as well. At the edge of two entries that is so without a label.
  if (scored.some((x) => x !== best && (x.ahead > best.ahead || x.behind > best.behind || all(best) - all(x) < 4))) return null;
  return sure(best.e);
}

/** The entry with this key in a .bib file. */
export function bibEntry(text: string, key: string): BibEntry | null {
  if (!text.includes(key)) return null;
  const all = parseBib(text).filter((e) => e.closed && e.key === key);
  return all.length === 1 ? all[0] : null;
}
/** The entry that a place in a .bib file is in. */
export const bibEntryAt = (text: string, at: number): BibEntry | null => parseBib(text).find((e) => at >= e.at && at < e.at + e.raw.length) ?? null;

/** Where in an entry of the .bib file the words stand, when they stand in it once and the way the page has them. */
export function wordsInEntry(text: string, e: BibEntry, quote: string): { from: number; to: number } | null {
  const want = quote.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
  if (!foldText(want)) return null;
  const found: { from: number; to: number }[] = [];
  const exact = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s~]+');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${exact}(?![\\p{L}\\p{N}])`, 'gu');
  for (const { from, to } of Object.values(e.spans))
    for (const m of text.slice(from, to).matchAll(re)) found.push({ from: from + m.index, to: from + m.index + m[0].length });
  return found.length === 1 ? found[0] : null;
}
