import { inflateSync } from 'fflate';
import { HttpError } from './errors.js';

/**
 * Reads zips piece by piece. The file with all of someone's projects can be larger than the memory a page or a
 * server should give it, so only the list of contents and one project at a time are ever held.
 */
export interface Source {
  size: number;
  read(from: number, to: number): Promise<Uint8Array>;
  /** The same bytes as a file the browser can send without loading them. */
  blob?: Blob;
}

export interface ZipEntry {
  name: string;
  size: number;
  packed: number;
  crc: number;
  method: number;
  /** Where its header starts. */
  at: number;
  locked: boolean;
}

export const fromBytes = (data: Uint8Array): Source => ({ size: data.length, read: async (from, to) => data.subarray(from, to) });
export const fromBlob = (blob: Blob): Source => ({
  size: blob.size,
  read: async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer()),
  blob,
});

const bad = (what = 'That file is not a zip archive, or it is damaged. Download it again.') => new HttpError(400, what);
const JUNK = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|\._[^/]*$)|\/$/;

/** What is in a zip, from the list at its end. Nothing is unpacked. */
export async function listZip(src: Source): Promise<ZipEntry[]> {
  // The end record is 22 bytes and a comment of up to 64 KB.
  const from = Math.max(0, src.size - 22 - 0xffff);
  const tail = await src.read(from, src.size);
  const end = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let i = tail.length - 22;
  while (i >= 0 && end.getUint32(i, true) !== 0x06054b50) i--;
  if (i < 0) throw bad();
  const count = end.getUint16(i + 10, true);
  const size = end.getUint32(i + 12, true);
  const start = end.getUint32(i + 16, true);
  if (count === 0xffff || start === 0xffffffff) throw bad('That zip is larger than 4 GB. Download fewer projects at a time.');
  if (start + size > from + i) throw bad();
  const list = await src.read(start, start + size);
  const view = new DataView(list.buffer, list.byteOffset, list.byteLength);
  const out: ZipEntry[] = [];
  for (let p = 0; out.length < count;) {
    if (p + 46 > list.length || view.getUint32(p, true) !== 0x02014b50) throw bad();
    const names = view.getUint16(p + 28, true);
    const next = p + 46 + names + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    const flags = view.getUint16(p + 8, true);
    out.push({
      name: fileName(list.subarray(p + 46, p + 46 + names)).replace(/\\/g, '/'),
      size: view.getUint32(p + 24, true),
      packed: view.getUint32(p + 20, true),
      crc: view.getUint32(p + 16, true),
      method: view.getUint16(p + 10, true),
      at: view.getUint32(p + 42, true),
      locked: (flags & 1) !== 0,
    });
    p = next;
  }
  return out;
}

/** Newer zips have names in UTF-8. Old Windows tools wrote them in the system's own encoding. */
function fileName(b: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

/** Where the bytes of a file in a zip begin. Throws for one that can't be opened. */
export async function dataStart(src: Source, e: ZipEntry): Promise<number> {
  if (e.locked) throw bad(`${e.name} is protected with a password. Save the zip without one.`);
  if (e.method !== 0 && e.method !== 8) throw bad(`${e.name} is packed in a way that does not open here. Unpack it and zip it again.`);
  const head = await src.read(e.at, e.at + 30);
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 30 || view.getUint32(0, true) !== 0x04034b50) throw bad();
  const from = e.at + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  if (from + e.packed > src.size) throw bad();
  return from;
}

/** One file of a zip. When it was stored as it is, nothing is read until someone asks for it. */
export async function openEntry(src: Source, e: ZipEntry): Promise<Source> {
  const from = await dataStart(src, e);
  if (e.method === 0)
    return src.blob ? fromBlob(src.blob.slice(from, from + e.packed)) : { size: e.packed, read: (a, b) => src.read(from + a, from + Math.min(b, e.packed)) };
  // The size on the label is also the most that is unpacked. One byte of room shows whether there was more.
  const room = new Uint8Array(e.size + 1);
  let data: Uint8Array;
  try {
    data = inflateSync(await src.read(from, from + e.packed), { out: room });
  } catch {
    throw bad(`${e.name} is damaged. Download it again.`);
  }
  if (data.length !== e.size) throw bad(`${e.name} is damaged. Download it again.`);
  return fromBytes(data);
}

