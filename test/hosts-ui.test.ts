/** Connecting git hosts on the account page, and choosing between them where a repository is made, linked or imported. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { certificate, standIn, type StandIn } from './githost.js';
import { signedIn, startProcess, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

const cert = certificate();
let srv: Awaited<ReturnType<typeof startProcess>>;
let lab: StandIn;
let forge: StandIn;
let code: string;
let ada: Client;
let page: Page;
const pages: Page[] = [];
const open = (path: string) => {
  page = openPage(srv.base, code, path, ada.cookie);
  pages.push(page);
};
const field = (label: RegExp) => page.until(() => page.field(label), `the field ${label}`);

before(async () => {
  lab = await standIn('gitlab', cert);
  forge = await standIn('forgejo', cert);
  lab.add('group/sub/thesis');
  forge.add('ada-l/notes', false);
  srv = await startProcess({ ...cert.trust, OPEN_OVERLEAF_GIT_HOSTS: '127.0.0.1' });
  code = await bundleClient();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  for (const p of pages) p.close();
  lab.close();
  forge.close();
  await srv.stop();
});

test('without a connected host, the way there is shown', async () => {
  open('/');
  await page.press('button', /Import from git/);
  await page.until(() => page.byText('.modal .note', /connect GitHub, GitLab, Codeberg or a server of your own/), 'the hint');
  assert.ok(!page.$('.modal select'));
});

test('each host has its own way to a token', async () => {
  open('/account');
  await page.until(() => page.byText('h2', 'Git hosts'), 'the part');
  const which = await field(/^Git host/);
  assert.deepEqual(
    [...which.options].map((o: any) => o.textContent),
    ['GitHub', 'GitLab', 'Codeberg', 'Another server'],
  );
  assert.match(page.text(page.$('.steps')), /Contents to Read and write/);
  page.choose(which, 'https://gitlab.com');
  await page.until(() => page.$('.steps a[href^="https://gitlab.com/-/user_settings/personal_access_tokens"]'), 'the page at GitLab');
  assert.ok(page.field(/^GitLab token/));
  page.choose(which, 'https://codeberg.org');
  await page.until(() => page.$('.steps a[href="https://codeberg.org/user/settings/applications"]'), 'the page at Codeberg');
  page.choose(which, 'other');
  await field(/^Address of the server/);
  assert.ok(!page.$('.steps a'), 'nowhere to go yet');
});

test('another server is connected, and an error stays beside the field', async () => {
  await page.type(page.field(/^Token/), 'typed too early');
  await page.type(page.field(/^Address of the server/), forge.origin);
  assert.equal(page.field(/^Token/).value, '', 'a token typed for another address is gone');
  assert.equal(page.$('.steps a').getAttribute('href'), `${forge.origin}/user/settings/applications`);
  await page.type(page.field(/^Token/), 'wrong');
  await page.press('button', 'Connect');
  await page.until(() => /did not accept the token/.test(page.$('#host-error').textContent), 'the error');
  assert.equal(page.field(/^Token/).getAttribute('aria-invalid'), 'true');
  assert.equal(page.w.document.activeElement, page.field(/^Token/), 'and the way to it');
  await page.type(page.field(/^Token/), forge.token);
  await page.press('button', 'Connect');
  const name = forge.origin.slice(8);
  await page.until(() => page.byText('.member-row', new RegExp(`${name}.*Connected as ada-l`)), 'the connected host');
  await page.until(() => /Connect another/.test(page.w.document.activeElement?.textContent ?? ''), 'the focus on what is there now');
  assert.doesNotMatch(page.w.document.body.textContent, /good-token/);

  await page.press('button', /Connect another git host/);
  page.choose(await field(/^Git host/), 'other');
  page.choose(await field(/^What runs there/), 'gitlab');
  await page.type(page.field(/^Address of the server/), lab.origin);
  await page.type(page.field(/^Token/), lab.token);
  await page.press('button', 'Connect');
  await page.until(() => page.$$('.member-row').filter((r) => /Connected as/.test(r.textContent)).length === 2, 'both');
});

test('what is wrong with an address is said there, and the token stays', async () => {
  await page.press('button', /Connect another git host/);
  page.choose(await field(/^Git host/), 'other');
  const address = page.field(/^Address of the server/);
  await page.type(address, 'http://git.example.org');
  page.field(/^Token/).focus();
  await page.until(() => /starts with https/.test(page.$('#address-error').textContent), 'the error, before a token is there');
  assert.equal(address.getAttribute('aria-invalid'), 'true');
  // On a phone the two fields stand one above the other, and the error is read with its own.
  const order = page.$$('#address-error, form select, form input').map((e: any) => e.id || page.text(e.closest('label')));
  const n = order.indexOf('address-error');
  assert.match(order[n - 1], /^Address of the server/);
  assert.match(order[n + 1], /^What runs there/);
  assert.equal(page.field(/^Token/).getAttribute('aria-invalid'), 'false');
  assert.equal(page.text(page.$('#host-error')), '');
  await page.type(page.field(/^Token/), 'a-token');
  await page.press('button', 'Connect');
  assert.equal(page.w.document.activeElement, address, 'nothing is sent, and the focus is where the mistake is');
  await page.type(address, 'https://git.example.org');
  assert.equal(page.text(page.$('#address-error')), '');
  assert.equal(page.field(/^Token/).value, 'a-token', 'the same server');
  await page.type(address, 'https://git.example.org/gitlab');
  assert.equal(page.field(/^Token/).value, 'a-token');
  await page.type(address, 'https://git.example.com');
  assert.equal(page.field(/^Token/).value, '', 'another server');
  // What only the server can tell comes to the same place.
  await page.type(address, '127.0.0.1:1');
  await page.type(page.field(/^Token/), 'a-token');
  await page.press('button', 'Connect');
  await page.until(() => /Nothing answers/.test(page.$('#address-error').textContent), 'the error at the address');
  assert.equal(page.field(/^Token/).value, 'a-token');
  await page.press('button', 'Cancel');
  await page.until(() => /Connect another/.test(page.w.document.activeElement?.textContent ?? ''), 'the way back');
});

test('a token is replaced in place, and the old one stays until the new one works', async () => {
  const name = forge.origin.slice(8);
  const open = () => page.click(page.$(`button[aria-label="Replace the token for ${name}"]`));
  open();
  const token = await field(/^New token/);
  await page.until(() => page.w.document.activeElement === token, 'the focus in the field');
  assert.ok(!page.field(/^Address of the server/), 'the server is known');
  await page.type(token, 'wrong');
  await page.press('button', 'Replace');
  await page.until(() => /did not accept the token/.test(page.$('#host-error').textContent), 'the error');
  assert.equal((await ada.call('GET', `/api/hosts/repos?origin=${encodeURIComponent(forge.origin)}`)).repos.length, 1, 'the old one still works');
  await page.press('button', 'Cancel');
  await page.until(() => page.w.document.activeElement?.getAttribute('aria-label') === `Replace the token for ${name}`, 'back at the button');
  forge.token = 'newer-token';
  open();
  await page.type(await field(/^New token/), 'newer-token');
  await page.press('button', 'Replace');
  await page.until(() => !page.field(/^New token/), 'the form is gone');
  await page.until(() => page.w.document.activeElement?.getAttribute('aria-label') === `Replace the token for ${name}`, 'back at the button');
  assert.equal((await ada.call('GET', `/api/hosts/repos?origin=${encodeURIComponent(forge.origin)}`)).repos.length, 1);
});

test('a new repository is made at the chosen host', async () => {
  const { id } = await ada.call('POST', '/api/projects', { name: 'My paper', template: 'blank' });
  open(`/project/${id}`);
  const rail = await page.until(() => page.$('[data-rail=github]'), 'the button for git');
  assert.match(rail.outerHTML, /Git/);
  page.click(rail);
  await page.until(() => page.byText('.modal h2', 'Git sync'), 'the window');
  page.choose(await field(/^Git host/), lab.origin);
  await page.press('.modal button', new RegExp(`Create it on ${lab.origin.slice(8)} and push`));
  await page.until(() => page.byText('.modal h2', `Sync with ${lab.origin.slice(8)}`), 'the linked project');
  assert.equal(page.$('.sync-remote a').getAttribute('href'), `${lab.origin}/ada-l/My-paper`);
  assert.equal(page.text(page.$('.sync-remote a')), 'ada-l/My-paper');
  assert.match(page.text(page.$('.sync-remote')), /^ada-l\/My-paper branch main/, 'with a space between');
  assert.ok(lab.repos.has('ada-l/My-paper'));
});

test('an import lists what is at the chosen host', async () => {
  open('/');
  await page.press('button', /^(New|New project)$/).catch(() => {});
  await page.press('button', /Import from git/);
  await page.until(() => page.byText('.repo-list button', /ada-l\/notes/), 'the repositories of the first host');
  page.choose(await field(/^Git host/), lab.origin);
  const thesis = await page.until(() => page.byText('.repo-list button', /group\/sub\/thesis private/), 'those of the other');
  assert.ok(!page.byText('.repo-list button', /notes/));
  page.click(thesis);
  await page.until(() => page.field(/^Repository/).value === `${lab.origin}/group/sub/thesis.git`, 'its address');
  await page.press('.modal button', 'Import');
  await page.until(() => /^\/project\//.test(page.w.location.pathname), 'the new project');
});

test('very many repositories are one stop for the keyboard, and can be searched', async () => {
  const many = await standIn('gitlab', cert);
  many.most = 100;
  for (let i = 0; i < 620; i++) many.repos.set(`ada-l/p${String(i).padStart(3, '0')}`, { private: true, at: new Date(1.7e12 + i * 1000).toISOString() });
  await ada.call('PUT', '/api/me/hosts', { kind: 'gitlab', origin: many.origin, token: many.token });
  const { id } = await ada.call('POST', '/api/projects', { name: 'Many', template: 'blank' });
  open(`/project/${id}`);
  page.click(await page.until(() => page.$('[data-rail=github]'), 'the button for git'));
  await page.press('.modal button', 'Use an existing repository');
  page.choose(await field(/^Git host/), many.origin);
  const options = () => page.$$('.repo-list [role=option]');
  await page.until(() => options().length === 500, 'the list');
  const active = () => page.w.document.activeElement;
  assert.deepEqual(
    options()
      .filter((o) => o.tabIndex === 0)
      .map(page.text),
    ['ada-l/p619 private'],
  );
  assert.ok(page.byText('.modal p', /500 of your repositories.*type its address above/), 'it says that there are more');

  options()[0].focus();
  await page.key(active(), 'ArrowDown');
  assert.match(page.text(active()), /p618/);
  assert.equal(options().filter((o) => o.tabIndex === 0).length, 1);
  await page.key(active(), 'End');
  assert.match(page.text(active()), /p120/);
  await page.key(active(), 'ArrowDown');
  assert.match(page.text(active()), /p120/, 'it ends there');
  await page.key(active(), 'Home');
  assert.match(page.text(active()), /p619/);
  // Nothing is chosen on the way, and the window does not lose the focus behind the list.
  assert.equal(page.field(/^Repository/).value, '');
  const link = page.byText('.modal button', 'Link repository');
  assert.ok(link.disabled);
  await page.key(active(), 'Tab');
  assert.ok(page.$('.modal').contains(active()));
  assert.equal(active().getAttribute('aria-label'), 'Close', 'round to the start');

  const find = page.field(/^Find a repository/);
  await page.type(find, 'P61');
  assert.equal(options().length, 10);
  assert.ok(page.byText('.modal [role=status]', '10 repositories found'));
  await page.key(find, 'ArrowDown');
  assert.match(page.text(active()), /p619/);
  page.click(active());
  await page.until(() => page.field(/^Repository/).value === `${many.origin}/ada-l/p619.git`, 'its address');
  assert.equal(options()[0].getAttribute('aria-selected'), 'true');
  await page.type(find, 'nothing like it');
  assert.equal(options().length, 0);
  assert.ok(page.byText('.modal [role=status]', /^No repository/));
  await ada.call('DELETE', `/api/me/hosts?origin=${encodeURIComponent(many.origin)}`);
  many.close();
});

test('the short form says that it is GitHub', async () => {
  await page.type(page.field(/^Repository/), 'ada-l/one');
  await page.until(() => page.byText('#link-hint', /^This is github\.com\/ada-l\/one\./), 'where that leads');
  assert.match(page.field(/^Repository/).getAttribute('aria-describedby'), /link-hint/);
  await page.type(page.field(/^Repository/), 'https://git.example.org/ada-l/one');
  assert.ok(page.byText('#link-hint', /owner\/repo is short for GitHub/));
  open('/');
  await page.press('button', /^(New|New project)$/).catch(() => {});
  await page.press('button', /Import from git/);
  await page.type(await field(/^Repository/), 'ada-l/one');
  await page.until(() => page.byText('#import-hint', /^This is github\.com\/ada-l\/one\./), 'the same in the import');
});

test('a list that does not come says why', async () => {
  forge.odd = (_req, res) => {
    res.writeHead(500).end('{}');
    return true;
  };
  open('/');
  await page.press('button', /^(New|New project)$/).catch(() => {});
  await page.press('button', /Import from git/);
  await page.until(() => page.byText('.modal p', /did not load.*answered with an error \(500\)/), 'the reason');
  forge.odd = null;
  await page.press('.modal button', 'Try again');
  await page.until(() => page.byText('.repo-list button', /ada-l\/notes/), 'the list');
});

test('a token is removed after a question', async () => {
  open('/account');
  const row = await page.until(() => page.byText('.member-row', new RegExp(forge.origin.slice(8))), 'the host');
  page.click(row.querySelector('button[aria-label^=Remove]'));
  await page.press('.modal button', 'Remove token');
  await page.until(() => !page.byText('.member-row', new RegExp(forge.origin.slice(8))), 'it is gone');
  assert.equal((await ada.call('GET', '/api/me/hosts')).length, 1);
  assert.deepEqual(
    pages.flatMap((p) => p.errors),
    [],
  );
});
