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
  assert.doesNotMatch(owner.w.location.search, /open/, 'a reload does not open it again');
  const rows = await owner.until(() => owner.$$('.invite-link').length === 3 && owner.$$('.invite-link'), 'three links');
  // The text takes the focus when it has opened, which is a moment after the window here.
  await owner.until(() => owner.$('.cm-content'), 'the text');
  owner.click(rows[2].querySelector('button'));
  const choices = await owner.until(() => owner.$$('.link-who input[type=radio]').length === 2 && owner.$$('.link-who input[type=radio]'), 'who will open it');
  assert.equal(owner.w.document.activeElement.outerHTML.slice(0, 200), choices[0].outerHTML, 'the question has the focus');
  assert.ok(choices[0].checked && /Anyone, with just a name/.test(choices[0].closest('label').textContent), 'a reader needs no account');
  assert.ok(!owner.$('.invite-link input[readonly]'), 'there is no link before the answer');
  await owner.press('.link-who button', 'Make the link');
  await owner.until(() => owner.$('.invite-link input[readonly]'), 'the link');
  assert.equal(owner.field(/^Who can open it/).value, 'anyone');
  owner.click(owner.$$('.invite-link')[0].querySelector('button'));
  const edits = await owner.until(() => owner.$$('.link-who input[type=radio]').length === 2 && owner.$$('.link-who input[type=radio]'), 'who will edit');
  assert.ok(!edits[0].checked && edits[1].checked, 'editing asks for an account until the owner says otherwise');
  assert.match(edits[0].closest('label').textContent, /Anyone with this link can change and delete files\./);
  await owner.press('.link-who button', 'Make the link');
  await owner.until(() => owner.$$('.invite-link input[readonly]').length === 2, 'a link to edit');
  const forEdit = owner.$$('.invite-link')[0].querySelector('.link-for select');
  owner.choose(forEdit, 'anyone');
  await owner.press('.modal.confirm button', 'Let anyone edit');
  await owner.until(() => /Anyone with this link can change and delete files\./.test(owner.$$('.invite-link')[0].textContent), 'what such a link allows');
  owner.click(owner.$$('.invite-link')[0].querySelector('button'));
  await owner.until(() => owner.$$('.invite-link input[readonly]').length === 1, 'the link to edit is off again');
  token = owner.$('.invite-link input[readonly]').value.split('/').pop();
  owner.click(owner.$('.modal header .icon-btn'));
});

