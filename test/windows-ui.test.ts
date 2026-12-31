/** Settings and Share, as someone sees them. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, waitFor, type Client } from './helpers.js';
import { openApp } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let page: Awaited<ReturnType<typeof openApp>>;
let p: string;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  await ada.call('POST', '/api/admin/users', { username: 'emmy', name: 'Emmy', password: 'correct horse' });
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id}`;
  page = await openApp(srv.base, ada.cookie, p.replace('/api/projects', '/project'));
  await page.until(() => page.w.__oolView, 'the editor');
});
after(async () => {
  page.close();
  await srv.stop();
});

test('what is the same for everyone stands apart from what is yours', async () => {
  page.click(page.$('[data-rail=settings]'));
  await page.until(() => page.$('.settings-tabs'), 'the settings');
  const groups = page.$$('.settings-tabs > div').map((g) => [...g.children].map(page.text));
  assert.deepEqual(groups, [
    ['For everyone', 'This project'],
    ['Only for you', 'Editor', 'Your shortcuts', 'Keyboard'],
  ]);
  assert.match(page.text(page.$('.settings-body')), /^These are the same for everyone in the project\./);
  page.choose(page.field('Compiler'), 'lualatex');
  await waitFor(async () => (await ada.call('GET', p)).compiler === 'lualatex');
  const tab = page.$('.settings-tabs [aria-selected=true]');
  tab.focus();
  await page.key(tab, 'ArrowDown');
  assert.equal(page.text(page.w.document.activeElement), 'Editor');
  assert.match(page.text(page.$('.settings-body')), /^These are yours and stay in this browser\..*Theme.*While you write/);
  await page.key(page.w.document.activeElement, 'End');
  assert.ok(page.byText('.shortcut', /^Compile/), 'the keyboard shortcuts');
  page.click(page.$('.modal header .icon-btn'));
});

test('sharing says who can get in first, and what each way in lets someone do', async () => {
  await page.press('.topbar button', /^\s*Share$/);
  await page.until(() => page.$$('.invite-link').length === 3, 'the links');
  assert.deepEqual(page.$$('.modal h3').map(page.text), ['Who can get in', 'Links']);
  assert.match(page.text(page.$('.share-add')), /They can change the text and the files/);
  page.choose(page.field('What they can do'), 'reviewer');
  await page.until(() => /They can comment and propose edits/.test(page.text(page.$('.share-add'))), 'the sentence for the role');
  await page.type(page.field('Username'), 'emmy');
  page.$('.share-add').dispatchEvent(new page.w.Event('submit', { bubbles: true, cancelable: true }));
  await page.until(() => page.byText('.member-list .member-row', /Emmy/), 'the new person');
  assert.equal(page.field('Role for Emmy').value, 'reviewer');

  const read = page.byText('.invite-link', /To read/);
  assert.match(page.text(read), /Whoever opens it can read the paper and leave comments/);
  page.click(read.querySelector('button'));
  await page.press('.link-who button', 'Make the link');
  await page.until(() => /\/join\//.test(page.field('Link to read')?.value ?? ''), 'the address');
  page.click(page.byText('.invite-link', /To read/).querySelector('button'));
  await page.until(() => !page.field('Link to read'), 'the link to be off');
  assert.deepEqual(await ada.call('GET', `${p}/share-links`), []);
  assert.deepEqual(page.errors, []);
});
