/** The projects page, as someone uses it with a mouse and with the keyboard. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, client, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let code: string;
let ada: Client;
let emmy: Client;
let page: Page;
const ids: Record<string, string> = {};
const names = () => page.$$('.papers .project-name').map(page.text);
const box = (name: string) => page.$(`input[aria-label="Select ${name}"]`);
const make = async (c: Client, name: string, body = 'One two.') => {
  const { id } = await c.call('POST', '/api/projects', { name, template: 'blank' });
  await c.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(`\\documentclass{article}\\begin{document}${body}\\end{document}`), true);
  return (ids[name] = id as string);
};
const list = async () => (await ada.call('GET', '/api/projects')) as { id: string; name: string; tags: string[]; archived: boolean; trashed: boolean }[];

before(async () => {
  srv = await startServer();
  code = await bundleClient();
  ada = await signedIn(srv.base, 'ada');
  await ada.call('POST', '/api/admin/users', { username: 'emmy', name: 'Emmy Noether', password: 'correct horse' });
  emmy = client(srv.base);
  await emmy.call('POST', '/api/login', { username: 'emmy', password: 'correct horse' });
});
after(async () => {
  page?.close();
  await srv.stop();
});

test('the empty desk says what to do first, and the example opens with one press', async () => {
  page = openPage(srv.base, code, '/', emmy.cookie);
  await page.until(() => page.$('.first-desk'), 'the empty desk');
  assert.ok(!page.$('.papers'));
  const starts = page.$$('.starts button b').map(page.text);
  assert.match(starts.join(), /^Empty project,Start from a template,Upload a \.zip[^,]*,Import from GitHub,Start with an example$/);
  await page.press('.starts button', /Start with an example/);
  await page.until(() => page.w.__oolView?.state.doc.toString().includes('cup of tea'), 'the example in the editor');
  page.close();
});

test('the paper that was last open is on top, with what is known about it', async () => {
  await make(ada, 'Thesis', 'One two three four.');
  await make(ada, 'Slides');
  await make(ada, 'Zebra notes');
  await make(emmy, 'Joint paper');
  await emmy.call('POST', `/api/projects/${ids['Joint paper']}/members`, { username: 'ada', role: 'viewer' });
  await ada.call('PATCH', `/api/projects/${ids.Thesis}`, { wordGoal: { words: 4000, kind: 'goal' } });
  await ada.call('POST', `/api/projects/${ids.Thesis}/members`, { username: 'emmy', role: 'reviewer' });
  await ada.call('POST', `/api/projects/${ids.Thesis}/compile`, {});
  await emmy.call('POST', `/api/projects/${ids.Thesis}/comments`, { body: 'Why?', file: 'main.tex', anchor: '{}', quote: 'x' });
  await ada.call('GET', `/api/projects/${ids.Thesis}`);
  page = openPage(srv.base, code, '/', ada.cookie);
  const top = await page.until(() => page.$('.last-paper h2') && page.$('.last-paper'), 'the band');
  assert.equal(page.text(top.querySelector('h2')), 'Thesis');
  assert.deepEqual(
    [...top.querySelectorAll('.last-facts li')].map((li) => page.text(li)),
    ['4 of 4,000 words, 1 page', 'With Emmy Noether', 'Compiles without errors, 1 comment is open'],
  );
  assert.deepEqual(
    [...top.querySelectorAll('.last-go a')].map((a: any) => [page.text(a), a.getAttribute('href')]),
    [
      ['Carry on writing', `/project/${ids.Thesis}`],
      ['Read', `/project/${ids.Thesis}?mode=read`],
    ],
  );
  const waiting = await page.until(() => page.$('.band .waiting'), 'what waits, beside it');
  assert.match(page.text(waiting), /Emmy Noether added you/);
});

test('filters, search and sorting', async () => {
  assert.equal(names().length, 4);
  await page.press('.dash-filters button', /^Shared with you/);
  assert.deepEqual(names(), ['Joint paper']);
  await page.press('.dash-filters button', /^Trash/);
  assert.match(page.text(page.$('.papers .empty')), /The trash is empty/);
  await page.press('.dash-filters button', /^All/);
  page.choose(page.$('.sort'), 'name');
  await page.sleep(30);
  assert.deepEqual(names(), ['Joint paper', 'Slides', 'Thesis', 'Zebra notes']);
  await page.key(page.w.document.body, 'k', { ctrlKey: true });
  const search = page.$('.desk-search input');
  assert.equal(page.w.document.activeElement, search);
  await page.type(search, 'noether thes');
  assert.deepEqual(names(), ['Thesis']);
  assert.ok(!page.$('.band'), 'what was found is at the top');
  await page.key(search, 'ArrowDown');
  assert.equal(page.text(page.w.document.activeElement), 'Thesis');
  await page.type(search, 'nothing like it');
  assert.match(page.text(page.$('.papers .empty')), /Nothing here matches/);
  await page.key(search, 'Escape');
  assert.equal(names().length, 4);
});

test('the list has the numbers, is kept, and sorts from its headings', async () => {
  page.click(page.$('button[aria-label="List"]'));
  const row = await page.until(() => page.byText('.project-row', /Thesis/), 'the row');
  assert.equal(page.text(row.querySelector('.col-words')), '4');
  assert.equal(page.text(row.querySelector('.col-owner')), 'You');
  assert.match(page.text(row.querySelector('.col-title')), /1 note/);
  await page.press('.paper-rows th button', 'Words');
  assert.equal(names()[0], 'Thesis');
  assert.equal(page.w.localStorage.getItem('ool.layout'), '"list"');
});

test('several papers are tagged, archived and moved to the trash together', async () => {
  assert.ok(!page.$('.sort'), 'the list sorts from its headings');
  await page.press('.paper-rows th button', 'Title');
  await page.sleep(30);
  page.click(box('Slides'));
  await page.until(() => page.text(page.$('.pick-bar b')) === '1 selected', 'the bar for the selection');
  box('Zebra notes').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
  await page.until(() => page.text(page.$('.pick-bar b')) === '3 selected', 'a range');
  const three = ['Slides', 'Thesis', 'Zebra notes'].map((n) => ids[n]).join(',');
  assert.equal(page.$('.pick-bar a').getAttribute('href'), `/api/projects.zip?ids=${three}`);
  await page.press('.pick-bar button', 'Add tags');
  await page.type(await page.until(() => page.field('Tags'), 'the field'), 'physics, 2027');
  await page.press('.modal button', 'Add tags');
  await page.until(() => page.$$('.papers .tag-chip').length === 6, 'the tags');
  assert.ok(!page.$('.pick-bar'), 'the selection is done with');

  page.click(box('Slides'));
  await page.press('.pick-bar button', 'Archive');
  await page.until(() => names().length === 3, 'one less in the list');
  assert.ok((await list()).find((p) => p.name === 'Slides')!.archived);
  await page.until(() => page.byText('.toast', /archived/), 'the message');
  page.click(page.byText('.toast', /archived/).querySelector('button'));
  await page.until(() => names().length === 4, 'all of them back');

  page.click(box('Joint paper'));
  await page.sleep(20);
  page.click(box('Slides'));
  await page.press('.pick-bar button', 'Move to trash');
  const ask = await page.until(() => page.$('.modal'), 'the question');
  assert.match(page.text(ask), /Move 1 project to the trash and leave 1\?/);
  await page.press('.modal button', 'Move and leave');
  await page.until(() => names().length === 2, 'both gone');
  await page.press('.dash-filters button', /^Trash/);
  await page.until(() => names().join() === 'Slides', 'only the own one in the trash');
  page.click(box('Slides'));
  await page.press('.pick-bar button', 'Restore');
  await page.until(() => page.$('.papers .empty'), 'an empty trash');
  assert.ok((await list()).every((p) => !p.trashed));
  assert.deepEqual(page.errors, []);
});

test('when the server is away the page says so and tries again', async () => {
  await page.press('.dash-filters button', /^All/);
  const real = page.w.fetch;
  page.w.fetch = async () => {
    throw new Error('No connection');
  };
  page.w.document.dispatchEvent(new page.w.Event('visibilitychange'));
  await page.until(() => page.byText('.banner.error', /Could not refresh the list. The server cannot be reached/), 'the message');
  assert.equal(names().length, 3, 'the list stays');
  page.w.fetch = real;
  await page.press('.banner.error button', 'Try again');
  await page.until(() => !page.$('.banner.error'), 'the message to go');
});
