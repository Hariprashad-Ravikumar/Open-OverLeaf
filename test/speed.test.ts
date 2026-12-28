import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, signedIn, waitFor, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
const put = (p: string, s: string) => ada.call('PUT', `/api/projects/${id}/upload?path=${p}`, s, true);
const compile = (body = {}) => ada.call('POST', `/api/projects/${id}/compile`, body);
const settled = () => srv.core.lastResult(id)?.after;
const state = () => JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'builds', id, 'preamble/state.json'), 'utf8'));
const log = () => ada.call('GET', `/api/projects/${id}/output.log`);
const main = (body: string, pre = '') => `\\documentclass{report}
\\usepackage{amsmath,tikz,siunitx,hyperref}
${pre}
\\begin{document}
\\tableofcontents
${body}
\\end{document}
`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Thesis', template: 'blank' }));
});
after(() => srv.stop());

test('compiling again without changes answers from the last PDF', async () => {
  await put('main.tex', main('\\chapter{One}\\label{c1} Text, see~\\ref{c1}.'));
  const a = await compile();
  assert.equal(a.status, 'success', JSON.stringify(a.entries));
  await settled();
  const b = await compile();
  assert.equal(b.status, 'success');
  assert.ok(b.pdf && b.durationMs < 1500 && b.durationMs < a.durationMs / 2, `${a.durationMs} then ${b.durationMs}`);
});

test('the preamble is frozen, used, and rebuilt when it changes', async () => {
  assert.equal(state().ok, true);
  await put('main.tex', main('\\chapter{One}\\label{c1} Changed text, see~\\ref{c1}.'));
  assert.equal((await compile()).status, 'success');
  assert.match(await log(), /format=ool-pre/);
  await put('own.sty', '\\newcommand\\hello{Hi}');
  await put('main.tex', main('\\chapter{One} \\hello', '\\usepackage{own}'));
  assert.equal((await compile()).status, 'success');
  assert.doesNotMatch(await log(), /format=ool-pre/);
  await settled();
  assert.deepEqual(Object.keys(state().deps), ['own.sty']);
  // A changed local package must not be served from the frozen copy.
  await put('own.sty', '\\newcommand\\hello{\\undefinedmacro}');
  const r = await compile();
  assert.ok(r.entries.some((e: any) => /Undefined control sequence/.test(e.message)));
});

test('an error keeps its file and line when the preamble is frozen', async () => {
  await put('own.sty', '\\newcommand\\hello{Hi}');
  await put('main.tex', main('\\chapter{One} fine', '\\usepackage{own}'));
  await compile();
  await settled();
  await put('main.tex', main('\\chapter{One}\n\\nosuch', '\\usepackage{own}'));
  const r = await compile();
  const e = r.entries.find((x: any) => x.severity === 'error');
  assert.deepEqual([e.file, e.line], ['main.tex', 7]);
});

test('a preamble that opens files is left alone', async () => {
  await put('main.tex', main('\\chapter{One} word\\index{word}\\printindex', '\\usepackage{makeidx}\\makeindex'));
  assert.equal((await compile()).status, 'success');
  await settled();
  assert.doesNotMatch(await log(), /format=ool-pre/);
  const pdf = fs.existsSync(path.join(srv.dataDir, 'builds', id, 'main.ind'));
  assert.ok(pdf, 'the index was made');
});

test('glossaries and nomenclature are built', async () => {
  await put(
    'main.tex',
    String.raw`\documentclass{article}\usepackage{glossaries}\usepackage{nomencl}\makeglossaries\makenomenclature
\newglossaryentry{qcd}{name=QCD,description={a theory}}
\begin{document}\gls{qcd}\nomenclature{$c$}{speed of light}\printglossaries\printnomenclature\end{document}`,
  );
  assert.equal((await compile()).status, 'success');
  for (const [ext, text] of [
    ['gls', 'qcd'],
    ['nls', 'speed of light'],
  ])
    assert.ok(fs.readFileSync(path.join(srv.dataDir, 'builds', id, `main.${ext}`), 'utf8').includes(text), ext);
});

test('one chapter compiles on its own, with the right numbers, apart from the full PDF', async () => {
  for (const [i, name] of ['a', 'b', 'c'].entries())
    await put(`chapters/${name}.tex`, `\\chapter{Chapter ${name}}\\label{ch:${name}}\n\\input{chapters/deep-${name}}\n${'Words here. '.repeat(1500)}`).then(
      () => put(`chapters/deep-${name}.tex`, `See chapter~\\ref{ch:${'cab'[i]}}.`),
    );
  await put('main.tex', main('\\include{chapters/a}\\include{chapters/b}\\include{chapters/c}'));
  const full = await compile();
  assert.equal(full.status, 'success');
  const part = await compile({ only: 'chapters/deep-b.tex' });
  assert.equal(part.part, 'chapters/b');
  assert.equal(part.status, 'success', JSON.stringify(part.entries));
  assert.ok(part.pages < full.pages);
  const boxes = await ada.call('GET', `/api/projects/${id}/synctex/forward?file=chapters/b.tex&line=1&part=1`);
  assert.ok(boxes.length > 0);
  const size = async (q: string) => Buffer.from(await (await ada.fetchRaw(`/api/projects/${id}/output.pdf${q}`)).arrayBuffer()).length;
  assert.ok((await size('?part=1')) < (await size('')));
  const no = await compile({ only: 'own.sty' });
  assert.match(no.entries[0].message, /not a chapter/);
});

test('a first compile that needs several runs shows pages early', async () => {
  const seen: string[] = [];
  const emit = srv.core.events.emit.bind(srv.core.events);
  srv.core.events.emit = (p, e) => (e.type === 'compile' && seen.push(String(e.state)), emit(p, e));
  await ada.call('DELETE', `/api/projects/${id}/cache`);
  await compile();
  assert.deepEqual(seen.slice(0, 2), ['running', 'partial']);
  await waitFor(() => seen.includes('done'));
});
