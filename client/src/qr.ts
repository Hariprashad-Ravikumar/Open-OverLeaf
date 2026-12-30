/** QR codes for addresses: text as bytes, error correction level M, up to version 12 (287 bytes). */

/** For each version: codewords for correction in a block, then blocks of one size and of one codeword more, each with its data codewords. */
const BLOCKS: [ec: number, blocks: number, data: number, longer: number][] = [
  [10, 1, 16, 0],
  [16, 1, 28, 0],
  [26, 1, 44, 0],
  [18, 2, 32, 0],
  [24, 2, 43, 0],
  [16, 4, 27, 0],
  [18, 4, 31, 0],
  [22, 2, 38, 2],
  [22, 3, 36, 2],
  [26, 4, 43, 1],
  [30, 1, 50, 4],
  [22, 6, 36, 2],
];
/** Where the small squares stand, on both sides. */
const SMALL = [[], [18], [22], [26], [30], [34], [22, 38], [24, 42], [26, 46], [28, 50], [30, 54], [32, 58]];

// Numbers of the field with 256 elements that the correction codewords are made in.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++, x = (x << 1) ^ (x > 127 ? 0x11d : 0)) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The correction codewords of one block: what is left after dividing by the polynomial of that length. */
export function correction(data: number[], size: number): number[] {
  let poly = [1];
  for (let i = 0; i < size; i++) poly = [...poly, 0].map((c, k) => c ^ times(poly[k - 1] ?? 0, EXP[i]));
  const rest = [...data, ...new Array<number>(size).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    if (lead) poly.forEach((c, k) => (rest[i + k] ^= times(c, lead)));
  }
  return rest.slice(data.length);
}

/** A number with its check digits behind it, as the format and the version are written. */
function checked(value: number, poly: number, digits: number): number {
  let rest = value << digits;
  for (let i = 31 - Math.clz32(rest); i >= digits; i--) if ((rest >> i) & 1) rest ^= poly << (i - digits);
  return (value << digits) | rest;
}

function codewords(bytes: Uint8Array, version: number): number[] {
  const [ec, blocks, size, longer] = BLOCKS[version - 1];
  const room = blocks * size + longer * (size + 1);
  let bits = '0100' + bytes.length.toString(2).padStart(version < 10 ? 8 : 16, '0');
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  bits += '0000'.slice(0, room * 8 - bits.length);
  const data = (bits + '0'.repeat((8 - (bits.length % 8)) % 8)).match(/.{8}/g)!.map((b) => parseInt(b, 2));
  for (let i = 0; data.length < room; i++) data.push(i % 2 ? 0x11 : 0xec);
  const parts: number[][] = [];
  for (let i = 0, at = 0; i < blocks + longer; i++) parts.push(data.slice(at, (at += size + (i < blocks ? 0 : 1))));
  const fixes = parts.map((p) => correction(p, ec));
  const mixed = (list: number[][], n: number) => Array.from({ length: n }, (_, i) => list.flatMap((p) => (i < p.length ? [p[i]] : []))).flat();
  return [...mixed(parts, size + 1), ...mixed(fixes, ec)];
}

