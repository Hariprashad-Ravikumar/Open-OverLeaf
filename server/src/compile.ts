import { isUtf8 } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { textOf } from '../../shared/encoding.js';
import { epsLeftOut, lacksReferences, markLoads, NO_EPS, noReferences, numbersMoved, parseBibLog, parseTexLog, type LogEntry } from '../../shared/logparser.js';
import { settlePlaces } from '../../shared/logplaces.js';
import { joinAux } from '../../shared/outline.js';
import { chapterOf, NO_PICTURES } from '../../shared/project.js';
import { rmrf, walk, writeFileAtomic } from './fsutil.js';
import { endTree, sandboxed, spawnTex, texEnv, type Access } from './sandbox.js';
import { dropFormat, FROM_FORMAT, formatEnv, prepareFormat, readyFormat } from './preamble.js';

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
  /** Set only the chapter this file belongs to. The folder keeps that preview apart from the full document. */
  only?: { file: string; dir: string };
  /** Empty boxes in place of the pictures, in a folder of its own like a chapter. */
  draft?: { dir: string };
  /** LuaLaTeX can read any file unless the sandbox stops it, so servers with several accounts need one. */
  allowUnsandboxedLua?: boolean;
  /** For a folder that is used once: skips the work that only makes later compiles faster. */
  once?: boolean;
  /** A PDF is ready to look at while later runs still settle references. */
  onPartial?: (buildId: string) => void;
}

