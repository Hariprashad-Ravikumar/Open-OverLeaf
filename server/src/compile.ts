import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseBibLog, parseTexLog, type LogEntry } from './logparser.js';
import { walk } from './fsutil.js';

export type Engine = 'pdflatex' | 'xelatex' | 'lualatex';
export const ENGINES: Engine[] = ['pdflatex', 'xelatex', 'lualatex'];

export interface CompileOptions {
  projectDir: string;
  buildDir: string;
  mainFile: string;
  engine: Engine;
  timeoutSec: number;
  shellEscape: boolean;
  /** Stop at the first error instead of pushing on to a PDF. */
  stopOnError?: boolean;
}

export interface CompileResult {
  status: 'success' | 'failure' | 'timeout' | 'error';
  buildId: string;
  durationMs: number;
  pdf: boolean;
  entries: LogEntry[];
  /** Raw TeX log, cut to a sane size. */
  log: string;
  /** latexmk console output, for problems outside TeX. */
  output: string;
  pages?: number;
}

const ENGINE_FLAG: Record<Engine, string> = { pdflatex: '-pdf', xelatex: '-pdfxe', lualatex: '-pdflua' };

export function outputBase(mainFile: string): string {
  return path.basename(mainFile).replace(/\.(tex|ltx)$/i, '');
}

/** Finds the TeX tools once, so the UI can say what is missing. */
export async function detectTex(): Promise<{ latexmk: boolean; synctex: boolean; engines: Record<Engine, boolean>; version: string | null }> {
  const has = (cmd: string, args: string[] = ['--version']) =>
    new Promise<string | null>((resolve) => {
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('error', () => resolve(null));
      child.on('close', (code) => resolve(code === 0 ? out : null));
    });
  const [latexmk, synctex, pdflatex, xelatex, lualatex] = await Promise.all([
    has('latexmk', ['-v']),
    has('synctex', ['help', 'view']),
    has('pdflatex'),
    has('xelatex'),
    has('lualatex'),
  ]);
  return {
    latexmk: !!latexmk,
    synctex: synctex !== null,
    engines: { pdflatex: !!pdflatex, xelatex: !!xelatex, lualatex: !!lualatex },
    version: pdflatex?.split('\n')[0] ?? null,
  };
}

