import { HttpError } from './errors.js';
import { bibItem, parseBib, toCitation, type Citation } from './bibtex.js';
import { closeOf, lineCounter, macrosOf, mask } from './latex.js';
import { cleanRelPath } from './paths.js';
import { countWords, type WordCount } from './words.js';

/** What can be read out of a project's files, wherever they are kept. `read` answers null for a file that is not there. */
type Read = (rel: string) => string | null;

const folder = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const code = (line: string) => line.replace(/(^|[^\\])%.*$/m, '$1');

/** The project file that `name` means in an \\input: next to the main document first, then from the top folder. */
export function resolveInput(mainFile: string, name: string, exists: (rel: string) => boolean): string | null {
  const rel = /\.\w+$/.test(name) ? name : `${name}.tex`;
  for (const base of [folder(mainFile), '']) {
    const parts: string[] = [];
    let inside = true;
    for (const p of [...(base ? base.split('/') : []), ...rel.split('/')]) {
      if (p === '..') inside = parts.pop() !== undefined && inside;
      else if (p && p !== '.') parts.push(p);
    }
    if (inside && parts.length && exists(parts.join('/'))) return parts.join('/');
  }
  return null;
}

/** The main document and every file it brings in, as far as its text says. */
export function partsOf(mainFile: string, read: Read): Set<string> {
  const seen = new Set<string>();
  const visit = (rel: string) => {
    if (seen.has(rel) || seen.size > 500) return;
    seen.add(rel);
    for (const m of mask(read(rel) ?? '').matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const at = resolveInput(mainFile, m[1].trim(), (p) => read(p) !== null);
      if (at) visit(at);
    }
  };
  visit(mainFile);
  return seen;
}

/** A document with chapters that hold each other could grow without end. */
const LONGEST = 20_000_000;

/** The whole document in one text, with every \input, \include and \subfile it can find put in its place. */
export function flatten(mainFile: string, read: Read): string {
  let size = 0;
  const seen = new Map<string, string | null>();
  const text = (rel: string): string | null => {
    if (!seen.has(rel)) seen.set(rel, read(rel));
    return seen.get(rel)!;
  };
  const put = (file: string, above: string[]): string => {
    const own = text(file) ?? '';
    size += own.length + 1000;
    if (size > LONGEST) throw new HttpError(400, 'This document is too long to convert');
    return own
      .split('\n')
      .map((line) =>
        line.replace(/(?:^|[^\\])%.*$|\\(input|include|subfile)\s*\{([^}]+)\}/g, (all, command, name) => {
          const rel = name && resolveInput(mainFile, name.trim(), (p) => text(p) !== null);
          if (!rel || above.includes(rel) || above.length > 30) return all;
          const inner = put(rel, [...above, rel]);
          // A subfile is a document of its own.
          return command === 'subfile' ? (/\\begin\{document\}([^]*)\\end\{document\}/.exec(inner)?.[1] ?? inner) : inner;
        }),
      )
      .join('\n');
  };
  return put(mainFile, [mainFile]);
}

/** Goes before the document. graphicx then draws a frame with the name of each picture, and no file changes. */
export const NO_PICTURES = String.raw`\PassOptionsToPackage{draft}{graphicx}`;

/** The \\include'd file that holds `file`, directly or through \\input. */
export function chapterOf(mainFile: string, file: string, read: Read): string | null {
  const targets = (rel: string, cmd: RegExp) => [...(read(rel) ?? '').split('\n').map(code).join('\n').matchAll(cmd)].map((m) => m[1].trim());
  const holds = (rel: string | null, depth: number): boolean =>
    rel === file ||
    (!!rel &&
      depth < 6 &&
      targets(rel, /\\(?:input|subfile)\s*\{([^}]+)\}/g).some((t) =>
        holds(
          resolveInput(mainFile, t, (p) => read(p) !== null),
          depth + 1,
        ),
      ));
  return (
    targets(mainFile, /\\include\s*\{([^}]+)\}/g).find(
      (t) =>
        /^[\w./ -]+$/.test(t) &&
        holds(
          resolveInput(mainFile, t, (p) => read(p) !== null),
          0,
        ),
    ) ?? null
  );
}

export interface Label {
  name: string;
  file: string;
  line: number;
  /** What it is on: section, equation, figure, table, or the name of the environment. */
  kind: string;
  /** The title, the caption or the formula, as LaTeX. */
  text: string;
  picture?: string;
  /** The number and the page it got in the last compile. */
  number?: string;
  page?: string;
}

