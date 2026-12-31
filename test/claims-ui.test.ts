/** Claims, as someone sees it: where the numbers of a paper differ, and the papers it cites. */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { Client } from './helpers.js';

const r = String.raw;
const answers = ['{"answer":"says otherwise","quote":"no effect of the temperature on the gap"}'];
const web = http.createServer((req, res) => {
  if (req.url === '/v1/chat/completions')
    return void res.setHeader('content-type', 'application/json').end(JSON.stringify({ choices: [{ message: { content: answers.shift() } }] }));
  if (req.url === '/e-print/2001.00001')
    return void setTimeout(
      () => res.end(gzipSync(r`\documentclass{article}\begin{document}We see no effect of the temperature on the gap. The gap is $1.52(3)$~eV.\end{document}`)),
      150,
    );
  res.statusCode = 404;
  res.end('no');
});
const MAIN = r`\documentclass{article}
\begin{document}
\begin{abstract}We find $g_A = 1.246(11)$ and a gain of 12.7\%.\end{abstract}
Our fit gives $g_A = 1.246(28)$.

Others have a gap of $1.25(3)$~eV~\cite{one} and a mass of 3.21(5)~kg~\cite{two}.
They also saw that the gap grows with the temperature of the sample~\cite{one}.
We thank a third paper for its ideas~\cite{three}.
\bibliography{refs}
\end{document}`;
const BIB = `@article{one, title={The gap}, author={One, A.}, year=2020, eprint={2001.00001}, archiveprefix={arXiv}}
@article{two, title={The mass}, author={Two, B.}, year=2021, eprint={2001.00002}, archiveprefix={arXiv}}
@article{three, title={The idea}, author={Three, C.}, year=2022, doi={10.1000/x}}`;

let srv: any;
let ada: Client;
let id: string;
let page: any;
before(async () => {
  await new Promise<void>((go) => web.listen(0, '127.0.0.1', go));
  const base = `http://127.0.0.1:${(web.address() as any).port}`;
  process.env.OPEN_OVERLEAF_ARXIV_API = base;
  const { startServer, signedIn } = await import('./helpers.js');
  const { openApp } = await import('./ui-page.js');
  srv = await startServer({ privateUrls: true });
  ada = await signedIn(srv.base);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, MAIN, true);
  await ada.call('PUT', `/api/projects/${id}/upload?path=refs.bib`, BIB, true);
  await ada.call('PUT', '/api/admin/ai', { url: `${base}/v1`, model: 'small' });
  page = await openApp(srv.base, ada.cookie, `/project/${id}`);
});
after(async () => {
  page?.close();
  await srv.stop();
  web.close();
});

const openClaims = async () => {
  // The keys work a moment after the screen is there.
  const box = () => {
    if (!page.$('.palette input')) page.w.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    return page.$('.palette input');
  };
  page.type(await page.until(box, 'the command box'), '>compare the num');
  await page.until(() => page.byText('.palette-item[aria-selected="true"]', /Compare the numbers/), 'the command');
  page.$('.palette input').dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await page.until(() => page.$('.claims h1'), 'the comparison');
};

