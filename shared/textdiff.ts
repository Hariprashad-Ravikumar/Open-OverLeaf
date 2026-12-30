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