export async function compile(opts: CompileOptions, signal?: AbortSignal): Promise<CompileResult> {
  const started = Date.now();
  const buildId = `${started.toString(36)}`;
  fs.mkdirSync(opts.buildDir, { recursive: true });
  // \include{chapters/x} writes chapters/x.aux into the output folder; make the folders exist.
  for (const e of walk(opts.projectDir)) if (e.type === 'dir') fs.mkdirSync(path.join(opts.buildDir, e.path), { recursive: true });

  const base = outputBase(opts.mainFile);
  const pdfPath = path.join(opts.buildDir, `${base}.pdf`);
  const prevPdfMtime = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).mtimeMs : 0;

  const texOpts = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', opts.shellEscape ? '-shell-escape' : '-no-shell-escape'];
  if (opts.stopOnError) texOpts.push('-halt-on-error');
  const args = [
    // Project rc files can run arbitrary Perl, so they are ignored unless the admin trusts documents.
    ...(opts.shellEscape ? [] : ['-norc']),
    ENGINE_FLAG[opts.engine],
    ...texOpts.map((o) => `-latexoption=${o}`),
    `-outdir=${opts.buildDir}`,
    ...(opts.stopOnError ? [] : ['-f']),
    '-g',
    opts.mainFile,
  ];

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    openout_any: 'p',
    // Paranoid mode: documents can't read or write files by absolute path or with '..'.
    openin_any: 'p',
    TEXMFOUTPUT: opts.buildDir,
  };

  let timedOut = false;
  const output = await new Promise<string>((resolve) => {
    const child = spawn('latexmk', args, { cwd: opts.projectDir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    const add = (d: Buffer) => {
      if (buf.length < 400_000) buf += d.toString('utf8');
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutSec * 1000);
    signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve(`Could not start latexmk: ${e.message}\n`);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(buf);
    });
  });

  const logPath = path.join(opts.buildDir, `${base}.log`);
  const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'latin1') : '';
  const entries = parseTexLog(log, opts.projectDir);
  const blg = path.join(opts.buildDir, `${base}.blg`);
  if (fs.existsSync(blg)) {
    const text = fs.readFileSync(blg, 'utf8');
    entries.push(...parseBibLog(text, /biber/i.test(text.slice(0, 200)) ? 'biber' : 'bibtex'));
  }
  if (/Could not start latexmk/.test(output)) {
    entries.unshift({
      severity: 'error',
      message: 'latexmk is not installed or not on PATH.',
      file: null,
      line: null,
      context: output,
      hint: 'Install TeX Live (or MiKTeX) with latexmk, or run Open-OverLeaf with Docker, which includes TeX Live.',
    });
  }

  const pdfNow = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).mtimeMs : 0;
  const pdf = pdfNow > 0 && pdfNow >= prevPdfMtime && pdfNow >= started - 1000;
  const pages = /Output written on .*?\((\d+) pages?/.exec(log)?.[1];
  const hasErrors = entries.some((e) => e.severity === 'error');
  let status: CompileResult['status'];
  if (timedOut) status = 'timeout';
  else if (pdf && !hasErrors) status = 'success';
  else if (pdf) status = 'failure';
  else status = 'error';

  return {
    status,
    buildId,
    durationMs: Date.now() - started,
    pdf: pdfNow > 0,
    entries,
    log: log.length > 2_000_000 ? log.slice(-2_000_000) : log,
    output: output.slice(-50_000),
    pages: pages ? Number(pages) : undefined,
  };
}

function runSynctex(args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('synctex', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? out : null));
  });
}

export interface PdfBox {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

/** Source position -> boxes in the PDF. */
export async function synctexForward(projectDir: string, buildDir: string, mainFile: string, file: string, line: number, column = 0): Promise<PdfBox[]> {
  const pdf = path.join(buildDir, `${outputBase(mainFile)}.pdf`);
  const out = await runSynctex(['view', '-i', `${line}:${column}:${path.join(projectDir, file)}`, '-o', pdf, '-d', buildDir], projectDir);
  if (!out) return [];
  const boxes: PdfBox[] = [];
  let cur: Partial<PdfBox> = {};
  for (const l of out.split('\n')) {
    const [k, v] = l.split(':');
    if (k === 'Page') {
      if (cur.page) boxes.push(cur as PdfBox);
      cur = { page: Number(v) };
    } else if (k === 'h') cur.h = Number(v);
    else if (k === 'v') cur.v = Number(v);
    else if (k === 'W') cur.width = Number(v);
    else if (k === 'H') cur.height = Number(v);
  }
  if (cur.page) boxes.push(cur as PdfBox);
  return boxes.filter((b) => Number.isFinite(b.h) && Number.isFinite(b.v));
}

/** PDF position -> source file and line. */
export async function synctexBackward(
  projectDir: string,
  buildDir: string,
  mainFile: string,
  page: number,
  x: number,
  y: number,
): Promise<{ file: string; line: number } | null> {
  const pdf = path.join(buildDir, `${outputBase(mainFile)}.pdf`);
  const out = await runSynctex(['edit', '-o', `${page}:${x}:${y}:${pdf}`, '-d', buildDir], projectDir);
  if (!out) return null;
  const input = /^Input:(.*)$/m.exec(out)?.[1];
  const line = /^Line:(\d+)$/m.exec(out)?.[1];
  if (!input || !line) return null;
  let rel = path.resolve(projectDir, input);
  const root = path.resolve(projectDir) + path.sep;
  if (!rel.startsWith(root)) return null;
  rel = rel.slice(root.length).split(path.sep).join('/');
  return { file: rel, line: Number(line) };
}
