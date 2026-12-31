/** Choosing a folder to sync with, on somebody's own computer. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { client, startProcess, tempDirSync } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

const home = tempDirSync('ool-folder-');
let srv: Awaited<ReturnType<typeof startProcess>>;
let page: Page;
let id: string;
const me = () => client(srv.base);
const field = () => page.until(() => page.field(/^Path of the folder/), 'the field');
const open = async () => {
  page.click(await page.until(() => page.$('.project-title'), 'the project'));
  await page.press('.menu button', /Work in your own tools/);
};

before(async () => {
  srv = await startProcess({ OPEN_OVERLEAF_SINGLE_USER: '1' });
  ({ id } = await me().call('POST', '/api/projects', { name: 'Paper', template: 'blank' }));
  page = openPage(srv.base, await bundleClient(), `/project/${id}`, '');
});
after(async () => {
  page.close();
  await srv.stop();
});

test('a path that cannot be used says so beside the field', async () => {
  await open();
  await page.type(await field(), 'papers/one');
  await page.press('button', 'Use this folder');
  await page.until(() => page.byText('.modal .field-error', /whole path/), 'the reason');
  assert.equal(page.field(/^Path of the folder/).getAttribute('aria-invalid'), 'true');
});

test('a folder with files asks first, and can be turned down', async () => {
  const folder = path.join(home, 'paper');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'mine\n');
  await page.type(await field(), folder);
  await page.press('button', 'Use this folder');
  await page.until(() => page.byText('.modal .note', /There is 1 file in this folder already/), 'the question');
  await page.press('button', 'Choose another');
  assert.equal((await field()).value, folder);
  assert.deepEqual(fs.readdirSync(folder), ['notes.txt']);
  await page.press('button', 'Use this folder');
  await page.until(() => page.byText('.modal .note', /There is 1 file/), 'the question again');
  await page.press('.modal .note button', 'Use this folder');
  await page.until(() => page.byText('.modal .folder-name', new RegExp(folder.replace(/[\\.]/g, '\\$&'))), 'the folder');
  assert.ok(fs.existsSync(path.join(folder, 'main.tex')));
  await page.until(() => page.byText('.tree-name', 'notes.txt'), 'the file from the folder');
});

test('when the disk is gone, the editor says so and leads to the folder', async () => {
  await page.press('.modal header button', /.*/).catch(() => {});
  fs.renameSync(home, `${home}-away`);
  try {
    await page.until(() => page.byText('.ed > .banner', /synced folder is not there/), 'the line over the editor', 8000);
    await page.press('.ed > .banner button', 'Show the folder');
    await page.until(() => page.byText('.modal .banner', /goes on/), 'the same in the dialog');
  } finally {
    fs.renameSync(`${home}-away`, home);
  }
  await page.until(() => !page.byText('.banner', /synced folder/), 'the line to go', 8000);
});

test('syncing stops with one press, and the folder stays', async () => {
  await page.press('.modal button', 'Stop syncing');
  await field();
  assert.equal((await me().call('GET', `/api/projects/${id}`)).folderSync.folder, null);
  assert.ok(fs.existsSync(path.join(home, 'paper', 'main.tex')));
});
