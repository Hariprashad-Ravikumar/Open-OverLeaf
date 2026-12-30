/**
 * Turns a TeX log into a list of errors, warnings and bad boxes with file and line.
 * Open-OverLeaf runs TeX with max_print_line set very high and -file-line-error, which makes the
 * log far easier to read than the default 79-column wrapped output.
 */

import { mask } from './latex.js';
import { cause } from './moving.js';

export type Severity = 'error' | 'warning' | 'typesetting';

export interface LogEntry {
  severity: Severity;
  message: string;
  file: string | null;
  line: number | null;
  /** Extra lines from the log that explain the problem. */
  context: string;
  /** A short hint for common problems. */
  hint?: string;
}

const FILE_RE =
  /\(((?:\.{0,2}\/|[A-Za-z]:[\\/]|\/)?[^\s()"'{}]+\.(?:tex|sty|cls|clo|cfg|def|fd|ltx|bbl|aux|toc|lof|lot|out|nav|snm|vrb|ind|gls|dtx|ins|bib|lua|tikz|pgf|code\.tex|map|enc))/g;

function normalizeFile(f: string, projectDir?: string): string {
  let p = f.replace(/\\/g, '/');
  if (projectDir) {
    const root = projectDir.replace(/\\/g, '/').replace(/\/$/, '') + '/';
    if (p.startsWith(root)) p = p.slice(root.length);
  }
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

function hintFor(message: string, context = ''): string | undefined {
  let m = /File `([^']+)' not found/.exec(message);
  if (m) {
    const name = m[1];
    if (/\.(sty|cls)$/.test(name)) return `TeX can't find ${name}. Upload it to the project, or ask whoever runs the server to install its package.`;
    return `TeX can't find ${name}. Check the name and that the file is in the project.`;
  }
  if (/Undefined control sequence/.test(message)) {
    // TeX breaks the line right after the command it doesn't know.
    const name = /^(?:l\.\d+|<[^>]+>).*?(\\(?:[A-Za-z@]+|.))\s*$/m.exec(context)?.[1];
    return `${name ?? 'A command'} is misspelled, or the package that defines it is not loaded.`;
  }
  if (/Missing \$ inserted/.test(message)) return 'Math outside math mode, such as _ or ^ in normal text. Put it in $...$, or write \\_ for an underscore.';
  if (/Missing \\begin\{document\}/.test(message)) return 'Text appears before \\begin{document}, or Settings has the wrong main document.';
  if (/Environment (\S+) undefined/.test(message)) return 'The environment is misspelled or its package is not loaded.';
  if (/\\begin\{(\S+)\} on input line \d+ ended by \\end\{(\S+)\}/.test(message)) return 'A \\begin and \\end do not match.';
  m = /Citation `([^']+)'/.exec(message);
  if (m) return `No bibliography entry has the key "${m[1]}". Check the .bib file and the key.`;
  if (/Reference `([^']+)'/.test(message)) return 'No \\label has this name. Check the spelling.';
  if (/There were undefined references/.test(message)) return 'Some \\ref or \\cite targets were not found.';
  if (/Invalid UTF-8 byte/.test(message)) return 'This file is in an old text encoding. Open it and type something, and it is saved as UTF-8.';
  if (/Emergency stop/.test(message)) return 'TeX stopped early. Is \\end{document} missing?';
  return cause({ message })?.todo;
}

export function parseTexLog(log: string, projectDir?: string): LogEntry[] {
  const lines = log.split(/\r?\n/);
  const entries: LogEntry[] = [];
  const stack: string[] = [];
  const currentFile = () => (stack.length ? normalizeFile(stack[stack.length - 1], projectDir) : null);

  const trackParens = (line: string) => {
    // Walk the line, pushing files on "(path" and popping on ")".
    let i = 0;
    FILE_RE.lastIndex = 0;
    const opens: { idx: number; file: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = FILE_RE.exec(line))) opens.push({ idx: m.index, file: m[1] });
    let oi = 0;
    for (i = 0; i < line.length; i++) {
      const ch = line[i];
      if (oi < opens.length && opens[oi].idx === i) {
        stack.push(opens[oi].file);
        oi++;
      } else if (ch === '(') {
        stack.push('\0'); // a paren that is not a file, so pops stay balanced
      } else if (ch === ')') {
        stack.pop();
      }
    }
  };

  const realTop = (): string | null => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i] !== '\0') return normalizeFile(stack[i], projectDir);
    return null;
  };

  /** What TeX had read when it noticed that something is still open. It writes that before the error. */
  let runaway = '';
  const withRunaway = (message: string, ctx: string[]) => {
    const text = [/ended (?:while scanning|before)/.test(message) ? runaway : '', ...ctx].join('\n').trim();
    runaway = '';
    return text;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^Runaway (argument|definition|text|preamble)\?$/.test(line)) runaway = `${line}\n${lines[i + 1] ?? ''}`;

    // file:line: message   (from -file-line-error)
    const fle = /^((?:\.{0,2}\/|\/|[A-Za-z]:[\\/])?[^:\s][^:]*\.[A-Za-z0-9]+):(\d+): (.*)$/.exec(line);
    if (fle && !/^\s/.test(line)) {
      const ctx: string[] = [];
      let lineNo = Number(fle[2]);
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
        const l = lines[j];
        if (/^l\.\d+/.test(l)) {
          ctx.push(l + (lines[j + 1] ? '\n' + lines[j + 1] : ''));
          lineNo = lineNo || Number(/^l\.(\d+)/.exec(l)![1]);
          break;
        }
        if (l.trim() === '' && ctx.length) break;
        ctx.push(l);
      }
      const message = fle[3].trim();
      entries.push({
        severity: 'error',
        message,
        file: normalizeFile(fle[1], projectDir),
        line: lineNo,
        context: withRunaway(message, ctx),
        hint: hintFor(message, ctx.join('\n')),
      });
      continue;
    }

    // The engine itself gives up on a broken picture or font, in a form of its own.
    const engine = /^!(?:pdf|Lua)TeX error: (?:\S+ )?(?:\((.*?)\): )?(.*)$/i.exec(line);
    if (engine) {
      const named = engine[1]?.replace(/^file /, '').replace(/^\.\//, '');
      const message = [named, engine[2]].filter(Boolean).join(': ').trim();
      const picture = /\.(png|jpe?g|pdf)$/i.test(named ?? '');
      entries.push({
        severity: 'error',
        message,
        file: realTop(),
        line: null,
        context: '',
        hint: picture ? `TeX can't read ${named}. The file may be damaged, or not be what its name says.` : hintFor(message),
      });
      continue;
    }

    // Classic "! message" errors.
    if (line.startsWith('! ')) {
      const message = line.slice(2).trim();
      const ctx: string[] = [];
      let lineNo: number | null = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
        const l = lines[j];
        const lm = /^l\.(\d+)/.exec(l);
        if (lm) {
          lineNo = Number(lm[1]);
          ctx.push(l + (lines[j + 1] ? '\n' + lines[j + 1] : ''));
          break;
        }
        ctx.push(l);
      }
      // Skip duplicates of an error already reported in file:line form.
      const dup = entries.find((e) => e.severity === 'error' && e.message === message && (lineNo === null || e.line === lineNo));
      if (!dup) entries.push({ severity: 'error', message, file: realTop(), line: lineNo, context: withRunaway(message, ctx), hint: hintFor(message) });
      continue;
    }

    const warn =
      /^(LaTeX|Package ([\w@.-]+)|Class ([\w@.-]+)|LaTeX Font|pdfTeX) warning: ?(.*)$/i.exec(line) ??
      /^(LaTeX|Package ([\w@.-]+)|Class ([\w@.-]+)|LaTeX Font) Warning: (.*)$/.exec(line);
    if (warn) {
      let message = warn[4];
      const pkg = warn[2] ?? warn[3];
      // Continuation lines are indented with "(pkgname)".
      for (let j = i + 1; j < lines.length; j++) {
        const cont = /^\(([\w@.-]+)\)\s+(.*)$/.exec(lines[j]);
        if (cont && (!pkg || cont[1] === pkg || warn[1].startsWith('LaTeX'))) {
          message += ' ' + cont[2];
          i = j;
        } else break;
      }
      const lm = /on input line (\d+)/.exec(message);
      const prefix = pkg ? `${pkg}: ` : '';
      const text = (prefix + message).replace(/\s+/g, ' ').trim();
      entries.push({ severity: 'warning', message: text, file: realTop(), line: lm ? Number(lm[1]) : null, context: '', hint: hintFor(text) });
      trackParens(line);
      continue;
    }

    const box = /^((?:Over|Under)full \\[hv]box .*?)(?: (?:in paragraph|in alignment|detected) at lines? (\d+)(?:--(\d+))?)?$/.exec(line);
    if (box && /^(Over|Under)full/.test(line)) {
      const lineNo = box[2] ? Number(box[2]) : null;
      entries.push({ severity: 'typesetting', message: line.trim(), file: realTop(), line: lineNo, context: '' });
      continue;
    }

    trackParens(line);
  }
  // A run that was cut short, or the very first one, has not seen every \label yet, so it can't say which are missing.
  const early = entries.some((e) => e.severity === 'error') && (/^No file .*\.aux\.$/m.test(log) || /Rerun to get/.test(log));
  return dedupe(
    early ? entries.filter((e) => e.severity !== 'warning' || !/(Reference|Citation) [`'].*undefined|undefined references/.test(e.message)) : entries,
  );
}

/** Notices that TeX Live prints on every normal compile and that need no action. */
const NOISE = [/^epstopdf: Shell escape feature is not enabled/];

function dedupe(entries: LogEntry[]): LogEntry[] {
  const seen = new Set<string>();
  // What TeX says on its way out after the error that stopped it. Alone, it is all there is to go on.
  const last = (e: LogEntry) => e.severity === 'error' && /^(==> Fatal error occurred|Emergency stop)/.test(e.message);
  const cause = entries.some((e) => e.severity === 'error' && !last(e));
  return entries.filter((e) => {
    if (cause && last(e)) return false;
    if (NOISE.some((re) => re.test(e.message))) return false;
    const k = `${e.severity}|${e.file}|${e.line}|${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Marks the line that loads a package or a class that is not there. TeX says so only when it has read on. */
export function markLoads(entries: LogEntry[], read: (file: string) => string | null): LogEntry[] {
  return entries.map((e) => {
    const name = e.severity === 'error' && e.file ? /File [`']([^']+)\.(?:sty|cls)' not found/.exec(e.message)?.[1] : undefined;
    const text = name && mask(read(e.file!) ?? '');
    if (!text) return e;
    const lines = [...text.matchAll(/\\(?:usepackage|RequirePackage|documentclass|LoadClass)(?:WithOptions)?\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/g)].flatMap(
      (m) => {
        let at = m.index + m[0].lastIndexOf('{') + 1;
        return m[1].split(',').flatMap((part) => {
          const start = at + part.search(/\S|$/);
          at += part.length + 1;
          return part.trim() === name ? [text.slice(0, start).split('\n').length] : [];
        });
      },
    );
    const line = lines.findLast((l) => e.line === null || l <= e.line) ?? lines[0];
    return line ? { ...e, line } : e;
  });
}

/** Why an EPS picture is not in the PDF, and what to do about it. */
export const NO_EPS = {
  missing: {
    why: 'Ghostscript, which TeX needs for EPS files, is not installed on this server',
    todo: 'Ask whoever runs the server to install ghostscript. Until then, save the picture as PDF and upload that.',
  },
  apart: {
    why: 'this server converts EPS files only when it can keep compiles apart from each other',
    todo: 'Save the picture as PDF and upload that, or ask the admin about OPEN_OVERLEAF_SANDBOX in the README.',
  },
  browser: { why: 'TeX in the browser cannot read EPS files', todo: 'Save the picture as PDF and upload that.' },
  failed: {
    why: 'Ghostscript could not convert it',
    todo: 'The file may be damaged or cut short. Make it again, or save it as PDF in the program it came from.',
  },
};

/**
 * Says at each \includegraphics which EPS picture was left out. TeX puts a box there and often writes nothing about it.
 * `read` are the files TeX read, or null where it had a program to convert them, because then it reports what went wrong.
 */
export function epsLeftOut(
  entries: LogEntry[],
  no: { why: string; todo: string },
  files: string[],
  read: string[] | null,
  text: (file: string) => string | null,
): LogEntry[] {
  const eps = files.filter((f) => /\.eps$/i.test(f));
  if (!eps.length) return entries;
  const find = (name: string) => {
    const clean = name
      .trim()
      .replace(/^\.\//, '')
      .replace(/\.eps$/i, '');
    return eps.find((f) => f.slice(0, -4) === clean) ?? eps.find((f) => f.slice(0, -4).endsWith(`/${clean}`));
  };
  const about = (file: string) => ({
    severity: 'error' as const,
    message: `The picture ${file} is not in the PDF, because ${no.why}.`,
    context: '',
    hint: no.todo,
  });
  const said = new Set<string>();
  const out = entries.map((e) => {
    const name = e.severity === 'error' && /File [`']([^']+?)(?:-eps-converted-to\.pdf)?' not found/.exec(e.message)?.[1];
    const file = name && !/\.(?!eps$)\w+$/i.test(name) && find(name);
    if (!file) return e;
    said.add(`${e.file} ${e.line}`);
    return { ...e, ...about(file) };
  });
  if (!read) return out;
  const left = new Set(read.filter((f) => eps.includes(f)));
  const texts = read.filter((f) => /\.(tex|ltx|tikz)$/i.test(f)).map((f) => ({ file: f, code: mask(text(f) ?? '') }));
  // Someone who asked for boxes in place of all pictures knows.
  if (texts.some((t) => /\\(?:documentclass|usepackage)\s*\[[^\]]*\bdraft\b[^\]]*\]\s*\{(?!microtype|showlabels)[^}]*\}/.test(t.code))) return out;
  const placed = new Set<string>();
  for (const { file, code } of texts)
    for (const m of code.matchAll(/\\(?:includegraphics\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^}]+)\}|e?psfig\s*\{[^}]*?\b(?:file|figure)\s*=\s*([^,}]+))/g)) {
      const name = m[1] ?? m[2];
      const picture = /\.(?!eps\s*$)\w+\s*$/i.test(name) ? undefined : find(name);
      if (!picture || !left.has(picture)) continue;
      placed.add(picture);
      const line = code.slice(0, m.index).split('\n').length;
      if (!said.has(`${file} ${line}`)) out.push({ ...about(picture), file, line });
    }
  for (const f of left) if (!placed.has(f)) out.push({ ...about(f), file: null, line: null });
  return out;
}