export interface CompileResult {
  /** Work that continues after the PDF is ready; the next compile waits for it. */
  after?: Promise<void>;
  /** Set when this is one chapter, not the document. */
  part?: string | null;
  /** The pictures were left out. */
  draft?: boolean;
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

/** Whether a program can be started by its name. */
export const installed = (cmd: string) =>
  (process.env.PATH ?? '').split(path.delimiter).some((dir) => ['', '.exe', '.bat', '.cmd'].some((ext) => dir && fs.existsSync(path.join(dir, cmd + ext))));

/** Programs that a compile can do without until a paper needs them. */
const HELPERS = {
  biber: 'the list of references of papers that use biblatex',
  bibtex: 'the list of references of papers that use BibTeX',
  makeindex: 'indexes, glossaries and lists of symbols',
  latexdiff: 'the PDF with marked changes between two versions',
  pandoc: 'opening and saving Word files',
  pdftotext: 'exact marks in the PDF with the comments, and the check of fonts and pictures',
  gs: 'pictures in EPS files',
};

/** Finds the TeX tools once, so the UI can say what is missing. */
export async function detectTex(): Promise<{
  latexmk: boolean;
  synctex: boolean;
  engines: Record<Engine, boolean>;
  version: string | null;
  missing: { name: string; for: string }[];
}> {
  const has = (cmd: string, args: string[] = ['--version']) =>
    new Promise<string | null>((resolve) => {
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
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
  // TeX Live for Windows brings a program of the same name from Xpdf, which can't say where the words are.
  const otherPdftotext = installed('pdftotext') && !/poppler/i.test(spawnSync('pdftotext', ['-v'], { encoding: 'utf8', windowsHide: true }).stderr ?? '');
  return {
    latexmk: !!latexmk,
    synctex: synctex !== null,
    engines: { pdflatex: !!pdflatex, xelatex: !!xelatex, lualatex: !!lualatex },
    version: pdflatex?.split('\n')[0] ?? null,
    missing: Object.entries(HELPERS).flatMap(([name, what]) => (installed(name) && !(name === 'pdftotext' && otherPdftotext) ? [] : [{ name, for: what }])),
  };
}

/** Files of the project that TeX read, from the list it writes while it runs. */
export function filesRead(projectDir: string, buildDir: string, mainFile: string): string[] {
  let fls = '';
  try {
    fls = fs.readFileSync(path.join(buildDir, `${outputBase(mainFile)}.fls`), 'utf8');
  } catch {
    return [];
  }
  const out = new Set<string>();
  const add = (name: string) => {
    const rel = path.relative(projectDir, path.resolve(projectDir, name));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) out.add(rel.split(path.sep).join('/'));
  };
  for (const m of fls.matchAll(/^INPUT (.*)$/gm)) add(m[1]);
  // Of an EPS picture TeX reads only what it was converted to.
  for (const m of readLog(buildDir, outputBase(mainFile)).matchAll(/^Package epstopdf Info: Source file: <(.*)>$/gm)) {
    const name = [path.posix.join(path.posix.dirname(mainFile), m[1]), m[1]].find((f) => fs.existsSync(path.join(projectDir, f)));
    if (name) add(name);
  }
  return [...out];
}

/** Where finished PDFs are kept for viewers, so nobody downloads one that TeX is still writing. */
export const servedDir = (buildDir: string) => path.join(buildDir, 'served');

/** What a finished PDF was made from. It lets comments find their words after the source has moved on. */
export interface Made {
  id: string;
  texts: Record<string, string>;
  aux: string[];
  /** The lists of references, as BibTeX or Biber left them. Compiles from before 0.3 don't have them. */
  bbl?: Record<string, string>;
}
export const madeFile = (buildDir: string, mainFile: string) => path.join(servedDir(buildDir), `${outputBase(mainFile)}.made.json`);

/** The TeX files as they are now. What didn't change since `last` isn't read again. */
function textsOf(projectDir: string, last?: Texts): Texts {
  const out: Texts = new Map();
  for (const e of walk(projectDir)) {
    if (e.type !== 'file' || !/\.(tex|ltx)$/i.test(e.path) || e.size >= 5_000_000) continue;
    const known = last?.get(e.path);
    const stamp = `${e.size} ${e.mtime}`;
    out.set(e.path, known?.stamp === stamp ? known : { stamp, text: textOf(fs.readFileSync(path.join(projectDir, e.path))) });
  }
  return out;
}
type Texts = Map<string, { stamp: string; text: string }>;

/**
 * Copies a file that TeX may be writing, and answers whether all of it came along, down to its `end`. It reads no more
 * than was there at the start: Node's own copying waits for good when a file gets shorter on the way.
 */
async function copyWhole(from: string, to: string, end = ''): Promise<boolean> {
  const source = await fs.promises.open(from).catch(() => null);
  if (!source) return false;
  const target = await fs.promises.open(to, 'w+');
  try {
    const { size, mtimeMs } = await source.stat();
    const part = Buffer.allocUnsafe(1 << 20);
    for (let at = 0; at < size;) {
      const { bytesRead } = await source.read(part, 0, Math.min(part.length, size - at), at);
      if (!bytesRead) return false;
      await target.writeFile(part.subarray(0, bytesRead));
      at += bytesRead;
    }
    const now = await source.stat();
    if (now.size !== size || now.mtimeMs !== mtimeMs) return false;
    const { bytesRead } = await target.read(part, 0, 1024, Math.max(0, size - 1024));
    return part.subarray(0, bytesRead).includes(end);
  } finally {
    await source.close();
    await target.close();
  }
}

/** Puts a finished PDF where people look at it. Answers false, and changes nothing, when TeX is not done with it. */
async function serve(buildDir: string, base: string, made?: { id: string; texts: Texts }): Promise<boolean> {
  const dir = servedDir(buildDir);
  fs.mkdirSync(dir, { recursive: true });
  // The next run writes these again, so they are read before the first wait.
  const aux = made && auxOf(buildDir, base);
  const bbl = made && bblOf(buildDir);
  const copies = ['pdf', 'synctex.gz'].map((ext) => ({ from: path.join(buildDir, `${base}.${ext}`), to: path.join(dir, `${base}.${ext}`) }));
  try {
    const [pdf, sync] = await Promise.all(copies.map((c, i) => copyWhole(c.from, `${c.to}.tmp`, i ? '' : '%%EOF')));
    if (!pdf) return false;
    fs.renameSync(`${copies[0].to}.tmp`, copies[0].to);
    if (sync) fs.renameSync(`${copies[1].to}.tmp`, copies[1].to);
    if (made) {
      const texts = Object.fromEntries([...made.texts].map(([rel, t]) => [rel, t.text]));
      writeFileAtomic(path.join(dir, `${base}.made.json`), JSON.stringify({ id: made.id, texts, aux: [aux!], bbl } satisfies Made));
    }
    return true;
  } finally {
    for (const c of copies) fs.rmSync(`${c.to}.tmp`, { force: true });
  }
}

/** The .bbl files of a compile. A paper with a list for each chapter has several. */
function bblOf(buildDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of fs.readdirSync(buildDir)) {
    const st = name.endsWith('.bbl') ? fs.lstatSync(path.join(buildDir, name), { throwIfNoEntry: false }) : undefined;
    if (!st?.isFile() || st.size > 5_000_000 || Object.keys(out).length >= 100) continue;
    out[name] = textOf(fs.readFileSync(path.join(buildDir, name)));
  }
  return out;
}

/** What the .aux files say, those of the chapters included. */
const auxOf = (buildDir: string, base: string) =>
  joinAux(`${base}.aux`, (name) => {
    const file = path.resolve(buildDir, name);
    try {
      if (!file.startsWith(path.resolve(buildDir) + path.sep)) return null;
      const bytes = fs.readFileSync(file);
      return bytes.toString(isUtf8(bytes) ? 'utf8' : 'latin1');
    } catch {
      return null;
    }
  });

// Glossaries, acronyms and nomenclature need makeindex with their own style file. latexmk leaves that to a setup file.
const LATEXMK_RC = String.raw`
sub ool_index {
  my ($base, $from, $to, $log, $style) = @_;
  my ($name, $dir) = fileparse($base);
  my $back = getcwd();
  chdir $dir or return 1;
  # makeindex refuses its own installed style files in paranoid mode. The names here are fixed, so this is safe.
  local $ENV{openin_any} = 'r';
  my $code = system('makeindex', '-s', $style eq '' ? "$name.ist" : $style, '-t', "$name.$log", '-o', "$name.$to", "$name.$from");
  chdir $back;
  return $code ? 1 : 0;
}
use File::Basename;
use Cwd;
add_cus_dep('glo', 'gls', 0, 'ool_glo'); sub ool_glo { ool_index($_[0], 'glo', 'gls', 'glg', '') }
add_cus_dep('acn', 'acr', 0, 'ool_acn'); sub ool_acn { ool_index($_[0], 'acn', 'acr', 'alg', '') }
add_cus_dep('nlo', 'nls', 0, 'ool_nlo'); sub ool_nlo { ool_index($_[0], 'nlo', 'nls', 'nlg', 'nomencl.ist') }
push @generated_exts, 'glo', 'gls', 'glg', 'acn', 'acr', 'alg', 'nlo', 'nls', 'nlg', 'ist';
`;

/** Kept beside the build folders, where no document can write. */
function rcFile(buildDir: string): string {
  const file = path.join(path.dirname(buildDir), '.latexmkrc');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== LATEXMK_RC) fs.writeFileSync(file, LATEXMK_RC);
  return file;
}