const FORMULA = /^(equation|align|gather|multline|alignat|flalign|eqnarray|displaymath|subequations)\*?$/;
const CAPTIONED: Record<string, string> = {
  figure: 'figure',
  wrapfigure: 'figure',
  SCfigure: 'figure',
  sidewaysfigure: 'figure',
  subfigure: 'figure',
  table: 'table',
  wraptable: 'table',
  sidewaystable: 'table',
  longtable: 'table',
  algorithm: 'algorithm',
  listing: 'listing',
};
/** Environments that hold others and say nothing about a label in them. */
const PLAIN =
  /^(document|center|flushleft|flushright|minipage|frame|columns|column|adjustbox|spacing|landscape|appendices|tabular|tabularx|threeparttable|split|aligned|gathered|cases|tikzpicture|scope|axis|small|footnotesize|itemize|enumerate|description|quote|quotation|abstract|multicols)\*?$/;

/** The project file that \\includegraphics{name} shows. */
export function resolvePicture(files: string[], name: string, folders: string[] = []): string | null {
  const clean = name.trim().replace(/^"|"$/g, '').replace(/^\.\//, '');
  if (!clean) return null;
  const has = new Set(files);
  for (const f of ['', ...folders.map((x) => x.replace(/^\.\//, ''))])
    for (const ext of ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps']) if (has.has(f + clean + ext) && /\.\w+$/.test(clean + ext)) return f + clean + ext;
  return (
    files.find((f) => /\.(png|jpe?g|pdf|gif|webp|svg|eps)$/i.test(f) && (f.endsWith(`/${clean}`) || f.replace(/\.\w+$/, '').endsWith(`/${clean}`))) ?? null
  );
}

/** The one line of a multi-line formula that holds a label. */
function formulaLine(body: string, at: number): string {
  let from = 0;
  let depth = 0;
  let envs = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') depth--;
    else if (body[i] === '\\') {
      if (body.startsWith('\\begin', i)) envs++;
      else if (body.startsWith('\\end', i)) envs--;
      if (body[i + 1] === '\\' && !depth && !envs) {
        if (i >= at) return body.slice(from, i);
        from = i + 2;
      }
      i++;
    }
  }
  return body.slice(from);
}

const argAt = (src: string, at: number) => {
  const end = closeOf(src, at, 2000);
  return end > 0 ? src.slice(at + 1, end - 1) : '';
};
const short = (s: string, n: number) => (s.trim().length > n ? `${s.trim().slice(0, n)} …` : s.trim());

/** Every \\label in a file and what it is on. */
export function labelsOf(src: string, file: string, files: string[], folders: string[]): Label[] {
  const out: Label[] = [];
  const text = mask(src);
  const open: { env: string; from: number }[] = [];
  let heading = '';
  let under = 'section';
  let lineOf = lineCounter(src);
  const token =
    /\\(?:begin\s*\{([^}]{1,500})\}|end\s*\{([^}]{1,500})\}|label\s*(?:<[^>\n]{0,40}>|\[[^\]]{0,500}\])?\{([^}]{1,500})\}|(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{))/g;
  for (const m of text.matchAll(token)) {
    const end = m.index + m[0].length;
    if (m[1]) {
      open.push({ env: m[1], from: end });
      if (open.length > 100) open.shift();
    } else if (m[2]) {
      const i = open.findLastIndex((x) => x.env === m[2]);
      if (i >= 0) open.length = i;
    } else if (!m[3]) [heading, under] = [argAt(src, end), /^(part|chapter)$/.test(m[4]) ? m[4] : 'section'];
    else {
      const at = open.findLast((x) => !PLAIN.test(x.env));
      const label: Label = { name: m[3], file, line: lineOf(m.index), kind: under, text: short(heading.replace(/\\label\s*\{[^}]*\}/g, ''), 300) };
      if (at) {
        const near = text.slice(at.from, at.from + 20_000);
        const stop = near.indexOf(`\\end{${at.env}}`);
        const body = stop < 0 ? near : near.slice(0, stop);
        const bare = at.env.replace(/\*$/, '');
        if (FORMULA.test(at.env)) {
          const one = /^(align|gather|flalign|eqnarray|alignat)$/.test(bare) ? formulaLine(body, m.index - at.from) : body;
          Object.assign(label, { kind: 'equation', text: short(one.replace(/\\label\s*\{[^}]*\}/g, ''), 3000) });
        } else if (CAPTIONED[bare]) {
          // The caption nearest before the label is its own, and in a figure of several parts there are more.
          const caps = [...body.matchAll(/\\caption(?:of\s*\{\w+\})?\*?\s*(?:\[[^\]]{0,500}\])?\s*(?=\{)/g)];
          const cap = caps.findLast((c) => at.from + c.index < m.index) ?? caps[0];
          const pic = /\\includegraphics\*?\s*(?:\[[^\]]{0,500}\])?\s*\{([^}]{0,2000})\}/.exec(body);
          const picture = pic && resolvePicture(files, pic[1], folders);
          Object.assign(label, {
            kind: CAPTIONED[bare],
            text: cap ? short(argAt(body, cap.index + cap[0].length).replace(/\\label\s*\{[^}]*\}/g, ''), 1000) : '',
          });
          if (picture) label.picture = picture;
        } else Object.assign(label, { kind: bare, text: short(body.replace(/^\s*\[[^\]]*\]/, '').replace(/\\label\s*\{[^}]*\}/g, ''), 500) });
      }
      out.push(label);
      // More than any paper has, and enough to keep a broken file from taking long.
      if (out.length > 5000) break;
    }
  }
  lineOf = lineCounter(src);
  // Listings and slides take their label as an option.
  for (const m of src.matchAll(/^[^%\n]*\\(?:begin\{(\w+)\*?\}|lstinputlisting)\s*\[([^\]]{0,500})\]/gm)) {
    const name = /(?:^|,)\s*label\s*=\s*\{?([^,}\]]+)/.exec(m[2])?.[1].trim();
    const caption = /(?:^|,)\s*caption\s*=\s*(?:\{([^}]*)\}|([^,\]]*))/.exec(m[2]);
    if (name)
      out.push({
        name,
        file,
        line: lineOf(m.index),
        kind: m[1] === 'frame' ? 'slide' : 'listing',
        text: caption?.[1] ?? caption?.[2] ?? '',
      });
  }
  return out;
}

