import type { FromWorker, Options, PaperMark, ToWorker } from './lint';

const STOPPED = 'The writing checker stopped. Your text is as it was. You can try again.';

/** What the page knows about the checker. */
export interface CheckerState {
  stage: 'off' | 'loading' | 'ready' | 'failed';
  /** Why it failed. */
  problem: string;
  /** How much of the program has come, from 0 to 1. Null when nobody can tell. */
  fetched: number | null;
  /** How much of the paper has been read, from 0 to 1. */
  done: number;
  /** False when the paper is in another language, which only shows once some of it has been read. */
  english: boolean;
  /** What there is to look at in each file, as of the last time that it was read. */
  marks: ReadonlyMap<string, PaperMark[]>;
}
export interface Answer {
  path: string;
  id: number;
  marks: PaperMark[];
  part: boolean;
}

export const OFF: CheckerState = { stage: 'off', problem: '', fetched: null, done: 0, english: true, marks: new Map() };

export type MakeWorker = () => Promise<{ worker: Worker; url: string }>;
const make: MakeWorker = async () => {
  const { default: url } = await import('virtual:harper');
  return { worker: new Worker(new URL('./writingworker.ts', import.meta.url), { type: 'module' }), url };
};

/** The page's side of the checker. Nothing is loaded before `start`, and `stop` gives all of its memory back. */
export class Checker {
  state = OFF;
  private worker: Worker | null = null;
  private runs = 0;
  private id = 0;
  private changed = new Set<() => void>();
  private answers = new Set<(a: Answer) => void>();
  /** What has been said so far, for a worker that has to start again. */
  private last: { options?: ToWorker; files?: ToWorker; text?: ToWorker } = {};

  constructor(private make_: MakeWorker = (window as unknown as { __oolProse?: MakeWorker }).__oolProse ?? make) {}

  /** For React: says when `state` is another one. */
  watch = (fn: () => void) => {
    this.changed.add(fn);
    return () => void this.changed.delete(fn);
  };
  now = () => this.state;
  /** For the editor: hears every answer about a file. */
  listen(fn: (a: Answer) => void) {
    this.answers.add(fn);
    return () => void this.answers.delete(fn);
  }
  private set(next: Partial<CheckerState>) {
    this.state = { ...this.state, ...next };
    this.changed.forEach((fn) => fn());
  }

  start() {
    if (this.state.stage === 'loading' || this.state.stage === 'ready') return;
    const run = ++this.runs;
    this.set({ ...OFF, stage: 'loading' });
    this.make_().then(
      ({ worker, url }) => {
        if (run !== this.runs) return worker.terminate();
        this.worker = worker;
        worker.onmessage = ({ data }: MessageEvent<FromWorker>) => run === this.runs && this.hear(data);
        worker.onerror = (e) => {
          e.preventDefault?.();
          if (run === this.runs) this.fail(STOPPED);
        };
        for (const m of [this.last.options, this.last.files, this.last.text]) if (m) worker.postMessage(m);
        worker.postMessage({ type: 'start', url } satisfies ToWorker);
      },
      () => run === this.runs && this.fail('The checker could not be downloaded. Check your connection and try again.'),
    );
  }
  stop() {
    this.runs++;
    this.worker?.terminate();
    this.worker = null;
    if (this.state.stage !== 'off') this.set(OFF);
  }
  private fail(problem: string) {
    this.worker?.terminate();
    this.worker = null;
    this.set({ stage: 'failed', problem });
  }

  private hear(m: FromWorker) {
    switch (m.type) {
      case 'fetching':
        return this.set({ fetched: m.done });
      case 'ready':
        return this.set({ stage: 'ready', fetched: 1 });
      case 'failed':
        return this.fail(m.message);
      case 'english':
        return this.set({ english: m.yes, ...(!m.yes && { marks: new Map(), done: 1 }) });
      case 'progress':
        return this.set({ done: m.done });
      case 'marks': {
        this.set({ marks: new Map(this.state.marks).set(m.path, m.marks) });
        this.answers.forEach((fn) => fn({ path: m.path, id: m.id, marks: m.marks, part: !!m.part }));
      }
    }
  }

  private say(kind: 'options' | 'files' | 'text', m: ToWorker) {
    this.last[kind] = m;
    this.worker?.postMessage(m);
  }
  options(options: Options) {
    this.say('options', { type: 'options', options });
  }
  files(files: [path: string, text: string][], names: string[]) {
    const here = new Set(files.map(([p]) => p));
    const marks = new Map([...this.state.marks].filter(([p]) => here.has(p)));
    if (marks.size < this.state.marks.size) this.set({ marks });
    this.say('files', { type: 'files', files, names });
  }
  /** Has the text of the open file read, and answers the number that its marks will come with. */
  text(path: string, text: string): number {
    this.say('text', { type: 'text', path, text, id: ++this.id });
    return this.id;
  }
}
