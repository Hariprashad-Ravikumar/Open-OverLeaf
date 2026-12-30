import type { NewPoint, PointLink, PointState, ReplyPoint } from '../../../shared/reply.js';

type Answer = { points: ReplyPoint[] };
export type Call = (method: string, path: string, body?: unknown) => Promise<Answer>;
type Change = Partial<Pick<ReplyPoint, 'answer' | 'state' | 'links' | 'text' | 'reviewer' | 'part' | 'label'>>;

/** The points on screen. Changes go out one after another, and an answer that someone else changed meanwhile is never written over. */
export class ReplyDesk {
  points: ReplyPoint[] | null = null;
  /** Why the points could not be read. */
  problem = '';
  /** Answers that two people wrote at once: what this person has, until they decide. */
  clashes = new Map<string, string>();
  saving = new Set<string>();
  version = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();

  constructor(private call: Call) {}

  watch = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private tell() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
  private take(a: Answer) {
    this.points = a.points;
    this.problem = '';
    this.tell();
  }
  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }
  at = (id: string) => this.points?.find((p) => p.id === id);

  load = () =>
    this.inTurn(() => this.call('GET', '/reply')).then(
      (a) => this.take(a),
      (e) => {
        this.problem = (e as Error).message;
        this.tell();
      },
    );

  /** `seen` is the answer this person started from. */
  change(id: string, change: Change, seen?: string): Promise<void> {
    return this.inTurn(async () => {
      this.saving.add(id);
      this.tell();
      try {
        for (let tries = 0; ; tries++) {
          const now = this.at(id);
          if (!now) throw new Error('This point is no longer there. Someone deleted or merged it.');
          if (change.answer !== undefined && seen !== undefined && now.answer !== seen && now.answer !== change.answer) {
            this.clashes.set(id, change.answer);
            return;
          }
          try {
            return this.take(await this.call('PATCH', `/reply/${id}`, { version: now.version, ...change }));
          } catch (e) {
            if ((e as { status?: number }).status !== 409 || tries > 3) throw e;
            // Someone was faster. Look at what they did, and try again on top of it.
            this.take(await this.call('GET', '/reply'));
          }
        }
      } finally {
        this.saving.delete(id);
        this.tell();
      }
    });
  }

  /** Ends a clash with the text that should stand. */
  settle(id: string, answer: string | null): Promise<void> {
    this.clashes.delete(id);
    this.tell();
    return answer === null ? Promise.resolve() : this.change(id, { answer });
  }

  private act = (method: string, path: string, body?: unknown) => this.inTurn(async () => this.take(await this.call(method, path, body)));
  add = (points: NewPoint[]) => this.act('POST', '/reply', { points });
  split = (id: string, at: number) => this.inTurn(async () => this.take(await this.call('POST', `/reply/${id}/split`, { version: this.at(id)?.version, at })));
  merge = (id: string) => this.inTurn(async () => this.take(await this.call('POST', `/reply/${id}/merge`, { version: this.at(id)?.version })));
  remove = (id: string) => this.act('DELETE', `/reply/${id}`);
  clear = () => this.act('DELETE', '/reply');
}

export const isAnswered = (p: { state: PointState }) => p.state !== 'todo';

export function progress(points: ReplyPoint[]) {
  const done = points.filter(isAnswered).length;
  return { all: points.length, done, part: points.length ? done / points.length : 0 };
}

/** The reviewers in the order of the letter, with their points. */
export function reviewersOf(points: ReplyPoint[]): { name: string; points: ReplyPoint[] }[] {
  const out = new Map<string, ReplyPoint[]>();
  for (const p of points) out.set(p.reviewer, [...(out.get(p.reviewer) ?? []), p]);
  return [...out].map(([name, list]) => ({ name, points: list }));
}

export const sameLink = (a: PointLink, b: PointLink) => a.file === b.file && a.quote === b.quote && (a.was ?? '') === (b.was ?? '');