/** The numbers that the last compile gave to labels, from its .aux files. */
export function numbersOf(aux: string[]): Map<string, { number: string; page: string }> {
  const out = new Map<string, { number: string; page: string }>();
  for (const text of aux)
    for (const m of text.matchAll(/^\\newlabel\{([^{}\n]+)\}\{\{((?:[^{}\n]|\{[^{}\n]*\})*)\}\{([^{}\n]*)\}/gm))
      if (!m[1].endsWith('@cref')) out.set(m[1], { number: m[2].replace(/\\[A-Za-z]+\s*|[{}]/g, '').slice(0, 40), page: m[3].slice(0, 20) });
  return out;
}

/** Labels, citation keys, packages and macros across the project, for autocomplete and for looking things up. */
export function symbolsOf(list: { path: string; size: number }[], read: Read, aux: string[] = []) {
  const labels = new Map<string, Label>();
  const cites: Citation[] = [];
  const commands = new Set<string>();
  const environments = new Set<string>();
  const packages = new Set<string>();
  const macros: Record<string, string> = {};
  const files = list.map((e) => e.path);
  const tex: [string, string][] = [];
  const graphics: string[] = [];
  /** When true, a name that is not found may still exist: in a file too long to read, another document or a macro. */
  const unsure = { labels: false, cites: false };
  for (const e of list) {
    if (!/\.(tex|sty|cls|ltx|bib)$/i.test(e.path)) continue;
    if (e.size > 2_000_000) {
      unsure[/\.bib$/i.test(e.path) ? 'cites' : 'labels'] = true;
      continue;
    }
    const src = read(e.path) ?? '';
    if (/\.bib$/i.test(e.path)) {
      const lineOf = lineCounter(src);
      for (const b of parseBib(src)) cites.push({ ...toCitation(b, e.path), line: lineOf(b.at) });
      continue;
    }
    tex.push([e.path, src]);
    const text = src.split('\n').map(code).join('\n');
    for (const m of text.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?/g)) commands.add(m[1]);
    for (const m of text.matchAll(/\\(?:DeclareMathOperator|def)\*?\s*\{?\\([A-Za-z@]+)/g)) commands.add(m[1]);
    for (const m of text.matchAll(/\\newenvironment\{([^}]{1,500})\}/g)) environments.add(m[1]);
    for (const m of text.matchAll(/\\newtheorem\*?\{([^}]{1,500})\}/g)) environments.add(m[1]);
    for (const m of text.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]{0,500}\])?\s*\{([^}]{0,2000})\}/g))
      for (const p of m[1].split(',')) if (p.trim()) packages.add(p.trim());
    for (const m of text.matchAll(/\\graphicspath\s{0,9}\{((?:\s{0,9}\{[^{}]{0,300}\}){1,50})/g))
      for (const f of m[1].matchAll(/\{([^{}]*)\}/g)) graphics.push(f[1]);
    const lineOf = lineCounter(text);
    for (const m of text.matchAll(/\\bibitem\s*(?:\[[^\]]{0,500}\])?\s*\{([^}]{1,500})\}([^]{0,300})/g))
      cites.push(bibItem(m[1].trim(), m[2].split(/\\bibitem|\\end\{/)[0], e.path, lineOf(m.index)));
    if (/\\externaldocument|\\label\s*\{[^}\n]{0,200}#\d/.test(text)) unsure.labels = true;
    for (const m of text.matchAll(/\\(?:bibliography|addbibresource)\s*(?:\[[^\]]{0,500}\])?\s*\{([^}]{0,2000})\}/g))
      for (const b of m[1].split(',')) {
        const bib = b.trim().replace(/^\.\//, '');
        if (bib && !files.some((f) => f === bib || f === `${bib}.bib` || f.endsWith(`/${bib}`) || f.endsWith(`/${bib}.bib`))) unsure.cites = true;
      }
    if (!/\.(sty|cls)$/i.test(e.path)) Object.assign(macros, macrosOf(text));
  }
  const numbers = numbersOf(aux);
  for (const [file, src] of tex)
    for (const l of labelsOf(src, file, files, graphics)) if (!labels.has(l.name)) labels.set(l.name, { ...l, ...numbers.get(l.name) });
  return {
    labels: [...labels.values()],
    cites,
    commands: [...commands],
    environments: [...environments],
    files,
    packages: [...packages],
    macros,
    graphics,
    unsure,
  };
}

