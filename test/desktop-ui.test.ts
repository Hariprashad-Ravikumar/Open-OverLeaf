/** What the page looks like inside the desktop app. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { client, startServer, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

const KEY = 'k'.repeat(43);
const cookie = `ool_desktop=${KEY}`;
let srv: Awaited<ReturnType<typeof startServer>>;
let code: string;
let me: Client;
let id: string;
let newer: string | null = null;
let page: Page;
const pages: Page[] = [];
const open = (path: string, platform = 'linux', status: object = {}) => {
  page = openPage(srv.base, code, path, cookie, (w) => {
    w.desktop = { chooseFolder: async () => null, version: '0.3.0', platform };
    const ask = w.fetch;
    w.fetch = async (url: string, init: any) => {
      const r = await ask(url, init);
      return String(url).endsWith('/api/status') ? new Response(JSON.stringify({ ...((await r.json()) as object), ...status }), r) : r;
    };
  });
  pages.push(page);
};

before(async () => {
  srv = await startServer({ singleUser: true, localGit: true, key: KEY, newer: () => newer });
  me = client(srv.base, cookie);
  ({ id } = await me.call('POST', '/api/projects', { name: 'Pendulum', template: 'blank' }));
  code = await bundleClient();
});
after(async () => {
  for (const p of pages) p.close();
  await srv.stop();
});

test('in place of Share the app says how to write with others', async () => {
  open(`/project/${id}`);
  await page.press('header button', 'Co-authors');
  const window = await page.until(() => page.$('.modal'), 'the window');
  assert.match(page.text(window), /answers only on this computer/);
  assert.ok(!page.byText('button', 'Share'));
  assert.ok(!page.byText('button', 'Chat'));
  await page.press('.modal button', 'Folder sync');
  await page.until(() => page.byText('.modal h3', 'A folder on this computer'), 'the folder');
  assert.ok(page.byText('.modal button', /folder/i), 'a button for the window of the system');
});

test('without LaTeX there is one sentence with one link for the system', async () => {
  const none = { tex: { latexmk: false, synctex: false, engines: {}, version: null, missing: [] } };
  for (const [platform, at] of Object.entries({
    darwin: 'https://tug.org/mactex/',
    win32: 'https://tug.org/texlive/windows.html',
    linux: 'https://tug.org/texlive/quickinstall.html',
  })) {
    open('/', platform, none);
    const line = await page.until(() => page.$('.banner.warn'), 'the line');
    assert.match(page.text(line), /LaTeX was not found on this computer/);
    assert.deepEqual(
      [...line.querySelectorAll('a')].map((a: any) => a.href),
      [at],
    );
  }
});

test('git and assistants get the address of the server, and not the one of the page', async () => {
  open(`/project/${id}`, 'linux', { address: 'http://127.0.0.1:4567' });
  await page.press('header button', 'Pendulum');
  await page.press('button', 'Work in your own tools');
  const values = await page.until(() => {
    const all = page.$$('.modal input').map((i) => i.value);
    return all.length > 1 && all;
  }, 'the fields');
  assert.ok(values.includes(`git clone http://127.0.0.1:4567/git/${id}`), values.join());
  assert.ok(values.includes('http://127.0.0.1:4567/mcp'), values.join());
});

test('a newer version is one line with a link, and there is none otherwise', async () => {
  open('/');
  await page.until(() => page.byText('button, a, h1, h2, h3', /Pendulum/), 'the projects');
  assert.ok(!page.$('.banner.info'));
  newer = '0.4.0';
  open('/');
  const line = await page.until(() => page.$('.banner.info'), 'the line');
  assert.match(page.text(line), /Open-OverLeaf 0\.4\.0 is out/);
});

test('the writing checker comes with the app, and nothing says that it is downloaded', async () => {
  open(`/project/${id}`);
  // A checker that never answers, to see what stands there while it starts.
  page.w.__oolProse = async () => ({ worker: { postMessage() {}, terminate() {} }, url: 'harper' });
  await page.until(() => page.$('[data-rail=settings]'), 'the editor');
  page.click(page.$('[data-rail=settings]'));
  await page.press('.settings-tabs button', 'Editor');
  const note = page.text(page.byText('.setting .muted', /^For papers in English/));
  assert.match(note, /on this computer and sends it nowhere/);
  assert.doesNotMatch(note, /download|MB|browser/);
  page.w.document.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await page.until(() => page.$('[data-rail=writing]'), 'the row of tools');
  page.click(page.$('[data-rail=writing]'));
  const start = await page.until(() => page.$('.writing-start'), 'what it is');
  assert.match(page.text(start), /It comes with the app, so it needs no connection\./);
  assert.doesNotMatch(page.text(start), /download|MB|browser/);
  await page.press('.writing-start button', 'Turn on the writing checker');
  const status = await page.until(() => page.$('.writing-start [role=status]'), 'what it does now');
  assert.equal(page.text(status), 'Starting the writing checker.');
});
