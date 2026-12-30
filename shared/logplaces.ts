import { parseBib } from './bibtex.js';
import { args } from './blind.js';
import { closeOf, mask } from './latex.js';
import type { LogEntry } from './logparser.js';

/**
 * TeX names the file it was reading, and that can be one it wrote itself: the list of references, or the text of a
 * slide. This finds the place in the project that a person can change. Where there is none, no line is given, so that
 * nothing offers to go there.
 */
export interface Places {
  mainFile: string;
  /** The files of the project. */
  files: string[];
  /** Files of the project that TeX read. */
  read: string[];
  text: (file: string) => string | null;
  /** A file that TeX wrote, by its name in the build folder. */
  made: (name: string) => string | null;
  /** Folders that only the server knows about, the longest first. */
  roots?: string[];
}

export function settlePlaces(entries: LogEntry[], p: Places): LogEntry[] {
  const known = new Set(p.files);
  const roots = (p.roots ?? []).map((r) => `${r.replace(/\\/g, '/').replace(/\/$/, '')}/`);
  const bare = (s: string) => roots.reduce((t, r) => t.replaceAll(r, ''), s);
  const texts = new Map<string, string>();
  const text = (file: string) => {
    if (!texts.has(file)) texts.set(file, p.text(file) ?? '');
    return texts.get(file)!;
  };
  const tex = [...new Set([p.mainFile, ...p.read])].filter((f) => known.has(f) && /\.(tex|ltx|tikz)$/i.test(f));
  const dir = p.mainFile.includes('/') ? p.mainFile.slice(0, p.mainFile.lastIndexOf('/') + 1) : '';

  return entries.map((raw) => {
    const e = { ...raw, message: bare(raw.message), context: bare(raw.context), ...(raw.hint && { hint: bare(raw.hint) }) };
    const open = /^(?:LaTeX Error: )?File ended while scanning/.test(e.message) ? openBrace(e, tex, text) : null;
    if (open) return open;
    if (!e.file) return e;
    const inBuild = roots.some((r) => e.file!.startsWith(r));
    const name = bare(e.file);
    if (!inBuild) for (const at of [name, dir + name]) if (known.has(at)) return { ...e, file: at };
    const own = p.made(name);
    if (own !== null && e.line) {
      const found = /\.bbl$/i.test(name) ? reference(e, own, e.line, p, text) : /\.vrb$/i.test(name) ? slide(e, tex, text) : null;
      if (found) return found;
    }
    const short = name.slice(name.lastIndexOf('/') + 1);
    return {
      ...e,
      file: short,
      line: null,
      context: [e.context, e.line ? `In ${short}, line ${e.line}, which is not a file of this project.` : ''].filter(Boolean).join('\n'),
    };
  });
}

const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length;

/** What a character that means something to TeX does in the field of a reference. */
const LOOSE: [RegExp, string, string][] = [
  [/alignment tab/, '&', 'Write \\& for an & in the .bib file.'],
  [/Missing \$/, '_', 'Write \\_ for an underscore in the .bib file, or put a formula in $...$.'],
  [/parameter character/, '#', 'Write \\# for a # in the .bib file.'],
];

/** The entry of the .bib file that a line of the finished list of references was made from. */
function reference(e: LogEntry, bbl: string, line: number, p: Places, text: (f: string) => string): LogEntry | null {
  const upTo = bbl.split('\n').slice(0, line).join('\n').length;
  const last = [...bbl.matchAll(/\\bibitem\b|\\entry(?=\{)/g)].findLast((m) => m.index <= upTo);
  const key = last && args(bbl, last.index + last[0].length)?.list[0];
  if (!key) return null;
  const name = bbl.slice(key.from, key.to).trim();
  const message = `${e.message.replace(/\.$/, '')}, in the reference ${name}.`;
  const loose = LOOSE.find(([re]) => re.test(e.message));
  for (const file of p.files.filter((f) => /\.bib$/i.test(f)).sort((a, b) => Number(p.read.includes(b)) - Number(p.read.includes(a)))) {
    const src = text(file);
    if (!src.includes(name)) continue;
    const entry = parseBib(src).find((b) => b.key === name);
    if (!entry) continue;
    const field =
      loose &&
      Object.entries(entry.spans).find(
        ([k, s]) =>
          !/^(?:url|doi|file|eprint|abstract|keywords|note)$/.test(k) &&
          new RegExp(`(^|[^\\\\])${loose[1]}`).test(src.slice(s.from, s.to).replace(/\$[^$]*\$/g, '')),
      )?.[1];
    return { ...e, message, file, line: field ? lineOf(src, field.from) : entry.line, hint: loose?.[2] ?? e.hint };
  }
  return { ...e, message, file: null, line: null };
}

/** Beamer writes a [fragile] slide to a file of its own and reads it from there. */
function slide(e: LogEntry, tex: string[], text: (f: string) => string): LogEntry | null {
  const words = /^l\.\d+ (.*)$/m.exec(e.context)?.[1].trim();
  if (!words || words.length < 3) return null;
  for (const file of tex) {
    const src = text(file);
    const from = src.search(/\\begin\s*\{\w*frame\w*\}[^\n]*\bfragile\b/);
    const at = from < 0 ? -1 : src.indexOf(words, from);
    if (at >= 0) return { ...e, file, line: lineOf(src, at) };
  }
  return null;
}

/** TeX notices a brace that is never closed at the end of the file, and says what it had read since. */
function openBrace(e: LogEntry, tex: string[], text: (f: string) => string): LogEntry | null {
  const words = /^Runaway argument\?\n\{?(.*)/m.exec(e.context)?.[1];
  const said = words && words.split('\\par')[0].trim().slice(0, 60);
  if (!said || said.length < 2) return null;
  const letters = [...said.replace(/\s/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
  for (const file of tex) {
    const src = mask(text(file));
    for (const m of src.matchAll(new RegExp(`\\{\\s*${letters}`, 'g')))
      if (closeOf(src, m.index) < 0)
        return {
          ...e,
          message: 'This { is never closed, so TeX read on to the end of the file.',
          file,
          line: lineOf(src, m.index),
          context: `${e.message}\n${e.context}`,
          hint: 'Put a } where the text in it should end.',
        };
  }
  return { ...e, hint: `A { is never closed. Look for the one in front of: ${said.slice(0, 40)}` };
}
