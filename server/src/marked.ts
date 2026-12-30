import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../../shared/errors.js';
import { compile, outputBase, servedDir, type CompileOptions } from './compile.js';
import { rmrf, writeFileAtomic } from './fsutil.js';
import { spawnTex, texEnv } from './sandbox.js';

let installed: boolean | undefined;
export const hasLatexdiff = () => (installed ??= spawnSync('latexdiff', ['--version'], { stdio: 'ignore' }).status === 0);

/** From the most detailed marks to the plainest. A change inside a formula can break a document, so later tries leave more unmarked. */
const TRIES = [
  ['--math-markup=coarse'],
  ['--math-markup=off', '--disable-citation-markup', '--graphics-markup=none'],
  ['--math-markup=off', '--type=CFONT', '--disable-citation-markup', '--graphics-markup=none'],
];

type Files = Map<string, Buffer>;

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
  opts: Pick<CompileOptions, 'mainFile' | 'engine' | 'timeoutSec' | 'allowUnsandboxedLua'>,
): Promise<Buffer> {
  if (!hasLatexdiff()) throw new HttpError(400, 'latexdiff is not installed on this server');
  if (!older.has(opts.mainFile)) throw new HttpError(400, `${opts.mainFile} was not in that version, so there is nothing to compare it with`);
  if (!newer.has(opts.mainFile)) throw new HttpError(400, `The main document ${opts.mainFile} is missing`);
  const [oldDir, newDir] = [path.join(work, 'old'), path.join(work, 'new')];
  try {
    for (const [dir, files] of [
      [oldDir, older],
      [newDir, newer],
    ] as const)
      for (const [rel, data] of files) writeFileAtomic(path.join(dir, rel), data);
    const changed = [...newer].filter(([rel, data]) => /\.(tex|ltx)$/i.test(rel) && !older.get(rel)?.equals(data)).map(([rel]) => rel);
    if (!changed.length) throw new HttpError(400, 'The text is the same in both versions');
    // The main document always goes through, because its preamble defines the marks.
    const list = [...new Set([opts.mainFile, ...changed])];
    let last: Buffer | null = null;
    for (const [i, flags] of TRIES.entries()) {
      const out = path.join(work, `marked${i}`);
      for (const [rel, data] of newer) writeFileAtomic(path.join(out, rel), data);
      for (const rel of list) {
        if (!older.has(rel)) writeFileAtomic(path.join(oldDir, rel), '');
        const text = await latexdiff([...flags, path.join(oldDir, rel), path.join(newDir, rel)], work);
        if (text === null) throw new HttpError(400, `latexdiff could not compare ${rel}`);
        writeFileAtomic(path.join(out, rel), text);
      }
      const buildDir = path.join(work, `out${i}`);
      const r = await compile({ ...opts, projectDir: out, buildDir, shellEscape: false, once: true });
      const pdf = path.join(servedDir(buildDir), `${outputBase(opts.mainFile)}.pdf`);
      if (r.pdf && fs.existsSync(pdf)) {
        last = fs.readFileSync(pdf);
        if (r.status === 'success') return last;
      }
      if (r.status === 'timeout') break;
    }
    if (last) return last;
    throw new HttpError(400, 'The marked-up version does not compile. Check that both versions compile on their own.');
  } finally {
    rmrf(work);
  }
}

function latexdiff(args: string[], work: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawnTex('latexdiff', ['--encoding=utf8', ...args], { read: [work], write: [] }, { cwd: work, env: texEnv({}) });
    const parts: Buffer[] = [];
    child.stdout!.on('data', (d: Buffer) => parts.push(d));
    child.stderr!.resume();
    const timer = setTimeout(() => child.pid && process.kill(-child.pid, 'SIGKILL'), 60_000);
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? Buffer.concat(parts).toString('utf8') : null);
    });
  });
}
