/** What poppler's tools add to the check before submitting. The sandbox is off, because some machines have a poppler that brings its own. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Finding } from '../shared/submit.js';
import { png, signedIn, startServer, type Client } from './helpers.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
before(async () => {
  srv = await startServer({ sandbox: 'off' });
  ada = await signedIn(srv.base);
});
after(() => srv.stop());

test('fonts, pictures and the page with the references are read from the PDF, for any compiler', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Measured' })).id}`;
  const src = String.raw`\documentclass{article}\usepackage{graphicx}
\begin{document}
\includegraphics[width=4in]{coarse}
Text. \newpage More text that goes on for a while, so that the page is not only references. ${'Word after word. '.repeat(20)}
\section*{Bibliography}
\begin{list}{}{}\item A. Bee, Title.\end{list}
\newpage Appendix.
\end{document}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, src, true);
  await ada.call('PUT', `${p}/upload?path=coarse.png`, png(200, 100), true);
  await ada.call('PATCH', p, { compiler: 'xelatex' });
  const r = await ada.call('GET', `${p}/submission`);
  assert.equal(r.status, 'success', JSON.stringify(r.arxiv[0]));
  assert.deepEqual(r.measures, { pages: 3, refs: { page: 2, alone: false }, abstract: null });
  const layout: Finding[] = r.layout;
  assert.ok(layout.some((f) => f.title === 'All fonts are in the PDF'));
  assert.deepEqual(layout.find((f) => /dpi/.test(f.title))?.names, ['coarse.png, 50 dpi']);
});

test('a name that is left on the first page of the anonymous PDF is found there', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Named' })).id}`;
  const src = String.raw`\documentclass{article}\author{Ada Lovelace}\title{The Engine of Ada Lovelace}\begin{document}\maketitle Text\end{document}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, src, true);
  assert.deepEqual((await ada.call('GET', `${p}/submission?blind=1`)).anonymous.names, ['Ada Lovelace']);
  await ada.call('PUT', `${p}/upload?path=main.tex`, src.replace('The Engine of Ada Lovelace', 'The Engine'), true);
  assert.deepEqual((await ada.call('GET', `${p}/submission?blind=1`)).anonymous.names, []);
});
