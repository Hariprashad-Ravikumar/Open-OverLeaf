/** Files from elsewhere, as someone sees them in the editor. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, type Client } from './helpers.js';
import { openPage } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let page: Awaited<ReturnType<typeof openPage>>;
let paper: string;
let shared: string;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  paper = (await ada.call('POST', '/api/projects', { name: 'Paper' })).id;
  shared = (await ada.call('POST', '/api/projects', { name: 'Shared data' })).id;
  await ada.call('PUT', `/api/projects/${shared}/upload?path=refs/all.bib`, Buffer.from('@book{one}\n'), true);
  page = await openPage(srv.base, ada.cookie, `/project/${paper}`);
});
after(async () => {
  page.close();
  await srv.stop();
});

test('a file from another project is added, marked, refreshed and made a normal file', async () => {
  page.click(await page.until(() => page.$('.panel-actions button[aria-label="Add a file from elsewhere"]'), 'the button'));
  await page.press('.add-from .seg button', 'Another project');
  page.choose(await page.until(() => page.field(/^Project/), 'the list of projects'), shared);
  await page.press('.pick-list button', 'refs/all.bib');
  assert.equal(page.field(/^Name in this project/).value, 'all.bib');
  await page.press('.add-from footer button', 'Add the file');
  const row = await page.until(() => page.byText('.tree-row', /all\.bib/), 'the file in the tree');
  await page.until(() => row.querySelector('.link-mark'), 'its mark');
  assert.match(row.querySelector('.link-mark').title, /Copied from Shared data, refs\/all\.bib/);

  page.click(row);
  await page.until(() => /A copy from Shared data, refs\/all\.bib/.test(page.text(page.$('.linked-bar') ?? row)), 'the note above the text');
  assert.equal(page.$('.format-bar'), null);
  await page.until(() => page.w.__oolView?.state.doc.toString().includes('@book{one}'), 'the text');
  assert.equal(page.w.__oolView.state.readOnly, true);

  await ada.call('PUT', `/api/projects/${shared}/upload?path=refs/all.bib`, Buffer.from('@book{two}\n'), true);
  await page.press('.linked-bar button', 'Refresh');
  await page.until(() => page.w.__oolView?.state.doc.toString().includes('@book{two}'), 'the new text');

  await page.press('.linked-bar button', 'Make it a normal file');
  await page.press('.modal footer button', 'Make it a normal file');
  await page.until(() => !page.$('.linked-bar') && page.w.__oolView?.state.readOnly === false, 'an editable file');
  assert.equal(page.$('.link-mark'), null);
  assert.deepEqual(page.errors, []);
});

test('a wrong address is explained in the window, which stays open', async () => {
  page.click(page.$('.panel-actions button[aria-label="Add a file from elsewhere"]'));
  page.type(await page.until(() => page.field(/^Address/), 'the field'), 'http://127.0.0.1:9/data/table.csv');
  await page.sleep(20);
  assert.equal(page.field(/^Name in this project/).value, 'table.csv');
  await page.press('.add-from footer button', 'Add the file');
  await page.until(() => /private network/.test(page.$('.add-from [role=alert]')?.textContent ?? ''), 'what is wrong');
  await page.press('.add-from footer button', 'Cancel');
  assert.equal(page.$('.modal'), null);
});
