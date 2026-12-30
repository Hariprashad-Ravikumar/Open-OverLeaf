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
  page.click(row.querySelector('button'));
  await page.press('.modal button', 'Remove token');
  await page.until(() => !page.byText('.member-row', new RegExp(forge.origin.slice(8))), 'it is gone');
  assert.equal((await ada.call('GET', '/api/me/hosts')).length, 1);
  assert.deepEqual(
    pages.flatMap((p) => p.errors),
    [],
  );
});