/**
 * What TeX runs to convert an EPS picture, in the place of TeX Live's program of the same name. That one writes next to
 * the picture, and a compile may not write there. It takes one picture of the project, and Ghostscript gets no other words
 * of a document than its name.
 */
const REPSTOPDF = String.raw`#!/usr/bin/env perl
use strict;
use File::Basename;
use File::Path 'make_path';
my ($out, $in) = join(' ', @ARGV) =~ m{^--outfile=(.+?\.pdf) (.+\.eps)$}i or die "repstopdf: this converts one EPS picture\n";
for ($out, $in) { die "repstopdf: not in this project: $_\n" if m{(^|/)\.\.(/|$)|^[/~|%-]|[\x00-\x1f]} }
my ($from) = grep { -f } map { "$_/$in" } $ENV{OOL_MAIN_DIR}, '.';
die "repstopdf: there is no $in\n" unless defined $from;
my $to = "$ENV{OOL_PICTURES}/$out";
make_path(dirname($to));
# Ghostscript looks for the size at the start of the file, and some programs write it at the end.
if (open(my $f, '<:raw', $from)) {
  local $/;
  my $text = <$f>;
  my @size = $text =~ /%%BoundingBox:[ \t]*((?:-?[\d.]+[ \t]+){3}-?[\d.]+)/g;
  if ($text !~ /^\xC5/ && @size && $text =~ s/(%%BoundingBox:[ \t]*)\(atend\)/$1$size[-1]/) {
    $from = "$ENV{TMPDIR}/picture.eps";
    open(my $g, '>:raw', $from) or die "repstopdf: $!\n";
    print $g $text;
    close $g;
  }
}
(my $name = $to) =~ s/%/%%/g;
my $bad = system { 'gs' } 'gs', qw(-q -dSAFER -dNOPAUSE -dBATCH -dEPSCrop -sDEVICE=pdfwrite -dCompatibilityLevel=1.5 -dAutoRotatePages=/None), "-sOutputFile=$name", $from;
unlink $to if $bad;
exit($bad ? 1 : 0);
`;

