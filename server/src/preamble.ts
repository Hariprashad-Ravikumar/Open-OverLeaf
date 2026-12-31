import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { walk, rmrf } from './fsutil.js';

/**
 * A paper's preamble often takes as long to load as its text takes to set. This keeps the loaded
 * preamble as a TeX format file and starts from there on the next compile.
 *
 * Some packages can't be frozen like that, so a format is used only after a test: one run with
 * it must give the same pages, cross-reference files, fonts and warnings as the normal run.
 */
export type RunTex = (cmd: string, args: string[]) => Promise<number>;

interface State {
  key: string;
  ok: boolean;
  /** Files of the project that the preamble read, and their hashes. */
  deps: Record<string, string>;
}

const NAME = 'ool-pre';
const sha = (b: Buffer | string) => crypto.createHash('sha1').update(b).digest('hex');
const dirOf = (buildDir: string) => path.join(buildDir, 'preamble');

function preambleOf(projectDir: string, mainFile: string): string | null {
  const src = fs.readFileSync(path.join(projectDir, mainFile), 'utf8');
  const at = src.indexOf('\\begin{document}');
  // Files opened in the preamble (an index, a glossary) would be missing from the later run.
  if (at < 0 || !/\\documentclass/.test(src.slice(0, at)) || /\\(openout|write18|makeindex|makeglossar|tikzexternalize|endofdump)/.test(src.slice(0, at)))
    return null;
  return src.slice(0, at);
}

function readState(buildDir: string): State | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dirOf(buildDir), 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

const same = (projectDir: string, s: State, preamble: string) =>
  s.key === sha(preamble) &&
  Object.entries(s.deps).every(([rel, h]) => {
    try {
      return sha(fs.readFileSync(path.join(projectDir, rel))) === h;
    } catch {
      return false;
    }
  });

/** Flags that start TeX from the frozen preamble. TeX finds it through TEXFORMATS. */
export const FROM_FORMAT = [`-fmt=${NAME}`, '-progname=pdflatex'];
export const formatEnv = (buildDir: string) => ({ TEXFORMATS: `${dirOf(buildDir)}${path.delimiter}` });

/** Whether there is a tested format for this preamble. */
export function readyFormat(projectDir: string, buildDir: string, mainFile: string): boolean {
  const s = readState(buildDir);
  const preamble = s?.ok ? preambleOf(projectDir, mainFile) : null;
  return !!s && !!preamble && same(projectDir, s, preamble);
}

export function dropFormat(buildDir: string) {
  const s = readState(buildDir);
  if (s) fs.writeFileSync(path.join(dirOf(buildDir), 'state.json'), JSON.stringify({ ...s, ok: false }));
}

/** What a run produced, without times and paths. */
function fingerprint(dir: string, base: string): string {
  const read = (ext: string) => {
    try {
      return fs.readFileSync(path.join(dir, `${base}.${ext}`), 'latin1');
    } catch {
      return '';
    }
  };
  const log = read('log');
  const outputs = [...new Set([...read('fls').matchAll(/^OUTPUT (.*)$/gm)].map((m) => path.basename(m[1])))].filter((f) => !f.endsWith('.fls')).sort();
  const pages = /Output written on .*?\((\d+) pages?/.exec(log)?.[1];
  const fonts = [...new Set([...log.matchAll(/([\w-]+\.pf[ab])>/g)].map((m) => m[1]))].sort();
  const warnings = [...log.matchAll(/^(?:LaTeX|Package|Class) .*Warning:.*$|^(?:Over|Under)full .*$|^.*:\d+: .*$/gm)].map((m) => m[0].replace(/^.*\//, ''));
  // Warnings about the preamble itself only appear when it is loaded, so count those after the document starts.
  const inText = warnings.filter((w) => /input line|at lines|on page|:\d+:/.test(w));
  const aux = walk(dir)
    .filter((e) => e.type === 'file' && /\.(aux|toc|lof|lot|out|bcf)$/.test(e.path) && !/^(preamble|part-)/.test(e.path))
    .map((e) => `${e.path} ${sha(fs.readFileSync(path.join(dir, e.path)))}`);
  return JSON.stringify([outputs, pages, fonts, inText, aux]);
}

/** After a normal compile: freezes the preamble and checks it, unless that was already done. */
export async function prepareFormat(
  projectDir: string,
  buildDir: string,
  mainFile: string,
  base: string,
  run: RunTex,
  shell = '-no-shell-escape',
): Promise<void> {
  const preamble = preambleOf(projectDir, mainFile);
  if (!preamble) return;
  const old = readState(buildDir);
  if (old && same(projectDir, old, preamble)) return;
  const dir = dirOf(buildDir);
  const check = path.join(dir, 'check');
  rmrf(dir);
  fs.mkdirSync(check, { recursive: true });
  const state: State = { key: sha(preamble), ok: false, deps: {} };
  const save = () => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  save();
  const quiet = ['-interaction=nonstopmode', '-file-line-error', shell];
  await run('pdflatex', ['-ini', ...quiet, '-recorder', `-jobname=${NAME}`, `-output-directory=${dir}`, '&pdflatex', 'mylatexformat.ltx', mainFile]);
  if (!fs.existsSync(path.join(dir, `${NAME}.fmt`))) return;
  const root = path.resolve(projectDir) + path.sep;
  for (const m of fs.readFileSync(path.join(dir, `${NAME}.fls`), 'utf8').matchAll(/^INPUT (.*)$/gm)) {
    const abs = path.resolve(projectDir, m[1]);
    const rel = abs.startsWith(root) ? abs.slice(root.length).split(path.sep).join('/') : null;
    if (rel && rel !== mainFile && fs.existsSync(abs)) state.deps[rel] = sha(fs.readFileSync(abs));
  }
  for (const e of walk(buildDir)) {
    if (/^(preamble|part-|served|tmp|texmf|pictures)/.test(e.path)) continue;
    const to = path.join(check, e.path);
    if (e.type === 'dir') fs.mkdirSync(to, { recursive: true });
    else if (!/\.(pdf|synctex\.gz|log|fls|fdb_latexmk)$/.test(e.path)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(buildDir, e.path), to);
    }
  }
  const before = fingerprint(buildDir, base);
  await run('pdflatex', [...FROM_FORMAT, ...quiet, '-synctex=1', '-recorder', `-output-directory=${check}`, mainFile]);
  state.ok = fingerprint(check, base) === before;
  rmrf(check);
  save();
}
