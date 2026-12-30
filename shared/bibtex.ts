export interface BibEntry {
  type: string;
  key: string;
  fields: Record<string, string>;
  /** The entry exactly as written. */
  raw: string;
  /** Where it starts in the file, and on which line. */
  at: number;
  line: number;
  /** Whether it ends with its own brace. One that doesn't is left alone when others are changed. */
  closed: boolean;
  /** Where each field's value stands in the file, braces included. `whole` is false for one put together from several parts. */
  spans: Record<string, { from: number; to: number; whole: boolean }>;
}

/** Reads BibTeX entries. It balances braces and quotes, expands @string names and skips anything broken. */
export function parseBib(src: string): BibEntry[] {
  const out: BibEntry[] = [];
  const strings: Record<string, string> = Object.create(null);
  let i = 0;
  let [line, counted] = [1, 0];
  const lineAt = (at: number) => {
    for (; counted < at; counted++) if (src.charCodeAt(counted) === 10) line++;
    return line;
  };
  const space = () => {
    while (i < src.length && /\s/.test(src[i])) i++;
  };
  const value = (): string => {
    let v = '';
    for (;;) {
      space();
      if (src[i] === '{' || src[i] === '"') {
        const quote = src[i] === '"';
        let depth = quote ? 0 : 1;
        const start = ++i;
        for (; i < src.length; i++) {
          if (src[i] === '\\') i++;
          else if (src[i] === '{') depth++;
          else if (src[i] === '}' && (--depth === 0 || depth < 0) && !quote) break;
          else if (quote && src[i] === '"' && depth === 0) break;
        }
        v += src.slice(start, i);
        i++;
      } else {
        const m = /^[^\s,}#]+/.exec(src.slice(i, i + 200));
        if (!m) return v;
        i += m[0].length;
        v += strings[m[0].toLowerCase()] ?? m[0];
      }
      space();
      if (src[i] !== '#') return v;
      i++;
    }
  };
  while ((i = src.indexOf('@', i)) >= 0) {
    const start = i;
    const head = /^@\s*([A-Za-z]+)\s*[{(]\s*/.exec(src.slice(i, i + 120));
    if (!head) {
      i++;
      continue;
    }
    const type = head[1].toLowerCase();
    i += head[0].length;
    if (type === 'comment' || type === 'preamble') continue;
    let key = '';
    if (type !== 'string') {
      const m = /^([^,\s{}]+)\s*,/.exec(src.slice(i, i + 400));
      if (!m) continue;
      key = m[1];
      i += m[0].length;
    }
    const fields: Record<string, string> = {};
    const spans: BibEntry['spans'] = {};
    for (;;) {
      space();
      while (src[i] === ',') {
        i++;
        space();
      }
      const m = /^([A-Za-z][\w:.+-]*)\s*=/.exec(src.slice(i, i + 200));
      if (!m) break;
      i += m[0].length;
      const name = m[1].toLowerCase();
      space();
      const from = i;
      fields[name] = value();
      const to = from + src.slice(from, i).trimEnd().length;
      spans[name] = { from, to, whole: to - from === fields[name].length + (/^[{"]/.test(src[from] ?? '') ? 2 : 0) && !/^[A-Za-z]/.test(src[from] ?? '') };
    }
    space();
    const closed = src[i] === '}' || src[i] === ')';
    if (closed) i++;
    if (type === 'string') for (const [k, v] of Object.entries(fields)) strings[k] = v;
    else out.push({ type, key, fields, raw: src.slice(start, i), at: start, line: lineAt(start), closed, spans });
  }
  return out;
}

const ACCENTS: Record<string, string> = {
  "'": '\u0301',
  '`': '\u0300',
  '^': '\u0302',
  '"': '\u0308',
  '~': '\u0303',
  '=': '\u0304',
  '.': '\u0307',
  c: '\u0327',
  v: '\u030c',
  u: '\u0306',
  H: '\u030b',
  k: '\u0328',
  r: '\u030a',
};

/** Turns the LaTeX in a field into plain text for lists and search. */
export function plain(tex: string | undefined): string {
  return (tex ?? '')
    .replace(/\{?\\(['`^"~=.])\s*\{?\\?([A-Za-z])\}?\}?/g, (_m, a: string, c: string) => (c + ACCENTS[a]).normalize('NFC'))
    .replace(/\{?\\([cvuHkr])(?:\s+|\{)([A-Za-z])\}?\}?/g, (_m, a: string, c: string) => (c + ACCENTS[a]).normalize('NFC'))
    .replace(
      /\\(ss|ae|AE|oe|OE|o|O|l|L|aa|AA)\b\s?/g,
      (_m, c: string) => ({ ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', aa: 'å', AA: 'Å' })[c] ?? c,
    )
    .replace(/\\((?:La|Xe|Lua|Bib|pdf)?(?:La)?TeX)(?![A-Za-z])\s*/g, '$1')
    .replace(/\\&/g, '&')
    .replace(/\\[A-Za-z]+\s*/g, '')
    .replace(/[{}$]/g, '')
    .replace(/~/g, ' ')
    .replace(/--+/g, '–')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Noether et al." style, from a BibTeX author field. */
export function shortAuthors(field: string | undefined): string {
  const names = (field ?? '')
    .split(/\s+and\s+/i)
    .filter(Boolean)
    .map((n) => (n.includes(',') ? plain(n.split(',')[0]) : (plain(n).split(' ').pop() ?? '')));
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]} et al.`;
}

export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export interface Citation {
  key: string;
  type: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  file: string;
  line: number;
  /** The authors in full, as far as they fit on a few lines. */
  people?: string;
  /** Other keys for the same entry. */
  ids?: string[];
  /** Lower-case text that a search looks through. */
  hay: string;
}

function names(field: string | undefined): string {
  const all = (field ?? '')
    .split(/\s+and\s+/i)
    .filter(Boolean)
    .map((n) => plain(n.includes(',') ? n.split(',').reverse().join(' ') : n));
  return all.length > 8 ? `${all.slice(0, 6).join(', ')} and ${all.length - 6} others` : all.join(', ');
}

/** An entry of a bibliography written by hand, with \\bibitem. */
export function bibItem(key: string, text: string, file: string, line: number): Citation {
  const title = plain(text.replace(/\\newblock/g, ' ')).slice(0, 250);
  return { key, type: 'bibitem', title, authors: '', year: '', venue: '', file, line, hay: fold(`${key} ${title}`) };
}

export function toCitation(e: BibEntry, file: string): Citation {
  const f = e.fields;
  const title = plain(f.title);
  const venue = plain(f.journal ?? f.journaltitle ?? f.booktitle ?? f.publisher ?? f.school ?? f.institution ?? f.eprint);
  const year = yearOf(e);
  return {
    key: e.key,
    type: e.type,
    title,
    authors: shortAuthors(f.author ?? f.editor),
    year: plain(year),
    venue,
    file,
    line: e.line,
    people: names(f.author ?? f.editor),
    ...(f.ids ? { ids: f.ids.split(',').map((x) => x.trim()) } : {}),
    hay: fold([e.key, title, plain(f.author ?? f.editor), year, venue, f.doi ?? '', plain(f.keywords)].join(' ')),
  };
}

export const yearOf = (e: BibEntry) => e.fields.year ?? /\d{4}/.exec(e.fields.date ?? '')?.[0] ?? '';

/** The bare DOI in a field or a link, or null when there is none in it. */
export function doiIn(text: string | undefined): string | null {
  const clean = (text ?? '').replace(/\\([_%&#])/g, '$1').replace(/[{}]/g, '');
  // Some old DOIs have < and > in them. In a sentence or a link those end it.
  const alone = /^\s*(?:(?:https?:\/\/)?(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}(?:\.\d+)*\/\S+)\s*$/i.exec(clean)?.[1];
  const doi = (alone ?? /10\.\d{4,9}(?:\.\d+)*\/[^\s"<>]+/.exec(clean)?.[0])?.replace(/[.,;]+$/, '');
  if (!doi) return null;
  // A bracket at the end belongs to the sentence around it, unless it was opened inside.
  return doi.endsWith(')') && !doi.includes('(') ? doi.slice(0, -1) : doi;
}

/** The arXiv number in a text, without its version, or null. */
export function arxivIn(text: string | undefined): string | null {
  const m =
    /(?:^|arxiv\.org\/(?:abs|pdf|html)\/|arxiv:\s*|10\.48550\/arxiv\.)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?(?![\d.]*\d)/i.exec(
      (text ?? '').trim(),
    );
  return m ? m[1].toLowerCase() : null;
}

/** The arXiv number of an entry. Some exports put it in the journal field. */
export function arxivOf(e: BibEntry): string | null {
  const f = e.fields;
  const other = f.archiveprefix ?? f.eprinttype;
  if (f.eprint && (!other || /arxiv/i.test(other))) return arxivIn(f.eprint);
  return arxivIn(/arxiv/i.test(f.doi ?? '') ? f.doi : /arxiv/i.test(f.journal ?? '') ? /arxiv:\s*\S+/i.exec(f.journal)?.[0] : undefined);
}

/** Only letters and digits, so that braces, dashes and capitals make no difference. */
export const bare = (tex: string | undefined) => fold(plain(tex)).replace(/[^\p{L}\p{N}]+/gu, '');

/** The family name of the first author. */
export function firstAuthor(field: string | undefined): string {
  const first = (field ?? '').split(/\s+and\s+/i)[0].trim();
  return first.includes(',') ? plain(first.split(',')[0]) : (plain(first).split(' ').pop() ?? '');
}

/** What two entries for the same paper have in common. For a title and year, `samePaper` looks at the authors too. */
export function identities(e: BibEntry): string[] {
  const doi = doiIn(e.fields.doi);
  const arxiv = arxivOf(e);
  const [title, year] = [bare(e.fields.title), plain(yearOf(e))];
  return [doi && `doi:${doi.toLowerCase()}`, arxiv && `arxiv:${arxiv}`, title && year && `title:${title}:${year}`].filter((x): x is string => !!x);
}

export function samePaper(a: BibEntry, b: BibEntry): boolean {
  const theirs = new Set(identities(b));
  const shared = identities(a).filter((x) => theirs.has(x));
  if (shared.some((x) => !x.startsWith('title:'))) return true;
  // Two chapters called "Introduction" can come out in the same year.
  const [x, y] = [a, b].map((e) => bare(firstAuthor(e.fields.author ?? e.fields.editor)));
  return shared.length > 0 && (!x || !y || x === y);
}

/** A key such as noether1918invariante. */
export function niceKey(e: BibEntry): string {
  const ascii = (s: string) => s.normalize('NFD').replace(/[^A-Za-z0-9]/g, '');
  const last = ascii(firstAuthor(e.fields.author));
  const word = ascii(
    plain(e.fields.title)
      .split(' ')
      .find((w) => w.length > 3 && !/^(with|from|that|this|some|about|under|over|into|the)$/i.test(w)) ?? '',
  );
  return (last.toLowerCase() + yearOf(e) + word.toLowerCase()).slice(0, 60) || e.key;
}

/** Whether every brace in it has its partner, so that it can stand inside a pair of braces. */
export function balanced(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length && depth >= 0; i++) {
    if (value[i] === '\\') i++;
    else if (value[i] === '{') depth++;
    else if (value[i] === '}') depth--;
  }
  return depth === 0 && !/(^|[^\\])(\\\\)*\\$/.test(value);
}

/** The entry on lines of its own, one for each field. */
export function tidy(e: BibEntry, key: string): string {
  const rows = Object.entries(e.fields)
    .filter(([k, v]) => v && (k !== 'url' || !e.fields.doi))
    .map(([k, v]) => [k, v.replace(/\s+/g, ' ').trim()])
    .map(([k, v]) => `  ${k} = {${balanced(v) ? v : v.replace(/[{}\\]/g, '')}}`);
  return `@${e.type}{${key},\n${rows.join(',\n')}\n}`;
}

/** Every word must appear somewhere; matches in the key, then the title, come first. */
export function searchCitations(list: Citation[], query: string, limit = 60): Citation[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return list.slice(0, limit);
  const scored: [number, Citation][] = [];
  for (const c of list) {
    if (!words.every((w) => c.hay.includes(w))) continue;
    const key = fold(c.key);
    const title = fold(c.title);
    let s = 0;
    for (const w of words) s += key.startsWith(w) ? 5 : key.includes(w) ? 3 : title.includes(w) ? 2 : 1;
    scored.push([s, c]);
  }
  return scored
    .sort((a, b) => b[0] - a[0] || b[1].year.localeCompare(a[1].year))
    .slice(0, limit)
    .map(([, c]) => c);
}
