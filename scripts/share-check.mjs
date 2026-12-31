// Two people share a project of the browser edition, each in a real browser of their own, with a relay between them.
//   npm run build:browser, put the output of browser/pack.mjs in dist/browser/tex, then
//   node scripts/share-check.mjs [chromium|firefox|webkit] [folder for pictures]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const which = process.argv[2] ?? 'chromium';
const outDir = process.argv[3];
const playwright = await import(process.env.PLAYWRIGHT ?? 'playwright');
const nth = ['chromium', 'firefox', 'webkit'].indexOf(which);
const [port, relayPort] = [4350 + nth, 4360 + nth];
const root = path.join(import.meta.dirname, '..');
const host = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
fs.symlinkSync(path.resolve('dist/browser'), path.join(host, 'editor'));
const site = spawn('node', [path.join(root, 'browser/serve.mjs'), host, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));

let relay;
async function startRelay() {
  relay = spawn('node', ['--import', 'tsx', 'server/src/index.ts'], {
    cwd: root,
    env: { ...process.env, OPEN_OVERLEAF_RELAY: '1', OPEN_OVERLEAF_PORT: String(relayPort), OPEN_OVERLEAF_DATA_DIR: data },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => relay.stdout.on('data', (d) => /is running at/.test(String(d)) && r()));
}
const stopRelay = () => new Promise((r) => (relay.once('close', r), relay.kill('SIGTERM')));
await startRelay();

const browser = await playwright[which].launch();
const problems = [];
let n = 0;
async function person(name, size = { width: 1440, height: 860 }) {
  const ctx = await browser.newContext({ viewport: size });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${name}, page error: ${e.message}`));
  await page.addInitScript(() => (window.__oolTest = true));
  return Object.assign(page, {
    who: name,
    text: () => page.evaluate(() => window.__oolView?.state.doc.toString() ?? ''),
    has: (t) => page.waitForFunction((x) => window.__oolView?.state.doc.toString().includes(x), t, { timeout: 30_000 }),
    put: (at, t) =>
      page.evaluate(
        ([a, x]) => {
          const v = window.__oolView;
          v.dispatch({ changes: { from: v.state.doc.toString().indexOf(a), insert: x }, userEvent: 'input.type' });
        },
        [at, t],
      ),
    ask: (method, rest, body) =>
      page.evaluate(
        async ([m, r, b]) => {
          const id = location.hash.split('/')[2].split('?')[0];
          const answer = await fetch(`/api/projects/${id}${r}`, {
            method: m,
            headers: b && !Array.isArray(b) ? { 'content-type': 'application/json' } : {},
            body: Array.isArray(b) ? new Uint8Array(b) : b && JSON.stringify(b),
          });
          const type = answer.headers.get('content-type') ?? '';
          return type.includes('json') ? answer.json() : [...new Uint8Array(await answer.arrayBuffer())].join();
        },
        [method, rest, body],
      ),
  });
}
// Windows take a moment to come up.
const picture = async (p, name) =>
  outDir && (await p.waitForTimeout(400), await p.screenshot({ path: path.join(outDir, `share-${which}-${String(++n).padStart(2, '0')}-${name}.png`) }));
const step = async (name, fn) => {
  const at = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
  } catch (e) {
    problems.push(`${name}: ${e.message}`);
    console.log(`FAIL ${name}: ${e.message}`);
    for (const p of [ada, bob]) await picture(p, 'failed').catch(() => {});
  }
};
const says = (p, text) => p.locator('.share-state', { hasText: text }).waitFor({ timeout: 60_000 });
/** Everything in the project, file by file. */
async function all(p) {
  const out = {};
  for (const f of await p.ask('GET', '/tree')) if (f.type === 'file') out[f.path] = await p.ask('GET', `/raw?path=${encodeURIComponent(f.path)}`);
  const comments = (await p.ask('GET', '/comments')).map((c) => [c.id, c.body, c.file, c.userName]);
  return JSON.stringify([out, comments]);
}
async function same() {
  for (let i = 0; i < 60; i++) {
    const [a, b] = [await all(ada), await all(bob)];
    if (a === b) return JSON.parse(a);
    await ada.waitForTimeout(500);
  }
  throw new Error('The two projects are not the same');
}

const ada = await person('Ada');
const bob = await person('Bob');
let edit = '';
let read = '';
await step('one shares a project', async () => {
  await ada.goto(`http://localhost:${port}/editor/`);
  await ada.locator('.starts button', { hasText: 'Start from a template' }).click();
  await ada.locator('.modal button', { hasText: 'Research article' }).click();
  await ada.locator('.modal input').fill('Quokka paper');
  await ada.keyboard.press('Enter');
  await ada.waitForFunction(() => window.__oolView);
  await ada.locator('.topbar button', { hasText: 'Share' }).click();
  await ada.getByLabel('Address of the relay').fill(`ws://localhost:${relayPort}`);
  await picture(ada, 'relay');
  await ada.locator('.modal button', { hasText: 'Try it' }).click();
  await ada.getByLabel('Your name, as the others see it').fill('Ada Quill');
  await picture(ada, 'make');
  await ada.locator('.modal button', { hasText: 'Make a link' }).click();
  edit = await ada.getByLabel('Link to edit', { exact: true }).inputValue({ timeout: 30_000 });
  read = await ada.getByLabel('Link to read', { exact: true }).inputValue();
  await picture(ada, 'links');
  await ada.keyboard.press('Escape');
  await says(ada, 'Shared');
});
await step('the other opens the link', async () => {
  await bob.goto(edit);
  await bob.getByLabel(/^Your name/).fill('Bob Nib');
  await picture(bob, 'opened');
  await bob.locator('button', { hasText: 'Open the paper' }).click();
  await bob.has('\\begin{document}');
  assert.ok(!bob.url().includes('w.'), 'the key left the address bar');
  await says(bob, 'Shared');
});
await step('both type in one paragraph at once', async () => {
  await ada.put('\\maketitle', '% here\n');
  await bob.has('% here');
  await Promise.all([ada.put('% here', '% Ada wrote numbat '), bob.put('% here', '% Bob wrote wombat ')]);
  await ada.has('wombat');
  await bob.has('numbat');
  await ada.locator('.presence [aria-label^="Bob Nib"]').waitFor();
  await bob.bringToFront();
  await bob.locator('.cm-line', { hasText: 'numbat' }).click();
  await ada.locator('.cm-ySelectionCaret').waitFor({ state: 'attached' });
  await picture(ada, 'together');
});
await step('a picture and a comment arrive', async () => {
  await ada.ask(
    'PUT',
    '/upload?path=figures/marsupial.png',
    Array.from({ length: 3000 }, (_, i) => i % 256),
  );
  await bob.ask('POST', '/comments', { body: 'Bettong remark', file: 'main.tex', anchor: '{}', quote: 'x' });
  const [files, comments] = await same();
  assert.ok('figures/marsupial.png' in files);
  assert.equal(comments.length, 1);
});
await step('without a relay both go on, and rename the same file', async () => {
  await stopRelay();
  await says(ada, 'Offline');
  await ada.put('\\maketitle', '% offline Ada\n');
  await bob.put('\\maketitle', '% offline Bob\n');
  await ada.ask('POST', '/rename', { from: 'figures/marsupial.png', to: 'figures/ada.png' });
  await bob.ask('POST', '/rename', { from: 'figures/marsupial.png', to: 'figures/bob.png' });
  await says(ada, 'wait');
  await picture(ada, 'offline');
  await startRelay();
  await Promise.all([says(ada, 'Shared'), says(bob, 'Shared')]);
  await ada.has('% offline Bob');
  await bob.has('% offline Ada');
  const [files] = await same();
  assert.equal(Object.keys(files).filter((f) => /figures\/(ada|bob)\.png/.test(f)).length, 1);
});
await step('each compiles for themselves', async () => {
  for (const p of [ada, bob]) {
    const r = await p.ask('POST', '/compile', {});
    assert.ok(r.pdf, `${p.who}: ${JSON.stringify(r.entries?.slice(0, 2))}`);
  }
});
await step('a reader on a phone sees the paper and can not change it', async () => {
  const eve = await person('Eve', { width: 390, height: 780 });
  await eve.goto(read);
  await picture(eve, 'phone-link');
  await eve.getByLabel(/^Your name/).fill('Eve');
  await eve.locator('button', { hasText: 'Open the paper' }).click();
  await eve.locator('.topbar .tag', { hasText: 'Read only' }).waitFor({ timeout: 30_000 });
  assert.match((await eve.ask('POST', '/files', { path: 'x.tex' })).error, /only view/);
  await eve.locator('.share-state').click();
  await eve.locator('.modal').waitFor();
  await picture(eve, 'phone-share');
  await eve.context().close();
});
await step('the project is there after a reload, and still shared', async () => {
  await bob.reload();
  await bob.has('% offline Ada');
  await says(bob, 'Shared');
  await ada.put('\\maketitle', '% after\n');
  await bob.has('% after');
  await same();
});
await step('only the files of a paper go to a folder, and only one of the two syncs with it', async () => {
  await ada.ask('POST', '/files', { path: 'latexmkrc', content: 'one\n' });
  await ada.ask('POST', '/files', { path: 'R&D.tex', content: 'one\n' });
  await bob.waitForFunction(() => [...document.querySelectorAll('.tree-name')].some((n) => n.textContent === 'latexmkrc'));
  assert.match((await bob.ask('POST', '/files', { path: '.vscode/tasks.json', content: '{}' })).error, /With a link you can change the files of a paper/);
  await bob.locator('.tree-name', { hasText: 'latexmkrc' }).click();
  await bob.getByText('With a link you can change the files of a paper').waitFor();
  await picture(bob, 'not-for-links');
  await bob.locator('.tree-name', { hasText: 'R&D.tex' }).click();
  await bob.getByText('With a link you cannot change R&D.tex, because there is “&” in its name').waitFor();
  if (which !== 'chromium') return;
  // The system's own window can't be pressed from here. Each browser has a folder of its own inside, so the mark is carried over.
  const folder = (p) =>
    p.evaluate(async () => {
      window.__oolFolder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Dropbox', { create: true });
    });
  const mark = (p, text) =>
    p.evaluate(async (t) => {
      const h = await window.__oolFolder.getFileHandle('.open-overleaf-folder.json', { create: true });
      if (t === undefined) return (await h.getFile()).text();
      const w = await h.createWritable();
      await w.write(t);
      return w.close();
    }, text);
  const dialog = async (p) => {
    await p.bringToFront();
    await p.locator('.project-title').click();
    await p.getByText('Work in your own tools').click();
  };
  for (const p of [ada, bob]) await folder(p);
  await dialog(ada);
  await ada.getByRole('button', { name: 'Choose a folder' }).click();
  await ada.locator('.folder-name', { hasText: 'Dropbox' }).waitFor();
  await ada.getByText('Not in the folder as they are here').waitFor();
  await ada.evaluate(async () => {
    const w = await (await window.__oolFolder.getFileHandle('plot.py', { create: true })).createWritable();
    await w.write('mine');
    await w.close();
  });
  await ada.getByText('In the folder and not here: plot.py.').waitFor();
  await ada.getByText('R&D.tex stays where it is because there is “&” in its name.').waitFor();
  await picture(ada, 'folder');
  const names = await ada.evaluate(async () => (await Array.fromAsync(window.__oolFolder.keys())).sort());
  assert.ok(names.includes('main.tex') && !names.includes('latexmkrc'), names.join());
  await ada.keyboard.press('Escape');
  const hers = await mark(ada);
  await mark(bob, hers);
  await dialog(bob);
  await bob.getByRole('button', { name: 'Choose a folder' }).click();
  await bob.getByText('Another copy of this shared project is in step with this folder').waitFor();
  await picture(bob, 'folder-taken');
  await bob.getByRole('button', { name: 'Use it here' }).click();
  await bob.locator('.folder-name', { hasText: 'In step with' }).waitFor();
  await bob.keyboard.press('Escape');
  // Now hers finds his mark there.
  await mark(ada, await mark(bob));
  await ada.bringToFront();
  await ada.getByText('Another copy of this shared project is in step with the folder now').waitFor({ timeout: 20_000 });
  await picture(ada, 'folder-stopped');
});
await step('the relay has stored nothing that can be read', async () => {
  await stopRelay();
  const files = fs.readdirSync(data).filter((f) => f.startsWith('relay'));
  assert.ok(files.length);
  for (const f of files) {
    const raw = fs.readFileSync(path.join(data, f));
    for (const word of ['Quokka', 'numbat', 'wombat', 'marsupial', 'Bettong', 'Ada Quill', 'Bob Nib', 'main.tex', 'documentclass'])
      assert.ok(!raw.includes(word), `${word} is in ${f}`);
  }
});

await browser.close();
site.kill();
if (relay.exitCode === null) relay.kill();
if (problems.length) {
  console.log(`\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`\nSharing works in ${which}.`);
