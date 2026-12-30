import vm from 'node:vm';
import { HttpError } from './service.js';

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
interface Match {
  from: number;
  to: number;
  /** What goes in its place, when a replacement was given. */
  insert?: string;
}

/** More than this and the list is no longer read, so it is cut and the count tells the rest. */
export const MAX_HITS = 500;
const TIME = 1500;

const RUN = new vm.Script(`{
  const out = [];
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    const hit = [m.index, m.index + m[0].length];
    if (replacement !== null)
      hit.push(!groups ? replacement : replacement.replace(/\\$(\\$|&|\\d{1,2})/g, (all, g) => (g === '$' ? '$' : g === '&' ? m[0] : m[g] === undefined ? (g < m.length ? '' : all) : m[g])));
    out.push(hit);
  }
  out;
}`);

/**
 * Turns what someone typed into a function that finds it, or null when nothing was typed.
 *
 * A regular expression from a user can be written so that it takes years to finish, so
 * matching runs with a clock that can stop it.
 */
export function finder(q: SearchQuery): ((text: string, replacement?: string) => Match[]) | null {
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
  const until = Date.now() + TIME;
  return (text, replacement) => {
    const left = until - Date.now();
    try {
      if (left <= 0) throw Object.assign(new Error(), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
      const box = vm.createContext({ text, re, replacement: replacement ?? null, groups: !!q.regex });
      return (RUN.runInContext(box, { timeout: left }) as [number, number, string?][]).map(([from, to, insert]) => ({ from, to, insert }));
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new HttpError(400, 'That search took too long. Try a simpler expression.');
      throw e;
    }
  };
}

/** Gives matches their line and column. Matches come in reading order. */
export function placeHits(file: string, text: string, matches: Match[]): SearchHit[] {
  const out: SearchHit[] = [];
  let line = 1;
  let start = 0;
  for (const m of matches) {
    for (let nl = text.indexOf('\n', start); nl >= 0 && nl < m.from; nl = text.indexOf('\n', start)) {
      line++;
      start = nl + 1;
    }
    const end = text.indexOf('\n', m.from);
    const lineText = text.slice(start, end < 0 ? undefined : end).replace(/\r$/, '');
    // Very long lines are cut around the match.
    const cut = lineText.length > 400 ? Math.max(0, m.from - start - 60) : 0;
    const shown = lineText.slice(cut, cut + 400);
    out.push({ file, line, column: m.from - start, length: m.to - m.from, text: shown, at: m.from - start - cut });
  }
  return out;
}
