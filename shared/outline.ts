import { closeOf, lineCounter, mask } from './latex.js';
import { flowOf, foldText, type Facts } from './pagetext.js';
import { resolveInput } from './project.js';

/** One line of the contents of a paper. */
export interface OutlineEntry {
  kind: 'section' | 'figure' | 'table' | 'todo';
  /** 0 part, 1 chapter, 2 section and so on. Anything else is one below the heading it stands under. */
  level: number;
  number: string | null;
  /** Plain text, with formulas as $...$. */
  title: string;
  file: string;
  line: number;
  /** The page of the PDF, counted from 1. */
  page: number | null;
  /** The number that is printed on that page, such as "iv". */
  folio: string | null;
}

interface Item {
  kind: OutlineEntry['kind'] | 'input' | 'appendix';
  level: number;
  /** The title as LaTeX, or the name of the file to read here. */
  text: string;
  star: boolean;
  pos: number;
  line: number;
}

const LEVELS: Record<string, number> = { part: 0, chapter: 1, addchap: 1, section: 2, addsec: 2, subsection: 3, subsubsection: 4, paragraph: 5 };
const MOST = 5000;

const kept = new Map<string, Item[]>();
/** What one file has for the contents. Files are asked for after every pause in typing, so the last ones are remembered. */
function itemsOf(src: string): Item[] {
  const known = kept.get(src);
  if (known) return known;
  const s = mask(src);
  const out: Item[] = [];
  const begin = s.indexOf('\\begin{document}');
  const from = begin >= 0 ? begin + 16 : 0;
  const end = s.lastIndexOf('\\end{document}');
  const to = end > from ? end : s.length;
  const add = (kind: Item['kind'], pos: number, text: string, level = 0, star = false) => out.push({ kind, level, text, star, pos, line: 0 });
  /** The last argument of a command, or the short form in front of it. */
  const arg = (p: number, skip = 0): string | null => {
    let short = '';
    for (let n = 0; n < 6; n++) {
      while (/\s/.test(s[p] ?? '')) p++;
      if (s[p] !== '[' && s[p] !== '{') return null;
      const shut = closeOf(s, p);
      if (shut < 0) return null;
      if (s[p] === '{' && skip-- <= 0) return short || s.slice(p + 1, shut - 1);
      if (s[p] === '[') short = s.slice(p + 1, shut - 1).trim();
      p = shut;
    }
    return null;
  };
  const floats: string[] = [];
  const token =
    /\\(?:(part|chapter|addchap|section|addsec|subsection|subsubsection|paragraph)(\*?)(?![A-Za-z@])|(caption)(\*?)(?=\s*[[{])|captionof\s*\{(figure|table)\}|(begin|end)\s*\{([A-Za-z]+)\*?\}|(todo)(?=\s*[[{])|(?:input|include|subfile)\s*\{([^}\n]{1,300})\}|(appendix)(?![A-Za-z@])|(frametitle)(?=\s*[[{<]))/g;
  token.lastIndex = from;
  for (let m = token.exec(s); m && m.index < to && out.length < MOST; m = token.exec(s)) {
    const p = m.index + m[0].length;
    const defined = () => /\\(?:re)?newcommand\*?\s*\{?$/.test(s.slice(Math.max(0, m.index - 30), m.index));
    if (m[1]) {
      const title = arg(p);
      if (title !== null && !defined()) add('section', m.index, title, LEVELS[m[1]], !!m[2] || m[1].startsWith('add'));
    } else if (m[3]) {
      const env = floats.at(-1);
      const title = env && !env.startsWith('sub') ? arg(p) : null;
      if (title !== null) add(/table/i.test(env!) ? 'table' : 'figure', m.index, title, 0, !!m[4]);
    } else if (m[5]) {
      const title = arg(p);
      if (title !== null) add(m[5] as 'figure', m.index, title);
    } else if (m[6]) {
      const env = m[7];
      if (/^(figure|table|wrapfigure|wraptable|sidewaysfigure|sidewaystable|SCfigure|longtable|subfigure|subtable)$/.test(env))
        m[6] === 'begin' ? floats.push(env) : floats.splice(Math.max(0, floats.lastIndexOf(env)));
      else if (env === 'appendices' && m[6] === 'begin') add('appendix', m.index, '');
      else if (env === 'frame' && m[6] === 'begin') {
        let q = p;
        while ((s[q] === '[' || s[q] === '<') && q < p + 500) q = (s[q] === '[' ? closeOf(s, q) : s.indexOf('>', q) + 1) || q + 500;
        const title = s[q] === '{' ? arg(q) : null;
        if (title) add('section', m.index, title, 4, true);
      }
    } else if (m[8]) {
      const text = arg(p);
      // The short form of \todo holds colors.
      const open = s[p] === '[' ? closeOf(s, p) : p;
      const shut = s[open] === '{' ? closeOf(s, open) : -1;
      if (text !== null && !defined()) add('todo', m.index, shut > 0 ? s.slice(open + 1, shut - 1) : text);
    } else if (m[9]) add('input', m.index, m[9].trim());
    else if (m[10]) add('appendix', m.index, '');
    else if (m[11]) {
      const title = arg(s[p] === '<' ? s.indexOf('>', p) + 1 : p);
      if (title) add('section', m.index, title, 4, true);
    }
  }
  // Comments are blank in `s`. With other signs for percent they stay, and only what TeX prints as typed is blank.
  if (/TODO|FIXME/.test(src)) {
    const open = mask(src.replace(/%/g, '#'));
    for (const m of src.matchAll(/^(?:[^%\n\\]|\\[^\n]){0,2000}%[^\n]{0,200}?\b(TODO|FIXME)\b[ \t:.-]*([^\n]{0,300})/gm)) {
      const at = m.index + m[0].indexOf(m[1]);
      if (open.startsWith(m[1], at) && out.length < MOST) add('todo', at, `\0${m[2].trim() || m[1]}`);
    }
  }
  out.sort((a, b) => a.pos - b.pos);
  const lineOf = lineCounter(src);
  for (const i of out) i.line = lineOf(i.pos);
  if (kept.size > 300) kept.clear();
  kept.set(src, out);
  return out;
}

/** A heading or a caption as plain text, with formulas as $...$. */
export function titleText(tex: string, macros: Facts['macros'] = {}): string {
  let s = tex;
  for (const [command, keep] of [
    ['footnote', -1],
    ['thanks', -1],
    ['label', -1],
    ['index', -1],
    ['texorpdfstring', 0],
  ] as const)
    for (let i = s.indexOf(`\\${command}`), n = 0; i >= 0 && n < 50; i = s.indexOf(`\\${command}`, i), n++) {
      let p = i + command.length + 1;
      if (s[p] === '[') p = Math.max(p, closeOf(s, p));
      const end = s[p] === '{' ? closeOf(s, p) : -1;
      if (end < 0) break;
      const second = keep === 0 && s[end] === '{' ? closeOf(s, end) : end;
      s = s.slice(0, i) + (keep === 0 ? s.slice(p + 1, end - 1) : '') + s.slice(second < 0 ? end : second);
    }
  const math: string[] = [];
  // Letters from the private area stand in for the formulas while the rest is read.
  s = s.replace(/\$((?:[^$\\]|\\[^])+)\$|\\\(([^]+?)\\\)/g, (_, a?: string, b?: string) =>
    String.fromCharCode(0xe000 + (math.push(`$${(a ?? b)!.trim()}$`) - 1)),
  );
  return flowOf(s, { macros })
    .text.replace(/[\ue000-\uf8ff]/g, (c) => math[c.charCodeAt(0) - 0xe000] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Listed {
  level: number;
  number: string | null;
  key: string;
  folio: string;
}
/** The contents that TeX wrote into its .aux files, by the list they are for. */
function listed(aux: string): Record<string, Listed[]> {
  const out: Record<string, Listed[]> = { toc: [], lof: [], lot: [] };
  for (const m of aux.matchAll(/^\\@writefile\{(toc|lof|lot)\}\{\\contentsline \{(\w+)\}(?=\{)/gm)) {
    let p = m.index + m[0].length;
    const args: string[] = [];
    while (aux[p] === '{' && args.length < 2) {
      const end = closeOf(aux, p);
      if (end < 0) break;
      args.push(aux.slice(p + 1, end - 1));
      p = end;
    }
    if (args.length < 2) continue;
    const part = /^([IVXLC\d]+)\\hspace\s*\{1em\}/.exec(args[0]);
    const at = args[0].indexOf('\\numberline');
    const open = at < 0 ? -1 : args[0].indexOf('{', at);
    const shut = open < 0 ? -1 : closeOf(args[0], open);
    const title = part ? args[0].slice(part[0].length) : shut > 0 ? args[0].slice(shut) : args[0];
    out[m[1]].push({
      level: LEVELS[m[2]] ?? 0,
      number: part?.[1] ?? (shut > 0 ? args[0].slice(open + 1, shut - 1).replace(/\\[A-Za-z@]+\s*|[{}]/g, '') : null),
      key: keyOf(title.replace(/\\ignorespaces\s*/g, '')),
      folio: args[1].replace(/\\[A-Za-z@]+\s*|[{}]/g, ''),
    });
  }
  return out;
}
const keys = new Map<string, string>();
/** A title in the form that is the same in the source and in the .aux files, where commands and spaces can differ. */
function keyOf(tex: string): string {
  let k = keys.get(tex);
  if (k === undefined) {
    if (keys.size > 20_000) keys.clear();
    keys.set(tex, (k = foldText(titleText(tex))));
  }
  return k;
}

/** Pairs what the source has with what TeX listed. Titles that are the same decide, and one that changed since counts when everything around it is in place. */
function pair(items: Item[], list: Listed[]): Map<Item, Listed> {
  const out = new Map<Item, Listed>();
  const [n, m] = [items.length, list.length];
  if (!n || !m || n * m > 25_000_000) return out;
  const same = (i: number, j: number) => items[i].level === list[j].level && keyOf(items[i].text) === list[j].key;
  const w = m + 1;
  const best = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) best[i * w + j] = same(i, j) ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  let [i, j] = [0, 0];
  let hole: [Item[], Listed[]] = [[], []];
  const fill = () => {
    const [a, b] = hole;
    if (a.length === b.length && a.every((x, k) => x.level === b[k].level)) a.forEach((x, k) => out.set(x, b[k]));
    hole = [[], []];
  };
  while (i < n || j < m) {
    if (i < n && j < m && same(i, j)) {
      fill();
      out.set(items[i++], list[j++]);
    } else if (j >= m || (i < n && best[(i + 1) * w + j] >= best[i * w + j + 1])) hole[0].push(items[i++]);
    else hole[1].push(list[j++]);
  }
  fill();
  return out;
}

/** What a class would count, for a paper that was never compiled. */
function count(items: { item: Item; back: boolean }[]): Map<Item, string> {
  const out = new Map<Item, string>();
  const top = items.some((x) => x.item.kind === 'section' && x.item.level === 1) ? 1 : 2;
  const n = [0, 0, 0, 0, 0, 0];
  const floats = { figure: 0, table: 0 };
  let was = false;
  for (const { item, back } of items) {
    const head = () => (back ? String.fromCharCode(64 + Math.min(26, n[top])) : String(n[top]));
    if (back && !was) n.fill(0);
    was = back;
    if (item.star) continue;
    if (item.kind === 'figure' || item.kind === 'table') out.set(item, `${top === 1 ? `${head()}.` : ''}${++floats[item.kind]}`);
    if (item.kind !== 'section' || item.level > (top === 1 ? 3 : 4)) continue;
    if (item.level === 0) {
      out.set(item, ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][++n[0]] ?? String(n[0]));
      continue;
    }
    if (item.level < top) continue;
    n[item.level]++;
    n.fill(0, item.level + 1);
    if (item.level === 1) [floats.figure, floats.table] = [0, 0];
    out.set(item, [head(), ...n.slice(top + 1, item.level + 1)].join('.'));
  }
  return out;
}

/** The contents of a paper across all its files, in reading order. */
export function outlineOf(input: {
  main: string;
  read: (rel: string) => string | null;
  macros?: Facts['macros'];
  /** The .aux files of the last compile in reading order, or null when there was none. */
  aux: string | null;
  page: (file: string, pos: number) => number | null;
  /** All pages that hold something of its line, where there can be more than one. */
  pages?: (file: string, pos: number) => number[];
}): OutlineEntry[] {
  const { main, read } = input;
  const all: { item: Item; file: string; back: boolean }[] = [];
  let back = false;
  const visit = (file: string, above: string[]) => {
    const text = read(file);
    if (text === null) return;
    for (const item of itemsOf(text)) {
      if (all.length >= MOST) return;
      if (item.kind === 'appendix') back = true;
      else if (item.kind !== 'input') all.push({ item, file, back });
      else {
        const next = resolveInput(main, item.text, (p) => read(p) !== null);
        if (next && !above.includes(next) && above.length < 20) visit(next, [...above, next]);
      }
    }
  };
  visit(main, [main]);
  const of = (kind: Item['kind']) => all.map((x) => x.item).filter((x) => x.kind === kind && !x.star);
  const known = new Map<Item, Listed>();
  if (input.aux !== null) {
    const lists = listed(input.aux);
    for (const [kind, list] of [
      ['section', lists.toc],
      ['figure', lists.lof],
      ['table', lists.lot],
    ] as const)
      for (const [item, l] of pair(of(kind), list)) known.set(item, l);
  }
  const counted = known.size ? null : count(all);
  let level = 1;
  /** How far the sheets are ahead of the printed numbers. */
  let ahead: number | null = null;
  return all.map(({ item, file }) => {
    const l = known.get(item);
    if (item.kind === 'section') level = item.level;
    const folio = /^\d+$/.test(l?.folio ?? '') ? Number(l!.folio) : null;
    // Of two pages, the one that the printed number stands for.
    const right = folio !== null && ahead !== null ? input.pages?.(file, item.pos).find((p) => p - folio === ahead) : undefined;
    const found = right ?? input.page(file, item.pos);
    if (found !== null && folio !== null) ahead = found - folio;
    const page = found ?? (/^\d+$/.test(l?.folio ?? '') ? Number(l!.folio) : null);
    const title = item.text[0] === '\0' ? item.text.slice(1) : titleText(item.text, input.macros);
    return {
      kind: item.kind as OutlineEntry['kind'],
      level: item.kind === 'section' ? item.level : level + 1,
      number: l ? l.number : (counted?.get(item) ?? null),
      title: title || (item.kind === 'todo' ? 'To do' : 'Untitled'),
      file,
      line: item.line,
      page,
      folio: l?.folio || null,
    };
  });
}

/** The .aux files of a compile as one text, in the order TeX read them. */
export function joinAux(name: string, read: (name: string) => string | null, depth = 0): string {
  const text = read(name) ?? '';
  return depth > 20 ? text : text.replace(/^\\@input\{([^}\n]+)\}/gm, (_, next: string) => joinAux(next, read, depth + 1));
}

/** The files of a paper in the order someone reads them in. */
export function filesInOrder(main: string, read: (rel: string) => string | null): string[] {
  const out: string[] = [];
  const visit = (file: string) => {
    const text = read(file);
    if (text === null || out.includes(file) || out.length > 500) return;
    out.push(file);
    for (const i of itemsOf(text)) {
      const next = i.kind === 'input' && resolveInput(main, i.text, (p) => read(p) !== null);
      if (next) visit(next);
    }
  };
  visit(main);
  return out;
}
