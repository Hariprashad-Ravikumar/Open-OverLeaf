import type { Edit } from './tracking.js';

/**
 * Text files as they come from other people's disks. Inside the app a text is Unicode with "\n" at the end of its
 * lines, and that is also how it is written back. A file nobody edits stays as it is, byte for byte.
 */
export interface Decoded {
  text: string;
  /** It is in an encoding from before UTF-8. */
  old: boolean;
}

/** What LaTeX calls an encoding, and what a TextDecoder calls it. */
const NAMES: Record<string, string> = {
  latin1: 'windows-1252',
  ansinew: 'windows-1252',
  cp1252: 'windows-1252',
  latin2: 'iso-8859-2',
  latin3: 'iso-8859-3',
  latin4: 'iso-8859-4',
  latin5: 'windows-1254',
  latin9: 'iso-8859-15',
  latin10: 'iso-8859-16',
  cp1250: 'windows-1250',
  cp1251: 'windows-1251',
  cp1257: 'windows-1257',
  cp866: 'ibm866',
  'koi8-r': 'koi8-r',
  'koi8-u': 'koi8-u',
  'koi8-ru': 'koi8-u',
  applemac: 'macintosh',
  maccyr: 'x-mac-cyrillic',
};

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Editors count the end of a line as one letter, so in a shared text it has to be one. */
export const sameLines = (text: string) => (text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text);

/** Reads a text file. `named` is what LaTeX is told about a file that is not UTF-8; most old ones are what Windows wrote. */
export function decodeText(data: Uint8Array, named?: () => string | null): Decoded {
  const wide = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : null;
  if (wide) return { text: sameLines(new TextDecoder(wide).decode(data)), old: true };
  try {
    return { text: sameLines(utf8.decode(data)), old: false };
  } catch {
    const name = named?.() ?? '';
    return { text: sameLines(new TextDecoder(Object.hasOwn(NAMES, name) ? NAMES[name] : 'windows-1252').decode(data)), old: true };
  }
}

/** The same without asking for the encoding, for what is only looked at. */
export const textOf = (data: Uint8Array) => decodeText(data).text;

/** A diff can hold lines of a file from before and from after its encoding changed. */
export function mixedText(data: Uint8Array): string {
  const whole = decodeText(data);
  if (!whole.old) return whole.text;
  const lines: string[] = [];
  for (let from = 0; from <= data.length;) {
    const end = data.indexOf(10, from);
    lines.push(textOf(data.subarray(from, end < 0 ? data.length : end)));
    if (end < 0) break;
    from = end + 1;
  }
  return lines.join('\n');
}

// What a package is told, what a command in the text says, and the comment that editors on a computer go by.
const SAYS =
  /(\\(?:usepackage|RequirePackage)\s*\[)([^\][]*)\]\s*\{\s*(?:inputenc|inputenx)\s*\}|(\\inputencoding\s*\{)([^{}]*)\}|(^[ \t]*%+[ \t]*!TeX[ \t]+encoding[ \t]*=[ \t]*)(\S[^\r\n]*?)[ \t]*$/gim;
const commented = (text: string, at: number) => /(^|[^\\])(\\\\)*%/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at));

function* named(text: string): Generator<{ from: number; to: number; name: string; comment: boolean }> {
  for (const m of text.matchAll(SAYS)) {
    const [before, name] = [m[1] ?? m[3] ?? m[5], m[2] ?? m[4] ?? m[6]];
    if (m[5] === undefined && commented(text, m.index)) continue;
    const from = m.index + before.length;
    yield { from, to: from + name.length, name: name.toLowerCase().split(',').at(-1)!.trim(), comment: m[5] !== undefined };
  }
}

/** The encoding that a file tells LaTeX it is in, such as `latin1` or `utf8`. */
export function namedEncoding(text: string): string | null {
  for (const n of named(text)) if (!n.comment && n.name) return n.name;
  return null;
}
export const isOldName = (name: string | null) => !!name && !/^(utf-?8x?|ascii)$/.test(name);

/** What to change so that a file says it is UTF-8. */
export function sayUtf8(text: string): Edit[] {
  return [...named(text)].filter((n) => n.name && isOldName(n.name)).map((n) => ({ from: n.from, to: n.to, insert: n.comment ? 'UTF-8' : 'utf8' }));
}

/** Files that LaTeX or BibTeX reads as text, so all of them have to be in the encoding that the document names. */
export const texReads = (path: string) => /\.(tex|ltx|rnw|rtex|tikz|pgf|sty|cls|clo|cfg|def|fd|bib|bbl|bst|bbx|cbx|lbx|txt|csv|tsv|dat)$/i.test(path);

/** The encoding a project names. The main document has the last word, then whatever else says something. */
export function projectEncoding(main: string, files: string[], read: (path: string) => string | null): string | null {
  for (const f of [main, ...files.filter((f) => f !== main && /\.(tex|ltx|sty|cls)$/i.test(f))]) {
    const name = namedEncoding(read(f) ?? '');
    if (name) return name;
  }
  return null;
}

/** What people read after that. `said` are the files that named another encoding. */
export const utf8Notice = (said: string[]) =>
  `The files of this project were in an old text encoding. They are saved as UTF-8 now.${
    said.length ? ` ${said.join(', ')} ${said.length === 1 ? 'says' : 'say'} so too.` : ''
  } The version from before is in History.`;
export const BEFORE_UTF8 = 'Before the files were saved as UTF-8';

/** The files of a project that have to change to have all of it in UTF-8, with their new text. The ones that name the encoding come last. */
export function inUtf8(main: string, files: Iterable<[string, Uint8Array | string]>): Map<string, string> {
  const all = new Map([...files].filter(([p]) => texReads(p)));
  const rough = (p: string) => {
    const data = all.get(p);
    return data === undefined ? null : typeof data === 'string' ? data : textOf(data);
  };
  const project = projectEncoding(main, [...all.keys()], rough);
  const [out, last] = [new Map<string, string>(), new Map<string, string>()];
  for (const [p, data] of all) {
    if (typeof data !== 'string' && data.length > 20_000_000) continue;
    const { text, old } = typeof data === 'string' ? { text: data, old: false } : decodeText(data, () => namedEncoding(rough(p)!) ?? project);
    // Some data files are not text at all.
    if (old && text.includes('\0')) continue;
    const edits = sayUtf8(text);
    if (edits.length)
      last.set(
        p,
        edits.reduceRight((t, e) => t.slice(0, e.from) + e.insert + t.slice(e.to), text),
      );
    else if (old) out.set(p, text);
  }
  for (const [p, text] of last) out.set(p, text);
  return out;
}