const MAX_FILES = 20_000;
const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** Adds up what a zip says it holds, before anything is unpacked, so that a small file can't fill the memory. */
export function zipGuard(max: number): (f: { originalSize: number; size: number }) => true {
  let [unpacked, packed, files] = [0, 0, 0];
  return (f) => {
    unpacked += f.originalSize;
    packed += f.size;
    if (++files > MAX_FILES) throw new HttpError(400, `The archive holds more than ${MAX_FILES.toLocaleString('en-US')} files`);
    if (unpacked > max) throw new HttpError(400, `The archive is larger than ${mb(max)} unpacked`);
    if (unpacked > 50e6 && unpacked > packed * 200) throw new HttpError(400, 'The archive unpacks to far more than its size, so it was not opened');
    return true;
  };
}

/** What a project that came in as a zip is known by, so that the same download is told from a new one. */
export const printOf = (name: string, list: ZipEntry[]) => `${name.trim().slice(0, 150)}\n${fingerprint(list)}`;

/** The same for two downloads of the same project, though the dates inside a zip change every time. */
export function fingerprint(list: ZipEntry[]): string {
  const names = list
    .filter((e) => !JUNK.test(e.name))
    .map((e) => `${e.name}\0${e.size}\0${e.crc}`)
    .sort();
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const c of names.join('\n')) {
    a = Math.imul(a ^ c.codePointAt(0)!, 2654435761);
    b = Math.imul(b ^ c.codePointAt(0)!, 1597334677);
  }
  return `${names.length}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/** One project on its way in. */
export interface Parcel {
  name: string;
  /** Bytes to bring over. */
  size: number;
  /** The project's own zip. */
  open(): Promise<Source>;
}

const base = (p: string) => p.split('/').pop()!;
const isZip = (p: string) => /\.zip$/i.test(p);

/**
 * Turns what someone dropped into a list of projects. Each zip is one project, or holds one zip for each project,
 * which is what Overleaf makes of several ticked projects.
 */
export async function unpackDrop(files: { name: string; data: Source }[]): Promise<{ parcels: Parcel[]; refused: { name: string; why: string }[] }> {
  const parcels: Parcel[] = [];
  const refused: { name: string; why: string }[] = [];
  for (const f of files) {
    if (JUNK.test(f.name)) continue;
    const name = base(f.name);
    if (!isZip(name)) {
      refused.push({ name, why: 'This is not a .zip file' });
      continue;
    }
    try {
      const list = (await listZip(f.data)).filter((e) => !JUNK.test(e.name));
      if (!list.length) throw bad('There is nothing in this zip');
      const inside = list.filter((e) => isZip(e.name));
      if (inside.length && !list.some((e) => /\.(tex|ltx)$/i.test(e.name))) {
        for (const e of inside)
          parcels.push({
            name: base(e.name).replace(/\.zip$/i, ''),
            size: e.size,
            open: async () => {
              // One that was packed twice has to be unpacked in memory here.
              if (e.method !== 0 && e.size > 500 * 1024 * 1024) throw bad(`${base(e.name)} is larger than 500 MB`);
              zipGuard(Infinity)({ originalSize: e.size, size: e.packed });
              const src = await openEntry(f.data, e);
              const own = (await listZip(src)).filter((x) => !JUNK.test(x.name));
              if (own.length && own.every((x) => isZip(x.name))) throw bad('This zip holds more zips. Unpack it first, then drop them here.');
              return src;
            },
          });
      } else parcels.push({ name: name.replace(/\.zip$/i, ''), size: f.data.size, open: async () => f.data });
    } catch (e) {
      refused.push({ name, why: (e as Error).message });
    }
  }
  return { parcels, refused };
}
