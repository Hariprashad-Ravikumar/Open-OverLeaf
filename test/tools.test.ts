/** What the app says when a program that a paper needs is not on the server. */
import * as nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { verdict } from '../shared/moving.js';
import { signedIn, startServer, tempDir, type Client } from './helpers.js';

// They need a folder with links to every program but a few, and a program on Windows doesn't start through a link.
const skip = process.platform === 'win32';
const test = (skip ? nodeTest.test.skip : nodeTest.test) as typeof nodeTest.test;
const before = (fn: () => Promise<void>) => skip || nodeTest.before(fn);
const after = (fn: () => Promise<void>) => skip || nodeTest.after(fn);

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
const PATH = process.env.PATH!;

/** The programs of this machine without some of them. */
async function without(...names: string[]) {
  const bin = await tempDir();
  for (const dir of PATH.split(path.delimiter).reverse())
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (names.includes(f)) continue;
      fs.rmSync(path.join(bin, f), { force: true });
      fs.symlinkSync(path.join(dir, f), path.join(bin, f));
    }
  return bin;
}
const paper = async (files: Record<string, string>) => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' });
  for (const [f, text] of Object.entries(files)) await ada.call('PUT', `/api/projects/${id}/upload?path=${f}`, Buffer.from(text), true);
  return ada.call('POST', `/api/projects/${id}/compile`, {});
};
const cites = Array.from({ length: 30 }, (_, i) => `\\cite{key${i}}`).join('\n\n');
const bib = Array.from({ length: 30 }, (_, i) => `@book{key${i}, title={Title}, author={Author}, publisher={AW}, year=1984}`).join('\n');

/** Distributions keep biblatex in a package of its own. Where it is not installed, this says and writes what it does when Biber never ran. */
const biblatex: Record<string, string> = spawnSync('kpsewhich', ['biblatex.sty']).status
  ? {
      'biblatex.sty': String.raw`\ProvidesPackage{biblatex}
\newcommand\addbibresource[1]{}
\newcommand\printbibliography{\PackageWarningNoLine{biblatex}{Empty bibliography}}
\newwrite\bcf
\AtBeginDocument{\immediate\openout\bcf=\jobname.bcf \immediate\write\bcf{<bcf/>}\immediate\closeout\bcf}
\AtEndDocument{\PackageWarningNoLine{biblatex}{Please (re)run Biber on the file:\MessageBreak \jobname\MessageBreak and rerun LaTeX afterwards}}
`,
    }
  : {};

before(async () => {
  process.env.PATH = await without('biber', 'bibtex', 'latexdiff', 'gs');
  srv = await startServer({ sandbox: 'off' });
  ada = await signedIn(srv.base);
});
after(async () => {
  process.env.PATH = PATH;
  await srv.stop();
});

test('without Biber or BibTeX there is one error that says so, and not a warning for each citation', async () => {
  const sources = {
    Biber: `\\documentclass{article}\\usepackage{biblatex}\\addbibresource{refs.bib}\\begin{document}\n${cites}\n\\printbibliography\\end{document}`,
    BibTeX: `\\documentclass{article}\\begin{document}\n${cites}\n\\bibliographystyle{plain}\\bibliography{refs}\\end{document}`,
  };
  for (const [name, text] of Object.entries(sources)) {
    const r = await paper({ 'main.tex': text, 'refs.bib': bib, ...(name === 'Biber' ? biblatex : {}) });
    assert.equal(r.pdf, true, JSON.stringify(r.entries.slice(0, 5)));
    assert.equal(r.status, 'failure', 'not a paper that is done');
    assert.equal(r.entries[0].message, `${name} is not installed on this server, so the list of references is missing.`);
    assert.match(r.entries[0].hint, /^Ask whoever runs the server to install/);
    assert.deepEqual(r.entries.filter((e: any) => /citation|references|bibliography|biber/i.test(e.message)).length, 1, JSON.stringify(r.entries.slice(0, 5)));
    const v = verdict(r);
    assert.equal(v.kind, 'partly');
    assert.match(v.text, new RegExp(`^PDF made, 1 page, with 1 error\\. ${name} is not installed on this server, so the list of references is missing\\.$`));
    assert.match(v.todo!, /^Ask whoever runs/);
  }
});

test('a paper that brings its finished list of references needs neither', async () => {
  const bbl = `\\begin{thebibliography}{9}\\bibitem{key0} Author. Title.\\end{thebibliography}`;
  const text = '\\documentclass{article}\\begin{document}\n\\cite{key0}\n\\bibliographystyle{plain}\\bibliography{refs}\\end{document}';
  const r = await paper({ 'main.tex': text, 'main.bbl': bbl });
  assert.equal(r.status, 'success', JSON.stringify(r.entries));
});

