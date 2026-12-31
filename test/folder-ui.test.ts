/** Choosing a folder to sync with, on somebody's own computer. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

test('with other files in the folder nothing is deleted, and one press writes the project there', async () => {
  const folder = path.join(home, 'stick');
  await me().call('PUT', `/api/projects/${id}/folder-sync`, { on: true, sure: true, path: folder });
  fs.renameSync(folder, `${folder}-away`);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'holiday.txt'), 'x');
  await page.until(() => page.byText('.modal .banner', /files are gone from the synced folder, so nothing was changed here/), 'what is wrong', 8000);
  assert.equal(page.text(page.$('.modal .folder-name')), `Syncs with ${folder}`);
  await page.press('.modal .banner button', 'Write the files again');
  await page.until(() => !page.$('.modal .banner'), 'the line to go', 8000);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['holiday.txt', 'main.tex', 'notes.txt']);
});

test('an open git merge stops the sync, and the editor says so until it is over', async () => {
  const at = `/api/projects/${id}`;
  const [bare, clone] = [path.join(home, 'paper.git'), path.join(home, 'clone')];
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Cy', '-c', 'user.email=cy@example.com', ...args], { cwd: home, stdio: 'ignore' });
  git('init', '-q', '--bare', '-b', 'main', bare);
  await me().call('POST', `${at}/sync/link`, { remote: bare, branch: 'main' });
  await me().call('POST', `${at}/sync`, { message: 'first' });
  git('clone', '-q', bare, clone);
  fs.writeFileSync(path.join(clone, 'notes.txt'), 'theirs\n');
  git('-C', clone, 'commit', '-qam', 'theirs');
  git('-C', clone, 'push', '-q');
  await me().call('PUT', `${at}/upload?path=notes.txt`, 'ours\n', true);
  assert.equal((await me().call('POST', `${at}/sync`, { message: 'second' })).state, 'conflict');
  await page.until(() => page.byText('.modal .banner', /git merge is open in this project/), 'the reason in the dialog', 8000);
  await me().call('POST', `${at}/sync/abort`);
  await page.until(() => !page.$('.modal .banner'), 'the line to go', 8000);
  assert.equal(fs.readFileSync(path.join(home, 'stick', 'notes.txt'), 'utf8'), 'ours\n');
});

test('after a start with other settings the dialog says that nothing syncs, and ends it with one press', async () => {
  page.close();
  await srv.stop();
  srv = await startProcess({ OPEN_OVERLEAF_SINGLE_USER: '1', OPEN_OVERLEAF_DATA_DIR: srv.dataDir, OPEN_OVERLEAF_HOSTS: 'paper.example.org' });
  page = openPage(srv.base, await bundleClient(), `/project/${id}`, '');
  await page.until(() => page.byText('.ed > .banner', /not in step with its folder any more/), 'the line over the editor');
  await page.press('.ed > .banner button', 'Show the folder');
  assert.match(page.text(await page.until(() => page.$('.modal .folder-name'), 'the folder')), /^Not in step with /);
  await page.press('.modal button', 'Stop syncing');
  await page.until(() => page.byText('.modal p', /Off on this server/), 'that it is off');
  assert.ok(!page.$('.ed > .banner'));
});
