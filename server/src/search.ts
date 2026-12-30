import vm from 'node:vm';
import { HttpError } from '../../shared/errors.js';
import { matches, pattern, type Match, type SearchQuery } from '../../shared/search.js';

const TIME = 1500;

// The function itself, so that the clock below can stop it.
const RUN = new vm.Script(`(${matches})(re, text, replacement, groups)`);

/**
 * Turns what someone typed into a function that finds it, or null when nothing was typed.
 *
 * A regular expression from a user can be written so that it takes years to finish, so
 * matching runs with a clock that can stop it.
 */
export function finder(q: SearchQuery): ((text: string, replacement?: string) => Match[]) | null {
  const re = pattern(q);
  if (!re) return null;
  // Only the searching counts, not what is done with the answers.
  let left = TIME;
  return (text, replacement) => {
    const start = performance.now();
    try {
      if (left <= 0) throw Object.assign(new Error(), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
      const box = vm.createContext({ text, re, replacement: replacement ?? null, groups: !!q.regex });
      return (RUN.runInContext(box, { timeout: Math.ceil(left) }) as Match[]).map((m) => ({ ...m }));
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new HttpError(400, 'That search took too long. Try a simpler expression.');
      throw e;
    } finally {
      left -= performance.now() - start;
    }
  };
}
