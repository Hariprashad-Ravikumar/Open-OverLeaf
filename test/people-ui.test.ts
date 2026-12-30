import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, client, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let code: string;
let ada: Client;
let emmy: Client;
let id: string;
let token: string;
let owner: Page;
let guest: Page;
const pages: Page[] = [];
const open = (path: string, cookie = '') => {
  const p = openPage(srv.base, code, path, cookie);
  pages.push(p);
  return p;
};

before(async () => {
  srv = await startServer();
  code = await bundleClient();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Shared paper', template: 'blank' }));
});
after(async () => {
  for (const p of pages) p.close();
  await srv.stop();
});

test('the owner makes a link that needs no account', async () => {
  owner = open(`/project/${id}?open=share`, ada.cookie);
  await owner.until(() => owner.byText('.modal h2', 'Share'), 'the share dialog, from the address');
  assert.equal(owner.w.location.search, '', 'a reload does not open it again');
  const rows = await owner.until(() => owner.$$('.invite-link').length === 3 && owner.$$('.invite-link'), 'three links');
  assert.ok(!owner.byText('.modal label', /no account needed/));
  owner.click(rows[2].querySelector('button'));
  const box = await owner.until(() => owner.byText('.modal label', /no account needed/)?.querySelector('input'), 'the choice for guests');
  assert.equal(box.checked, false, 'off unless chosen');
  owner.click(box);
  await owner.until(() => owner.byText('.modal label', /no account needed/).querySelector('input').checked, 'the choice to be saved');
  assert.equal(owner.$$('.modal label.check').length, 1, 'there is no such choice for people who edit');
  token = owner.$('.invite-link input[readonly]').value.split('/').pop();
  owner.click(owner.$('.modal header .icon-btn'));
});

test('someone who has never been here is in the project after typing a name', async () => {
  guest = open(`/join/${token}`);
  await guest.until(() => guest.byText('h1', 'Shared paper'), 'the name of the project');
  assert.match(guest.$('.auth-card').textContent, /ADA shared this LaTeX project with you/);
  assert.equal(guest.$$('.auth-card input').length, 1);
  assert.equal(guest.$$('.auth-card button').length, 1);
  await guest.type(guest.$('.auth-card input'), 'Emmy');
  guest.$('form').dispatchEvent(new guest.w.Event('submit', { bubbles: true, cancelable: true }));
  await guest.until(() => guest.w.location.pathname === `/project/${id}` && guest.$('.cm-content'), 'the editor');
  emmy = client(srv.base, guest.cookie);
  assert.equal((await emmy.call('GET', '/api/me')).user.name, 'Emmy (guest)');
  assert.ok(!guest.$('[data-rail="github"]'));
  assert.ok(guest.$('[data-rail="chat"]'));
  guest.click(guest.$('.project-title'));
  await guest.until(() => guest.$('.menu'), 'the menu');
  assert.ok(!guest.byText('.menu button', /Make a copy|own tools/));
  await guest.key(guest.w.document.body, 'Escape');
  await owner.until(() => owner.$('.presence [title*="Emmy (guest)"]'), 'the guest beside the owner');
});

test('typing @ offers people, and a mention shows as a chip for both', async () => {
  owner.click(owner.$('[data-rail="chat"]'));
  const box = await owner.until(() => owner.$('.chat-input textarea'), 'the chat');
  await owner.type(box, 'Welcome @em');
  const option = await owner.until(() => owner.$('[role="option"][aria-selected="true"]'), 'the list');
  assert.match(option.textContent, /Emmy \(guest\)/);
  assert.equal(owner.$$('[role="option"]').length, 1);
  assert.equal(box.getAttribute('aria-activedescendant'), option.id);
  await owner.key(box, 'Escape');
  assert.ok(!owner.$('[role="option"]') && owner.$('.chat-input textarea'), 'Escape closes only the list');
  await owner.type(box, 'Welcome @emm');
  await owner.key(box, 'Enter');
  assert.equal(box.value, 'Welcome @Emmy (guest) ');
  await owner.key(box, 'Enter');
  await owner.until(() => owner.$('.chat-msg .mention')?.textContent === '@Emmy (guest)', 'the chip');
  assert.equal(box.value, '');
  // The guest hears about it at once, and is taken to the chat.
  await guest.until(() => guest.byText('.toast', /ADA mentioned you in the chat/), 'the news');
  await guest.press('.toast button', 'Show');
  await guest.until(() => guest.$('.chat-msg .mention.me'), 'the chat with the mention');
});

test('a guest asks to suggest, and the owner says yes on the projects page', async () => {
  await guest.press('.topbar button', /^\s*Share$/);
  await guest.until(() => guest.byText('.modal button', 'Make an account to edit'), 'the way to edit');
  await guest.press('.modal button', 'Ask to suggest');
  await guest.until(() => guest.byText('.modal .requests', /You asked to suggest changes/), 'the open request');
  guest.click(guest.$('.modal header .icon-btn'));
  owner.click(owner.$('.topbar .brand'));
  const list = await owner.until(() => owner.$('.waiting'), 'the waiting list');
  assert.match(list.textContent, /Emmy \(guest\) asks to suggest changes in this project/);
  await owner.press('.waiting button', 'Accept');
  await owner.until(() => !owner.$('.waiting'), 'the list to go when nothing waits');
  await guest.until(() => guest.byText('.mode-select', /Suggesting/), 'the guest can suggest without opening the project again');
  assert.equal((await emmy.call('GET', `/api/projects/${id}`)).role, 'reviewer');
});

