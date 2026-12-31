import fs from 'node:fs';
import { createBinaryModuleFromUrl, LocalLinter } from 'harper.js';
import { Desk, type FromWorker, type Options, type PaperMark, type ToWorker } from '../client/src/editor/prose/lint.js';

// Harper has only one program in a process, so the desks of a test take turns with it.
let harper: Promise<LocalLinter> | undefined;
export const linter = () =>
  (harper ??= (async () => {
    // As the page does it. Harper's own way to its file doesn't work on Windows.
    const at = URL.createObjectURL(new Blob([fs.readFileSync('node_modules/harper.js/dist/harper_wasm_slim_bg.wasm')], { type: 'application/wasm' }));
    const l = new LocalLinter({ binary: createBinaryModuleFromUrl(at, 'slim') });
    await l.setup();
    return l;
  })());
const rest = () => new Promise<void>((done) => setImmediate(done));

/** The worker of the writing checker without a worker: the same code, in Node. */
export function fakeWorker() {
  const heard: ToWorker[] = [];
  let over = false;
  const worker = {
    heard,
    onmessage: null as ((e: { data: FromWorker }) => void) | null,
    onerror: null,
    postMessage(m: ToWorker) {
      heard.push(m);
      desk.hear(structuredClone(m));
    },
    terminate: () => void (over = true),
    over: () => over,
  };
  const desk = new Desk(linter, (m) => setImmediate(() => !over && worker.onmessage?.({ data: structuredClone(m) })), rest);
  return worker;
}

/** Reads a paper to its end and gives back what it said. */
export async function readPaper(files: Record<string, string>, options: Partial<Options> = {}, names: string[] = []) {
  const said: FromWorker[] = [];
  let end = () => {};
  const over = new Promise<void>((done) => (end = done));
  const desk = new Desk(
    linter,
    (m) => {
      said.push(m);
      if ((m.type === 'progress' && m.done === 1) || (m.type === 'english' && !m.yes) || m.type === 'failed') end();
    },
    rest,
  );
  desk.hear({ type: 'options', options: { language: null, passive: false, long: true, ...options } });
  desk.hear({ type: 'files', files: Object.entries(files), names });
  desk.hear({ type: 'start', url: '' });
  await over;
  const marks: Record<string, PaperMark[]> = {};
  for (const m of said) if (m.type === 'marks' && !m.part) marks[m.path] = m.marks;
  return { said, marks, desk };
}
