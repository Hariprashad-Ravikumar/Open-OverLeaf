import { countWords } from './project.js';
import { codeOnly, type Finding } from './submit.js';

/** Page and word limits, and what the finished pages show: fonts, pictures and lines that are too wide. */

export interface Measures {
  pages: number | null;
  /** The page on which the references start, and whether nothing else is on it. */
  refs: { page: number; alone: boolean } | null;
  /** Words in the abstract. */
  abstract: number | null;
}

export interface Limits {
  pages?: number;
  /** Whether pages with references count. */
  countRefs: boolean;
  abstract?: number;
}

const HEADING =
  /^[ \t]*(?:(?:\d+|[IVX]+|[A-Z])\.?[ \t]+)?(?:references(?: and notes| cited)?|bibliography|literature(?: cited)?|works cited|literatur(?:verzeichnis)?|références(?: bibliographiques)?|bibliographie|referencias(?: bibliográficas)?|bibliografía|bibliografia|referências|riferimenti bibliografici|список литературы|参考文献)[ \t]*$/im;

/**
 * Where the references start. `pages` is the text of each page. Without it, the table of contents can say,
 * or the place in the log where TeX read the finished list.
 */
export function referencesStart(pages: string[] | null, toc: string, log: string): Measures['refs'] {
  if (pages) {
    const look = (find: (text: string) => number) => pages.map((text, i) => ({ i, at: find(text) })).filter((x) => x.at >= 0);
    // A table of contents has the same word in it.
    const headed = look((text) => text.search(HEADING));
    const body = headed.filter((x) => !/^[ \t]*(?:table of )?contents[ \t]*$/im.test(pages[x.i]));
    // Letters often have the list and no heading.
    const listed = look((text) => {
      const at = text.search(/^[ \t]*\[1\s?\][ \t]+\S/m);
      return at >= 0 && /^[ \t]*\[2\s?\][ \t]+\S/m.test(text.slice(at)) ? at : -1;
    });
    const first = body[0] ?? headed[0] ?? listed[0];
    if (first) return { page: first.i + 1, alone: pages[first.i].slice(0, first.at).trim().length < 200 };
  }
  for (const m of toc.matchAll(/\\contentsline\s*\{\w+\}\{(?:\\numberline\s*\{[^}]*\})?([^{}]*)\}\{(\d+)\}/g))
    if (HEADING.test(m[1])) return { page: Number(m[2]), alone: false };
  const bbl = log.search(/\([^()\s]*\.bbl\b/);
  if (bbl < 0) return null;
  const out = [...log.slice(0, bbl).matchAll(/\[\d+(?=[\]\s{<])/g)].length;
  return out ? { page: out + 1, alone: false } : null;
}

/** Each formula counts as one word. Null when there is no abstract. */
export function abstractWords(src: string): number | null {
  const s = codeOnly(src);
  const env = /\\begin\{abstract\*?\}([^]*?)\\end\{abstract\*?\}/.exec(s);
  let text = env?.[1];
  if (text === undefined) {
    const m = /\\abstract\s*\{/.exec(s);
    if (!m) return null;
    let [depth, i] = [1, m.index + m[0].length];
    for (; i < s.length && depth; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '{') depth++;
      else if (s[i] === '}') depth--;
    }
    text = s.slice(m.index + m[0].length, i - 1);
  }
  const { words, math } = countWords(text);
  return words + math;
}

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function checkLimits(has: Measures, want: Limits): Finding[] {
  const out: Finding[] = [];
  if (want.pages && has.pages) {
    const apart = !want.countRefs && has.refs;
    const pages = apart ? (apart.alone ? apart.page - 1 : apart.page) : has.pages;
    const what = `${n(pages, 'page')}${apart ? ' before the references' : ''}`;
    if (pages <= want.pages) out.push({ level: 'ok', title: `${what}, of ${want.pages}`, detail: '' });
    else if (!want.countRefs && !has.refs)
      out.push({
        level: 'advice',
        title: `${what}, and the limit is ${want.pages}`,
        detail: 'It is not clear where the references start, so all pages were counted. Look for yourself.',
      });
    else out.push({ level: 'problem', title: `${what}, and the limit is ${want.pages}`, detail: `Take out ${n(pages - want.pages, 'page')}.` });
  }
  if (want.abstract) {
    if (has.abstract === null)
      out.push({ level: 'advice', title: 'No abstract was found', detail: 'It is looked for in the abstract environment and in \\abstract{...}.' });
    else if (has.abstract <= want.abstract) out.push({ level: 'ok', title: `${n(has.abstract, 'word')} in the abstract, of ${want.abstract}`, detail: '' });
    else
      out.push({
        level: 'problem',
        title: `${n(has.abstract, 'word')} in the abstract, and the limit is ${want.abstract}`,
        detail: `Take out ${n(has.abstract - want.abstract, 'word')}. A formula counts as one word.`,
      });
  }
  return out;
}

// ---------------------------------------------------------------- fonts and pictures
export interface FontInfo {
  name: string;
  type: string;
  embedded: boolean;
}
export interface ImageInfo {
  page: number;
  width: number;
  height: number;
  dpi: number;
  object: string;
}

/** Reads what `pdffonts` prints. */
export function parseFonts(out: string): FontInfo[] {
  const list: FontInfo[] = [];
  for (const line of out.split('\n')) {
    const m = /^(.+?)\s+((?:CID )?(?:Type \w+|TrueType)(?: \(OT\))?)\s+\S.*?\s+(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(line);
    if (m) list.push({ name: m[1].replace(/^[A-Z]{6}\+/, ''), type: m[2], embedded: m[3] === 'yes' });
  }
  return list;
}

/** Reads what `pdfimages -list` prints. Masks belong to a picture that is listed too. */
export function parseImages(out: string): ImageInfo[] {
  const list: ImageInfo[] = [];
  for (const line of out.split('\n')) {
    const c = line.trim().split(/\s+/);
    if (c[2] !== 'image' || c.length < 14) continue;
    const dpi = Math.min(Number(c[12]), Number(c[13]));
    if (Number.isFinite(dpi)) list.push({ page: Number(c[0]), width: Number(c[3]), height: Number(c[4]), dpi, object: `${c[10]} ${c[11]}` });
  }
  return list;
}

/** The pictures pdfTeX set, with the size on paper in TeX's points. */
export function printedPictures(log: string): { name: string; line: number; width: number; height: number }[] {
  const re = /^Package (?:pdftex|luatex)\.def Info: (.+?)\s+used on input line (\d+)\.\s*\n\(\w+\.def\)\s+Requested size: ([\d.]+)pt x ([\d.]+)pt/gm;
  return [...log.matchAll(re)].map((m) => ({ name: m[1].replace(/^\.\//, ''), line: Number(m[2]), width: Number(m[3]), height: Number(m[4]) }));
}

/** Pixels of a PNG or a JPEG, from its first bytes. */
export function pictureSize(b: Uint8Array): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && v.getUint32(0) === 0x89504e47) return { width: v.getUint32(16), height: v.getUint32(20) };
  if (b.length < 4 || v.getUint16(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 <= b.length;) {
    if (b[i] !== 0xff) return null;
    const mark = b[i + 1];
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return { width: v.getUint16(i + 7), height: v.getUint16(i + 5) };
    i += mark === 0xff ? 1 : 2 + v.getUint16(i + 2);
  }
  return null;
}

/** Journals ask for 300 dpi or more. Under half of that, anyone sees it. */
const COARSE = 150;
/** Points by which a line can stick out before the eye notices. */
const WIDE = 5;

export function layoutFindings(input: {
  entries: { severity: string; message: string; file: string | null; line: number | null }[];
  /** Missing when nothing here can read them. */
  fonts?: FontInfo[];
  images?: ImageInfo[];
  printed: ReturnType<typeof printedPictures>;
  /** Pixels of the project's own pictures. */
  sizes: Map<string, { width: number; height: number }>;
}): Finding[] {
  const out: Finding[] = [];
  if (input.fonts?.length) {
    const lost = [...new Set(input.fonts.filter((f) => !f.embedded).map((f) => f.name))];
    if (lost.length)
      out.push({
        level: 'problem',
        title: `${n(lost.length, 'font is', 'fonts are')} not in the PDF`,
        detail:
          'Another computer may show other letters, and most journals refuse the file. They often come in with a picture: save it again with its fonts embedded.',
        names: lost,
      });
    else out.push({ level: 'ok', title: 'All fonts are in the PDF', detail: '' });
    if (input.fonts.some((f) => f.type === 'Type 3'))
      out.push({
        level: 'advice',
        title: 'There are bitmap fonts',
        detail:
          'IEEE and some others refuse fonts of Type 3. In text, load lmodern together with fontenc. In plots from Matplotlib, set pdf.fonttype to 42 and save them again.',
      });
  }

  const coarse = new Map<string, number>();
  const seen = new Set<string>();
  for (const p of input.printed) {
    const px = input.sizes.get(p.name);
    if (!px || !p.width) continue;
    seen.add(`${px.width}x${px.height}`);
    const dpi = Math.round(px.width / (p.width / 72.27));
    if (dpi < COARSE && p.width > 36) coarse.set(p.name, Math.min(dpi, coarse.get(p.name) ?? dpi));
  }
  const objects = new Set<string>();
  for (const i of input.images ?? []) {
    if (i.dpi >= COARSE || seen.has(`${i.width}x${i.height}`) || objects.has(i.object) || (i.width / i.dpi) * 72 < 36) continue;
    objects.add(i.object);
    const file = [...input.sizes].find(([, s]) => s.width === i.width && s.height === i.height)?.[0];
    coarse.set(file ?? `A picture on page ${i.page}`, i.dpi);
  }
  if (coarse.size)
    out.push({
      level: 'advice',
      title: `${n(coarse.size, 'picture prints', 'pictures print')} at less than ${COARSE} dpi`,
      detail: 'They look coarse on paper. Save plots as PDF, and photos with at least 300 pixels for each inch of width.',
      names: [...coarse].slice(0, 12).map(([name, dpi]) => `${name}, ${dpi} dpi`),
    });

  const wide = input.entries
    .map((e) => ({ e, by: Number(/^Overfull \\hbox \(([\d.]+)pt too wide\)/.exec(e.message)?.[1] ?? 0) }))
    .filter((x) => x.by > WIDE)
    .sort((a, b) => b.by - a.by);
  if (wide.length)
    out.push({
      level: 'advice',
      title: `${n(wide.length, 'line runs', 'lines run')} into the margin`,
      detail: `The widest sticks out by ${Math.max(1, Math.round((wide[0].by / 72.27) * 25.4))} mm. Long formulas, links and tables do this most.`,
      places: wide.filter((x) => x.e.file && x.e.line).map((x) => ({ file: x.e.file!, line: x.e.line! })),
    });
  else out.push({ level: 'ok', title: 'No line runs into the margin', detail: '' });
  const order = { problem: 0, advice: 1, ok: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
