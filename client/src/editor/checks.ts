import { closeOf, mask, type TextChange } from '../../../shared/latex.js';

/** Mistakes that can be seen without running TeX. It would rather miss one than point at text that is right. */
export interface Problem {
  from: number;
  to: number;
  message: string;
  fix?: { label: string; changes: TextChange[] };
  /** Something that is still open, so it is only wrong if nothing after it closes it. */
  open?: boolean;
  /** About a label or a key that isn't in the project. */
  name?: boolean;
}
export interface Known {
  /** Null when there may be names that can't be seen from here. */
  labels: Iterable<string> | null;
  cites: Iterable<string> | null;
}

const MOST = 40;
/** How many {..} belong to a definition, after the name of what it defines. */
const DEFINES: [RegExp, number][] = [
  [/^(?:(?:re)?new|provide)command$|^DeclareRobustCommand$|^DeclareMathOperator$|^newcolumntype$|^DeclarePairedDelimiter$/, 1],
  [/^(?:re)?newenvironment$|^(?:New|Renew|Provide|Declare)DocumentCommand$|^lstnewenvironment$/, 2],
  [/^(?:New|Renew|Provide|Declare)DocumentEnvironment$/, 3],
  [/^[egx]?def$/, 1],
];

const blank = (s: string) => s.replace(/[^\n]/g, ' ');

/** The text without comments, verbatim text, definitions and column lists, all in the same places. */
function readable(src: string): string {
  let text = mask(src);
  // Environments that someone made for code take their text as it stands. Their definition may be in another file, so the name has to do.
  const code = new Set([...src.matchAll(/\\(?:lstnewenvironment|DefineVerbatimEnvironment|newtcblisting|NewTCBListing)\s*\{(\w+)\}/g)].map((m) => m[1]));
  for (const m of text.matchAll(/\\begin\{(\w*(?:code|verb|listing)\w*)\}/gi)) code.add(m[1]);
  for (const name of code) {
    const [begin, end] = [`\\begin{${name}}`, `\\end{${name}}`];
    text = text
      .split(begin)
      .map((part, k) => (k && part.includes(end) ? blank(part.slice(0, part.indexOf(end))) + part.slice(part.indexOf(end)) : part))
      .join(begin);
  }
  const stop = text.lastIndexOf('\\end{document}');
  if (stop >= 0) text = text.slice(0, stop + 14);
  text = text.replace(/\\makeatletter(?![A-Za-z])[^]*?\\makeatother(?![A-Za-z])/g, blank);
  const gone: [number, number][] = [];
  let past = 0;
  for (const m of text.matchAll(/\\([A-Za-z]+)\*?/g)) {
    if (m.index < past) continue;
    let p = m.index + m[0].length;
    const space = () => {
      while (/\s/.test(text[p] ?? '')) p++;
    };
    const skip = (open: string) => {
      space();
      if (text[p] !== open) return false;
      const end = closeOf(text, p);
      if (end > 0) p = end;
      return end > 0;
    };
    const braces = DEFINES.find(([re]) => re.test(m[1]))?.[1];
    if (braces) {
      space();
      if (text[p] === '{') skip('{');
      else p += /^\\(?:[A-Za-z@]+|.)/.exec(text.slice(p, p + 80))?.[0].length ?? 0;
      if (/def$/.test(m[1])) while (p < text.length && text[p] !== '{' && text[p] !== '\n') p++;
      let ok = true;
      for (let n = 0; n < braces && ok; n++) {
        while (skip('['));
        ok = skip('{');
      }
      if (ok) gone.push([m.index, (past = p)]);
    } else if (m[1] === 'multicolumn' && skip('{')) {
      const at = p;
      if (skip('{')) gone.push([at, (past = p)]);
    } else if (m[1] === 'begin') {
      const env = /^\{(tabular\*?|tabularx|tabulary|longtable|array|supertabular|xltabular)\}/.exec(text.slice(p, p + 20));
      if (!env) continue;
      const at = (p += env[0].length);
      while (skip('['));
      for (let n = /[*xy]$|^xl/.test(env[1]) && env[1] !== 'array' ? 2 : 1; n > 0 && skip('{'); n--) while (skip('['));
      if (p > at) gone.push([at, (past = p)]);
    }
  }
  let out = '';
  let at = 0;
  for (const [a, b] of gone) {
    out += text.slice(at, a) + blank(text.slice(a, b));
    at = b;
  }
  return out + text.slice(at);
}

