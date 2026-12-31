/** Small tools for reading LaTeX source without running it. Positions always fit the original text. */

/** Index just past the bracket that closes the one at `i`, or -1. */
export function closeOf(s: string, i: number, longest = 20_000): number {
  const open = s[i];
  const shut = open === '{' ? '}' : ']';
  let depth = 0;
  for (let k = i; k < s.length && k < i + longest; k++) {
    if (s[k] === '\\') k++;
    else if (s[k] === open) depth++;
    else if (s[k] === shut && --depth === 0) return k + 1;
  }
  return -1;
}

/** Environments whose text TeX shows or skips as it stands. */
const AS_IT_IS = 'verbatim|Verbatim|BVerbatim|LVerbatim|SaveVerbatim|lstlisting|minted|comment|filecontents|alltt|tcblisting|luacode|pycode|sagesilent|asy';
// Every part has a longest length, so that a broken file can't keep this busy.
const ASIDE = new RegExp(
  [
    `\\\\begin\\{((?:${AS_IT_IS})\\*?)\\}`,
    '(\\\\iffalse)(?![A-Za-z@}])',
    '(\\\\verb\\*?)([^A-Za-z\\s*])[^\\n]{0,1000}?\\4',
    '(\\\\(?:lstinline|mintinline)(?:\\[[^\\]\\n]{0,300}\\])?(?:\\{\\w+\\}(?=\\S))?)(?:\\{[^{}\\n]{0,1000}\\}|([^A-Za-z\\s{\\[])[^\\n]{0,1000}?\\6)',
    '(\\\\(?:url|nolinkurl|path|href|lstinputlisting|hypersetup|lstset)(?:\\[[^\\]\\n]{0,300}\\])?\\s{0,20}\\{)(?:[^{}]|\\{[^{}]{0,500}\\}){0,2000}(?=\\})',
    '\\\\[^]',
    '%[^\\n]*',
  ].join('|'),
  'g',
);
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/**
 * The same text with everything that is not LaTeX to read blanked out: comments, verbatim text, addresses.
 * It has the same length and the same lines.
 */
export function mask(src: string): string {
  let out = '';
  let at = 0;
  const open = new Set<string>();
  const until = (close: string, from: number) => {
    const end = open.has(close) ? -1 : src.indexOf(close, from);
    if (end < 0) open.add(close);
    return end;
  };
  ASIDE.lastIndex = 0;
  for (let m = ASIDE.exec(src); m; m = ASIDE.exec(src)) {
    const start = m.index;
    let end = start + m[0].length;
    let keep = m[0].length;
    if (m[1]) {
      end = until(`\\end{${m[1]}}`, end);
      if (end < 0) continue;
    } else if (m[2]) {
      const fi = until('\\fi', end);
      if (fi < 0) continue;
      [end, keep] = [fi + 3, 0];
    } else if (m[3] || m[5] || m[7]) keep = (m[3] ?? m[5] ?? m[7]).length;
    else if (m[0][0] === '%') keep = 0;
    else continue;
    out += src.slice(at, start + keep) + blank(src.slice(start + keep, end));
    at = ASIDE.lastIndex = end;
  }
  return out + src.slice(at);
}

/** Gives the line of a position. Positions have to come in reading order. */
export function lineCounter(src: string): (pos: number) => number {
  let line = 1;
  let at = 0;
  return (pos) => {
    for (; at < pos; at++) if (src[at] === '\n') line++;
    return line;
  };
}

/** The person's own simple macros, so their math renders too. */
export function macrosOf(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const m of src.matchAll(/\\(?:re)?newcommand\*?\s*\{?(\\[A-Za-z]+)\}?\s*(?:\[\d\])?\s*\{/g)) {
    if (++count > 2000) break;
    const at = m.index! + m[0].length - 1;
    const end = closeOf(src, at);
    if (end > 0) out[m[1]] = src.slice(at + 1, end - 1);
  }
  for (const m of src.matchAll(/\\DeclareMathOperator(\*?)\s*\{(\\[A-Za-z]+)\}\s*\{([^}]*)\}/g)) out[m[2]] = `\\operatorname${m[1]}{${m[3]}}`;
  return out;
}

/** A change to a text, in positions of the text before it. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** The change that turns one piece of text into another and leaves what is the same at both ends alone. */
export function smallest(from: number, was: string, now: string): TextChange[] {
  if (was === now) return [];
  let a = 0;
  while (a < was.length && a < now.length && was[a] === now[a]) a++;
  let b = 0;
  while (b < was.length - a && b < now.length - a && was[was.length - 1 - b] === now[now.length - 1 - b]) b++;
  return [{ from: from + a, to: from + was.length - b, insert: now.slice(a, now.length - b) }];
}

/** Makes several changes to a text at once. */
export function change(src: string, changes: TextChange[]): string {
  let out = '';
  let at = 0;
  for (const c of [...changes].sort((x, y) => x.from - y.from || x.to - y.to)) {
    out += src.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + src.slice(at);
}
