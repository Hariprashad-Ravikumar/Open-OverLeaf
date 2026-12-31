import diff from 'fast-diff';
import type * as Y from 'yjs';
import { erase, hasMarks, lastAt, Letters, noteAgain, putBehind, remark, type Id, type Row, type Stretch } from './letters.js';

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

type Op = [op: number, text: string];

/** The changed lines first, and the letters only in lines that changed. By letters alone, two lines that begin alike would be mixed up. */
function linesThenLetters(from: string, to: string): Op[] {
  const [a, b] = [from, to].map((t) => t.match(/[^\n]*\n|[^\n]+$/g) ?? []);
  const ids = new Map<string, string>();
  const encode = (list: string[]) =>
    list
      .map((l) => {
        let c = ids.get(l);
        // Surrogates are skipped, because half of a pair is not a character.
        if (!c) ids.set(l, (c = String.fromCharCode(ids.size < 0xd7ff ? ids.size + 1 : ids.size + 0x801)));
        return c;
      })
      .join('');
  const [x, y] = [encode(a), encode(b)];
  if (ids.size > 0xf000) return diff(from, to);
  const out: Op[] = [];
  let [i, j, gone, made] = [0, 0, '', ''];
  const letters = () => {
    if (gone && made) out.push(...diff(gone, made));
    else if (gone || made) out.push(gone ? [diff.DELETE, gone] : [diff.INSERT, made]);
    gone = made = '';
  };
  for (const [op, chars] of diff(x, y)) {
    if (op === diff.EQUAL) letters();
    const lines = (op === diff.INSERT ? b.slice(j, j + chars.length) : a.slice(i, i + chars.length)).join('');
    if (op !== diff.INSERT) i += chars.length;
    if (op !== diff.DELETE) j += chars.length;
    if (op === diff.EQUAL) out.push([op, lines]);
    else if (op === diff.DELETE) gone += lines;
    else made += lines;
  }
  letters();
  const joined: Op[] = [];
  for (const o of out) {
    const last = joined.at(-1);
    if (last?.[0] === o[0]) last[1] += o[1];
    else joined.push([...o]);
  }
  return joined;
}

/** No change has to be looked for further away than this. */
const FAR = 2000;
/**
 * The same change can often stand at several places: when "\item b" comes before "\item a", the new letters may be the
 * whole line, or "b" and the "\item" behind it. The letters of a suggestion belong together, so a change goes where it
 * cuts none of them in two, and best to the beginning of a line.
 */
function slide(ops: Op[], from: string, cuts: (at: number) => boolean): void {
  let at = 0;
  for (let i = 0; i < ops.length; i++) {
    const [op, text] = ops[i];
    const [prev, next] = [ops[i - 1], ops[i + 1]];
    if (op !== diff.EQUAL && (!prev || prev[0] === diff.EQUAL) && (!next || next[0] === diff.EQUAL)) {
      const [left, right] = [prev?.[1].slice(-FAR) ?? '', next?.[1].slice(0, FAR) ?? ''];
      const all = left + text + right;
      const n = text.length;
      const cost = (by: number) => {
        const p = at + by;
        const cut = cuts(p) || (op === diff.DELETE && cuts(p + n));
        return (cut ? 2 : 0) + (p === 0 || from[p - 1] === '\n' ? 0 : 1);
      };
      let best = { by: 0, cost: cost(0) };
      for (const step of [-1, 1])
        for (let by = step; best.cost; by += step) {
          const k = left.length + (step < 0 ? by : by - 1);
          if (k < 0 || k + n >= all.length || all[k] !== all[k + n]) break;
          // Between the two halves of one sign is no place.
          if (/[\udc00-\udfff]/.test(all[left.length + by] ?? '')) continue;
          const c = cost(by);
          if (c < best.cost || (c === best.cost && Math.abs(by) < Math.abs(best.by))) best = { by, cost: c };
        }
      const { by } = best;
      if (by) {
        const start = left.length + by;
        ops[i] = [op, all.slice(start, start + n)];
        if (prev) prev[1] = by < 0 ? prev[1].slice(0, by) : prev[1] + all.slice(left.length, start);
        else ops.splice(i++, 0, [diff.EQUAL, all.slice(0, start)]);
        if (next) next[1] = by < 0 ? all.slice(start + n, left.length + n) + next[1] : next[1].slice(by);
        else ops.splice(i + 1, 0, [diff.EQUAL, all.slice(start + n)]);
        at += by;
      }
    }
    if (op !== diff.INSERT) at += ops[i][1].length;
  }
}

/** The change from one text to another as it goes into a document. `cuts` says whether a place is inside of a suggestion. */
export function changesOf(from: string, to: string, cuts: (at: number) => boolean = () => false): Op[] {
  const ops = linesThenLetters(from, to);
  slide(ops, from, cuts);
  return ops.filter(([, text]) => text);
}

