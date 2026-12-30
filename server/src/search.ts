import { Worker } from 'node:worker_threads';
import { HttpError } from '../../shared/errors.js';
import { matches, pattern, type Match, type SearchQuery } from '../../shared/search.js';
import { KeyedMutex } from './mutex.js';

const TIME = 1500;
const MOST_WAITING = 8;
const TOO_LONG = 'That search took too long. Try a simpler expression.';

// The function itself, so that it runs where it can be stopped.
const CODE = `const { parentPort, workerData: { re, groups } } = require('node:worker_threads');
const find = (${matches});
parentPort.on('message', ({ text, replacement }) => parentPort.postMessage(find(re, text, replacement, groups)));`;

export interface Finder {
  find(text: string, replacement?: string): Promise<Match[]>;
  close(): void;
}

/**
 * Turns what someone typed into something that finds it, or null when nothing was typed.
 *
 * A regular expression from a user can be written so that it takes years to finish. So it runs in a thread of its own,
 * where it holds up nobody else, with a clock that can stop it.
 */
export function finder(q: SearchQuery): Finder | null {
  const re = pattern(q);
  if (!re) return null;
  if (!q.regex) return { find: async (text, replacement) => matches(re, text, replacement ?? null, false), close() {} };
  let worker: Worker | null = null;
  // Only the searching counts, not what is done with the answers.
  let left = TIME;
  const start = () =>
    new Promise<Worker>((resolve, reject) => {
      const w = new Worker(CODE, { eval: true, workerData: { re, groups: true }, execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 256 } });
      worker = w;
      w.once('online', () => resolve(w));
      w.once('error', reject);
    });
  return {
    async find(text, replacement) {
      const w = worker ?? (await start());
      const began = performance.now();
      return new Promise<Match[]>((resolve, reject) => {
        const end = (e: unknown, found?: Match[]) => {
          clearTimeout(timer);
          w.off('message', answered).off('error', end);
          left -= performance.now() - began;
          if (found) resolve(found);
          else {
            void w.terminate();
            worker = null;
            reject((e as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY' ? new HttpError(400, TOO_LONG) : e);
          }
        };
        const answered = (found: Match[]) => end(null, found);
        const timer = setTimeout(() => end(new HttpError(400, TOO_LONG)), Math.max(1, left));
        w.on('message', answered).on('error', end);
        w.postMessage({ text, replacement: replacement ?? null });
      });
    },
    close() {
      void worker?.terminate();
      worker = null;
    },
  };
}

/** One search of a person at a time, so that nobody can take all of the machine. */
export class SearchLine {
  private locks = new KeyedMutex();
  private waiting = new Map<string, number>();

  async run<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const n = this.waiting.get(userId) ?? 0;
    if (n > MOST_WAITING) throw new HttpError(429, 'Wait for your other searches to finish.');
    this.waiting.set(userId, n + 1);
    try {
      return await this.locks.get(userId).run(fn);
    } finally {
      const left = this.waiting.get(userId)! - 1;
      if (left) this.waiting.set(userId, left);
      else this.waiting.delete(userId);
    }
  }
}
