import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { textOf } from '../../shared/encoding.js';
import { HttpError } from '../../shared/errors.js';
import { flatten } from '../../shared/project.js';
import { resolveInside } from './paths.js';
import { walk, writeFileAtomic } from './fsutil.js';
import { endTree, sandboxed, spawnTex, texEnv } from './sandbox.js';

let installed: boolean | undefined;
export const hasPandoc = () => (installed ??= spawnSync('pandoc', ['--version'], { stdio: 'ignore' }).status === 0);

export const EXPORTS: Record<string, { args: string[]; type: string }> = {
  docx: { args: ['-t', 'docx'], type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  md: { args: ['-t', 'markdown', '--wrap=none'], type: 'text/markdown; charset=utf-8' },
  html: { args: ['-t', 'html5', '--embed-resources', '--mathml'], type: 'text/html; charset=utf-8' },
};
const IMPORTS: Record<string, string> = { docx: 'docx', odt: 'odt', md: 'markdown', markdown: 'markdown' };

// Pandoc fetches pictures whose address is on the web, and could reach the server's own network that way.
// The sandbox stops that on newer kernels only, so every request is also sent to a port nobody answers.
const NO_WEB = Object.fromEntries(['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'].map((k) => [k, 'http://127.0.0.1:9']));

/**
 * Pandoc looks for pictures by itself, so it runs in the same sandbox as TeX. Without one
 * it only gets to read what is named on its command line, and pictures stay out.
 */
function pandoc(
  args: string[],
  cwd: string,
  access: { read: string[]; write: string[] },
  signal?: AbortSignal,
  strict = false,
): Promise<{ code: number; err: string }> {
  return new Promise((resolve) => {
    const child = spawnTex('pandoc', [...(sandboxed() && !strict ? [] : ['--sandbox']), ...args], access, { cwd, env: texEnv(NO_WEB), signal });
    let err = '';
    child.stdout!.resume();
    child.stderr!.on('data', (d) => err.length < 20_000 && (err += d));
    const timer = setTimeout(() => endTree(child), 60_000);
    child.on('error', () => resolve({ code: 127, err }));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, err });
    });
  });
}

const need = () => {
  if (!hasPandoc()) throw new HttpError(400, 'Pandoc is not installed on this server');
};

/** The project as another kind of document. Formulas, tables and references carry over; page layout and most packages do not. */
export async function exportAs(projectDir: string, mainFile: string, to: string, work: string, signal?: AbortSignal): Promise<Buffer> {
  need();
  const format = Object.hasOwn(EXPORTS, to) ? EXPORTS[to] : null;
  if (!format) throw new HttpError(400, 'Choose docx, md or html');
  fs.mkdirSync(work, { recursive: true });
  const out = path.join(work, `out.${to}`);
  const near = path.posix.dirname(mainFile);
  // Pandoc looks for chapters in one folder only, and not at all without a sandbox. A missing one would go unnoticed.
  const read = (rel: string) => {
    try {
      return textOf(fs.readFileSync(resolveInside(projectDir, rel)));
    } catch {
      return null;
    }
  };
  const whole = path.join(work, 'whole.tex');
  writeFileAtomic(whole, flatten(mainFile, read));
  const bibs = walk(projectDir).filter((e) => e.type === 'file' && /\.bib$/i.test(e.path));
  const args = ['-f', 'latex', '-s', `--resource-path=${near}:.`, ...bibs.map((b) => `--bibliography=${b.path}`), ...(bibs.length ? ['--citeproc'] : [])];
  const r = await pandoc([...args, ...format.args, '-o', out, whole], projectDir, { read: [projectDir, whole], write: [work] }, signal);
  if (r.code || !fs.existsSync(out))
    throw new HttpError(400, `Pandoc could not convert this document. ${r.err.trim().split('\n').slice(0, 3).join(' ').slice(0, 300)}`);
  return fs.readFileSync(out);
}

/** What a converted document starts with. Pandoc's own preamble covers every case and is three times as long as most texts. */
const PREAMBLE = String.raw`\documentclass[11pt]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{array,booktabs,calc,longtable,multirow}
\usepackage{xcolor}
\usepackage[normalem]{ulem}
\usepackage{hyperref}
\providecommand{\tightlist}{\setlength{\itemsep}{0pt}\setlength{\parskip}{0pt}}
\providecommand{\pandocbounded}[1]{#1}

\title{$if(title)$$title$$else$Untitled$endif$}
\author{$for(author)$$author$$sep$ \and $endfor$}
\date{$date$}

\begin{document}
$if(title)$
\maketitle

$endif$
$body$

\end{document}
`;

/** A Word, OpenDocument or Markdown file as the files of a new project. */
export async function importDocument(name: string, data: Uint8Array, work: string, signal?: AbortSignal): Promise<Map<string, Buffer>> {
  need();
  const ext = path.extname(name).slice(1).toLowerCase();
  const from = Object.hasOwn(IMPORTS, ext) ? IMPORTS[ext] : null;
  if (!from) throw new HttpError(400, 'Choose a Word, OpenDocument or Markdown file');
  const source = path.join(work, `in.${ext}`);
  writeFileAtomic(source, data);
  const out = path.join(work, 'out');
  fs.mkdirSync(out, { recursive: true });
  const template = path.join(work, 'template.tex');
  writeFileAtomic(template, PREAMBLE);
  const r = await pandoc(
    ['-f', from, '-t', 'latex', '-s', `--template=${template}`, '--no-highlight', '--wrap=preserve', '--extract-media=.', '-o', 'main.tex', source],
    out,
    { read: [source, template], write: [out] },
    signal,
    true,
  );
  if (r.code || !fs.existsSync(path.join(out, 'main.tex'))) throw new HttpError(400, `Pandoc could not read ${name}. Is it a ${ext} file?`);
  const files = new Map<string, Buffer>();
  for (const e of walk(out)) if (e.type === 'file') files.set(e.path, fs.readFileSync(path.join(out, e.path)));
  // Link targets that hyperref makes by itself, and "./" in front of pictures, only get in the way of writing.
  const tex = files
    .get('main.tex')!
    .toString('utf8')
    .replace(/\\hypertarget\{[^}]*\}\{%\n(\\(?:part|chapter|(?:sub){0,2}section|paragraph)\*?\{.*\}\\label\{[^}]*\})\}/g, '$1')
    .replace(/(\\includegraphics(?:\[[^\]]*\])?\{)\.\//g, '$1');
  files.set('main.tex', Buffer.from(tex));
  return files;
}
