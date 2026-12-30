import type { LogEntry } from './logparser.js';
import { pickMainFile, resolveInput } from './project.js';

/** What a project from elsewhere needs to be told, and what to tell the person when it does not compile. */

export type Compiler = 'pdflatex' | 'xelatex' | 'lualatex';
type Read = (rel: string) => string;

const code = (text: string) => text.replace(/(^|[^\\])%.*$/gm, '$1');
const named = (s: string | undefined): Compiler | null => {
  const m = /^(?:pdf|xe|lua)(?:la)?tex$/i.exec(s?.trim() ?? '');
  return m ? (m[0].toLowerCase().replace(/^(pdf|xe|lua)(la)?tex$/, '$1latex') as Compiler) : null;
};

/** The comment that editors read, such as `% !TeX program = xelatex`. It stands near the top. */
const magic = (text: string, key: string) =>
  new RegExp(`^[ \\t]*%+[ \\t]*![ \\t]*TeX[ \\t]+(?:TS-)?${key}[ \\t]*=[ \\t]*(.+?)[ \\t]*$`, 'im').exec(text.slice(0, 4000))?.[1];

/** Takes only settings with a fixed value out of a latexmkrc. The file is a Perl program and never runs. */
function fromRc(rc: string): { compiler: Compiler | null; main: string | null } {
  const text = rc.replace(/^\s*#.*$/gm, '').replace(/([;\s])#.*$/gm, '$1');
  const mode = /\$pdf_mode\s*=\s*['"]?(\d)/.exec(text)?.[1];
  const command = /\$pdflatex\s*=\s*['"]\s*(\w+)/.exec(text)?.[1];
  return {
    compiler: mode === '4' ? 'lualatex' : mode === '5' ? 'xelatex' : named(command),
    main: /@default_files\s*=\s*\(\s*['"]([^'"*?]+)['"]/.exec(text)?.[1] ?? null,
  };
}

const LOADS = /\\(?:usepackage|RequirePackage(?:WithOptions)?)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
const XE = /^(fontspec|unicode-math|mathspec|polyglossia|xeCJK|xltxtra|xunicode|ctex|bidi|xepersian|arabxetex)$/;
const LUA = /^(luacode|luatexja(-fontspec|-preset)?|luamplib|luatextra|luabidi|emoji)$/;

/** Fonts from the system and right-to-left text need a newer engine, and a download does not say which one was chosen. */
function fromPackages(main: string, exists: (p: string) => boolean, read: Read): Compiler | null {
  const seen = new Set<string>();
  const look = (rel: string): Compiler | null => {
    if (seen.has(rel) || seen.size > 40) return null;
    seen.add(rel);
    const text = code(read(rel));
    // A file that asks which engine is running works with more than one.
    if (/\\(if(xe|lua|pdf)(la)?tex|if(PDF|XeTeX|LuaTeX|TUTeX)|iftutex|ifXeTeX|ifLuaTeX|sys_if_engine)/i.test(text)) return null;
    if (/\\Require(XeTeX|TUTeX)\b/.test(text)) return 'xelatex';
    if (/\\RequireLuaTeX\b|\\directlua\b/.test(text)) return 'lualatex';
    const cls = /\\(?:documentclass|LoadClass)(?:WithOptions)?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/.exec(text)?.[1].trim();
    if (cls && /^ctex(art|rep|book|beamer)$/.test(cls)) return 'xelatex';
    if (cls && /^ltj/.test(cls)) return 'lualatex';
    const loaded = [...text.matchAll(LOADS)].flatMap((m) => m[1].split(',').map((p) => p.trim()));
    if (loaded.some((p) => LUA.test(p))) return 'lualatex';
    if (loaded.some((p) => XE.test(p))) return 'xelatex';
    const own = [
      ...(cls ? [`${cls}.cls`] : []),
      ...loaded.map((p) => `${p}.sty`),
      ...[...text.matchAll(/\\(?:input|include)\s*\{([^}]+)\}/g)].map((m) => m[1].trim()),
    ];
    for (const name of own) {
      const at = resolveInput(main, name, exists);
      const found = at && look(at);
      if (found) return found;
    }
    return null;
  };
  return look(main);
}

/** The main document and the compiler of a project, from what its files say. */
export function detectSettings(files: string[], read: Read): { main: string; compiler: Compiler } {
  const all = new Set(files);
  const exists = (p: string) => all.has(p);
  const tex = files.filter((p) => /\.(tex|ltx)$/i.test(p));
  const rcFile = ['latexmkrc', '.latexmkrc'].find(exists);
  const rc = rcFile ? fromRc(read(rcFile)) : { compiler: null, main: null };

  let main = rc.main && resolveInput('', rc.main, exists);
  if (!main) {
    // Chapters often name the document they belong to. The one named most is the one.
    const votes = new Map<string, number>();
    for (const p of tex) {
      const root = magic(read(p), 'root');
      const at = root && resolveInput(p, root, exists);
      if (at && at !== p && /\\documentclass/.test(read(at))) votes.set(at, (votes.get(at) ?? 0) + 1);
    }
    main = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  main ??= pickMainFile(tex, read);
  const text = exists(main) ? read(main) : '';
  const compiler = named(magic(text, 'program')) ?? rc.compiler ?? (text ? fromPackages(main, exists, read) : null) ?? 'pdflatex';
  return { main, compiler };
}

// ---------------------------------------------------------------- the first problem
export interface Verdict {
  kind: 'ok' | 'partly' | 'bad';
  text: string;
  /** What the person can do about it. */
  todo?: string;
  file?: string;
  line?: number;
}

interface Outcome {
  status: string;
  pdf: boolean;
  pages?: number;
  entries: LogEntry[];
}

const PROGRAMS = 'On a server where every account is trusted, OPEN_OVERLEAF_SHELL_ESCAPE lets documents run programs.';

/** The cause that people meet most after moving, in words that say what to do. */
export function cause(e: Pick<LogEntry, 'message'>, files: string[] = []): { text: string; todo: string } | null {
  const m = e.message;
  let r = /File [`']([^']+)' not found/.exec(m);
  if (r) {
    const name = r[1];
    const [, stem, ext] = /^(.*?)(?:\.(\w+))?$/.exec(name)!;
    if (ext === 'sty')
      return {
        text: `The package ${stem} is missing`,
        todo: `If it came with a template, upload ${name} to the project. Otherwise ask whoever runs the server to install it.`,
      };
    if (ext === 'cls')
      return {
        text: `The document class ${stem} is missing`,
        todo: `Journals and universities hand these out. Download it from them and upload ${name} to the project.`,
      };
    const eps = files.find((f) => new RegExp(`(^|/)${(ext ? stem : name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.e?ps$`, 'i').test(f));
    if (eps) return { text: `The picture ${eps} does not open with this compiler`, todo: `Save ${eps} as PDF and upload that, or choose XeLaTeX in Settings.` };
    return { text: `The file ${name} is missing`, todo: 'Check its name in the text, capital letters too, or upload it to the project.' };
  }
  r = /^BibTeX: I couldn't open style file (\S+?)(\.bst)?$/.exec(m);
  if (r)
    return {
      text: `The bibliography style ${r[1]} is missing`,
      todo: `It comes with the journal's template. Upload ${r[1]}.bst to the project.`,
    };
  r = /^Package (minted|pythontex|svg|tikz|gnuplottex|asymptote|epstopdf\w*) Error: .*(shell|pygmentize|is missing|system call|executable)/i.exec(m);
  if (r) {
    const instead =
      r[1] === 'svg'
        ? 'Save the picture as PDF and use \\includegraphics.'
        : r[1] === 'tikz'
          ? 'Take out \\tikzexternalize, and TeX draws the pictures itself.'
          : 'The listings package shows code without it.';
    return { text: `${r[1]} runs other programs, and that is off here`, todo: `${instead} ${PROGRAMS}` };
  }
  r = /requires either XeTeX or|requires? (XeTeX|LuaTeX|XeLaTeX|LuaLaTeX)/i.exec(m);
  if (r) return { text: 'This document needs another compiler', todo: 'Choose XeLaTeX or LuaLaTeX in Settings, under Compiler.' };
  r = /The font "([^"]+)" cannot be found/.exec(m) ?? /^Font .*?=\s*"?\[?([^"\]:]+?)"?\]?(?:\/\w+)?(?::\S*)? (?:at|scaled) .*not loadable/.exec(m);
  if (r)
    return {
      text: `The font ${r[1]} is missing`,
      todo: 'Upload its .otf or .ttf file and load it by its file name, or ask whoever runs the server to install it.',
    };
  return null;
}

const where = (e: LogEntry) => (e.file && e.line ? ` Look at line ${e.line} of ${e.file}.` : '');
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How a compile went, as one line for a list. */
export function verdict(r: Outcome, files: string[] = []): Verdict {
  const made = `PDF made${r.pages ? `, ${count(r.pages, 'page')}` : ''}`;
  if (r.status === 'success') {
    const lost = new Set(r.entries.flatMap((e) => /Citation [`']([^']+)'.* undefined/.exec(e.message)?.[1] ?? [])).size;
    if (!lost) return { kind: 'ok', text: made };
    const todo = 'Check that the .bib file came along, and that its keys are the ones in the text.';
    return { kind: 'partly', text: `${made}. ${count(lost, 'citation')} ${lost === 1 ? 'is' : 'are'} not in the list of references.`, todo };
  }
  if (r.status === 'timeout')
    return { kind: 'bad', text: 'It took too long and was stopped', todo: 'Open it and compile again. Big pictures and drawings are often what takes long.' };
  const errors = r.entries.filter((e) => e.severity === 'error');
  // A known cause explains the errors around it.
  const first = errors.find((e) => cause(e, files)) ?? errors[0];
  if (!first) return r.pdf ? { kind: 'ok', text: made } : { kind: 'bad', text: 'There is no PDF', todo: 'Open it and look at the log.' };
  const known = cause(first, files);
  const plain = first.message.replace(/^(LaTeX|Package \S+|Class \S+) Error: /, '');
  const at = first.file && first.line ? { file: first.file, line: first.line } : {};
  const todo = known?.todo ?? `${first.hint ?? ''}${where(first)}`.trim();
  const text = known?.text ?? plain;
  if (r.status === 'failure' && r.pdf)
    return { kind: 'partly', text: `${made}, with ${count(errors.length, 'error')}. ${text.replace(/\.$/, '')}.`, todo, ...at };
  return { kind: 'bad', text, todo: todo || 'Open it and look at the log.', ...at };
}
