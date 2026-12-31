import { HttpError } from './errors.js';

export interface SearchQuery {
  query?: unknown;
  matchCase?: unknown;
  word?: unknown;
  regex?: unknown;
}
export interface SearchHit {
  file: string;
  line: number;
  column: number;
  length: number;
  /** The line, or the part of a long line around the match. */
  text: string;
  /** Where the match starts in `text`. */
  at: number;
}
export interface Match {
  from: number;
  to: number;
  /** What goes in its place, when a replacement was given. */
  insert?: string;
}

/** More than this and the list is no longer read, so it is cut and the count tells the rest. */
export const MAX_HITS = 500;
/** Turns what someone typed into an expression that finds it, or null when nothing was typed. */
export function pattern(q: SearchQuery): RegExp | null {
  const query = String(q.query ?? '').slice(0, 1000);
  if (!query) return null;
  let source = q.regex ? query : query.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  if (q.word) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  let re: RegExp;
  try {
    re = new RegExp(source, q.matchCase ? 'gmu' : 'gimu');
  } catch {
    // The stricter Unicode mode refuses some escapes people use every day, like \- or \_.
    try {
      re = new RegExp(source.replaceAll('\\p{L}\\p{N}_', '\\w'), q.matchCase ? 'gm' : 'gim');
    } catch (e) {
      throw new HttpError(400, `That is not a regular expression: ${(e as Error).message.replace(/^Invalid regular expression: /, '')}`);
    }
  }
  return re;
}

/** Every match, with what goes in its place when a replacement was given. `groups` turns on $1 and $&. */
export function matches(re: RegExp, text: string, replacement: string | null, groups: boolean): Match[] {
  const out: Match[] = [];
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    const hit: Match = { from: m.index, to: m.index + m[0].length };
    if (replacement !== null)
      hit.insert = !groups
        ? replacement
        : replacement.replace(/\$(\$|&|\d{1,2})/g, (all, g) => (g === '$' ? '$' : g === '&' ? m[0] : m[g] === undefined ? (g < m.length ? '' : all) : m[g]));
    out.push(hit);
  }
  return out;
}

/** Gives matches their line and column. Matches come in reading order. */
export function placeHits(file: string, text: string, matches: Match[]): SearchHit[] {
  const out: SearchHit[] = [];
  let line = 0;
  let start = 0;
  let next = 0;
  let end = 0;
  for (const m of matches) {
    while (!line || (next <= m.from && next <= text.length)) {
      line++;
      start = next;
      const nl = text.indexOf('\n', start);
      next = nl < 0 ? text.length + 1 : nl + 1;
      end = text[next - 2] === '\r' && next - 2 >= start ? next - 2 : next - 1;
    }
    // Very long lines are cut around the match.
    const cut = end - start > 400 ? Math.max(0, m.from - start - 60) : 0;
    const shown = text.slice(start + cut, Math.min(end, start + cut + 400));
    out.push({ file, line, column: m.from - start, length: m.to - m.from, text: shown, at: m.from - start - cut });
  }
  return out;
}
