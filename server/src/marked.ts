import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../../shared/errors.js';
import { partsOf } from '../../shared/project.js';
import { compile, outputBase, servedDir, type CompileOptions } from './compile.js';
import { rmrf, writeFileAtomic } from './fsutil.js';
import { endTree, spawnTex, texEnv } from './sandbox.js';

let installed: boolean | undefined;
export const hasLatexdiff = () => (installed ??= spawnSync('latexdiff', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0);

/** From the most detailed marks to the plainest. A change inside a formula can break a document, so later tries leave more unmarked. */
const TRIES = [
  ['--math-markup=coarse'],
  ['--math-markup=off', '--disable-citation-markup', '--graphics-markup=none'],
  ['--math-markup=off', '--type=CFONT', '--disable-citation-markup', '--graphics-markup=none'],
];

type Files = Map<string, Buffer>;

interface Options extends Pick<CompileOptions, 'mainFile' | 'engine' | 'timeoutSec' | 'allowUnsandboxedLua'> {
  /** Files that TeX read in the last compile. They count as parts of the paper besides what its text brings in. */
  read?: string[];
  /** Files that had another name in the older version. */
  renamed?: Map<string, string>;
}
export interface Marked {
  pdf: Buffer;
  /** Changed files that latexdiff could not compare. They stand in the PDF as they are now. */
  unmarked: string[];
}

/**
 * The newer version as a PDF, with what went out struck and what came in underlined.
 *
 * latexdiff compares file by file. It can also follow \input by itself, but then a document could
 * have it open any file on the server.
 */
export async function markedPdf(
  work: string,
  older: Files,
  newer: Files,
  { read = [], renamed = new Map(), ...opts }: Options,
  signal?: AbortSignal,
): Promise<Marked> {
  /** A file as it was. A chapter that was given another name is compared with itself. */
  const was = (rel: string) => older.get(rel) ?? older.get(renamed.get(rel) ?? '');
  if (!hasLatexdiff()) throw new HttpError(400, 'latexdiff is not installed on this server');
  if (!was(opts.mainFile)) throw new HttpError(400, `${opts.mainFile} was not in that version, so there is nothing to compare it with`);
  if (!newer.has(opts.mainFile)) throw new HttpError(400, `The main document ${opts.mainFile} is missing`);
  const [oldDir, newDir] = [path.join(work, 'old'), path.join(work, 'new')];
  try {
    // The answers to the reviewers, a cover letter and old drafts lie beside the paper and are no part of it.
    const parts = new Set([...partsOf(opts.mainFile, (rel) => newer.get(rel)?.toString('utf8') ?? null), ...read]);
    const changed = [...parts].filter((rel) => {
      const now = newer.get(rel);
      if (!now || !/\.(tex|ltx)$/i.test(rel) || was(rel)?.equals(now)) return false;
      // A new document with a preamble of its own has nothing to be compared with.
      return !!was(rel) || !/^[^%\n]*\\documentclass/m.test(now.toString('utf8'));
    });
    if (!changed.length) throw new HttpError(400, 'The text of the paper is the same in both versions');
    // The main document always goes through, because its preamble defines the marks.
    const list = [...new Set([opts.mainFile, ...changed])];
    for (const rel of list) {
      writeFileAtomic(path.join(oldDir, rel), was(rel) ?? '');
      writeFileAtomic(path.join(newDir, rel), newer.get(rel)!);
    }
    let last: Marked | null = null;
    for (const [i, flags] of TRIES.entries()) {
      const out = path.join(work, `marked${i}`);
      for (const [rel, data] of newer) writeFileAtomic(path.join(out, rel), data);
      const unmarked: string[] = [];
      for (const rel of list) {
        const { text, said } = await latexdiff([...flags, path.join(oldDir, rel), path.join(newDir, rel)], work, signal);
        if (text !== null) writeFileAtomic(path.join(out, rel), text);
        else if (rel === opts.mainFile) throw new HttpError(400, `latexdiff could not compare ${rel}. ${said}`);
        // One chapter without marks is better than no PDF.
        else unmarked.push(rel);
      }
      const buildDir = path.join(work, `out${i}`);
      const r = await compile({ ...opts, projectDir: out, buildDir, shellEscape: false, once: true }, signal);
      const pdf = path.join(servedDir(buildDir), `${outputBase(opts.mainFile)}.pdf`);
      if (r.pdf && fs.existsSync(pdf)) {
        last = { pdf: fs.readFileSync(pdf), unmarked };
        if (r.status === 'success') return last;
      }
      if (r.status === 'timeout' || signal?.aborted) break;
    }
    if (last) return last;
    throw new HttpError(400, 'The marked-up version does not compile. Check that both versions compile on their own.');
  } finally {
    rmrf(work);
  }
}

/** Compares two files. Without a text, `said` is why, in latexdiff's own words. */
function latexdiff(args: string[], work: string, signal?: AbortSignal): Promise<{ text: string | null; said: string }> {
  return new Promise((resolve) => {
    // On long texts the faster of its versions keeps notes in the folder it runs in.
    const child = spawnTex('latexdiff', ['--encoding=utf8', ...args], { read: [], write: [work] }, { cwd: work, env: texEnv({ TMPDIR: work }), signal });
    const parts: Buffer[] = [];
    let err = '';
    let late = false;
    child.stdout!.on('data', (d: Buffer) => parts.push(d));
    child.stderr!.on('data', (d: Buffer) => err.length < 20_000 && (err += d.toString('utf8')));
    const timer = setTimeout(() => ((late = true), endTree(child)), 60_000);
    child.on('error', (e) => resolve({ text: null, said: e.message }));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ text: Buffer.concat(parts).toString('utf8'), said: '' });
      const words = err.replaceAll(`${work}/`, '').trim().split('\n').slice(-3).join(' ').slice(0, 300);
      resolve({ text: null, said: late ? 'It took longer than a minute.' : words || 'It gave no reason.' });
    });
  });
}