/** The words of the main document and of every file it brings in. */
export function wordCountOf(mainFile: string, read: Read): WordCount & { files: string[]; each: Record<string, WordCount> } {
  const each: Record<string, WordCount> = {};
  const sum: WordCount = { words: 0, headers: 0, captions: 0, math: 0 };
  const visit = (rel: string) => {
    if (Object.hasOwn(each, rel) || Object.keys(each).length > 200) return;
    const text = read(rel);
    if (text === null) return;
    each[rel] = countWords(text);
    for (const k of ['words', 'headers', 'captions', 'math'] as const) sum[k] += each[rel][k];
    for (const m of mask(text).matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const target = resolveInput(mainFile, m[1].trim(), (p) => read(p) !== null);
      if (target) visit(target);
    }
  };
  visit(mainFile);
  return { ...sum, files: Object.keys(each), each };
}

function escapeTex(s: string): string {
  return s.replace(/[\\{}$&#^_%~]/g, (c) =>
    c === '\\' ? '\\textbackslash{}' : c === '~' ? '\\textasciitilde{}' : c === '^' ? '\\textasciicircum{}' : `\\${c}`,
  );
}

/** A template file with the project's own title and author in it. */
export const fillTemplate = (text: string, title: string, author: string) =>
  text.replaceAll('{{TITLE}}', escapeTex(title)).replaceAll('{{AUTHOR}}', escapeTex(author));

/** The file to compile, for a project that came in from elsewhere. */
export function pickMainFile(tex: string[], read: (rel: string) => string): string {
  const withClass = tex.filter((p) => /\\documentclass/.test(read(p).slice(0, 20000)));
  for (const name of ['main.tex', 'paper.tex', 'thesis.tex', 'manuscript.tex', 'article.tex', 'report.tex', 'document.tex']) {
    const hit = withClass.find((p) => p === name) ?? withClass.find((p) => p.endsWith('/' + name));
    if (hit) return hit;
  }
  const shallow = withClass.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  return shallow[0] ?? tex[0] ?? 'main.tex';
}

/** The files of an unpacked zip that belong in a project, without the one folder most zips wrap everything in. */
export function projectFiles<T>(files: Record<string, T>): [string, T][] {
  const entries = Object.entries(files).filter(
    ([p]) => !p.endsWith('/') && !p.startsWith('__MACOSX/') && !p.split('/').some((s) => s === '.DS_Store' || s === '.git'),
  );
  const tops = new Set(entries.map(([p]) => p.split('/')[0]));
  const strip = tops.size === 1 && entries.every(([p]) => p.includes('/')) ? [...tops][0].length + 1 : 0;
  return entries.map(([p, data]) => [p.slice(strip), data]);
}
