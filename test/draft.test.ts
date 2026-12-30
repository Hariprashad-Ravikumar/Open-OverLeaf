/** A compile that leaves the pictures out is a preview for one person: the paper itself stays as it is. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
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
