import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start } from '../server/src/index.js';
import { memoryStore, type Store } from '../client/src/local/store.js';
import { client, tempDir, waitFor, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

// The real client in jsdom, with a server that goes away and comes back at the same address.
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
let srv: Awaited<ReturnType<typeof start>>;
let dataDir: string;
let code: string;
let c: Client;
let id: string;
const pages: Page[] = [];

const up = async () => {
  srv = await start({ port, host: '127.0.0.1', dataDir, snapshotMinutes: 60 } as any);
  // Node may still hold a connection to the server from before.
  await waitFor(() =>
    fetch(`${base}/api/status`).then(
      (r) => r.ok,
      () => false,
    ),
  );
};
const down = () => srv.stop();
const onDisk = (file: string) => fs.readFileSync(path.join(dataDir, 'projects', id, file), 'utf8');
const visit = (at: string, store: Store, cookie = c.cookie) => {
  const page = openPage(base, code, at, cookie, (w) => (w.__oolStore = store));
  pages.push(page);
  return page;
};
const opened = (p: Page, has: string) =>
  p.until(() => p.w.__oolView?.dom.isConnected && p.w.__oolView.state.doc.toString().includes(has) && p.w.__oolView, `an editor with ${has}`);
const type = (view: any, text: string) => view.dispatch({ changes: { from: 0, insert: text } });
/** Would the browser ask before it closes the tab? */
const asks = (p: Page) => !p.w.dispatchEvent(new p.w.Event('beforeunload', { cancelable: true }));
const keys = (store: Store) => store.keys('');

before(async () => {
  dataDir = await tempDir();
  code = await bundleClient();
  await up();
  c = client(base);
  await c.call('POST', '/api/setup', { username: 'ada', name: 'Ada', password: 'correct horse' });
  ({ id } = await c.call('POST', '/api/projects', { name: 'Train', template: 'blank' }));
  await c.call('POST', `/api/projects/${id}/files`, { path: 'two.tex', content: 'The second file.' });
  await c.call('POST', `/api/projects/${id}/files`, { path: 'three.tex', content: 'The third file.' });
});
after(async () => {
  for (const p of pages) p.close();
  await srv.stop();
});

test('text typed without a connection survives a closed tab and a server that restarts', async () => {
  const store = memoryStore();
  const p = visit(`/project/${id}`, store);
  const view = await opened(p, 'documentclass');
  await waitFor(async () => (await keys(store)).some((k) => k.includes('/s/')));
  await down();
  await p.until(() => p.$('.banner.info'), 'the note about the connection');
  assert.match(p.$('.banner.info').textContent, /safe on this device.*Keep this page open/);
  assert.ok(!asks(p), 'nothing was typed yet');
  type(view, '% typed on a train\n');
  await waitFor(async () => (await keys(store)).some((k) => k.includes('/u/')));
  assert.ok(asks(p), 'the text is safe, and the page would not load again');
  await p.sleep(2500);
  assert.equal(p.$('.toast.error'), null, 'compiling as you type rests and shows no error');
  p.close();
  await up();
  // The project is not even opened again.
  const q = visit('/', store);
  await waitFor(() => onDisk('main.tex').startsWith('% typed on a train\n'), 15_000);
  await waitFor(async () => !(await keys(store)).some((k) => k.includes('/u/')));
  q.close();
});

test('without a connection a known file opens, and an unknown one leaves the open one where it is', async () => {
  const store = memoryStore();
  const p = visit(`/project/${id}`, store);
  await opened(p, 'documentclass');
  p.click(await p.until(() => p.byText('.tree-name', 'two.tex'), 'two.tex'));
  type(await opened(p, 'second file'), 'Online. ');
  await waitFor(() => onDisk('two.tex').startsWith('Online.'));
  await p.sleep(300);
  await down();
  await p.until(() => p.$('.banner.info'), 'the note about the connection');
  type(p.w.__oolView, 'Offline. ');
  p.click(p.byText('.tree-name', 'main.tex'));
  type(await opened(p, 'documentclass'), '% also offline\n');
  assert.ok(p.$('.banner.info'), 'the note stays with another file');
  p.click(p.byText('.tree-name', 'three.tex'));
  await p.until(() => p.byText('.toast', /three\.tex/), 'why three.tex does not open');
  await p.sleep(200);
  assert.match(p.w.__oolView.state.doc.toString(), /also offline/);
  assert.ok(p.w.__oolView.dom.isConnected);
  p.click(p.byText('.tree-name', 'two.tex'));
  await opened(p, 'Offline. Online.');
  await up();
  await waitFor(() => onDisk('two.tex').startsWith('Offline. Online.') && onDisk('main.tex').includes('% also offline'), 20_000);
  await p.until(() => !p.$('.banner.info'), 'the note to go');
  assert.equal(onDisk('two.tex').split('Offline.').length, 2, 'once');
  p.click(await p.until(() => p.byText('.tree-name', 'three.tex'), 'three.tex'));
  await opened(p, 'third file');
  assert.deepEqual(p.errors, []);
  p.close();
});

test('an answer to a reviewer goes out when the connection is back, from another tab too', async () => {
  const points = ['Too long.', 'Too short.'].map((text, i) => ({ reviewer: 'Reviewer 1', label: `${i + 1}`, text }));
  await c.call('POST', `/api/projects/${id}/reply`, { points });
  const answers = async () => (await c.call('GET', `/api/projects/${id}/reply`)).points.map((x: any) => x.answer);
  const store = memoryStore();
  const reply = async () => {
    const p = visit(`/project/${id}`, store);
    await opened(p, 'documentclass');
    await p.press('.modes button', /Submit/);
    await p.press('.submit-parts button', 'Reply to reviewers');
    await p.until(() => p.$$('.point textarea').length === 2, 'the points');
    return p;
  };
  const p = await reply();
  await down();
  await p.type(p.$$('.point textarea')[0], 'We cut it.');
  await p.type(p.$$('.point textarea')[1], 'We added to it.');
  await p.until(() => p.byText('.point-saved', 'Kept on this device'), 'the truth about where it is');
  await up();
  await waitFor(async () => (await answers()).join() === 'We cut it.,We added to it.', 20_000);
  await p.until(() => p.byText('.point-saved', /Saved, last by Ada/), 'the news');
  await down();
  await p.type(p.$$('.point textarea')[0], 'We cut it by half.');
  p.close();
  await up();
  const q = await reply();
  await waitFor(async () => (await answers())[0] === 'We cut it by half.', 15_000);
  assert.deepEqual(q.errors, []);
  q.close();
});

test('someone else’s compile that ended while the connection was gone does not go on forever here', async () => {
  const p = visit(`/project/${id}`, memoryStore());
  await opened(p, 'documentclass');
  const busy = () => p.byText('button', 'Stop');
  await p.until(() => !busy() && p.byText('button', 'Compile'), 'the first compile to end', 30_000);
  srv.core.events.emit(id, { type: 'compile', state: 'running', part: false });
  await p.until(busy, 'the compile of somebody else');
  await down();
  await up();
  await p.until(() => !busy() && p.byText('button', 'Compile'), 'the truth about the compile', 12_000);
  p.close();
});

test('losing access clears this device, and signing out does too', async () => {
  await c.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  const bob = client(base);
  await bob.call('POST', '/api/login', { username: 'bob', password: 'correct horse' });
  const { token } = await c.call('POST', `/api/projects/${id}/share-links`, { role: 'editor' });
  await bob.call('POST', `/api/join/${token}`);
  const { user } = await bob.call('GET', '/api/me');
  const store = memoryStore();
  const p = visit(`/project/${id}`, store, bob.cookie);
  await opened(p, 'documentclass');
  await waitFor(async () => (await keys(store)).length > 0);
  await c.call('DELETE', `/api/projects/${id}/members/${user.id}`);
  await waitFor(async () => (await keys(store)).length === 0);
  p.close();

  const q = visit(`/project/${id}`, store);
  await opened(q, 'documentclass');
  await waitFor(async () => (await keys(store)).length > 0);
  q.click(q.$('.brand'));
  q.click(await q.until(() => q.$('.user-btn'), 'the account button'));
  await q.press('button', 'Sign out');
  await waitFor(async () => (await keys(store)).length === 0);
});
