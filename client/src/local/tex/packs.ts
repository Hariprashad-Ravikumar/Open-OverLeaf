import { gunzipSync } from 'fflate';
import type { Files } from './engine';

/** A pack is a gzipped list of names and sizes, followed by the files. */
export function openPack(packed: Uint8Array): Files {
  const raw = gunzipSync(packed);
  const view = new DataView(raw.buffer, raw.byteOffset);
  let at = 4 + view.getUint32(0, true);
  const out: Files = new Map();
  for (const [name, size] of JSON.parse(new TextDecoder().decode(raw.subarray(4, at))) as [string, number][]) {
    out.set(name, raw.subarray(at, at + size));
    at += size;
  }
  return out;
}

/**
 * The format is an image of TeX's memory: millions of 8-byte records that look alike. Stored as all
 * first bytes, then all second bytes and so on, it packs four times smaller.
 */
export function openFormat(packed: Uint8Array): Uint8Array {
  const from = gunzipSync(packed);
  const rows = Math.floor(from.length / 8);
  const out = new Uint8Array(from.length);
  for (let column = 0, at = 0; column < 8; column++) for (let row = 0; row < rows; row++) out[row * 8 + column] = from[at++];
  out.set(from.subarray(rows * 8), rows * 8);
  return out;
}
