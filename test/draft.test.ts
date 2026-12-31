/** A compile that leaves the pictures out is a preview for one person: the paper itself stays as it is. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { png, signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let p: string;
const MAIN = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\section{One}\label{one}
See section~\ref{one} and \cite{knuth}.
\includegraphics[width=4cm]{noise.png}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const pdf = async (query = '') => Buffer.from(await (await ada.fetchRaw(`${p}/output.pdf${query}`)).arrayBuffer());
const pictures = (b: Buffer) => (b.toString('latin1').match(/\/Subtype\s*\/Image/g) ?? []).length;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  const { id } = await ada.call('POST', '/api/projects', { name: 'Pictures', template: 'blank' });
  p = `/api/projects/${id}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, Buffer.from(MAIN), true);
  await ada.call('PUT', `${p}/upload?path=noise.png`, png(300, 300), true);
  await ada.call('PUT', `${p}/upload?path=refs.bib`, Buffer.from('@book{knuth, title={The TeXbook}, author={Knuth, Donald}, publisher={AW}, year=1984}'), true);
});
after(() => srv.stop());

test('a draft has boxes for pictures and is right about references', async () => {
  const r = await ada.call('POST', `${p}/compile`, { draft: true });
  assert.equal(r.status, 'success', JSON.stringify(r.entries));
  assert.equal(r.draft, true);
  assert.ok(!r.entries.some((e: any) => /undefined/i.test(e.message)), JSON.stringify(r.entries));
  assert.equal(pictures(await pdf('?part=1')), 0);
  assert.equal(await ada.call('GET', `${p}/compile`), null, 'the paper itself was not compiled');
  assert.equal((await ada.fetchRaw(`${p}/output.pdf`)).status, 404);
  assert.ok((await ada.call('GET', `${p}/synctex/forward?file=main.tex&line=5&part=1`)).length);
});

test('the paper has its pictures, and the next draft has none again', async () => {
  const whole = await ada.call('POST', `${p}/compile`, {});
  assert.equal(whole.draft, false);
  assert.equal(pictures(await pdf()), 1);
  await ada.call('POST', `${p}/compile`, { draft: true });
  assert.equal(pictures(await pdf('?part=1')), 0);
  assert.equal(pictures(await pdf()), 1);
  assert.equal(await (await ada.fetchRaw(`${p}/raw?path=main.tex`)).text(), MAIN, 'no file was touched');
});

test('one chapter as a draft', async () => {
  await ada.call('PUT', `${p}/upload?path=two.tex`, Buffer.from('\\section{Two}\\includegraphics{noise.png}'), true);
  await ada.call('PUT', `${p}/upload?path=three.tex`, Buffer.from('\\section{Three}'), true);
  await ada.call(
    'PUT',
    `${p}/upload?path=main.tex`,
    Buffer.from(MAIN.replace('\\bibliographystyle', '\\include{two}\n\\include{three}\n\\bibliographystyle')),
    true,
  );
  await ada.call('POST', `${p}/compile`, {});
  const only = await ada.call('POST', `${p}/compile`, { only: 'two.tex' });
  assert.equal(only.part, 'two');
  assert.equal(pictures(await pdf('?part=1')), 1);
  const both = await ada.call('POST', `${p}/compile`, { only: 'two.tex', draft: true });
  assert.deepEqual([both.part, both.draft], ['two', true]);
  assert.equal(pictures(await pdf('?part=1')), 0);
  // The whole paper as a draft goes into the same folder.
  const again = await ada.call('POST', `${p}/compile`, { draft: true });
  assert.equal(again.part, null);
  assert.ok(again.pages > both.pages);
});

const runsOf = (r: { output: string }) => (r.output.match(/This is pdfTeX/g) ?? []).length;

test('a draft with no change is there at once, and TeX does not run', async () => {
  await ada.call('POST', `${p}/compile`, { draft: true });
  const again = await ada.call('POST', `${p}/compile`, { draft: true });
  assert.deepEqual([again.status, again.pdf, again.draft, runsOf(again)], ['success', true, true, 0]);
  assert.equal(pictures(await pdf('?part=1')), 0);
  // After a chapter the folder holds something else, so the draft is made again.
  await ada.call('POST', `${p}/compile`, { only: 'two.tex' });
  const back = await ada.call('POST', `${p}/compile`, { draft: true });
  assert.deepEqual([back.pages, runsOf(back) > 0], [again.pages, true]);
});

test('one that fails shows no chapter from before, and one of its own kind does', async () => {
  const two = '\\section{Two}\\includegraphics{noise.png}';
  await ada.call('POST', `${p}/compile`, { only: 'three.tex' });
  await ada.call('PUT', `${p}/upload?path=two.tex`, Buffer.from('\\input{nowhere}'), true);
  for (const body of [{ draft: true }, { only: 'two.tex' }]) {
    await ada.call('POST', `${p}/compile`, { only: 'three.tex' });
    const r = await ada.call('POST', `${p}/compile`, { ...body, stopOnError: true });
    assert.deepEqual([r.status, r.pdf], ['error', false], JSON.stringify(body));
    assert.equal((await ada.fetchRaw(`${p}/output.pdf?part=1`)).status, 404);
  }
  await ada.call('PUT', `${p}/upload?path=two.tex`, Buffer.from(two), true);
  assert.equal((await ada.call('POST', `${p}/compile`, { only: 'two.tex' })).status, 'success');
  await ada.call('PUT', `${p}/upload?path=two.tex`, Buffer.from('\\input{nowhere}'), true);
  const r = await ada.call('POST', `${p}/compile`, { only: 'two.tex', stopOnError: true });
  assert.deepEqual([r.status, r.pdf], ['error', true], 'the last good pages of this chapter stay');
  await ada.call('PUT', `${p}/upload?path=two.tex`, Buffer.from(two), true);
});

test('a chapter is set once when its numbers did not move, and twice when they did', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Thesis', template: 'thesis' });
  const at = `/api/projects/${id}`;
  const file = 'chapters/background.tex';
  await ada.call('POST', `${at}/compile`, {});
  const text = String(await ada.call('GET', `${at}/raw?path=${file}`));
  const one = await ada.call('POST', `${at}/compile`, { only: file });
  assert.deepEqual([one.status, one.part, runsOf(one)], ['success', 'chapters/background', 1], one.output.slice(-600));
  await ada.call('PUT', `${at}/upload?path=${file}`, Buffer.from(`${text}\nMore words.\n`), true);
  assert.equal(runsOf(await ada.call('POST', `${at}/compile`, { only: file })), 1);
  await ada.call('PUT', `${at}/upload?path=${file}`, Buffer.from(text.replace('\\section', '\\section{New}\\label{new}See \\ref{new}.\n\\section')), true);
  const moved = await ada.call('POST', `${at}/compile`, { only: file });
  assert.equal(runsOf(moved), 2);
  assert.ok(!moved.entries.some((e: any) => /undefined/i.test(e.message)), JSON.stringify(moved.entries));
  assert.equal(runsOf(await ada.call('POST', `${at}/compile`, { only: file })), 1, 'the numbers are known now');
});

test('previews that nobody made again for a day are cleared away', () => {
  const builds = path.join(srv.dataDir, 'builds');
  const parts = () =>
    fs.readdirSync(builds).flatMap((d) => (d.startsWith('.') ? [] : fs.readdirSync(path.join(builds, d)).filter((f) => f.startsWith('part-'))));
  srv.core.sweepPreviews();
  assert.ok(parts().length);
  srv.core.sweepPreviews(Date.now() + 25 * 60 * 60_000);
  assert.deepEqual(parts(), []);
});

test('the first draft starts from the numbers of the last compile, so one run is enough', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Again', template: 'blank' });
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(MAIN.replace(/\\cite.*\n|\\bib.*\n|\\includegraphics.*\n/g, '\n')), true);
  const runs = async (body: object) =>
    ((await ada.call('POST', `/api/projects/${id}/compile`, body)).output.match(/Run number \d+ of rule 'pdflatex/g) ?? []).length;
  assert.equal(await runs({}), 2);
  assert.equal(await runs({ draft: true }), 1);
});