/** How many letters have to change to get from one name to another, up to 3. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
function closest(name: string, all: Iterable<string>): string | null {
  let best: string | null = null;
  let score = name.length > 4 ? 3 : 2;
  for (const x of all) {
    const d = distance(name, x);
    if (d < score) [best, score] = [x, d];
  }
  return best;
}

interface Open {
  what: string;
  from: number;
  to: number;
}
const PAIR: Record<string, string> = { '\\)': '\\(', '\\]': '\\[' };
const CLOSE: Record<string, string> = { '\\(': '\\)', '\\[': '\\]' };

export function check(src: string, known: Known): Problem[] {
  if (/^[ \t]*%+[ \t]*no-check\b/m.test(src)) return [];
  const text = readable(src);
  const out: Problem[] = [];
  const stack: Open[] = [];
  const body = text.indexOf('\\begin{document}');

  /** Something was still open when what holds it ended at `end`. */
  const left = (o: Open, end: number) => {
    const { what, from, to } = o;
    if (what === '{') out.push({ from, to, message: 'This { is never closed.', open: true });
    else if (what === '$' || what === '$$') out.push({ from, to, message: `This ${what} has no partner in its paragraph.`, open: true });
    else if (what === '\\left')
      out.push({
        from,
        to,
        message: 'This \\left has no \\right.',
        open: true,
        fix: { label: 'Add \\right.', changes: [{ from: end, to: end, insert: '\\right.' }] },
      });
    else if (CLOSE[what]) out.push({ from, to, message: `This ${what} is never closed with ${CLOSE[what]}.`, open: true });
    else out.push({ from, to, message: `\\begin{${what}} has no \\end{${what}}.`, open: true });
  };
  /** Closes the nearest `what`, and reports what was left open inside it. */
  const shut = (what: string, at: number, until: (o: Open) => boolean = () => false): boolean => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].what === what) {
        for (const o of stack.splice(i).slice(1).reverse()) left(o, at);
        return true;
      }
      if (until(stack[i])) return false;
    }
    return false;
  };
  const isEnv = (o: Open) => !['{', '$', '$$', '\\left', '\\(', '\\['].includes(o.what);

  const token =
    /\\begin\s*\{([^{}\\\n]+)\}|\\end\s*\{([^{}\\\n]+)\}|\\(left|right)(?![A-Za-z])\s*(?:\\?[^\sA-Za-z]|\\[A-Za-z]+)?|\\[()[\]]|\\[^]|\$\$?|[{}]|\n[ \t]*\n\s*/g;
  for (let m = token.exec(text); m && out.length < MOST; m = token.exec(text)) {
    const from = m.index;
    let to = from + m[0].length;
    const t = m[0];
    if (from < body && !/^[{}]$/.test(t)) continue;
    if (m[1]) stack.push({ what: m[1], from, to });
    else if (m[2]) {
      if (shut(m[2], from)) continue;
      const near = stack.findLast(isEnv);
      if (near && near.what !== 'document' && distance(near.what, m[2]) < 3 && !text.slice(to).includes(`\\end{${near.what}}`)) {
        const at = to - 1 - m[2].length;
        out.push({
          from,
          to,
          message: `This should close \\begin{${near.what}}.`,
          fix: { label: `Change to \\end{${near.what}}`, changes: [{ from: at, to: to - 1, insert: near.what }] },
        });
        shut(near.what, from);
      } else if (m[2] !== 'document') out.push({ from, to, message: `\\end{${m[2]}} has no \\begin{${m[2]}} before it.` });
    } else if (m[3]) {
      if (m[3] === 'left') stack.push({ what: '\\left', from, to: from + 5 });
      else if (!shut('\\left', from, (o) => o.what !== '{')) out.push({ from, to: from + 6, message: 'This \\right has no \\left before it.' });
    } else if (t === '{') stack.push({ what: '{', from, to });
    else if (t === '}') {
      if (!shut('{', from, (o) => isEnv(o)))
        out.push({ from, to, message: 'There is no { for this }.', fix: { label: 'Delete it', changes: [{ from, to, insert: '' }] } });
    } else if (t === '\\(' || t === '\\[') stack.push({ what: t, from, to });
    else if (PAIR[t]) {
      if (!shut(PAIR[t], from, isEnv)) out.push({ from, to, message: `There is no ${PAIR[t]} for this ${t}.` });
    } else if (t[0] === '$') {
      // Text inside a formula, as in \text{for $x$}, starts formulas of its own.
      const inside = stack.findLastIndex((o) => o.what === '{' || isEnv(o));
      const open = stack.findLastIndex((o) => o.what === '$' || o.what === '$$');
      if (open > inside) {
        if (stack[open].what === '$' && t === '$$') token.lastIndex = to = from + 1;
        shut(stack[open].what, from);
      } else stack.push({ what: t, from, to });
    } else if (t[0] === '\n') {
      const i = stack.findIndex((o) => o.what === '$' || o.what === '\\(');
      if (i >= 0) left(stack.splice(i)[0], from);
    }
  }
  for (const o of stack) if (o.what !== 'document' && out.length < MOST) left(o, o.what === '\\left' ? o.to : text.length);
  // Without a place where the formula ends there is no place for a \right.
  for (const p of out) if (p.fix && p.fix.changes[0].from === p.to && p.message.startsWith('This \\left')) delete p.fix;

  const names = (list: Iterable<string> | null, commands: RegExp, say: (name: string) => string) => {
    if (!list) return;
    const all = [...list];
    const have = new Set(all.map((x) => x.toLowerCase()));
    for (const m of text.matchAll(commands)) {
      let at = m.index + m[0].length - 1 - m[1].length;
      for (const part of m[1].split(',')) {
        const name = part.trim();
        const from = at + part.indexOf(name);
        at += part.length + 1;
        if (!name || name === '*' || /[\\#$]/.test(name) || have.has(name.toLowerCase()) || out.length >= MOST) continue;
        const near = closest(name, all);
        out.push({
          from,
          to: from + name.length,
          message: say(name),
          name: true,
          ...(near ? { fix: { label: `Change to ${near}`, changes: [{ from, to: from + name.length, insert: near }] } } : {}),
        });
      }
    }
  };
  names(known.labels, /\\(?:eq|page|auto|name|v|c|C|labelc|namec|subc?)?ref\*?\s*\{([^{}]*)\}/g, (n) => `There is no label called ${n}.`);
  names(
    known.cites,
    /\\(?:no|foot|foot?full|paren|text|auto|smart|super|full)?[cC]ite(?:t|p|alt|alp|author|year|yearpar|title|date|url)?\*?(?:\s*\[[^\]]*\])*\s*\{([^{}]*)\}/g,
    (n) => `No reference has the key ${n}.`,
  );
  return out.sort((a, b) => a.from - b.from);
}

/**
 * What to say while someone types: nothing about the line they type in, or about something they have only just opened.
 * Someone who only came to a line, to see what is wrong there, gets to see it.
 */
export function settled(list: Problem[], doc: string, cursor: number | null, typing = true): Problem[] {
  if (cursor === null) return list;
  const start = doc.lastIndexOf('\n', cursor - 1) + 1;
  const end = doc.indexOf('\n', cursor) < 0 ? doc.length : doc.indexOf('\n', cursor);
  return list.filter((p) => {
    if (p.from <= end && p.to >= start) return !typing;
    if (!p.open || p.from > cursor) return true;
    return doc.slice(p.from, cursor).split('\n').length > 15;
  });
}
