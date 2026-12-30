export interface BibEntry {
  type: string;
  key: string;
  fields: Record<string, string>;
  /** The entry exactly as written. */
  raw: string;
  /** Where it starts in the file. */
  at: number;
}

/** Reads BibTeX entries. It balances braces and quotes, expands @string names and skips anything broken. */
export function parseBib(src: string): BibEntry[] {
  const out: BibEntry[] = [];
  const strings: Record<string, string> = {};
  let i = 0;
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
    for (;;) {
      space();
      while (src[i] === ',') {
        i++;
        space();
      }
      const m = /^([A-Za-z][\w:.+-]*)\s*=/.exec(src.slice(i, i + 200));
      if (!m) break;
      i += m[0].length;
      fields[m[1].toLowerCase()] = value();
    }
    space();
    const closed = src[i] === '}' || src[i] === ')';
    if (closed) i++;
    if (type === 'string') for (const [k, v] of Object.entries(fields)) strings[k] = v;
    else out.push({ type, key, fields, raw: src.slice(start, i), at: start });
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

const fold = (s: string) =>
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
  /** The authors in full, as far as they fit on a few lines. */
  people?: string;
  line?: number;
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
  const year = f.year ?? /\d{4}/.exec(f.date ?? '')?.[0] ?? '';
  return {
    key: e.key,
    type: e.type,
    title,
    authors: shortAuthors(f.author ?? f.editor),
    year: plain(year),
    venue,
    file,
    people: names(f.author ?? f.editor),
    ...(f.ids ? { ids: f.ids.split(',').map((x) => x.trim()) } : {}),
    hay: fold([e.key, title, plain(f.author ?? f.editor), year, venue, f.doi ?? '', plain(f.keywords)].join(' ')),
  };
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