test('a mention in a comment leads to its thread', async () => {
  const me = (await ada.call('GET', '/api/me')).user;
  const { threadId } = await emmy.call('POST', `/api/projects/${id}/comments`, {
    body: `Is this right, @[${me.id}]?`,
    file: 'main.tex',
    anchor: '{}',
    quote: 'x',
  });
  owner.w.dispatchEvent(new owner.w.Event('ool:waiting'));
  const line = await owner.until(() => owner.byText('.waiting-open', /mentioned you in a comment on main\.tex/), 'the mention');
  assert.match(line.textContent, /Is this right, @ADA\?/);
  owner.click(line);
  const thread = await owner.until(() => owner.$('.comment-thread.asked'), 'the thread');
  assert.equal(thread.id, `thread-${threadId}`);
  const reply = thread.querySelector('.row input');
  await owner.type(reply, 'Yes, @Emmy (guest).');
  await owner.key(reply, 'Enter');
  await owner.until(() => owner.$$('.comment-thread .mention').some((m) => m.textContent === '@Emmy (guest)'), 'the reply');
  assert.deepEqual((await ada.call('GET', '/api/waiting')).items, []);
});

test('a remark on the whole paper shows in the list of comments, and its mention leads there', async () => {
  const me = (await ada.call('GET', '/api/me')).user;
  const { note } = await emmy.call('POST', `/api/projects/${id}/notes`, { body: `A fine paper, @[${me.id}]` });
  owner.w.dispatchEvent(new owner.w.Event('ool:waiting'));
  owner.click(await owner.until(() => owner.byText('.waiting-open', /mentioned you in a comment on the paper/), 'the mention'));
  const thread = await owner.until(() => owner.$(`#thread-${note.id}`), 'the thread');
  assert.match(thread.textContent, /About the whole paper/);
  assert.equal(thread.querySelector('.quote-btn'), null, 'there is no place to go to');
  await emmy.call('DELETE', `/api/projects/${id}/comments/${note.id}`);
  await emmy.call('POST', `/api/projects/${id}/finished`, { body: 'Good to go' });
  owner.w.dispatchEvent(new owner.w.Event('ool:waiting'));
  const line = await owner.until(() => owner.byText('.waiting-open', /has read the paper/), 'the news');
  assert.match(line.textContent, /Good to go/);
  for (const c of await ada.call('GET', `/api/projects/${id}/comments`))
    if (c.body === 'Good to go') await ada.call('DELETE', `/api/projects/${id}/comments/${c.id}`);
  for (const i of (await ada.call('GET', '/api/waiting')).items) await ada.call('DELETE', `/api/waiting/${i.id}`);
});

test('archiving takes a project out of the main list and gives it back', async () => {
  owner.click(owner.$('.topbar .brand'));
  const card = await owner.until(() => owner.byText('.project-card', /Shared paper/), 'the project');
  owner.click(card.querySelector('.menu-wrap button'));
  await owner.press('.menu button', 'Archive');
  await owner.until(() => !owner.$('.project-card'), 'an empty main list');
  await owner.press('.dash-filters button', /Archived/);
  owner.click((await owner.until(() => owner.byText('.project-card', /Shared paper/), 'the archive')).querySelector('.menu-wrap button'));
  await owner.press('.menu button', 'Take out of the archive');
  await owner.until(() => !owner.$('.project-card'), 'an empty archive');
  await owner.press('.dash-filters button', /All projects/);
  await owner.until(() => owner.byText('.project-card', /Shared paper/), 'the project back');
});

test('a guest has a page of their own, and turns into an account there', async () => {
  await ada.call('PATCH', '/api/admin/settings', { allowSignup: true });
  const p = open('/', guest.cookie);
  await p.until(() => p.byText('.guest-projects a', 'Shared paper'), 'the project');
  assert.ok(!p.byText('button', /New project/));
  const [username, password] = await p.until(() => p.$$('.grid2 input').length === 2 && p.$$('.grid2 input'), 'the form');
  await p.type(username, 'emmy');
  await p.type(password, 'correct horse');
  p.$('.grid2')
    .closest('form')
    .dispatchEvent(new p.w.Event('submit', { bubbles: true, cancelable: true }));
  await p.until(() => p.byText('h1', 'All projects'), 'the projects page of an account');
  assert.equal((await client(srv.base, p.cookie).call('GET', '/api/me')).user.name, 'Emmy');
});

test('the owner hands the project over from the share dialog', async () => {
  await owner.until(() => owner.byText('.project-card', /Shared paper/), 'the project');
  owner.click(owner.$('.project-card a'));
  await owner.press('.topbar button', /^\s*Share$/);
  owner.click(await owner.until(() => owner.$('[aria-label="More for Emmy"]'), 'the menu for Emmy'));
  await owner.press('.menu button', 'Make the owner');
  await owner.press('.modal.confirm button', 'Make them the owner');
  await owner.until(() => owner.byText('.member-row', /Emmy.*Owner/), 'the new owner');
  assert.equal((await ada.call('GET', `/api/projects/${id}`)).role, 'editor');
  assert.deepEqual([...owner.errors, ...guest.errors], []);
});
