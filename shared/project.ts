import { HttpError } from './errors.js';
import { parseBib, toCitation, type Citation } from './bibtex.js';
import { cleanRelPath } from './paths.js';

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

/** Labels, citation keys and macros across the project, for autocomplete. */
export function symbolsOf(list: { path: string; size: number }[], read: Read) {
  const labels = new Map<string, { file: string; line: number }>();
  const cites: Citation[] = [];
  const commands = new Set<string>();
  const environments = new Set<string>();
  for (const e of list) {
    if (e.size > 2_000_000) continue;
    if (/\.(tex|sty|cls|ltx)$/i.test(e.path)) {
      (read(e.path) ?? '').split('\n').forEach((line, i) => {
        const text = code(line);
        for (const m of text.matchAll(/\\label\{([^}]+)\}/g)) if (!labels.has(m[1])) labels.set(m[1], { file: e.path, line: i + 1 });
        for (const m of text.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?/g)) commands.add(m[1]);
        for (const m of text.matchAll(/\\(?:DeclareMathOperator|def)\*?\s*\{?\\([A-Za-z@]+)/g)) commands.add(m[1]);
        for (const m of text.matchAll(/\\newenvironment\{([^}]+)\}/g)) environments.add(m[1]);
        for (const m of text.matchAll(/\\newtheorem\{([^}]+)\}/g)) environments.add(m[1]);
      });
    } else if (/\.bib$/i.test(e.path)) for (const b of parseBib(read(e.path) ?? '')) cites.push(toCitation(b, e.path));
  }
  return {
    labels: [...labels].map(([name, at]) => ({ name, ...at })),
    cites,
    commands: [...commands],
    environments: [...environments],
    files: list.map((e) => e.path),
  };
}

/** Rough word count that follows \\input and \\include. */
export function wordCountOf(mainFile: string, read: Read): { words: number; headers: number; math: number; files: string[] } {
  const seen = new Set<string>();
  const sum = { words: 0, headers: 0, math: 0 };
  const visit = (rel: string) => {
    if (seen.has(rel) || seen.size > 200) return;
    const text = read(rel);
    if (text === null) return;
    seen.add(rel);
    const body = rel === mainFile && text.includes('\\begin{document}') ? text.slice(text.indexOf('\\begin{document}')) : text;
    const r = countWords(body);
    sum.words += r.words;
    sum.headers += r.headers;
    sum.math += r.math;
    for (const m of body.matchAll(/\\(?:input|include|subfile)\{([^}]+)\}/g)) {
      const target = resolveInput(mainFile, m[1].trim(), (p) => read(p) !== null);
      if (target) visit(target);
    }
  };
  visit(mainFile);
  return { ...sum, files: [...seen] };
}

/** Word counter for LaTeX source; it ignores commands, comments and math. */
export function countWords(src: string): { words: number; headers: number; math: number } {
  let text = src.replace(/(^|[^\\])%.*$/gm, '$1');
  text = text.replace(/\\end\{document\}[\s\S]*$/, '');
  let math = 0;
  const mathRe =
    /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$]*\$|\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math)\*?\}[\s\S]*?\\end\{\1\*?\}/g;
  text = text.replace(mathRe, () => {
    math++;
    return ' ';
  });
  let headers = 0;
  text = text.replace(/\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]*)\}/g, (_m, _c, title: string) => {
    headers += title.split(/\s+/).filter(Boolean).length;
    return ' ';
  });
  text = text
    .replace(
      /\\(begin|end|label|ref|eqref|cite\w*|includegraphics|input|include|usepackage|documentclass|bibliography\w*|url|href)\*?(\[[^\]]*\])?\{[^}]*\}/g,
      ' ',
    )
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/[{}[\]~\\&]/g, ' ');
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { words, headers, math };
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
export function projectFiles(files: Record<string, Uint8Array>): [string, Uint8Array][] {
  const entries = Object.entries(files).filter(
    ([p]) => !p.endsWith('/') && !p.startsWith('__MACOSX/') && !p.split('/').some((s) => s === '.DS_Store' || s === '.git'),
  );
  const tops = new Set(entries.map(([p]) => p.split('/')[0]));
  const strip = tops.size === 1 && entries.every(([p]) => p.includes('/')) ? [...tops][0].length + 1 : 0;
  return entries.map(([p, data]) => [p.slice(strip), data]);
}
