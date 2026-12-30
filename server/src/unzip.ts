import fs from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { HttpError } from '../../shared/errors.js';
import { projectFiles } from '../../shared/project.js';
import { dataStart, listZip, openEntry, zipGuard, type Source, type ZipEntry } from '../../shared/zip.js';
import { cleanRelPath, forWindows, resolveInside } from './paths.js';
import { writeFileAtomic } from './fsutil.js';

/** Files up to this size are unpacked in memory, which is faster. */
const SMALL = 1_000_000;

/** Writes what comes in to a file, and stops when it is more than allowed. False then. */
export async function receive(from: [Readable, ...Transform[]], file: string, most: number): Promise<boolean> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > most) done(new Error('too large'));
      else done(null, chunk);
    },
  });
  try {
    await pipeline([...from, count, fs.createWriteStream(file, { mode: 0o600 })]);
    return true;
  } catch (e) {
    if (size > most) return false;
    throw e;
  }
}

/** Unpacks the project in a zip into a folder, one file after another, so that its size never has to fit into memory. Says what was in it. */
export async function unzipProject(file: string, dir: string, most: number): Promise<ZipEntry[]> {
  const handle = await fs.promises.open(file);
  try {
    const { size } = await handle.stat();
    const src: Source = {
      size,
      async read(from, to) {
        const data = new Uint8Array(Math.max(0, Math.min(to, size) - from));
        const { bytesRead } = await handle.read(data, 0, data.length, from);
        return data.subarray(0, bytesRead);
      },
    };
    const guard = zipGuard(most);
    const list: Record<string, ZipEntry> = {};
    const all = await listZip(src);
    for (const e of all) {
      guard({ originalSize: e.size, size: e.packed });
      list[e.name] = e;
    }
    const entries = projectFiles(list);
    if (!entries.length) throw new HttpError(400, 'The zip archive is empty');
    for (const [name, e] of entries) {
      let rel: string;
      try {
        rel = cleanRelPath(name);
        // A zip from another system may have names that Windows can't have. The file comes in under one that is close.
        if (process.platform === 'win32') rel = forWindows(rel);
      } catch {
        continue;
      }
      const to = resolveInside(dir, rel);
      if (e.size <= SMALL && e.packed <= SMALL) {
        const one = await openEntry(src, e);
        writeFileAtomic(to, await one.read(0, one.size));
      } else await unpackLarge(file, src, e, to);
    }
    return all;
  } finally {
    await handle.close();
  }
}

async function unpackLarge(file: string, src: Source, e: ZipEntry, to: string) {
  const start = await dataStart(src, e);
  const packed = fs.createReadStream(file, { start, end: Math.max(start, start + e.packed - 1) });
  // The size on the label is also the most that is unpacked.
  const whole =
    (await receive(e.method === 0 ? [packed] : [packed, createInflateRaw()], to, e.size).catch(() => false)) && (await fs.promises.stat(to)).size === e.size;
  if (!whole) throw new HttpError(400, `${e.name} is damaged. Download the zip again.`);
}
