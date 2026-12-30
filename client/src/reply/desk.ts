import type { NewPoint, PointLink, PointState, ReplyPoint } from '../../../shared/reply.js';
import type { KeptAnswer } from '../texts.js';

type Answer = { points: ReplyPoint[] };
export type Call = (method: string, path: string, body?: unknown) => Promise<Answer>;
/** Where answers are kept on this device until the server has them. */
export interface Drawer {
  load(): Promise<Map<string, KeptAnswer>>;
  save(id: string, answer?: KeptAnswer): Promise<unknown>;
}
type Change = Partial<Pick<ReplyPoint, 'answer' | 'state' | 'links' | 'text' | 'reviewer' | 'part' | 'label'>>;

/** The points on screen. Changes go out one after another, and an answer that someone else changed meanwhile is never written over. */
export class ReplyDesk {
  points: ReplyPoint[] | null = null;
  /** Why the points could not be read. */
  problem = '';
  /** Answers that two people wrote at once: what this person has, until they decide. */
  clashes = new Map<string, string>();
  saving = new Set<string>();
  /** Answers that the server won't take, mostly because someone deleted the point or joined it to another. */
  lost = new Map<string, string>();
  /** What was typed here did not reach the server, and is tried again. */
  offline = false;
  /** Answers that are typed and not on the server yet. */
  private typed = new Map<string, KeptAnswer>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private opened: Promise<unknown> | null = null;
  version = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();

  constructor(
    private call: Call,
    private drawer: Drawer = { load: async () => new Map(), save: async () => {} },
  ) {}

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

  load = async () => {
    // What an earlier visit could not send comes first, so that it is on the screen with the points.
    await (this.opened ??= this.drawer.load().then((all) => all.forEach((a, id) => this.typed.has(id) || this.typed.set(id, a))));
    return this.inTurn(() => this.call('GET', '/reply')).then(
      (a) => {
        this.offline = false;
        this.take(a);
        for (const id of this.typed.keys()) if (!this.timers.has(id) && !this.saving.has(id) && !this.clashes.has(id)) void this.send(id);
      },
      (e) => {
        this.problem = (e as Error).message;
        if (this.typed.size) this.tryAgain();
        this.tell();
      },
    );
  };

  // ---------------------------------------------------------------- answers as they are typed
  answerOf = (id: string) => this.typed.get(id)?.answer ?? this.at(id)?.answer ?? '';
  isTyped = (id: string) => this.typed.has(id);

  /** Someone types. It is on this device at once, and goes to the server after a pause. */
  write(id: string, answer: string) {
    const seen = this.typed.get(id)?.seen ?? this.at(id)?.answer ?? '';
    this.keep(id, { answer, seen });
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => void this.send(id), 700),
    );
    this.tell();
  }
  private keep(id: string, a?: KeptAnswer) {
    if (a) this.typed.set(id, a);
    else this.typed.delete(id);
    void this.drawer.save(id, a).catch(() => {});
  }

  /** Sends what is typed. Without a server it stays, and goes out when the points are loaded again. */
  async send(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const a = this.typed.get(id);
    if (!a) return;
    try {
      await this.change(id, { answer: a.answer }, a.seen);
      this.offline = false;
      if (this.clashes.has(id)) return;
      const now = this.typed.get(id);
      this.keep(id, now && now.answer !== a.answer ? { answer: now.answer, seen: a.answer } : undefined);
    } catch (e) {
      const status = (e as { status?: number }).status ?? 404;
      if ([400, 403, 404, 413].includes(status)) {
        this.keep(id);
        this.lost.set(id, a.answer);
        await this.load();
      } else {
        this.offline = true;
        this.tryAgain();
      }
    }
    this.tell();
  }
  /** Loading the points sends what waits. */
  private tryAgain() {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.load(), 5000);
  }
  /** Sends everything now, because the page is about to go. */
  sendAll = () => [...this.typed.keys()].forEach((id) => this.clashes.has(id) || void this.send(id));
  stop = () => this.timers.forEach((t) => clearTimeout(t));

  /** Puts a deleted point back with the answer that was on its way to it. */
  async bringBack(id: string) {
    const answer = this.lost.get(id);
    if (answer === undefined) return;
    if (!this.at(id)) await this.restore([id]);
    this.lost.delete(id);
    this.keep(id, { answer, seen: this.at(id)?.answer ?? '' });
    await this.send(id);
  }
  letGo(id: string) {
    this.lost.delete(id);
    this.tell();
  }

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
    this.keep(id);
    this.tell();
    if (answer === null) return Promise.resolve();
    this.keep(id, { answer, seen: this.at(id)?.answer ?? '' });
    return this.send(id);
  }

  private act = (method: string, path: string, body?: unknown) => this.inTurn(async () => this.take(await this.call(method, path, body)));
  add = (points: NewPoint[]) => this.act('POST', '/reply', { points });
  split = (id: string, at: number) => this.inTurn(async () => this.take(await this.call('POST', `/reply/${id}/split`, { version: this.at(id)?.version, at })));
  merge = (id: string) => this.inTurn(async () => this.take(await this.call('POST', `/reply/${id}/merge`, { version: this.at(id)?.version })));
  /** Deletes a point as it is on the screen. When someone changed it since, it stays and shows what is new. */
  remove = (id: string) =>
    this.inTurn(async () => {
      try {
        this.take(await this.call('DELETE', `/reply/${id}?version=${this.at(id)?.version}`));
      } catch (e) {
        if ((e as { status?: number }).status === 409) this.take(await this.call('GET', '/reply'));
        throw e;
      }
    });
  restore = (ids: string[]) => this.act('POST', '/reply/restore', { ids });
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
