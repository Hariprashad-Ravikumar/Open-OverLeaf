/** Submit, as someone sees it: the check before a paper goes out. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, type Client } from './helpers.js';
import { openApp } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
let page: Awaited<ReturnType<typeof openApp>>;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper' }));
  const src = String.raw`\documentclass{article}
\title{Engines}\author{Ada Lovelace}
\begin{document}\maketitle
\begin{abstract}One two three.\end{abstract}
In our previous work \cite{a} we did this.\newpage More.
\begin{thebibliography}{9}\bibitem{a} A. Nother.\end{thebibliography}
\end{document}`;
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, src, true);
  page = await openApp(srv.base, ada.cookie, `/project/${id}`);
});
after(async () => {
  page.close();
  await srv.stop();
});

test('limits and the double-blind switch change the list and the package', async () => {
  await page.until(() => page.$('.topbar'), 'the editor');
  const box = await page.until(() => {
    // The header can be there a moment before the page listens to keys.
    if (!page.$('.palette input')) page.w.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    return page.$('.palette input');
  }, 'the command box');
  page.type(box, '>before you submit');
  await page.until(() => page.byText('.palette-item[aria-selected="true"]', /Check before you submit/), 'the command');
  page.$('.palette input').dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await page.until(() => page.$('.submit-view .journal'), 'the report', 60_000);
  assert.match(page.text(page.$('.journal-has')), /2 pages.*3 words in the abstract/);
  await page.type(page.field(/^Pages at most/), '1');
  await page.type(page.field(/^Words in the abstract/), '5');
  await page.until(() => page.byText('.finding.problem', /2 pages, and the limit is 1/), 'the page limit');
  assert.match(page.text(page.$('.submit-head h1')), /^\d+ things? to fix$/);
  assert.ok(page.byText('.findings.fine .finding', /3 words in the abstract, of 5/), 'folded away with what is fine');

  assert.match(page.$('.submit-pack a.button').getAttribute('href'), /submission\.zip$/);
  page.click(page.field(/^Hide who wrote it/));
  const own = await page.until(() => page.byText('.finding.advice', /1 sentence points to your own earlier work/), 'who wrote it');
  assert.ok(page.byText('.findings h2', 'Taken out of the anonymous package'));
  assert.equal(page.text(own.querySelector('.places button')), 'main.tex, line 5');
  assert.ok(page.byText('.finding.ok', /The author block says who you are.*Ada Lovelace/));
  assert.match(page.text(page.$('.blind-note')), /cannot promise/);
  const pdf = await page.until(() => page.$('.submit-pack a.button.primary'), 'the anonymous PDF', 60_000);
  assert.equal(page.text(pdf), 'Download the anonymous PDF');
  assert.match(pdf.getAttribute('href'), /submission\.pdf$/);
  assert.match(page.byText('.submit-pack a.button', 'Download the anonymous source').getAttribute('href'), /submission\.zip\?blind=1$/);
  assert.match(page.text(page.$('.journal-has')), /^The anonymous copy: 2 pages/);
  await page.type(page.field(/^Pages at most/), '8 pages');
  assert.equal(page.field(/^Pages at most/).getAttribute('aria-invalid'), 'true');
  assert.match(page.text(page.$('#journal-bad')), /whole number/);
  page.click(own.querySelector('.places button'));
  await page.until(() => !page.$('.submit-view') && page.w.__oolView, 'the text');
  assert.deepEqual(page.errors, []);
});

test('the line about references leads to their check, and the one about comments to the notes', async () => {
  const p = `/api/projects/${id}`;
  await ada.call('PUT', `${p}/upload?path=refs.bib`, '@article{b, author={A. Bee}, title={One}, year=2020}', true);
  await ada.call(
    'PUT',
    `${p}/upload?path=main.tex`,
    '\\documentclass{article}\\begin{document}\\cite{b}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}',
    true,
  );
  await ada.call('POST', `${p}/notes`, { body: 'Is this all?' });
  await page.press('.modes button', 'Submit');
  const line = await page.until(() => page.byText('.finding.advice', /References: 1 entry without a journal/), 'the references', 60_000);
  page.click(line.querySelector('button.link'));
  await page.until(() => page.$('#refs-tab-check')?.getAttribute('aria-selected') === 'true', 'the check');
  await page.press('.modes button', 'Submit');
  const open = await page.until(() => page.byText('.finding.advice', /1 comment is still open/), 'the comment');
  page.click(open.querySelector('button.link'));
  await page.until(() => /Is this all/.test(page.$('.left-column')?.textContent ?? ''), 'the notes');
  assert.deepEqual(page.errors, []);
});

test('the reply to the reviewers is the other half of the same place', async () => {
  await page.press('.modes button', 'Submit');
  await page.until(() => page.$('.submit-head h1'), 'the last report, while the paper is checked again', 1000);
  await page.press('.submit-parts button', 'Reply to reviewers');
  await page.until(() => page.$('.paste-letter textarea'), 'the box for the letter');
  await page.press('.submit-parts button', 'Check the paper');
  await page.until(() => page.byText('.submit-again', /^Checked .* Check again$/), 'the new report', 60_000);
  assert.deepEqual(page.errors, []);
});