const MASKS: ((y: number, x: number) => boolean)[] = [
  (y, x) => (y + x) % 2 === 0,
  (y) => y % 2 === 0,
  (_, x) => x % 3 === 0,
  (y, x) => (y + x) % 3 === 0,
  (y, x) => ((y >> 1) + Math.floor(x / 3)) % 2 === 0,
  (y, x) => ((y * x) % 2) + ((y * x) % 3) === 0,
  (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2 === 0,
  (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2 === 0,
];

/** How hard a pattern is to read: long runs, blocks, things that look like a corner, too much of one color. */
function trouble(m: boolean[][]): number {
  const n = m.length;
  let bad = 0;
  for (const lines of [m, m.map((_, i) => m.map((row) => row[i]))])
    for (const row of lines) {
      const s = row.map((d) => (d ? '1' : '0')).join('');
      for (const run of s.match(/0{5,}|1{5,}/g) ?? []) bad += run.length - 2;
      for (let i = 0; i + 11 <= n; i++) if (/^(10111010000|00001011101)$/.test(s.slice(i, i + 11))) bad += 40;
    }
  for (let y = 0; y + 1 < n; y++)
    for (let x = 0; x + 1 < n; x++) if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) bad += 3;
  const dark = m.flat().filter(Boolean).length / (n * n);
  return bad + Math.floor(Math.abs(dark - 0.5) * 20) * 10;
}

/** The code as rows of dark and light. Null when the text is too long for a code that a phone reads easily. */
export function qrCode(text: string, wanted?: number): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const version = 1 + BLOCKS.findIndex(([, blocks, size, longer], i) => bytes.length + (i < 9 ? 2 : 3) <= blocks * size + longer * (size + 1));
  if (!version) return null;
  const n = 17 + 4 * version;
  const cells = Array.from({ length: n }, () => new Array<boolean | null>(n).fill(null));
  const set = (y: number, x: number, dark: boolean) => y >= 0 && x >= 0 && y < n && x < n && (cells[y][x] = dark);
  /** Squares inside each other, seen from the middle. */
  const square = (cy: number, cx: number, r: number, light: number[]) => {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) set(cy + y, cx + x, !light.includes(Math.max(Math.abs(y), Math.abs(x))));
  };
  for (let i = 8; i < n - 8; i++) (set(6, i, i % 2 === 0), set(i, 6, i % 2 === 0));
  const small = [6, ...SMALL[version - 1]];
  for (const y of small) for (const x of small) if (!(y === 6 && (x === 6 || x === n - 7)) && !(x === 6 && y === n - 7) && version > 1) square(y, x, 2, [1]);
  for (const [y, x] of [
    [3, 3],
    [3, n - 4],
    [n - 4, 3],
  ])
    square(y, x, 4, [2, 4]);
  const format = (mask: number) => {
    // Level M is 00, so the number of the mask is all there is.
    const bits = checked(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const on = ((bits >> i) & 1) === 1;
      if (i < 6) set(i, 8, on);
      else if (i < 8) set(i + 1, 8, on);
      else set(8, i === 8 ? 7 : 14 - i, on);
      if (i < 8) set(8, n - 1 - i, on);
      else set(n - 15 + i, 8, on);
    }
    set(n - 8, 8, true);
  };
  format(0);
  if (version > 6) {
    const bits = checked(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++)
      for (const [y, x] of [
        [Math.floor(i / 3), n - 11 + (i % 3)],
        [n - 11 + (i % 3), Math.floor(i / 3)],
      ])
        set(y, x, ((bits >> i) & 1) === 1);
  }
  // The rest is filled in columns of two, up and down from the right.
  const stream = codewords(bytes, version);
  const free: [y: number, x: number, dark: boolean][] = [];
  for (let right = n - 1, up = true; right > 0; right -= right === 8 ? 3 : 2, up = !up)
    for (let i = 0; i < n; i++)
      for (const x of [right, right - 1]) {
        const y = up ? n - 1 - i : i;
        if (cells[y][x] === null) free.push([y, x, (((stream[free.length >> 3] ?? 0) >> (7 - (free.length & 7))) & 1) === 1]);
      }
  const draw = (mask: number) => {
    format(mask);
    for (const [y, x, dark] of free) cells[y][x] = dark !== MASKS[mask](y, x);
    return cells.map((row) => row.map(Boolean));
  };
  if (wanted !== undefined) return draw(wanted);
  const all = MASKS.map((_, i) => draw(i));
  const scores = all.map(trouble);
  return all[scores.indexOf(Math.min(...scores))];
}

/** The dark squares as one path, each a unit wide. */
export const qrPath = (code: boolean[][]) => code.map((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('');
