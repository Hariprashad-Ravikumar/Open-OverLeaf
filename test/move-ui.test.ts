/** Moving in, as someone sees it in the page. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { startServer, signedIn, type Client } from './helpers.js';
import { openApp } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let page: Awaited<ReturnType<typeof openApp>>;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  page = await openApp(srv.base, ada.cookie);
});
after(async () => {
  page.close();
  await srv.stop();
});

const doc = (body: string, pre = '') => strToU8(`\\documentclass{article}${pre}\\begin{document}${body}\\end{document}`);

test('the page explains the three steps, takes the file and shows how each project did', async () => {
  const desk = await page.until(() => page.$('.first-move'), 'the empty desk');
  assert.match(page.text(desk), /Select your projects.*Download them.*Drop that file here/);
  assert.match(page.text(desk), /Comments, tracked changes and history stay in Overleaf/);
  const outer = zipSync({ 'Good.zip': zipSync({ 'main.tex': doc('Hi') }), 'Lost.zip': zipSync({ 'main.tex': doc('x', '\\usepackage{nosuchthing}') }) });
  const input = desk.querySelector('input[type=file]');
  const file = new page.w.File([outer], 'Overleaf Projects (2 items).zip');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new page.w.Event('change', { bubbles: true }));
  const box = await page.until(() => page.$('.modal.move-in'), 'the window with the list');
  await page.until(() => /2 projects are here\. 1 PDF made\. 1 project needs a look\./.test(page.text(page.$('.move-sum') ?? box)), 'the sum', 60_000);
  assert.match(page.text(page.byText('.move-row', /Good/)), /PDF made, 1 page/);
  const lost = page.text(page.byText('.move-row', /Lost/));
  assert.match(lost, /The package nosuchthing is missing/);
  assert.match(lost, /upload nosuchthing\.sty/);
  // The list behind the window has them already.
  assert.ok(page.byText('.project-name', 'Good'));
  await page.press('.move-in footer button', 'Done');
  assert.equal(page.$('.modal'), null);
  assert.equal(page.$('.move-strip'), null);
  assert.deepEqual(page.errors, []);
});

test('files dropped on the projects page itself open the same list', async () => {
  const zip = (t: string) => new page.w.File([zipSync({ 'main.tex': doc(t) })], `${t}.zip`);
  const drop: any = new page.w.Event('drop', { bubbles: true, cancelable: true });
  drop.dataTransfer = { types: ['Files'], items: [], files: [zip('One'), zip('Two')] };
  page.$('.page').dispatchEvent(drop);
  await page.until(() => page.byText('.move-row', /Two.*PDF made/), 'both projects', 60_000);
  assert.ok(page.byText('.move-row', /One.*PDF made/));
  // Closing goes back to the page, and opening a project works from the list.
  page.click(page.byText('.move-row a.move-open', 'Open'));
  await page.until(() => /^\/project\//.test(page.w.location.pathname), 'the editor');
  assert.deepEqual(page.errors, []);
});

test('the same download on another day is found, and comes again only when someone asks', async () => {
  const later = await openApp(srv.base, ada.cookie);
  const count = async () => (await ada.call<unknown[]>('GET', '/api/projects')).length;
  try {
    const before = await count();
    await later.until(() => later.$('.page'), 'the projects');
    const zip = (t: string) => new later.w.File([zipSync({ 'main.tex': doc(t) })], `${t}.zip`);
    const drop: any = new later.w.Event('drop', { bubbles: true, cancelable: true });
    drop.dataTransfer = { types: ['Files'], items: [], files: [zip('One'), zip('Two')] };
    later.$('.page').dispatchEvent(drop);
    await later.until(() => /2 projects were here already and were left out\./.test(later.$('.move-sum')?.textContent ?? ''), 'the sum', 30_000);
    assert.equal(await count(), before);
    later.click(later.byText('.move-row', /Two/).querySelector('button'));
    await later.until(() => later.byText('.move-row', /Two.*PDF made/), 'the second copy', 60_000);
    assert.equal(await count(), before + 1);
    assert.deepEqual(later.errors, []);
  } finally {
    later.close();
  }
});