/** The folder of the programs that documents may start, beside the build folders, where no document can write. */
function programs(buildDir: string): string {
  const dir = path.join(path.dirname(buildDir), '.programs');
  const file = path.join(dir, 'repstopdf');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== REPSTOPDF) {
    writeFileAtomic(file, REPSTOPDF);
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

/** Pictures converted from an older file are thrown away. Answers whether there is work that latexmk can't see. */
function freshPictures(dir: string, sources: { mtime: number }[], log: string): boolean {
  const newest = Math.max(...sources.map((e) => e.mtime));
  const at = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const stamp = path.join(dir, '.since');
  if (at(stamp) <= newest) {
    rmrf(dir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stamp, '');
    return true;
  }
  return at(log) <= newest;
}

const AUX = /\.(aux|toc|lof|lot|loa|lol|out|bbl|ind|gls|acr|nlo|nls|thm)$/;

/**
 * TeX runs in the project's top folder. When the main document sits in a subfolder, its \input, figures, classes and
 * bibliographies are looked up next to it first, as they are when someone compiles in that folder, and then from the top.
 */
function searchPaths(projectDir: string, mainFile: string, pictures: string[]): Record<string, string> {
  const dir = path.posix.dirname(mainFile);
  const list = (name: string, dirs: string[]) => [...dirs, process.env[name] ?? ''].join(path.delimiter);
  // Relative, because paranoid mode refuses absolute paths. BibTeX and Biber can run from the build folder, so they get both.
  if (dir === '.') return pictures.length ? { TEXINPUTS: list('TEXINPUTS', ['.', ...pictures]) } : {};
  const tex = [dir, '.'];
  const bib = [...tex, path.join(projectDir, dir), projectDir];
  return { TEXINPUTS: list('TEXINPUTS', [...tex, ...pictures]), BIBINPUTS: list('BIBINPUTS', bib), BSTINPUTS: list('BSTINPUTS', bib) };
}

/** Folders as the system writes them and as TeX does, which has only forward slashes on Windows too. */
const bothWays = (dirs: string[]) => [...new Set(dirs.flatMap((d) => [d, d.split(path.sep).join('/')]))];

const reader = (projectDir: string) => (rel: string) => {
  try {
    return fs.readFileSync(path.join(projectDir, rel), 'utf8');
  } catch {
    return null;
  }
};

const usesMinted = (projectDir: string) =>
  walk(projectDir).some(
    (e) =>
      e.type === 'file' &&
      /\.(tex|ltx|sty|cls)$/i.test(e.path) &&
      e.size < 5_000_000 &&
      /\\(usepackage|RequirePackage)[^\n]*\bminted\b/.test(fs.readFileSync(path.join(projectDir, e.path), 'latin1')),
  );

function problem(message: string, hint: string): CompileResult {
  return {
    status: 'error',
    buildId: Date.now().toString(36),
    durationMs: 0,
    pdf: false,
    entries: [{ severity: 'error', message, file: null, line: null, context: '', hint }],
    log: '',
    output: '',
  };
}

export async function compile(opts: CompileOptions, signal?: AbortSignal): Promise<CompileResult> {
  const started = Date.now();
  const buildId = `${started.toString(36)}`;
  if (opts.engine === 'lualatex' && !sandboxed() && !opts.allowUnsandboxedLua)
    return problem(
      'LuaLaTeX is off on this server.',
      'LuaLaTeX documents can read any file the server can. Open-OverLeaf isolates compiles with Landlock on Linux 5.13 or newer, and that did not work here. Use XeLaTeX instead, or ask the admin about OPEN_OVERLEAF_SANDBOX in the README.',
    );
  const base = outputBase(opts.mainFile);
  const only = opts.only ? chapterOf(opts.mainFile, opts.only.file, reader(opts.projectDir)) : null;
  if (opts.only && !only)
    return problem(
      `${opts.only.file} is not a chapter of ${opts.mainFile}.`,
      'Compiling one chapter works for files that the main document brings in with \\include. Open one of those, or switch back to the whole document.',
    );
  const outDir = opts.only?.dir ?? opts.draft?.dir ?? opts.buildDir;
  // What TeX reads. People type on while it works, and latexmk takes that along in the next run.
  let texts = opts.only || opts.draft || opts.once ? null : textsOf(opts.projectDir);
  const made = (id: string) => (texts ? { id, texts } : undefined);
  fs.mkdirSync(outDir, { recursive: true });
  // \include{chapters/x} writes chapters/x.aux into the output folder; make the folders exist.
  const mainDir = path.posix.dirname(opts.mainFile);
  const files = walk(opts.projectDir);
  for (const e of files) {
    if (e.type !== 'dir') continue;
    fs.mkdirSync(path.join(outDir, e.path), { recursive: true });
    if (e.path.startsWith(`${mainDir}/`)) fs.mkdirSync(path.join(outDir, e.path.slice(mainDir.length + 1)), { recursive: true });
  }
  const tmp = path.join(outDir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });

  // minted 3 has a program that is made for this: TeX runs it by its name alone, without a shell to add anything to it.
  const listings = !opts.shellEscape && sandboxed() && installed('latexminted') && usesMinted(opts.projectDir);
  // XeLaTeX calls Ghostscript by itself, when the pages are done.
  const eps = files.filter((e) => e.type === 'file' && /\.eps$/i.test(e.path));
  const noEps = !installed('gs') ? NO_EPS.missing : opts.engine === 'xelatex' || opts.shellEscape || sandboxed() ? null : NO_EPS.apart;
  const convert = eps.length > 0 && !noEps && opts.engine !== 'xelatex' && !opts.shellEscape;
  const pictures = path.join(opts.buildDir, 'pictures');
  const again = convert && freshPictures(pictures, eps, path.join(outDir, `${base}.log`));
  const allowed = [...(listings ? ['latexminted'] : []), ...(convert ? ['repstopdf'] : [])];
  const bin = convert ? programs(opts.buildDir) : null;
  const env = texEnv({
    ...(allowed.length ? { shell_escape_commands: allowed.join(',') } : {}),
    ...(bin && { PATH: `${bin}${path.delimiter}${process.env.PATH}`, OOL_PICTURES: pictures, OOL_MAIN_DIR: mainDir }),
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    openout_any: 'p',
    // Paranoid mode: documents can't read or write files by absolute path or with '..'.
    // Newer LuaLaTeX versions can't start that way. There the sandbox alone keeps other files out, unless the admin allowed it without one.
    openin_any: opts.engine === 'lualatex' ? 'a' : 'p',
    TEXMFOUTPUT: outDir,
    TMPDIR: tmp,
    ...formatEnv(opts.buildDir),
    ...searchPaths(opts.projectDir, opts.mainFile, convert ? [pictures] : []),
    ...(sandboxed() ? { TEXMFVAR: path.join(opts.buildDir, 'texmf-var'), TEXMFCACHE: path.join(opts.buildDir, 'texmf-var') } : {}),
  });
  const rc = rcFile(opts.buildDir);
  const access: Access = { read: [opts.projectDir, rc, ...(bin ? [bin] : [])], write: [opts.buildDir] };
  let timedOut = false;
  let stopped = false;
  const deadline = started + opts.timeoutSec * 1000;
  const run = (cmd: string, args: string[], onOut?: (s: string) => void) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      if (stopped || timedOut || signal?.aborted) return resolve({ code: 1, out: '' });
      const child = spawnTex(cmd, args, access, { cwd: opts.projectDir, env, signal });
      let buf = '';
      const add = (d: Buffer) => {
        if (buf.length < 400_000) buf += d.toString('utf8');
        onOut?.(d.toString('utf8'));
      };
      child.stdout!.on('data', add);
      child.stderr!.on('data', add);
      const onAbort = () => void (stopped = true);
      const timer = setTimeout(
        () => {
          timedOut = true;
          endTree(child);
        },
        Math.max(1, deadline - Date.now()),
      );
      signal?.addEventListener('abort', onAbort, { once: true });
      const finish = (code: number) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ code, out: buf });
      };
      child.on('error', (e) => {
        buf += `Could not start ${cmd}: ${e.message}\n`;
        finish(127);
      });
      child.on('close', (code) => {
        if (code === 127 || /not found|sandbox: latexmk/.test(buf.slice(0, 300))) buf = `Could not start ${cmd}\n${buf}`;
        finish(code ?? 1);
      });
    });

  const pdfPath = path.join(outDir, `${base}.pdf`);
  // A preview folder holds one thing at a time: a chapter, or a draft. Pages of another one are no stand-in when this one fails.
  const kindFile = path.join(outDir, 'kind.json');
  const kind = JSON.stringify([opts.mainFile, opts.engine, only, !!opts.draft]);
  const another = outDir !== opts.buildDir && !(fs.existsSync(kindFile) && fs.readFileSync(kindFile, 'utf8') === kind);
  if (another) {
    rmrf(servedDir(outDir));
    rmrf(pdfPath);
    fs.writeFileSync(kindFile, kind);
  }
  const pdfBefore = fs.statSync(pdfPath, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const shell = opts.shellEscape ? '-shell-escape' : allowed.length ? '-shell-restricted' : '-no-shell-escape';
  const texOpts = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', shell];
  if (opts.stopOnError) texOpts.push('-halt-on-error');
  let output = '';
  let usedFormat = false;
  /** How often TeX ran. When nothing changed, latexmk leaves it at zero. */
  let runs = only ? 1 : 0;
  let copying: Promise<unknown> = Promise.resolve();

  // Page numbers, references and citations come from the last full compile. A draft needs them only to begin with.
  if (only || (opts.draft && another))
    for (const e of walk(opts.buildDir)) {
      if (e.type !== 'file' || !AUX.test(e.path) || /^(preamble|part-|served|tmp|texmf|pictures)/.test(e.path)) continue;
      const to = path.join(outDir, e.path);
      // What the last run of this chapter wrote is newer than an older full compile.
      if (!another && (fs.statSync(to, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= e.mtime) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(opts.buildDir, e.path), to);
    }
  if (only) {
    const args = [
      ...texOpts,
      `-output-directory=${outDir}`,
      `-jobname=${base}`,
      `${opts.draft ? NO_PICTURES : ''}\\includeonly{${only}}\\input{${opts.mainFile}}`,
    ];
    for (let pass = 0; pass < 2; pass++) {
      output += (await run(opts.engine, args)).out;
      if (!numbersMoved(readLog(outDir, base))) break;
    }
  } else {
    if (opts.engine === 'lualatex' && sandboxed()) await seedLuaCache(opts, env, signal);
    // A frozen preamble has loaded graphicx already, and with it the pictures.
    const format = opts.engine === 'pdflatex' && !opts.shellEscape && !opts.draft && readyFormat(opts.projectDir, opts.buildDir, opts.mainFile);
    const latexmk = async (frozen: boolean) => {
      runs = 0;
      let early = !fs.existsSync(path.join(servedDir(opts.buildDir), `${base}.pdf`));
      const args = [
        // Project rc files can run arbitrary Perl, so they are ignored unless the admin trusts documents.
        ...(opts.shellEscape ? [] : ['-norc']),
        ...['-r', rc],
        ENGINE_FLAG[opts.engine],
        ...texOpts.map((o) => `-latexoption=${o}`),
        ...(frozen ? FROM_FORMAT.map((o) => `-latexoption=${o}`) : []),
        `-outdir=${outDir}`,
        ...(opts.stopOnError ? [] : ['-f']),
        // latexmk would take a chapter from before for the finished draft.
        ...(another || again ? ['-g'] : []),
        ...(opts.draft ? [`-usepretex=${NO_PICTURES}`] : []),
        opts.mainFile,
      ];
      const r = await run('latexmk', args, (s) => {
        const more = (s.match(/Run number \d+ of rule '(?:pdf|xe|lua)latex/g) ?? []).length;
        runs += more;
        // The first run is done and references are being settled: show the pages now.
        if (!opts.draft && runs >= 2 && (early || Date.now() - started > 4000) && opts.onPartial && fs.existsSync(pdfPath)) {
          early = false;
          const id = `${buildId}-${runs}`;
          const ready = made(id);
          copying = copying.then(async () => (await serve(opts.buildDir, base, ready)) && opts.onPartial!(id)).catch(() => {});
        }
        if (more && texts) texts = textsOf(opts.projectDir, texts);
      });
      await copying;
      return r.out;
    };
    output = await latexmk(format);
    usedFormat = format;
    if (format && !stopped && !timedOut && !/Output written on/.test(readLog(outDir, base))) {
      // Never let the shortcut be the reason a document fails.
      dropFormat(opts.buildDir);
      output = await latexmk(false);
      usedFormat = false;
    }
  }

  const log = readLog(outDir, base);
  let entries = markLoads(parseTexLog(log, opts.projectDir), reader(opts.projectDir));
  const blg = path.join(only ? opts.buildDir : outDir, `${base}.blg`);
  if (fs.existsSync(blg)) {
    const text = fs.readFileSync(blg, 'utf8');
    entries.push(...parseBibLog(text, /biber/i.test(text.slice(0, 200)) ? 'biber' : 'bibtex'));
  }
  if (lacksReferences(log)) {
    const biber = fs.existsSync(path.join(outDir, `${base}.bcf`));
    const program = biber ? 'Biber' : /^\\bibdata\{/m.test(auxOf(outDir, base)) ? 'BibTeX' : null;
    if (program && !installed(program.toLowerCase()))
      entries = noReferences(
        entries,
        opts.mainFile,
        `${program} is not installed on this server, so the list of references is missing.`,
        `Ask whoever runs the server to install ${program.toLowerCase()}.${biber ? ' Until then, \\usepackage[backend=bibtex]{biblatex} makes the list with BibTeX.' : ''}`,
      );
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

  const names = files.flatMap((e) => (e.type === 'file' ? [e.path] : []));
  const read = [...new Set([opts.mainFile, ...filesRead(opts.projectDir, outDir, opts.mainFile)])].filter((f) => names.includes(f));
  const textAt = (file: string) => {
    try {
      return textOf(fs.readFileSync(file));
    } catch {
      return null;
    }
  };
  const inProject = (f: string) => textAt(path.join(opts.projectDir, f));
  if (eps.length) {
    const told = epsLeftOut(entries, noEps ?? NO_EPS.failed, names, noEps && !opts.draft ? read : null, inProject);
    // A draft has boxes in place of all pictures, so there it is no news.
    entries = opts.draft ? entries.filter((e, i) => told[i] === e) : told;
  }
  // Where the server keeps its files is nobody's business.
  const roots = bothWays([outDir, opts.buildDir, opts.projectDir]).sort((a, b) => b.length - a.length);
  const generated = (name: string) => (/^[^/\\]+\.(bbl|vrb)$/.test(name) ? textAt(path.join(outDir, name)) : null);
  entries = settlePlaces(entries, { mainFile: opts.mainFile, files: names, read, text: inProject, made: generated, roots });
  const bare = (s: string) =>
    [...roots, ...bothWays([path.dirname(opts.buildDir)])].reduce(
      (t, r) =>
        t
          .replaceAll(`${r}/`, '')
          .replaceAll(r + path.sep, '')
          .replaceAll(r, '.'),
      s,
    );

  // When no file changed, latexmk runs nothing. The pages of the last run are then still right, if it made any.
  const pdfNow = fs.statSync(pdfPath, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  let pdf = pdfNow > 0 && (runs ? pdfNow !== pdfBefore : !stopped && !timedOut && /Output written on/.test(log));
  if (pdf) {
    const there = [path.join(servedDir(outDir), `${base}.pdf`), ...(texts ? [madeFile(opts.buildDir, opts.mainFile)] : [])];
    const fresh = there.every((f) => (fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= pdfNow);
    // One that TeX was stopped in has no end.
    if (runs || !fresh) pdf = await serve(outDir, base, made(buildId));
  }
  const pages = /Output written on .*?\((\d+) pages?/.exec(log)?.[1];
  const hasErrors = entries.some((e) => e.severity === 'error');
  let status: CompileResult['status'];
  let after: Promise<void> | undefined;
  if (timedOut) status = 'timeout';
  else if (pdf && !hasErrors) status = 'success';
  else if (pdf) status = 'failure';
  else status = 'error';
  if (status === 'error' && !entries.length && !signal?.aborted) {
    entries.push({
      severity: 'error',
      message: 'TeX stopped before it could read the document.',
      file: null,
      line: null,
      context: bare(output.trim().split('\n').slice(-25).join('\n')),
      hint: 'The lines below are the last thing it printed.',
    });
  }

  rmrf(tmp);
  if (
    status === 'success' &&
    runs &&
    !only &&
    !opts.draft &&
    !opts.once &&
    !usedFormat &&
    opts.engine === 'pdflatex' &&
    !opts.shellEscape &&
    !signal?.aborted
  ) {
    // In the background, so the person already has their PDF.
    fs.mkdirSync(tmp, { recursive: true });
    const quiet = async (cmd: string, args: string[]) => (await run(cmd, args)).code;
    after = prepareFormat(opts.projectDir, opts.buildDir, opts.mainFile, base, quiet, shell).catch((e) => console.error('[preamble]', (e as Error).message));
  }

  return {
    after,
    part: only,
    draft: !!opts.draft,
    status,
    buildId,
    durationMs: Date.now() - started,
    pdf: fs.existsSync(path.join(servedDir(outDir), `${base}.pdf`)),
    entries,
    log: bare(log.length > 2_000_000 ? log.slice(-2_000_000) : log),
    output: bare(output.slice(-50_000)),
    pages: pages ? Number(pages) : undefined,
  };
}

export function readLog(dir: string, base: string): string {
  const file = path.join(dir, `${base}.log`);
  if (!fs.existsSync(file)) return '';
  const bytes = fs.readFileSync(file);
  if (isUtf8(bytes)) return bytes.toString('utf8');

  // A legacy byte or a line break inside a character should only affect that line.
  const lines: string[] = [];
  let start = 0;
  for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
    const line = bytes.subarray(start, end);
    lines.push(line.toString(isUtf8(line) ? 'utf8' : 'latin1'));
    start = end + 1;
  }
  const last = bytes.subarray(start);
  lines.push(last.toString(isUtf8(last) ? 'utf8' : 'latin1'));
  return lines.join('\n');
}

/**
 * LuaLaTeX first builds a list of all fonts, which takes a while. It is made once with a document
 * of our own and copied into each project, so one project can't leave anything for another to load.
 */
async function seedLuaCache(opts: CompileOptions, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const own = path.join(opts.buildDir, 'texmf-var');
  if (fs.existsSync(own)) return;
  const shared = path.join(path.dirname(opts.buildDir), '.lua-fonts');
  if (!fs.existsSync(path.join(shared, 'done'))) {
    const dir = path.join(shared, 'doc');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'x.tex'), '\\documentclass{article}\\usepackage{fontspec}\\begin{document}x\\end{document}');
    await new Promise<void>((resolve) => {
      const child = spawnTex(
        'lualatex',
        ['-interaction=batchmode', '-no-shell-escape', 'x.tex'],
        { read: [], write: [shared] },
        {
          cwd: dir,
          signal,
          env: { ...env, TEXMFVAR: shared, TEXMFCACHE: shared, TEXMFOUTPUT: dir, TMPDIR: dir },
        },
      );
      child.stdout!.resume();
      child.stderr!.resume();
      child.on('error', () => resolve()).on('close', () => resolve());
    });
    rmrf(dir);
    if (signal?.aborted) return;
    fs.writeFileSync(path.join(shared, 'done'), '');
  }
  fs.cpSync(shared, own, { recursive: true });
}

function runSynctex(args: string[], cwd: string, buildDir: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawnTex('synctex', args, { read: [cwd, buildDir], write: [] }, { cwd, env: texEnv({}) });
    let out = '';
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.resume();
    const timer = setTimeout(() => endTree(child), 10_000);
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? out : null);
    });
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
  const pdf = path.join(servedDir(buildDir), `${outputBase(mainFile)}.pdf`);
  const out = await runSynctex(['view', '-i', `${line}:${column}:${path.join(projectDir, file)}`, '-o', pdf], projectDir, buildDir);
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
  const pdf = path.join(servedDir(buildDir), `${outputBase(mainFile)}.pdf`);
  const out = await runSynctex(['edit', '-o', `${page}:${x}:${y}:${pdf}`], projectDir, buildDir);
  if (!out) return null;
  const input = /^Input:(.*)$/m.exec(out)?.[1];
  const line = /^Line:(\d+)$/m.exec(out)?.[1];
  if (!input || !line) return null;
  // TeX writes where the folder really is, which is another name when somebody reaches it through a link.
  const at = path.resolve(projectDir, input);
  const root = [projectDir, fs.realpathSync(projectDir)].map((d) => path.resolve(d) + path.sep).find((d) => at.startsWith(d));
  if (!root) return null;
  const rel = at.slice(root.length).split(path.sep).join('/');
  return { file: rel, line: Number(line) };
}
