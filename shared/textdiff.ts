import diff from 'fast-diff';
import type * as Y from 'yjs';
import { erase, hasMarks, Letters, remark, type Stretch } from './letters.js';

/** Takes letters out. Where somebody suggested something, only the letters go: Yjs would take marks along, and then others spread. */
export function takeOut(ytext: Y.Text, index: number, length: number): void {
  if (length <= 0) return;
  if (!hasMarks(ytext)) return ytext.delete(index, length);
  const gone: Stretch[] = [];
  let at = 0;
  for (let item = ytext._start; item && at < index + length; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const [a, b] = [Math.max(index - at, 0), Math.min(index + length - at, item.length)];
    if (a < b) gone.push([item.id.client, item.id.clock + a, b - a]);
    at += item.length;
  }
  erase(ytext.doc!, gone);
}

const LETTER = /[\p{L}\p{N}\p{M}]/u;

/** Places in the new text of letters that are all that is left of a suggested insertion, when more than half of it went. */
function crumbs(ytext: Y.Text, ops: [number, string][], text: string): [index: number, length: number][] {
  if (!hasMarks(ytext)) return [];
  const marked: { from: number; to: number; id: string }[] = [];
  let at = 0;
  // Words that somebody has accepted are nobody's suggestion any more, though their mark is still there.
  for (const { s, ins } of Letters.of(ytext.doc!).text()) {
    const last = marked.at(-1);
    if (ins && last?.id === ins.id && last.to === at) last.to += s.length;
    else if (ins) marked.push({ from: at, to: at + s.length, id: ins.id });
    at += s.length;
  }
  if (!marked.length) return [];
  const news: [from: number, to: number][] = [];
  const added = (a: number, b: number) => news.reduce((n, [from, to]) => n + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
  const stays: { was: number; now: number; length: number }[] = [];
  let [was, now] = [0, 0];
  for (const [op, { length }] of ops) {
    if (op === diff.EQUAL) stays.push({ was, now, length });
    if (op === diff.INSERT) news.push([now, now + length]);
    if (op !== diff.INSERT) was += length;
    if (op !== diff.DELETE) now += length;
  }
  return marked.flatMap(({ from, to }) => {
    const left = stays.flatMap((s): [number, number][] => {
      const [a, b] = [Math.max(from, s.was), Math.min(to, s.was + s.length)];
      return a < b ? [[s.now + a - s.was, b - a]] : [];
    });
    const size = (list: [number, number][]) => list.reduce((n, [, length]) => n + length, 0);
    if (size(left) * 2 < to - from) return left;
    // Or what is left stands here and there in other words: "Begin" became "Begonias".
    if (left.length < 2) return [];
    const theirs = left.filter(([at]) => {
      let [a, b] = [at, at];
      while (a > 0 && LETTER.test(text[a - 1])) a--;
      while (b < text.length && LETTER.test(text[b])) b++;
      return added(a, b) * 2 < size(left.filter(([x]) => x >= a && x < b));
    });
    return size(theirs) * 2 < to - from ? left : left.filter((l) => !theirs.includes(l));
  });
}

/**
 * Applies the change from `from` to `to` onto a Y.Text, using a character diff. When the new text wrote over somebody's
 * suggestion, a letter that both happen to have is no longer theirs, or rejecting it would take it out of another word.
 */
export function applyTextDiff(ytext: Y.Text, from: string, to: string): void {
  if (from === to) return;
  const ops = diff(from, to);
  const plain = crumbs(ytext, ops, to);
  let index = 0;
  for (const [op, text] of ops) {
    if (op === diff.EQUAL) index += text.length;
    else if (op === diff.DELETE) takeOut(ytext, index, text.length);
    else {
      // Empty attributes, or text next to someone's suggestion would become part of it.
      ytext.insert(index, text, {});
      index += text.length;
    }
  }
  if (!plain.length) return;
  // Only with marks that are added. Yjs would take the ends of others out, and what somebody types there meanwhile would get theirs.
  const now = Letters.of(ytext.doc!);
  remark(
    ytext.doc!,
    plain.flatMap(([at, length]) => now.text(at, at + length).map((p) => p.at)),
    undefined,
  );
}

/** Turns lines into characters, a different one for each different line, so that the character diff works on lines. */
function lineCoder() {
  const ids = new Map<string, string>();
  const lines: string[] = [''];
  const encode = (text: string) =>
    (text ? text.replace(/\n$/, '').split('\n') : [])
      .map((l) => {
        let c = ids.get(l);
        if (c) return c;
        // Surrogates are skipped, because half of a pair is not a character.
        if (lines.length === 0xd800) lines.length = 0xe000;
        c = String.fromCharCode(lines.push(l) - 1);
        ids.set(l, c);
        return c;
      })
      .join('');
  return { lines, encode };
}

/** Tells where places in one text are in a later one. A place in a line that changed goes to the same letters where they are still there. */
export function placeMap(from: string, to: string): (pos: number) => number {
  if (from === to) return (pos) => pos;
  const { lines, encode } = lineCoder();
  // Stretches of lines, with their place in both texts. Changed ones are compared letter by letter when somebody asks.
  const parts: { a: number; b: number; was: number; now: number; same: boolean }[] = [];
  let [a, b] = [0, 0];
  const size = (chars: string) => [...chars].reduce((n, c) => n + lines[c.charCodeAt(0)].length + 1, 0);
  for (const [op, chars] of diff(encode(from), encode(to))) {
    const n = size(chars);
    const last = parts.at(-1);
    if (op === diff.EQUAL) parts.push({ a, b, was: n, now: n, same: true });
    else if (last && !last.same) last[op === diff.DELETE ? 'was' : 'now'] += n;
    else parts.push({ a, b, was: op === diff.DELETE ? n : 0, now: op === diff.INSERT ? n : 0, same: false });
    if (op !== diff.INSERT) a += n;
    if (op !== diff.DELETE) b += n;
  }
  const letters = new Map<number, [number, string][]>();
  return (pos) => {
    const p = parts.findLast((x) => x.a <= pos) ?? parts[0];
    if (!p) return Math.min(pos, to.length);
    if (p.same || !p.was || !p.now) return Math.min(to.length, p.b + (p.same ? pos - p.a : 0));
    if (p.was + p.now > 20_000) return Math.min(to.length, p.b + Math.round(((pos - p.a) / p.was) * p.now));
    let ops = letters.get(p.a);
    if (!ops) letters.set(p.a, (ops = diff(from.slice(p.a, p.a + p.was), to.slice(p.b, p.b + p.now)) as [number, string][]));
    let [x, y] = [p.a, p.b];
    for (const [op, s] of ops) {
      if (op === diff.INSERT) y += s.length;
      else if (pos < x + s.length) return op === diff.EQUAL ? y + pos - x : y;
      else {
        x += s.length;
        if (op === diff.EQUAL) y += s.length;
      }
    }
    return Math.min(to.length, y);
  };
}

/** The change between two texts as `git diff` prints it, without the file names on top. */
export function unifiedDiff(from: string, to: string, context = 3): string {
  const { lines, encode } = lineCoder();
  const rows: { op: ' ' | '-' | '+'; text: string }[] = [];
  for (const [op, chars] of diff(encode(from), encode(to)))
    for (const c of chars) rows.push({ op: op === diff.EQUAL ? ' ' : op === diff.DELETE ? '-' : '+', text: lines[c.charCodeAt(0)] });

  const out: string[] = [];
  let [a, b] = [1, 1];
  for (let i = 0; i < rows.length;) {
    if (rows[i].op === ' ') {
      a++;
      b++;
      i++;
      continue;
    }
    // A hunk runs until there are more unchanged lines than its two margins need.
    let start = i;
    while (start > 0 && i - start < context && rows[start - 1].op === ' ') start--;
    let end = i;
    for (let quiet = 0, j = i; j < rows.length && quiet <= context * 2; j++) {
      if (rows[j].op === ' ') quiet++;
      else {
        quiet = 0;
        end = j + 1;
      }
    }
    const stop = Math.min(rows.length, end + context);
    const hunk = rows.slice(start, stop);
    const count = (skip: string) => hunk.filter((r) => r.op !== skip).length;
    const [olds, news] = [count('+'), count('-')];
    out.push(`@@ -${olds ? a - (i - start) : 0},${olds} +${news ? b - (i - start) : 0},${news} @@`, ...hunk.map((r) => r.op + r.text));
    for (const r of rows.slice(i, stop)) {
      if (r.op !== '+') a++;
      if (r.op !== '-') b++;
    }
    i = stop;
  }
  return out.length ? out.join('\n') + '\n' : '';
}

/** A stretch of text: 0 stayed, -1 went out, 1 came in. */
export type Piece = [op: -1 | 0 | 1, text: string];

const WORDS = /\\[A-Za-z]+\*?|[\p{L}\p{N}\p{M}]+(?:['’-][\p{L}\p{N}\p{M}]+)*|\s+|./gsu;

/**
 * The change from one text to another in whole words. Where only the spaces or line breaks between
 * two words differ, that counts as the same, because TeX reads it the same way.
 */
export function wordDiff(from: string, to: string): Piece[] {
  const [a, b] = [from.match(WORDS) ?? [], to.match(WORDS) ?? []];
  const ids = new Map<string, string>();
  const encode = (list: string[]) =>
    list
      .map((w) => {
        const key = /^\s/.test(w) ? (/\n[^\S\n]*\n/.test(w) ? '\n\n' : ' ') : w;
        let c = ids.get(key);
        // Surrogates are skipped, because half of a pair is not a character.
        if (!c) ids.set(key, (c = String.fromCharCode(ids.size < 0xd7ff ? ids.size + 1 : ids.size + 0x801)));
        return c;
      })
      .join('');
  /** Stretches of both lists that are the same, or take each other's place. */
  const parts: { same: boolean; out: string[]; in: string[] }[] = [];
  let [i, j] = [0, 0];
  for (const [op, chars] of diff(encode(a), encode(b))) {
    const same = op === diff.EQUAL;
    let last = parts.at(-1);
    if (!last || last.same !== same) parts.push((last = { same, out: [], in: [] }));
    if (op !== diff.INSERT) last.out.push(...a.slice(i, (i += chars.length)));
    if (op !== diff.DELETE) last.in.push(...b.slice(j, (j += chars.length)));
  }
  const pieces: Piece[] = [];
  for (let n = 0; n < parts.length; n++) {
    const p = parts[n];
    if (p.same) {
      pieces.push([0, p.in.join('')]);
      continue;
    }
    // One space that stayed between two changes would only cut them into crumbs.
    while (parts[n + 2] && parts[n + 1].in.join('').trim() === '') {
      p.out.push(...parts[n + 1].out, ...parts[n + 2].out);
      p.in.push(...parts[n + 1].in, ...parts[n + 2].in);
      n += 2;
    }
    if (p.out.length) pieces.push([-1, p.out.join('')]);
    if (p.in.length) pieces.push([1, p.in.join('')]);
  }
  return pieces;
}
