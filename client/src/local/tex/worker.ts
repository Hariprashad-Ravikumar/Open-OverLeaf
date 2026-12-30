/// <reference lib="webworker" />
import { gunzipSync } from 'fflate';
import { Engine, type Factory, type Files, type PackIndex, type Program } from './engine';
import { latexmk, type Built, type Job } from './latexmk';
import { openFormat, openPack } from './packs';

export type ToWorker = { type: 'start'; base: string } | { type: 'compile'; id: number; job: Omit<Job, 'onPartial'> };
export type FromWorker =
  | { type: 'partial' | 'done'; id: number; built: Built }
  | { type: 'failed'; id: number; message: string }
  /** LaTeX itself did not arrive. A new worker has to try again. */
  | { type: 'broken'; message: string }
  /** What is on its way from the server, and null once it is here. */
  | { type: 'fetching'; what: string | null };

const say = (m: FromWorker) => postMessage(m);
let engine: Promise<Engine> | null = null;

async function start(base: string): Promise<Engine> {
  const grab = async (name: string) => {
    const r = await fetch(base + name).catch(() => null);
    if (!r) throw new Error(`Could not get ${name}`);
    if (!r.ok) throw new Error(`Could not get ${name} (${r.status})`);
    return new Uint8Array(await r.arrayBuffer());
  };
  say({ type: 'fetching', what: 'LaTeX' });
  const [index, format] = await Promise.all([grab('index.pack'), grab('pdflatex.fmt.pack')]);
  const programs = new Map<Program, Promise<{ make: Factory; wasm: WebAssembly.Module }>>();
  const packs = new Map<string, Files>();
  const loaded = new Engine({
    index: JSON.parse(new TextDecoder().decode(gunzipSync(index))) as PackIndex,
    format: openFormat(format),
    program(name) {
      let p = programs.get(name);
      if (!p) {
        p = (async () => {
          const [{ default: make }, wasm] = await Promise.all([import(/* @vite-ignore */ `${base}${name}.mjs`), grab(`${name}.wasm`)]);
          return { make, wasm: await WebAssembly.compile(wasm) };
        })();
        programs.set(name, p);
        p.catch(() => programs.delete(name));
      }
      return p;
    },
    pack(name, dir) {
      let p = packs.get(name);
      if (!p) {
        say({ type: 'fetching', what: dir.split('/').pop()! });
        // TeX can't wait for a promise in the middle of a page, so this request blocks the worker. The page stays free.
        const r = new XMLHttpRequest();
        r.open('GET', `${base}packs/${name}.pack`, false);
        r.responseType = 'arraybuffer';
        r.send();
        if (r.status !== 200) throw new Error(`Could not get ${dir} (${r.status})`);
        packs.set(name, (p = openPack(new Uint8Array(r.response as ArrayBuffer))));
      }
      return p;
    },
  });
  await loaded.warm();
  return loaded;
}

onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'start') {
    engine = start(data.base);
    engine.then(
      () => say({ type: 'fetching', what: null }),
      (e) => say({ type: 'broken', message: (e as Error).message }),
    );
    return;
  }
  const { id, job } = data;
  try {
    const built = await latexmk(await engine!, { ...job, onPartial: (b) => say({ type: 'partial', id, built: b }) });
    say({ type: 'done', id, built });
  } catch (e) {
    say({ type: 'failed', id, message: (e as Error).message });
  } finally {
    say({ type: 'fetching', what: null });
  }
};
