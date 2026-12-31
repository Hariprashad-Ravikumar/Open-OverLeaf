/// <reference lib="webworker" />
import { gunzipSync } from 'fflate';
import { createBinaryModuleFromUrl, LocalLinter } from 'harper.js';
import { Desk, type FromWorker, type ToWorker } from './lint';

// Harper has a worker of its own, but that one starts from a data: address, which the server's content policy
// blocks. And this one also turns the LaTeX into prose, so that the page has nothing to do but show the marks.
const say = (m: FromWorker) => postMessage(m);

/** Gets a file and says how much of it has come. */
async function grab(url: string): Promise<Uint8Array> {
  const r = await fetch(url).catch(() => null);
  if (!r?.ok) throw new Error('The checker could not be downloaded. Check your connection and try again.');
  const size = Number(r.headers.get('Content-Length'));
  if (!r.body || !size || r.headers.get('Content-Encoding')) return new Uint8Array(await r.arrayBuffer());
  const parts: Uint8Array[] = [];
  const reader = r.body.getReader();
  let have = 0;
  let told = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    have += value.length;
    if (have - told > size / 20) say({ type: 'fetching', done: Math.min(1, (told = have) / size) });
  }
  const out = new Uint8Array(have);
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

async function harper(url: string): Promise<LocalLinter> {
  let bytes = await grab(url);
  // Some web hosts unpack a gzipped file on the way, and others don't.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  const at = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/wasm' }));
  try {
    const linter = new LocalLinter({ binary: createBinaryModuleFromUrl(at, 'slim') });
    await linter.setup();
    return linter;
  } catch (e) {
    console.error(e);
    throw new Error('The checker could not start in this browser. Reload the page and try again.');
  } finally {
    URL.revokeObjectURL(at);
  }
}

/** Lets messages in. A timer would wait for some milliseconds each time. */
const channel = new MessageChannel();
const waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
const rest = () =>
  new Promise<void>((done) => {
    waiting.push(done);
    channel.port2.postMessage(0);
  });

const desk = new Desk(harper, say, rest);
onmessage = ({ data }: MessageEvent<ToWorker>) => desk.hear(data);