test('what differs comes first, with both places, and one press goes there', async () => {
  await page.until(() => page.$('.topbar'), 'the editor');
  await openClaims();
  assert.equal(page.text(page.$('.claims h1')), '1 number differs');
  assert.match(
    page.text(page.$('.submit-head')),
    /2 numbers in the abstract and the conclusion compared with the rest of the paper\. All of them are worth a look\./,
  );
  const heads = page.$$('.findings > h2').map(page.text);
  assert.deepEqual(heads, ['These differ', 'Worth a look']);
  const first = page.$('.claim.problem');
  assert.match(page.text(first), /The abstract gives 1\.246\(11\)\. The text gives 1\.246\(28\), with another error\./);
  assert.deepEqual([...first.querySelectorAll('mark')].map(page.text), ['1.246(11)', '1.246(28)']);
  assert.deepEqual([...first.querySelectorAll('.claim-quote .link')].map(page.text), ['main.tex, line 3', 'main.tex, line 4']);
  assert.match(page.text(page.$('.claims-foot')), /^This compares numbers\. It can't tell whether a claim is right\./);
  // Nothing here says more than what was done.
  assert.ok(!/verified|proof|guarantee/i.test(page.text(page.$('.claims'))));
});

test('a finding that was looked at can be left as it is, and comes back', async () => {
  const look = page.byText('.claim.advice', /No match for it was found in the rest of the paper/) ?? page.byText('.claim.advice', /12\.7/);
  await page.press('.claim.advice button', 'Leave it as it is');
  await page.until(() => page.byText('summary', /1 finding left as it is/), 'it below');
  assert.ok(look && !page.byText('.findings > h2', 'Worth a look'));
  await page.press('.findings.fine button', 'Bring it back');
  await page.until(() => page.byText('.findings > h2', 'Worth a look'), 'it back');
});

test('papers come from arXiv after a press, and what failed says why', async () => {
  const rows = () => page.$$('.cited > ul .cited-row').map(page.text);
  assert.match(rows()[0], /^One \(2020\)The gap2 numbers On arXiv/);
  assert.match(page.text(page.$('.cited-others summary')), /^1 more paper is cited without a number beside it$/);
  assert.match(page.text(page.$('.cited-get')), /This asks arXiv for these papers by their numbers\. Your text is not sent\.$/);
  // With the keyboard: "Stop" takes the place of the button and the focus with it, and gives both back.
  const focused = () => page.text(page.w.document.activeElement).trim();
  page.byText('.cited-get button', 'Get 2 papers from arXiv').focus();
  await page.press('.cited-get button', 'Get 2 papers from arXiv');
  await page.until(() => page.byText('.cited-get button', 'Stop'), 'the button to stop');
  await page.until(() => focused() === 'Stop', 'the focus on it');
  await page.until(() => page.byText('.cited-row', /Read from arXiv/), 'the paper that is there');
  await page.until(() => page.byText('.cited-row', /arXiv has no source for this number/), 'why the other is not');
  const found = await page.until(
    () => page.byText('.claim', /You write “.*1\.25\(3\).*The text of One \(2020\), as it was read here, has “.*1\.52\(3\) eV/),
    'what the paper says',
  );
  assert.match(page.text(found), /The gap is 1\.52\(3\) eV\. *One \(2020\)/);
  assert.ok(page.byText('.cited-get button', 'Get 1 paper from arXiv'), 'the other can be tried again');
  await page.until(() => focused() === 'Get 1 paper from arXiv', 'the focus on the button that came back');
});

test('the model is asked after a press, and its answer comes with the passage', async () => {
  const part = await page.until(() => page.$('.claims-model'), 'the part for the model');
  assert.match(page.text(part), /1 sentence cites a paper that is here and has no number to compare/);
  assert.match(page.text(part), /four passages go to small at 127\.0\.0\.1:\d+\. A model can be wrong/);
  await page.press('.claims-model button', 'Ask about it');
  const row = await page.until(() => page.byText('.claims-model .claim', /The passage may say otherwise/), 'the answer');
  assert.match(page.text(row), /the gap grows with the temperature.*main\.tex, line 7.*no effect of the temperature on the gap.*One \(2020\)/);
});

test('it says that suggestions count although nobody has decided them', async () => {
  assert.ok(!/suggestion/.test(page.text(page.$('.submit-head'))));
  await ada.call('POST', `/api/projects/${id}/replace`, { query: '1.246(11)', replacement: '1.246(12)', suggest: true });
  await page.press('.submit-again button', 'Compare again');
  await page.until(() => page.byText('.claim', /The abstract gives 1\.246\(12\)\./), 'the suggested number');
  assert.match(page.text(page.$('.submit-head')), /1 suggestion is not decided yet\. The numbers here are read as if it were accepted\./);
  await ada.call('POST', `/api/projects/${id}/replace`, { query: '1.246(12)', replacement: '1.246(11)', suggest: true });
  await page.press('.submit-again button', 'Compare again');
  await page.until(() => page.byText('.claim', /The abstract gives 1\.246\(11\)\./), 'the number from before');
});

test('the check of the whole paper points here', async () => {
  const report = await ada.call('GET', `/api/projects/${id}/submission`);
  assert.deepEqual(report.claims, [
    {
      level: 'advice',
      title: '1 number differs between two places of the paper',
      detail: 'The abstract gives 1.246(11). The text gives 1.246(28), with another error.',
      goTo: 'claims',
    },
  ]);
  await page.press('.submit-parts button', 'Check the paper');
  await page.press('.finding button', 'See both places in Claims');
  await page.until(() => page.$('.claims h1'), 'the comparison');
  page.click(page.$('.claim.problem .claim-quote .link'));
  await page.until(() => !page.$('.submit-view') && page.w.__oolView, 'the text');
  assert.deepEqual(page.errors, []);
});
