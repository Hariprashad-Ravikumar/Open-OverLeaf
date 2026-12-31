import diff from 'fast-diff';

/** A stretch of lines of the older text, and what one side has in its place. */
interface Hunk {
  from: number;
  to: number;
  lines: string[];
}

/** Lines with their ends, so that a last line without one is another line than the same words with one. */
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * Where a change could stand in more than one place, as with one of two empty lines, git moves it down as far as it goes,
 * unless it meets a change of the other text on the way. This does the same, so that both merge alike.
 */
function settle(lines: string, changed: boolean[], otherChanged: boolean[]): void {
  const [n, m] = [lines.length, otherChanged.length];
  let [start, end] = [0, 0];
  let [oStart, oEnd] = [0, 0];
  while (changed[end]) end++;
  while (otherChanged[oEnd]) oEnd++;
  const otherNext = () => {
    oStart = oEnd = oEnd + 1;
    while (oEnd < m && otherChanged[oEnd]) oEnd++;
  };
  const otherBack = () => {
    oStart = oEnd = oStart - 1;
    while (oStart > 0 && otherChanged[oStart - 1]) oStart--;
  };
  const up = () => {
    if (!start || lines[start - 1] !== lines[end - 1]) return false;
    changed[--start] = true;
    changed[--end] = false;
    while (start > 0 && changed[start - 1]) start--;
    return true;
  };
  const down = () => {
    if (end >= n || lines[start] !== lines[end]) return false;
    changed[start++] = false;
    changed[end++] = true;
    while (end < n && changed[end]) end++;
    return true;
  };
  for (;;) {
    if (end > start) {
      let size: number;
      let meets: boolean;
      let highest: number;
      do {
        size = end - start;
        while (up()) otherBack();
        highest = end;
        meets = oEnd > oStart;
        while (down()) {
          otherNext();
          meets ||= oEnd > oStart;
        }
      } while (size !== end - start);
      if (end !== highest && meets)
        while (oEnd === oStart) {
          up();
          otherBack();
        }
    }
    if (end >= n) return;
    start = end = end + 1;
    while (end < n && changed[end]) end++;
    otherNext();
  }
}

function hunksOf(base: string, side: string, lines: string[]): Hunk[] {
  const out = new Array<boolean>(base.length).fill(false);
  const inn = new Array<boolean>(side.length).fill(false);
  let [a, b] = [0, 0];
  for (const [op, chars] of diff(base, side)) {
    if (op === diff.DELETE) out.fill(true, a, a + chars.length);
    if (op === diff.INSERT) inn.fill(true, b, b + chars.length);
    if (op !== diff.INSERT) a += chars.length;
    if (op !== diff.DELETE) b += chars.length;
  }
  settle(base, out, inn);
  settle(side, inn, out);
  const hunks: Hunk[] = [];
  for ([a, b] = [0, 0]; a < base.length || b < side.length; a++, b++) {
    const [from, first] = [a, b];
    while (out[a]) a++;
    while (inn[b]) b++;
    if (a > from || b > first) hunks.push({ from, to: a, lines: Array.from(side.slice(first, b), (c) => lines[c.charCodeAt(0)]) });
  }
  return hunks;
}

/** More lines than this that only one text has, and the comparison would hold up the page. */
const TOO_DIFFERENT = 20_000;

/**
 * Merges two texts that both come from `base`, line by line and nearly as git does: in about 2 of 1000 random cases one of
 * them sees a conflict where the other doesn't. Where both merge, the text is the same. Null when both changed the same lines, or lines
 * right next to each other, in different ways. Then somebody has to look, and nothing here may guess.
 */
export function merge3(ours: string, base: string, theirs: string): string | null {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  // One character stands for each different line, so that the comparison of characters compares lines.
  const ids = new Map<string, string>();
  const lines: string[] = [''];
  const encode = (text: string) =>
    linesOf(text)
      .map((l) => {
        let c = ids.get(l);
        if (c) return c;
        // Halves of a pair are not characters.
        if (lines.length === 0xd800) lines.length = 0xe000;
        c = String.fromCharCode(lines.push(l) - 1);
        ids.set(l, c);
        return c;
      })
      .join('');
  const [o, b, t] = [ours, base, theirs].map(encode);
  if (lines.length > 0xffff) return null;
  for (const side of [o, t]) {
    const count = new Map<string, number>();
    for (const c of b) count.set(c, (count.get(c) ?? 0) + 1);
    for (const c of side) count.set(c, (count.get(c) ?? 0) - 1);
    let apart = 0;
    for (const n of count.values()) apart += Math.abs(n);
    if (apart > TOO_DIFFERENT) return null;
  }
  const [mine, other] = [hunksOf(b, o, lines), hunksOf(b, t, lines)];
  const old = Array.from(b, (c) => lines[c.charCodeAt(0)]);
  const out: string[] = [];
  let at = 0;
  const put = (from: number, to: number, text: string[]) => {
    for (; at < from; at++) out.push(old[at]);
    for (const l of text) out.push(l);
    at = to;
  };
  /** A side's text for a stretch of the older one, with its own changes in it. */
  const between = (hunks: Hunk[], from: number, to: number) => {
    const text: string[] = [];
    let i = from;
    for (const h of hunks) {
      text.push(...old.slice(i, h.from), ...h.lines);
      i = h.to;
    }
    text.push(...old.slice(i, to));
    return text;
  };
  let [i, j] = [0, 0];
  while (i < mine.length || j < other.length) {
    const [x, y] = [mine[i], other[j]];
    if (!y || (x && x.to < y.from)) {
      put(x.from, x.to, x.lines);
      i++;
    } else if (!x || y.to < x.from) {
      put(y.from, y.to, y.lines);
      j++;
    } else {
      // They touch. All changes that hang together are looked at as one.
      const [i0, j0] = [i++, j++];
      const from = Math.min(x.from, y.from);
      let to = Math.max(x.to, y.to);
      for (;;) {
        if (i < mine.length && mine[i].from <= to) to = Math.max(to, mine[i++].to);
        else if (j < other.length && other[j].from <= to) to = Math.max(to, other[j++].to);
        else break;
      }
      const both = [between(mine.slice(i0, i), from, to), between(other.slice(j0, j), from, to)].map((l) => l.join(''));
      if (both[0] !== both[1]) return null;
      put(from, to, [both[0]]);
    }
  }
  put(old.length, old.length, []);
  return out.join('');
}

const asBytes = (d: Uint8Array) => {
  let s = '';
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
  return s;
};

/** The same for files. No byte is read as a letter, so a file in an old encoding merges too. */
export function mergeFiles(ours: Uint8Array, base: Uint8Array, theirs: Uint8Array): Uint8Array | null {
  let texts = [ours, base, theirs].map(asBytes);
  // The first edit here gives a file from Windows other line ends, and then every line of it would count as changed.
  const windows = texts.map((t) => t.includes('\r\n'));
  if (windows.includes(true) && windows.includes(false)) texts = texts.map((t) => t.replace(/\r\n/g, '\n'));
  const merged = merge3(texts[0], texts[1], texts[2]);
  return merged === null ? null : Uint8Array.from(merged, (c) => c.charCodeAt(0));
}