const UNRESOLVED = /\bcitation .*undefined|undefined (references|citations)|empty bibliography|\(re\)run (biber|bibtex)/i;
/** Whether the list of references is missing, or some of what the text cites. */
export const lacksReferences = (log: string) => /Citation .*undefined|undefined citations|Empty bibliography/i.test(log);
/** One error in the place of a warning for each citation, when the program that makes the list of references is not there. */
export function noReferences(entries: LogEntry[], file: string, message: string, hint: string): LogEntry[] {
  return [{ severity: 'error', message, file, line: null, context: '', hint }, ...entries.filter((e) => e.severity === 'error' || !UNRESOLVED.test(e.message))];
}

/** Whether another run would print other numbers. Packages also ask for one because of contents and bookmarks. */
export const numbersMoved = (log: string) => /(Label|Citation)\(s\) may have changed|Table widths have changed/.test(log);

/** Reads BibTeX (.blg) or Biber logs. */
export function parseBibLog(log: string, kind: 'bibtex' | 'biber'): LogEntry[] {
  const out: LogEntry[] = [];
  for (const line of log.split(/\r?\n/)) {
    if (kind === 'biber') {
      const m = /^\[\d+\]\s+\S+\s+>\s+(ERROR|WARN)\s+-\s+(.*)$/.exec(line);
      if (m) out.push({ severity: m[1] === 'ERROR' ? 'error' : 'warning', message: `Biber: ${m[2]}`, file: null, line: null, context: '' });
    } else {
      let m = /^Warning--(.*)$/.exec(line);
      if (m) {
        out.push({ severity: 'warning', message: `BibTeX: ${m[1]}`, file: null, line: null, context: '' });
        continue;
      }
      m = /^(I couldn't open .*|I found no .*|Repeated entry.*|.*---line (\d+) of file (.*))$/.exec(line);
      if (m) out.push({ severity: 'error', message: `BibTeX: ${m[1]}`, file: m[3] ?? null, line: m[2] ? Number(m[2]) : null, context: '' });
    }
  }
  return out;
}
