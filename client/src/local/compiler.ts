import { Stopped, type Compiler } from './backend';
import type { Built, Job } from './tex/latexmk';
import type { FromWorker, ToWorker } from './tex/worker';

/** A document that runs in circles is stopped after this. */
const LIMIT = 120_000;

/** Keeps TeX in a web worker. One compile runs at a time, and stopping one means starting a new worker. */
export class WorkerCompiler implements Compiler {
  private worker: Worker | null = null;
  private next = 0;
  private now: { id: number; done: (b: Built) => void; failed: (e: Error) => void; partial?: (b: Built) => void } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private base: string,
    private onFetching: (what: string | null) => void,
  ) {}

  /** Gets LaTeX ready before anyone asks for a PDF. */
  start(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./tex/worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'fetching') return this.onFetching(data.what);
      if (data.type === 'broken') {
        this.end();
        this.now?.failed(new Error(`${data.message}. Check your connection and compile again.`));
        return;
      }
      if (data.id !== this.now?.id) return;
      if (data.type === 'partial') this.now.partial?.(data.built);
      else if (data.type === 'done') this.now.done(data.built);
      else if (data.type === 'failed') {
        // It may have failed to load. A new worker tries again.
        this.end();
        this.now.failed(new Error(/^Could not get/.test(data.message) ? `${data.message}. Check your connection and compile again.` : data.message));
      }
    };
    w.onerror = (e) => {
      this.end();
      this.now?.failed(new Error(e.message || 'TeX could not start in this browser'));
    };
    this.worker = w;
    w.postMessage({ type: 'start', base: this.base } satisfies ToWorker);
    return w;
  }

  private end() {
    this.worker?.terminate();
    this.worker = null;
    this.onFetching(null);
  }

  compile(job: Omit<Job, 'onPartial'>, partial?: (b: Built) => void): Promise<Built> {
    const run = this.queue.then(
      () =>
        new Promise<Built>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.end();
            this.now?.failed(new Error('This compile took more than two minutes and was stopped. A command may be calling itself.'));
          }, LIMIT);
          const settle =
            <T>(fn: (v: T) => void) =>
            (v: T) => {
              clearTimeout(timer);
              this.now = null;
              fn(v);
            };
          this.now = { id: ++this.next, done: settle(resolve), failed: settle(reject), partial };
          this.start().postMessage({ type: 'compile', id: this.now.id, job } satisfies ToWorker);
        }),
    );
    this.queue = run.catch(() => {});
    return run;
  }

  stop() {
    if (!this.now) return;
    this.end();
    this.now.failed(new Stopped());
  }
}