/** Whether a place in the text is between two letters of one suggestion. */
function insideSuggestions(ytext: Y.Text): (at: number) => boolean {
  if (!hasMarks(ytext)) return () => false;
  const runs: { from: number; to: number; id?: string }[] = [];
  let at = 0;
  for (const { s, ins } of Letters.of(ytext.doc!).text()) {
    const last = runs.at(-1);
    if (last && last.id === ins?.id) last.to += s.length;
    else runs.push({ from: at, to: at + s.length, id: ins?.id });
    at += s.length;
  }
  return (p) => {
    const run = runs[lastAt(runs, p, (r) => r.from)];
    return !!run?.id && run.from < p && p < run.to;
  };
}

/** Places in the new text of letters that are all that is left of a suggested insertion, when more than half of it went. */
function crumbs(ytext: Y.Text, ops: Op[], text: string): [index: number, length: number][] {
  if (!hasMarks(ytext)) return [];
  const marked: { from: number; to: number; id: string; ends: boolean }[] = [];
  let at = 0;
  // Words that somebody has accepted are nobody's suggestion any more, though their mark is still there.
  for (const { s, ins } of Letters.of(ytext.doc!).text())
    // Line by line. One that was written over says nothing about the others in a long suggestion.
    for (const part of ins ? (s.match(/[^\n]*\n|[^\n]+/g) ?? []) : [s]) {
      const last = marked.at(-1);
      if (ins && last?.id === ins.id && last.to === at && !last.ends) [last.to, last.ends] = [at + part.length, part.endsWith('\n')];
      else if (ins) marked.push({ from: at, to: at + part.length, id: ins.id, ends: part.endsWith('\n') });
      at += part.length;
    }
  if (!marked.length) return [];
  const news: [from: number, to: number][] = [];
  const added = (a: number, b: number) => news.reduce((n, [from, to]) => n + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
  const stays: { was: number; now: number; length: number }[] = [];
  let [was, now] = [0, 0];
  /** Where something was written, with what it was written over. */
  const over: [from: number, to: number][] = [];
  for (const [i, [op, { length }]] of ops.entries()) {
    if (op === diff.EQUAL) stays.push({ was, now, length });
    if (op === diff.INSERT) {
      news.push([now, now + length]);
      const [before, after] = [ops[i - 1], ops[i + 1]].map((o) => (o?.[0] === diff.DELETE ? o[1].length : 0));
      over.push([was - before, was + after]);
    }
    if (op !== diff.INSERT) was += length;
    if (op !== diff.DELETE) now += length;
  }
  return marked.flatMap(({ from, to }) => {
    const left = stays.flatMap((s): [number, number][] => {
      const [a, b] = [Math.max(from, s.was), Math.min(to, s.was + s.length)];
      return a < b ? [[s.now + a - s.was, b - a]] : [];
    });
    const size = (list: [number, number][]) => list.reduce((n, [, length]) => n + length, 0);
    // Where words only went, what is left of a suggestion is still one, as long as it is whole words.
    const parts = ([at, length]: [number, number]) => [at, at + length].some((x) => LETTER.test(text[x - 1] ?? '') && LETTER.test(text[x] ?? ''));
    if (!over.some(([a, b]) => a <= to && b >= from) && !left.some(parts)) return [];
    if (size(left) * 2 < to - from) return left;
    // Nothing of it went, and nothing came in between.
    if (left.length === 1 && left[0][1] === to - from) return [];
    // Or some of it stands in other words: "Begin" became "Begonias".
    const pieces = left.flatMap(([at, length]) =>
      [...text.slice(at, at + length).matchAll(/[\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+/gu)].map((m): [number, number] => [at + m.index, m[0].length]),
    );
    const theirs = pieces.filter(([at, length]) => {
      if (!LETTER.test(text[at])) return true;
      let [a, b] = [at, at + length];
      while (a > 0 && LETTER.test(text[a - 1])) a--;
      while (b < text.length && LETTER.test(text[b])) b++;
      return added(a, b) * 2 < size(pieces.filter(([x]) => x >= a && x < b));
    });
    return size(theirs) * 2 < to - from ? left : pieces.filter((l) => !theirs.includes(l));
  });
}

/**
 * Applies the change from `from` to `to` onto a Y.Text, by lines and letters. When the new text wrote over somebody's
 * suggestion, a letter that both happen to have is no longer theirs, or rejecting it would take it out of another word.
 */
export function applyTextDiff(ytext: Y.Text, from: string, to: string): void {
  if (from === to) return;
  const ops = changesOf(from, to, insideSuggestions(ytext));
  const plain = crumbs(ytext, ops, to);
  const doc = ytext.doc!;
  if (!hasMarks(ytext) && !doc.getMap('deletions').size) {
    let index = 0;
    for (const [op, text] of ops) {
      if (op === diff.DELETE) ytext.delete(index, text.length);
      if (op === diff.INSERT) ytext.insert(index, text);
      if (op !== diff.DELETE) index += text.length;
    }
    return;
  }
  const l = Letters.of(doc);
  const beside = neighbours(l);
  // Words that take the place of others stand where those were, and other new ones behind what is struck there. See `behind` in tracking.ts.
  const behind = new Map<number, Id | null>();
  let at = 0;
  for (const [i, [op, { length }]] of ops.entries()) {
    const [prev, next] = [ops[i - 1], ops[i + 1]].map((o) => (o?.[0] === diff.DELETE ? o[1].length : 0));
    if (op !== diff.INSERT) at += length;
    else behind.set(i, prev || next ? idAt(l, at + next - 1) : (l.before(at) ?? idAt(l, at - 1)));
  }
  for (let i = ops.length - 1; i >= 0; i--) {
    const [op, text] = ops[i];
    if (op !== diff.INSERT) at -= text.length;
    if (op === diff.DELETE) takeOut(ytext, at, text.length);
    // Without a mark, also right beside somebody's suggestion.
    else if (op === diff.INSERT) putBehind(doc, behind.get(i)!, text, undefined);
  }
  if (plain.length) {
    // Only with marks that are added. Yjs would take the ends of others out, and what somebody types there meanwhile would get theirs.
    const now = Letters.of(doc);
    remark(
      doc,
      plain.flatMap(([at, length]) => now.text(at, at + length).map((p) => p.at)),
      undefined,
    );
  }
  apart(doc, beside);
}

const idAt = (l: Letters, index: number): Id | null => {
  const p = l.at(index);
  return p ? [p.at[0], p.at[1]] : null;
};
/** Struck words that stand together, by the numbers of the first and the last in the list, and their place in the text. */
function* struck(l: Letters): Generator<{ first: number; last: number; index: number }> {
  for (let last = l.gone.length - 1; last >= 0; last--) {
    if (l.gone[last].live.length) continue;
    const index = l.indexOf(l.gone[last].rank);
    let first = last;
    while (first > 0 && !l.gone[first - 1].live.length && l.indexOf(l.gone[first - 1].rank) === index) first--;
    yield { first, last, index };
    last = first;
  }
}
const sticks = (a: string | undefined, b: string | undefined) => LETTER.test(a ?? '') && LETTER.test(b ?? '');
/** The struck words that are whole ones, by their first and last letter, with the letters that they stand between. */
function neighbours(l: Letters): Map<string, string> {
  const out = new Map<string, string>();
  for (const { first, last, index } of struck(l)) {
    const [start, end] = [l.gone[first], l.gone[last]];
    if (sticks(l.at(index - 1)?.s, start.s[0]) || sticks(end.s.at(-1), l.at(index)?.s)) continue;
    out.set(`before ${start.at[0]},${start.at[1]}`, String(idAt(l, index - 1)));
    out.set(`behind ${end.at[0]},${end.at[1] + end.at[2] - 1}`, String(idAt(l, index)));
  }
  return out;
}

/**
 * Struck words stand between the letters that were beside them, and in a line that was written anew those can be in the
 * middle of another word by now. Then the part of that word on one side of them goes to the other side.
 */
function apart(doc: Y.Doc, beside: Map<string, string>): void {
  if (!beside.size) return;
  let l = Letters.of(doc);
  const done = new Set<string>();
  const step = (): boolean => {
    for (const { first, last, index } of struck(l)) {
      const [start, end] = [l.gone[first], l.gone[last]];
      const [a, b]: Id[] = [
        [start.at[0], start.at[1]],
        [end.at[0], end.at[1] + end.at[2] - 1],
      ];
      if (done.has(String(a))) continue;
      const [prev, next] = [idAt(l, index - 1), idAt(l, index)];
      const [left, right] = [beside.get(`before ${a}`), beside.get(`behind ${b}`)];
      // Where somebody struck a part of a word, that is how it was before.
      const cut =
        (sticks(l.at(index - 1)?.s, start.s[0]) && left && left !== String(prev)) || (sticks(end.s.at(-1), l.at(index)?.s) && right && right !== String(next));
      if (!cut) continue;
      done.add(String(a));
      let [from, to] = [index, index];
      while (LETTER.test(l.at(from - 1)?.s ?? '')) from--;
      while (LETTER.test(l.at(to)?.s ?? '')) to++;
      const toBehind = !LETTER.test(end.s.at(-1)!) || LETTER.test(start.s[0]);
      const move = toBehind ? l.text(from, index) : l.text(index, to);
      if (!move.length) continue;
      let behind = toBehind ? b : prev;
      const rows: Row[] = [];
      for (const { s, ins, at } of move) {
        const [client, clock] = putBehind(doc, behind, s, ins);
        rows.push([client, clock, s.length, at[0], at[1]]);
        behind = [client, clock + s.length - 1];
      }
      erase(
        doc,
        move.map((p) => p.at),
      );
      noteAgain(doc, rows);
      return true;
    }
    return false;
  };
  while (step()) l = new Letters(doc);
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
