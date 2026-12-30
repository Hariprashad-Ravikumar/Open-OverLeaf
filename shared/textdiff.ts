import diff from 'fast-diff';
import type * as Y from 'yjs';

/** Applies the change from `from` to `to` onto a Y.Text, using a character diff. */
export function applyTextDiff(ytext: Y.Text, from: string, to: string): void {
  if (from === to) return;
  const ops = diff(from, to);
  let index = 0;
  for (const [op, text] of ops) {
    if (op === diff.EQUAL) index += text.length;
    else if (op === diff.DELETE) ytext.delete(index, text.length);
    else {
      // Empty attributes, or text next to someone's suggestion would become part of it.
      ytext.insert(index, text, {});
      index += text.length;
    }
  }
}

/** The change between two texts as `git diff` prints it, without the file names on top. */
export function unifiedDiff(from: string, to: string, context = 3): string {
  // Each different line becomes one character, so that the character diff works on lines.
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
