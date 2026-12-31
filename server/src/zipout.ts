import fs from 'node:fs';
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

/** A file for a zip: from the disk, from memory, or fetched when its turn comes. Null when it is gone by then. */
export interface ZipFile {
  name: string;
  from: { disk: string } | { get: () => Uint8Array | Promise<Uint8Array | AsyncIterable<Uint8Array> | null> };
}

/** These don't get smaller. */
const PACKED = /\.(pdf|png|jpe?g|gif|webp|zip|gz|tgz|bz2|xz|7z|docx|xlsx|pptx|mp4|mp3)$/i;
/** So much at a time. Packing one piece takes a few milliseconds, and then others get their turn. */
const PIECE = 256 * 1024;
const breathe = () => new Promise<void>((r) => setImmediate(r));

async function* piecesOf({ from }: ZipFile): AsyncGenerator<Uint8Array> {
  if ('disk' in from) {
    yield* fs.createReadStream(from.disk, { highWaterMark: PIECE });
    return;
  }
  const data = await from.get();
  if (!data) return;
  if (!(data instanceof Uint8Array)) return yield* data;
  for (let at = 0; at < data.length; at += PIECE) {
    yield data.subarray(at, at + PIECE);
    await breathe();
  }
}

/** Packs files one after the other, so that neither their size nor the time it takes matters to anybody else. */
export async function* zipOf(files: Iterable<ZipFile>): AsyncGenerator<Uint8Array> {
  let out: Uint8Array[] = [];
  const zip = new Zip((err, data) => {
    if (err) throw err;
    out.push(data);
  });
  const ready = () => out.splice(0);
  let any = false;
  const add = (name: string) => {
    any = true;
    const f = PACKED.test(name) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
    zip.add(f);
    return f;
  };
  for (const file of files) {
    // Someone can delete a file while the ones before it go out.
    if ('disk' in file.from && !fs.existsSync(file.from.disk)) continue;
    const entry = add(file.name);
    for await (const piece of piecesOf(file)) {
      entry.push(piece);
      yield* ready();
    }
    entry.push(new Uint8Array(), true);
    yield* ready();
    await breathe();
  }
  if (!any) add('README.txt').push(strToU8('Empty project'), true);
  zip.end();
  yield* ready();
}