test('the status names what is missing and what it is for, to people who are signed in', async () => {
  const { missing } = (await ada.call('GET', '/api/status')).tex;
  assert.deepEqual(
    missing.map((m: any) => m.name),
    ['biber', 'bibtex', 'latexdiff', 'gs'],
  );
  assert.ok(missing.every((m: any) => m.for));
  assert.equal((await (await fetch(`${srv.base}/api/status`)).json()).tex.missing, undefined);
});

test('a move with citations that lead nowhere is not simply fine', () => {
  const entries = ['a', 'b', 'b'].map((k) => ({
    severity: 'warning' as const,
    message: `Citation \`${k}' on page 1 undefined`,
    file: null,
    line: null,
    context: '',
  }));
  const v = verdict({ status: 'success', pdf: true, pages: 3, entries });
  assert.deepEqual([v.kind, v.text], ['partly', 'PDF made, 3 pages. 2 citations are not in the list of references.']);
  assert.equal(verdict({ status: 'success', pdf: true, pages: 3, entries: [] }).kind, 'ok');
});

test('code listings may run latexminted inside the sandbox, and nothing else', async (t) => {
  // TeX Live from 2024 on has it. A stand-in does here, in a folder that the sandbox lets TeX read.
  const home = await tempDir();
  fs.writeFileSync(path.join(home, 'latexminted'), '#!/bin/sh\necho "stand-in for $1"\n', { mode: 0o755 });
  const before = { PATH: process.env.PATH, TEXMFHOME: process.env.TEXMFHOME };
  Object.assign(process.env, { PATH: `${home}:${PATH}`, TEXMFHOME: home });
  const other = await startServer();
  try {
    if (!other.core.sandboxed) return t.skip('there is no sandbox here');
    const c = await signedIn(other.base);
    const run = async (first: string) => {
      const { id } = await c.call('POST', '/api/projects', { name: 'Listing', template: 'blank' });
      const calls = ['latexminted config', 'touch pwned', 'kpsewhich article.cls', 'latexminted x; touch pwned'].map((x) => `\\immediate\\write18{${x}}`);
      const text = `\\documentclass{article}\n${first}\n\\begin{document}\n${calls.join('\n')}\nHi\n\\end{document}\n`;
      await c.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(text), true);
      await c.call('POST', `/api/projects/${id}/compile`, {});
      const log = String(await c.call('GET', `/api/projects/${id}/output.log`));
      const files = [other.core.dir(id), other.core.buildDir(id)].flatMap((d) => fs.readdirSync(d, { recursive: true, encoding: 'utf8' }));
      assert.ok(!files.some((f) => f.endsWith('pwned')), files.join());
      return [...log.matchAll(/runsystem\((.*?)\)\.\.\.(\w+)/g)].map((m) => [m[1], m[2]]);
    };
    assert.deepEqual(await run('% \\usepackage{minted}\n\\iffalse\\usepackage{minted}\\fi'), [
      ['latexminted config', 'executed'],
      ['touch pwned', 'disabled'],
      ['kpsewhich article.cls', 'disabled'],
      ['latexminted x; touch pwned', 'executed'],
    ]);
    assert.ok(
      (await run('')).every(([, how]) => how === 'disabled'),
      'a paper without listings runs nothing at all',
    );
  } finally {
    await other.stop();
    process.env.PATH = before.PATH;
    if (before.TEXMFHOME === undefined) delete process.env.TEXMFHOME;
    else process.env.TEXMFHOME = before.TEXMFHOME;
  }
});

// The one in Ubuntu 26.04 (0.6.0) stops with an error of its own under Python 3.14. The Docker image has one that works, and `smoke.mjs` tries it there.
const real = { skip: spawnSync('latexminted', ['--version']).status === 0 ? false : 'there is no latexminted that starts' };
test('a slide with a listing in minted compiles, with its colors', real, async (t) => {
  const mine = process.env.PATH;
  process.env.PATH = PATH;
  const other = await startServer();
  try {
    if (!other.core.sandboxed) return t.skip('there is no sandbox here');
    const c = await signedIn(other.base);
    const { id } = await c.call('POST', '/api/projects', { name: 'Slide', template: 'blank' });
    const code = '\\begin{minted}{python}\ndef kestrel(x):\n    return x + 1\n\\end{minted}';
    const text = `\\documentclass{beamer}\n\\usepackage{minted}\n\\begin{document}\n\\begin{frame}[fragile]{Code}\n${code}\n\\end{frame}\n\\end{document}\n`;
    await c.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(text), true);
    const r = await c.call('POST', `/api/projects/${id}/compile`, {});
    assert.equal(r.status, 'success', String(r.output).slice(-6000));
    assert.equal(r.pages, 1);
    const files = fs.readdirSync(other.core.buildDir(id), { recursive: true, encoding: 'utf8' });
    assert.ok(
      files.some((f) => /\.minted$/.test(f)),
      files.join(),
    );
  } finally {
    await other.stop();
    process.env.PATH = mine;
  }
});