test('someone who has never been here is in the project after typing a name', async () => {
  guest = open(`/join/${token}`);
  await guest.until(() => guest.byText('h1', 'Shared paper'), 'the name of the project');
  assert.match(guest.$('.auth-card').textContent, /ADA shared this paper with you/);
  assert.equal(guest.$$('.auth-card input').length, 1);
  assert.equal(guest.$$('.auth-card button').length, 1);
  await guest.type(guest.$('.auth-card input'), 'Emmy');
  guest.$('form').dispatchEvent(new guest.w.Event('submit', { bubbles: true, cancelable: true }));
  await guest.until(() => guest.w.location.pathname === `/project/${id}` && guest.$('.read-pane'), 'the paper to read');
  assert.deepEqual(
    guest.$$('.modes button').map((b) => b.dataset.mode),
    ['read'],
    'someone who came to read sees one thing',
  );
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

test('an address with Submit in it opens the paper for a guest, who has no Submit', async () => {
  const other = open(`/project/${id}?mode=submit`, guest.cookie);
  await other.until(() => other.$('.read-pane'), 'the paper to read');
  assert.ok(!other.$('.submit-view'));
  await other.until(() => /mode=read/.test(other.w.location.search), 'the address of what is shown');
});

test('a guest goes on as the same person on another device', async () => {
  guest.click(guest.$('.project-title'));
  await guest.press('.menu button', 'Use another device as the same person');
  await guest.press('.modal button', 'Make a link for another device');
  const link = (await guest.until(() => guest.field('Your link for another device'), 'the link')).value;
  assert.match(link, /\/same\/[\w-]{20,}$/);
  assert.ok(guest.$('.modal svg.qr path').getAttribute('d').length > 500, 'the code for a camera');
  guest.click(guest.$('.modal header .icon-btn'));
  const tablet = open(new URL(link).pathname);
  await tablet.until(() => tablet.byText('h1', 'Go on as Emmy'), 'whose link it is');
  tablet.$('form').dispatchEvent(new tablet.w.Event('submit', { bubbles: true, cancelable: true }));
  await tablet.until(() => tablet.w.location.pathname === `/project/${id}` && tablet.$('.read-pane'), 'the paper');
  assert.equal((await client(srv.base, tablet.cookie).call('GET', '/api/me')).user.id, (await emmy.call('GET', '/api/me')).user.id);
  tablet.close();
  const late = open(new URL(link).pathname);
  await late.until(() => late.byText('.auth-lead', /used already/), 'the reason');
  late.close();
});

test('a link for people with an account says so on the page where they sign in', async () => {
  const link = await ada.call('POST', `/api/projects/${id}/share-links`, { role: 'editor' });
  const p = open(`/join/${link.token}`);
  await p.until(() => p.byText('h1', 'Sign in'), 'the page to sign in');
  assert.match(p.text(p.$('.auth-lead')), /for people with an account on this server.*Ask whoever sent the link for one that needs only a name/);
  assert.doesNotMatch(p.w.document.body.textContent, /Shared paper/, 'a stranger learns nothing about the project');
  p.close();
  await ada.call('DELETE', `/api/projects/${id}/share-links/${link.token}`);
});

test('the owner sees two guests of one name and makes them one', async () => {
  const other = client(srv.base);
  await other.call('POST', `/api/join/${token}/guest`, { name: 'Emmy' });
  await owner.press('.topbar button', /^\s*Share$/);
  const rows = await owner.until(() => {
    const all = owner.$$('.member-row').filter((r) => /Emmy \(guest\)/.test(r.textContent));
    return all.length === 2 && all;
  }, 'both');
  assert.match(owner.text(rows[1]), /There are two with this name/);
  const ids = (await ada.call<any[]>('GET', `/api/projects/${id}/members`)).filter((m) => m.guest).map((m) => m.id);
  const mine = (await emmy.call('GET', '/api/me')).user.id;
  owner.click(rows[ids.findIndex((x) => x !== mine)].querySelector('[aria-label^="More for"]'));
  await owner.press('.menu button', 'Same person as the other one');
  await owner.press('.modal.confirm button', 'Yes, make them one person');
  await owner.until(() => owner.$$('.member-row').filter((r) => /Emmy \(guest\)/.test(r.textContent)).length === 1, 'one of them');
  assert.equal((await other.call('GET', '/api/me')).user.id, mine);
  owner.click(owner.$('.modal header .icon-btn'));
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
  assert.ok(!guest.byText('.topbar button', /^(Share|People)$/), 'they have nothing to share');
  guest.click(guest.$('.project-title'));
  await guest.until(() => guest.$('.menu'), 'the menu');
  assert.ok(!guest.byText('.menu a, .menu button', /source|Submit|GitHub|own tools|copy/i), 'only what a reader has a use for');
  await guest.press('.menu button', 'Who is in the project');
  await guest.until(() => guest.byText('.modal button', 'Ask to edit'), 'the way to edit');
  await guest.press('.modal button', 'Ask to suggest');
  await guest.until(() => guest.byText('.modal .requests', /You asked to suggest changes/), 'the open request');
  guest.click(guest.$('.modal header .icon-btn'));
  owner.click(owner.$('.topbar .brand'));
  const list = await owner.until(() => owner.$('.waiting'), 'the waiting list');
  assert.match(list.textContent, /Emmy \(guest\) asks to suggest changes in this project/);
  await owner.press('.waiting button', 'Accept');
  await owner.until(() => !owner.$('.waiting'), 'the list to go when nothing waits');
  await guest.until(() => guest.byText('.topbar .tag', 'View only') === undefined, 'the guest to hear of it');
  guest.click(guest.$('.project-title'));
  await guest.press('.menu button', 'Open the source');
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
  const line = await owner.until(() => owner.byText('.waiting-open', /mentioned you in a comment on “x”/), 'the mention');
  assert.match(line.textContent, /Is this right, @ADA\?/);
  owner.click(line);
  const thread = await owner.until(() => owner.$('.cm-notes .note-card.active'), 'the remark beside the text');
  assert.equal(thread.dataset.note, threadId);
  assert.equal(thread.getAttribute('aria-label'), 'Comment by Emmy (guest)');
  assert.doesNotMatch(owner.w.location.search, /thread/);
  owner.click(thread.querySelector('[aria-label="Reply to Emmy (guest)"]'));
  const reply = await owner.until(() => owner.$('.note-answer textarea'), 'room for an answer');
  await owner.type(reply, 'Yes, @Emmy (guest).');
  await owner.key(reply, 'Enter');
  await owner.until(() => owner.$$('.cm-notes .mention').some((m) => m.textContent === '@Emmy (guest)'), 'the reply');
  assert.deepEqual((await ada.call('GET', '/api/waiting')).items, []);
  // One's own words can be put right, and nobody else's.
  const pencils = owner.$$('.cm-notes [aria-label="Edit what you wrote"]');
  assert.equal(pencils.length, 1);
  owner.click(pencils[0]);
  const edit = await owner.until(() => owner.$('.note-answer textarea'), 'the field');
  assert.equal(edit.value, 'Yes, @Emmy (guest).');
  await owner.type(edit, 'Yes, it is.');
  await owner.key(edit, 'Escape');
  assert.ok(owner.$('.note-answer textarea'), 'Escape keeps what was typed');
  await owner.press('.note-answer button', 'Save');
  await owner.until(() => owner.byText('.cm-notes .comment-body', 'Yes, it is.'), 'the new words');
  assert.match(owner.text(owner.$$('.cm-notes .note-message')[1]), /, edited/);
});

test('a remark on the whole paper is among all notes, under the heading of the paper itself', async () => {
  const { note } = await emmy.call('POST', `/api/projects/${id}/notes`, { body: 'A fine paper' });
  await owner.press('.editor-foot [data-rail=review]', /note/i);
  const thread = await owner.until(() => owner.$(`.all-notes-list [data-note="${note.id}"]`), 'the remark');
  assert.match(thread.textContent, /The whole paper/);
  await emmy.call('DELETE', `/api/projects/${id}/comments/${note.id}`);
  await owner.until(() => !owner.$(`.all-notes-list [data-note="${note.id}"]`), 'the remark to go');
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
  await owner.press('.dash-filters button', /^All/);
  await owner.until(() => owner.byText('.project-card', /Shared paper/), 'the project back');
});

test('a guest has a page of their own, and turns into an account there', async () => {
  await ada.call('PATCH', '/api/admin/settings', { allowSignup: true });
  const p = open('/', guest.cookie);
  await p.until(() => p.byText('.guest-projects a', 'Shared paper'), 'the project');
  assert.ok(!p.$('.new-btn'));
  // Six papers fill the screen, so what happened stands above them, and with each one.
  const emmy = client(srv.base, guest.cookie);
  const { note } = await emmy.call('POST', `/api/projects/${id}/notes`, { body: 'Is that so?' });
  await emmy.call('POST', `/api/projects/${id}/finished`, {});
  await ada.call('POST', `/api/projects/${id}/comments`, { threadId: note.id, body: 'It is.' });
  const news = open('/', guest.cookie);
  const own = await news.until(() => news.byText('.guest-projects li', /You finished on \d+ \w+ ?2 answers for you/), 'the news of the paper');
  assert.ok(news.$('.waiting').compareDocumentPosition(own) & 4, 'the list of news comes first');
  const [username, password] = await p.until(() => p.$$('.grid2 input').length === 2 && p.$$('.grid2 input'), 'the form');
  const send = () =>
    p
      .$('.grid2')
      .closest('form')
      .dispatchEvent(new p.w.Event('submit', { bubbles: true, cancelable: true }));
  await p.type(username, 'ada');
  await p.type(password, 'correct horse');
  send();
  await p.until(() => username.getAttribute('aria-invalid') === 'true', 'the name that is taken');
  assert.match(p.text(p.w.document.getElementById(username.getAttribute('aria-describedby'))), /taken|already|exists/i);
  assert.equal(password.getAttribute('aria-invalid'), 'false');
  await p.type(username, 'emmy');
  send();
  await p.until(() => p.$('.page.desk'), 'the projects page of an account');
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
