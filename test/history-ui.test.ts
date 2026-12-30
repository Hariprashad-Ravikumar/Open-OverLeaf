/** History, as someone sees it. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryEntry } from '../server/src/git.js';
import { startServer, signedIn, type Client } from './helpers.js';
import { openApp } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let page: Awaited<ReturnType<typeof openApp>>;
let p: string;
const put = (file: string, text: string) => ada.call('PUT', `${p}/upload?path=${file}`, text, true);
const versions = () => ada.call<HistoryEntry[]>('GET', `${p}/history`);
const paper = (...lines: string[]) => ['\\documentclass{article}', '\\begin{document}', ...lines, '\\end{document}', ''].join('\n');
const filler = Array.from({ length: 20 }, (_, i) => `Line ${i} stays.`);

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id}`;
  await put('main.tex', paper('We measure the long period.', ...filler));
  await put('notes.tex', 'Old notes.\n');
  const [first] = await versions();
  await ada.call('PUT', `${p}/history/name`, { sha: first.sha, name: 'Sent to Emmy' });
  await put('main.tex', paper('We measure the short period.', ...filler));
  await versions();
  await ada.call('DELETE', `${p}/files?path=notes.tex`);
  await versions();
  page = await openApp(srv.base, ada.cookie, p.replace('/api/projects', '/project'));
  await page.press('.topbar button', /History/);
  await page.until(() => page.$$('.history-item').length >= 3, 'the versions');
});
after(async () => {
  page.close();
  await srv.stop();
});
const chosen = () => page.$('.history-item[aria-selected="true"]');

test('the arrow keys go through the versions, and the words that changed are marked', async () => {
  assert.match(page.text(page.$('.history-what')), /This is the paper as it is now/);
  assert.ok(!page.byText('.history-acts button', 'Go back to this version'), 'there is nothing to go back to');
  await page.key(chosen(), 'ArrowDown');
  assert.equal(page.w.document.activeElement, chosen());
  await page.until(() => page.$('.diff-line del'), 'the marked words');
  assert.deepEqual([...page.$$('.diff-line del'), ...page.$$('.diff-line ins')].map(page.text), ['long', 'short']);
  const lines = page.$$('.diff-line').length;
  page.click(page.byText('.diff-fold', /^Show \d+ unchanged lines$/));
  await page.until(() => page.$$('.diff-line').length > lines + 10, 'the lines that did not change');
});

test('named versions are found on their own, by name and by person', async () => {
  page.click(page.field('Named only'));
  await page.until(() => page.$$('.history-item').length === 1, 'the named one');
  assert.equal(page.text(page.$('.history-item .version-name')), 'Sent to Emmy');
  page.click(page.field('Named only'));
  await page.type(page.field('Search the versions'), 'emmy');
  assert.equal(page.$$('.history-item').length, 1);
  await page.type(page.field('Search the versions'), 'nobody');
  assert.match(page.text(page.$('.history-scroll')), /No version matches/);
  await page.type(page.field('Search the versions'), '');
});

test('a version gets a name', async () => {
  await page.press('.history-acts button', 'Name this version');
  await page.type(await page.until(() => page.$('.modal input'), 'the name'), 'After the talk');
  await page.press('.modal button', 'Save the name');
  await page.until(() => page.byText('.history-what h2', 'After the talk'), 'the name in the heading');
  assert.match(page.text(chosen()), /After the talk/);
});

test('the changes show on the page too', async (t) => {
  if (!(await ada.call('GET', '/api/status')).tex.latexdiff) return t.skip('latexdiff is not installed');
  await page.press('.history-bar .seg button', 'On the page');
  await page.until(() => page.$('.history-pages'), 'the marked pages', 60_000);
  await page.press('.history-bar .seg button', 'Text');
  await page.until(() => page.$('.diff-line'), 'the text again');
});

test('any two versions are compared, and a file or all of them come back', async () => {
  await page.press('.history-item', /Sent to Emmy/);
  page.choose(page.$('.history-bar select'), 'now');
  await page.until(() => page.$$('.history-files button').length === 2, 'both files');
  await page.press('.history-files button', /notes\.tex/);
  await page.press('.history-file-head button', 'Bring this file back');
  assert.match(page.text(page.$('.modal')), /notes\.tex becomes what it was in the version "Sent to Emmy".*nothing is lost/);
  await page.press('.modal button', 'Bring this file back');
  await page.until(() => page.byText('.toast', 'notes.tex is back'), 'the news');
  assert.equal(await (await ada.fetchRaw(`${p}/raw?path=notes.tex`)).text(), 'Old notes.\n');

  await page.press('.history-item', /Sent to Emmy/);
  await page.press('.history-acts button', 'Go back to this version');
  await page.press('.modal button', 'Go back to this version');
  await page.until(() => page.byText('.toast', /The paper is back at "Sent to Emmy"/), 'the news');
  assert.match(await (await ada.fetchRaw(`${p}/raw?path=main.tex`)).text(), /long period/);
  assert.deepEqual(page.errors, []);
});
