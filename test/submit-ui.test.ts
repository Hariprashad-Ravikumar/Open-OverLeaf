/** The window "Check before you submit", as someone sees it. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, type Client } from './helpers.js';
import { openPage } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let page: Awaited<ReturnType<typeof openPage>>;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper' });
  const src = String.raw`\documentclass{article}
\title{Engines}\author{Ada Lovelace}
\begin{document}\maketitle
\begin{abstract}One two three.\end{abstract}
In our previous work \cite{a} we did this.\newpage More.
\begin{thebibliography}{9}\bibitem{a} A. Nother.\end{thebibliography}
\end{document}`;
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, src, true);
  page = await openPage(srv.base, ada.cookie, `/project/${id}`);
});
after(async () => {
  page.close();
  await srv.stop();
});

test('limits and the double-blind switch change the list and the package', async () => {
  await page.until(() => page.$('.topbar'), 'the editor');
  page.w.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  page.type(await page.until(() => page.$('.palette input'), 'the command box'), '>before you submit');
  await page.until(() => page.byText('.palette-item[aria-selected="true"]', /Check before you submit/), 'the command');
  page.$('.palette input').dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await page.until(() => page.$('.modal.submit .journal'), 'the report', 60_000);
  assert.match(page.text(page.$('.journal-has')), /2 pages.*the abstract has 3 words/);
  page.type(page.field(/^Pages at most/), '1');
  page.type(page.field(/^Words in the abstract/), '5');
  await page.until(() => page.byText('.finding.problem', /2 pages, and the limit is 1/), 'the page limit');
  assert.ok(page.byText('.finding.ok', /3 words in the abstract, of 5/));

  assert.match(page.$('.modal footer a.button').getAttribute('href'), /submission\.zip$/);
  page.click(page.$('.journal [role=switch]'));
  await page.until(() => page.byText('.findings h3', 'What still says who you are'), 'who wrote it');
  const own = page.byText('.finding.advice', /1 sentence points to your own earlier work/);
  assert.equal(page.text(own.querySelector('.places button')), 'main.tex, line 5');
  assert.ok(page.byText('.finding.ok', /The author block says who you are.*Ada Lovelace/));
  assert.match(page.text(page.$('.blind-note')), /cannot promise/);
  assert.match(page.$('.modal footer a.button').getAttribute('href'), /submission\.zip\?blind=1$/);
  page.click(own.querySelector('.places button'));
  await page.until(() => !page.$('.modal') && page.w.__oolView, 'the text');
  assert.deepEqual(page.errors, []);
});
