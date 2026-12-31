// Uses the browser edition the way one person would, in a real browser: no server answers anything but files.
//   npm run build:browser, put the output of browser/pack.mjs in dist/browser/tex, then
//   node scripts/browser-check.mjs [chromium|firefox|webkit] [folder for pictures]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const which = process.argv[2] ?? 'chromium';
const outDir = process.argv[3];
if (outDir) fs.mkdirSync(outDir, { recursive: true });
const playwright = await import(process.env.PLAYWRIGHT ?? 'playwright');
const port = 4330 + ['chromium', 'firefox', 'webkit'].indexOf(which);
// In a folder, the way GitHub Pages and most web hosts would serve it.
const host = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
fs.symlinkSync(path.resolve('dist/browser'), path.join(host, 'editor'));
const server = spawn('node', [path.join(import.meta.dirname, '../browser/serve.mjs'), host, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.once('data', r));

const browser = await playwright[which].launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, acceptDownloads: true });
const problems = [];
const page = await ctx.newPage();
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
await page.addInitScript(() => (window.__oolTest = true));
let n = 0;
const picture = async (name) => outDir && (await page.screenshot({ path: path.join(outDir, `${which}-${String(++n).padStart(2, '0')}-${name}.png`) }));
const step = async (name, fn) => {
  const at = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
  } catch (e) {
    await picture('failed');
    problems.push(`${name}: ${e.message}`);
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const type = (at, text) =>
  page.evaluate(
    ([a, t]) => {
      const v = window.__oolView;
      const i = v.state.doc.toString().indexOf(a);
      if (i < 0) throw new Error(`No "${a}" in the text`);
      v.dispatch({ changes: { from: i, insert: t } });
    },
    [at, text],
  );
const compiled = (text = /Up to date|warning/) => page.locator('.compile-status', { hasText: text }).waitFor({ timeout: 90_000 });
/** The words on the pages, wherever a line ends between them. */
const inPdf = (text) =>
  page.waitForFunction((t) => document.querySelector('.pdf-pane .textLayer')?.textContent.replace(/\s/g, '').includes(t), text.replace(/\s/g, ''), {
    timeout: 60_000,
  });

await step('the page opens with nothing set up', async () => {
  await page.goto(`http://localhost:${port}/editor/`);
  await page.getByText('Start your first project').waitFor();
  await picture('welcome');
});
await step('a template becomes a PDF in the browser', async () => {
  await page.locator('.starts button', { hasText: 'Start from a template' }).click();
  await picture('templates');
  await page.locator('.modal button', { hasText: 'Research article' }).click();
  const name = page.locator('.modal input');
  await name.fill('Pendulum');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__oolView);
  await compiled();
  await inPdf('Pendulum');
  await picture('editor');
});
await step('typing compiles again on its own', async () => {
  await type('\\section{', 'Written without a server.\n\n');
  await inPdf('Written without a server');
});
await step('a mistake shows on its line', async () => {
  await type('Written without', '\\textbff{x} ');
  await page.locator('.compile-status', { hasText: '1 error' }).waitFor({ timeout: 60_000 });
  await page.locator('.cm-error-note, .error-note, .cm-lintRange-error').first().waitFor();
  await picture('mistake');
  await page.evaluate(() => {
    const v = window.__oolView;
    const i = v.state.doc.toString().indexOf('\\textbff{x} ');
    v.dispatch({ changes: { from: i, to: i + 12 } });
  });
  await compiled();
});
await step('the source and the PDF point to each other', async () => {
  await page.keyboard.press('Control+k');
  await page.locator('.palette input').fill('Show this line');
  await page.keyboard.press('Enter');
  await page.locator('.synctex-mark').first().waitFor({ timeout: 10_000 });
});
await step('the project is there after a reload', async () => {
  await page.waitForTimeout(900);
  await page.reload();
  await page.waitForFunction(() => window.__oolView?.state.doc.toString().includes('Written without a server'));
  await inPdf('Written without a server');
});
await step('the history has a version to go back to', async () => {
  await page.locator('[data-mode=history]').click();
  await page.locator('.diff-line').first().waitFor();
  await picture('history');
  await page.locator('[data-mode=write]').click();
});
await step('the submission check compiles from scratch', async () => {
  await page.keyboard.press('Control+k');
  await page.locator('.palette input').fill('Check before');
  await page.keyboard.press('Enter');
  await page.locator('.findings.fine summary').click({ timeout: 60_000 });
  await page.getByText('It compiles from scratch').waitFor();
  await picture('submit');
  await page.keyboard.press('Escape');
  await page.locator('[data-mode=write]').click();
  await page.waitForSelector('.cm-content');
});
/** A PDF of one page with this line on it. */
const onePage = (line) => {
  const parts = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 400]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>',
    null,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  const text = `BT /F 10 Tf 20 300 Td 14 TL ${line
    .match(/.{1,90}(?: |$)/g)
    .map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`)
    .join(' ')} ET`;
  parts[3] = `<</Length ${text.length}>>\nstream\n${text}\nendstream`;
  let out = '%PDF-1.4\n';
  const at = parts.map((p, i) => {
    const from = out.length;
    out += `${i + 1} 0 obj\n${p}\nendobj\n`;
    return from;
  });
  const xref = out.length;
  return Buffer.from(
    `${out}xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`,
    'latin1',
  );
};
await step('the numbers of a paper are compared, and nothing leaves the page', async () => {
  const outside = [];
  const note = (r) => !r.url().startsWith(`http://localhost:${port}/`) && !/^(blob|data):/.test(r.url()) && outside.push(r.url());
  page.on('request', note);
  const before = await page.evaluate(() => window.__oolView.state.doc.toString());
  await type('\\end{abstract}', ' We find $x = 1.246(11)$. ');
  await type(
    'Written without',
    'The fit gives $x = 1.246(28)$. Others had $m = 3.251(18)$~kg~\\cite{planted}. It turns at $T_c = 38.6(4)$~K~\\cite{planted}. ',
  );
  await page.locator('[data-mode=submit]').click();
  await page.locator('.submit-parts button', { hasText: 'Claims' }).click();
  await page.locator('.claim.problem', { hasText: 'The abstract gives 1.246(11). The text gives 1.246(28), with another error.' }).waitFor();
  const row = page.locator('.cited-row', { hasText: 'planted' });
  await row.getByText('Needs a PDF').waitFor();
  await row.locator('input[type=file]').setInputFiles({
    name: 'cited.pdf',
    mimeType: 'application/pdf',
    buffer: onePage(`${'Some words about the samples and the scale. '.repeat(8)}The mass of the sample is 3.251(81) kg. It turns at Tc = 38.6(4) K.`),
  });
  await page.locator('.claim', { hasText: 'You write 3.251(18) kg' }).waitFor({ timeout: 30_000 });
  await row.getByText('Read from your PDF').waitFor();
  // The PDF has T_c as Tc, and that is the same.
  await page.getByText('2 numbers beside a citation compared with the paper that is cited. 1 agrees.').waitFor();
  await picture('claims');
  assert.deepEqual(outside, []);
  page.off('request', note);
  await page.locator('.claim.problem .link').first().click();
  await page.waitForFunction(() => window.__oolView);
  await page.evaluate((text) => {
    const v = window.__oolView;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, before);
  await compiled();
});
await step('the source and the PDF can be downloaded', async () => {
  await page.locator('.project-title').click();
  for (const [label, name] of [
    ['Download source', 'Pendulum.zip'],
    ['Download PDF', 'Pendulum.pdf'],
  ]) {
    if (!(await page.getByText(label).isVisible())) await page.locator('.project-title').click();
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByText(label).click()]);
    assert.equal(d.suggestedFilename(), name);
    assert.ok(fs.statSync(await d.path()).size > 500);
  }
});
await step('the project and a folder keep in step, also after a reload', async () => {
  const dialog = async () => {
    await page.locator('.project-title').click();
    await page.getByText('Work in your own tools').click();
  };
  await dialog();
  if (which !== 'chromium') {
    await page.getByText('This browser cannot open a folder').waitFor();
    await page.keyboard.press('Escape');
    return;
  }
  // The system's own window can't be pressed from here, so a folder inside the browser takes the place of a chosen one.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    window.__oolFolder = await root.getDirectoryHandle('Pendulum', { create: true });
    window.__oolWrite = async (name, text) => {
      const w = await (await window.__oolFolder.getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    };
    await window.__oolWrite('notes.txt', 'from the folder');
  });
  const there = (name) =>
    page.evaluate(
      async (n) => (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Pendulum')).getFileHandle(n)).getFile()).text(),
      name,
    );
  const until = async (what, fn) => {
    for (let i = 0; i < 40; i++) {
      if (await fn().catch(() => false)) return;
      await page.waitForTimeout(500);
    }
    throw new Error(what);
  };
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  await page.getByText('There is 1 file in this folder already').waitFor();
  await picture('folder-asks');
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.locator('.folder-name', { hasText: 'Pendulum' }).waitFor();
  await picture('folder');
  await page.keyboard.press('Escape');
  await until('the text did not reach the folder', async () => (await there('main.tex')).includes('Written without a server'));
  // Someone saves in another editor while the text is open here, and types here too.
  await page.evaluate(
    async (text) => window.__oolWrite('main.tex', text),
    (await there('main.tex')).replace('\\end{document}', 'From another editor.\n\\end{document}'),
  );
  await type('Written without', 'Typed here. ');
  await page.waitForFunction(() => window.__oolView.state.doc.toString().includes('From another editor.'), null, { timeout: 20_000 });
  await until('the folder did not get both', async () => /Typed here[\s\S]*From another editor/.test(await there('main.tex')));
  await page.reload();
  await page.waitForFunction(() => window.__oolView?.state.doc.toString().includes('Typed here.'));
  await type('Typed here.', 'And after a reload. ');
  await until('it stopped after a reload', async () => (await there('main.tex')).includes('And after a reload.'));
  // Another disk is there instead: its files don't make those of the project go away.
  const names = () =>
    page.evaluate(async () => (await Array.fromAsync((await (await navigator.storage.getDirectory()).getDirectoryHandle('Pendulum')).keys())).sort());
  const before = await there('main.tex');
  await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Pendulum');
    for (const n of await Array.fromAsync(dir.keys())) await dir.removeEntry(n, { recursive: true });
    await dir.getFileHandle('holiday.txt', { create: true });
  });
  await page.getByText("The project's files are gone from the synced folder").waitFor({ timeout: 10_000 });
  await picture('folder-empty');
  await page.waitForTimeout(2500);
  if ((await names()).join() !== 'holiday.txt') throw new Error('something was written without a yes');
  await page.getByRole('button', { name: 'Write the files again' }).click();
  await until('the files were not written again', async () => (await there('main.tex')) === before);
  // An older file comes back. What it takes away is in History, and a message says so.
  await type('And after a reload.', 'Newer than the disk. ');
  await until('the new words did not reach the folder', async () => (await there('main.tex')).includes('Newer than the disk.'));
  await page.evaluate(async (text) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Pendulum');
    const w = await (await dir.getFileHandle('main.tex')).createWritable();
    await w.write(text);
    await w.close();
  }, before);
  await page.getByText('The folder replaced text in main.tex. What was here before is in History.').waitFor({ timeout: 10_000 });
  await picture('folder-older');
  // After a start the browser usually wants to be asked again, which this folder of its own never does.
  await page.evaluate(() => {
    let answer = 'prompt';
    FileSystemHandle.prototype.queryPermission = async () => answer;
    FileSystemHandle.prototype.requestPermission = async () => (answer = 'granted');
  });
  await page.getByText('The folder is not connected.').waitFor({ timeout: 10_000 });
  await picture('folder-reconnect');
  await type('Typed here.', 'And then. ');
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await page.getByText('The folder is not connected.').waitFor({ state: 'detached', timeout: 10_000 });
  await until('it did not go on after that', async () => (await there('main.tex')).includes('And then.'));
  await dialog();
  await page.getByRole('button', { name: 'Stop syncing' }).click();
  await page.getByRole('button', { name: 'Choose a folder' }).waitFor();
  await page.keyboard.press('Escape');
});
await step('a second tab with the same project is told so', async () => {
  const other = await ctx.newPage();
  await other.goto(page.url());
  await other.getByText('open in another tab').waitFor({ timeout: 15_000 });
  await other.close();
});
/** The longest time that the page could not do anything while someone types, in milliseconds. */
const pauses = () =>
  page.evaluate(async () => {
    const v = window.__oolView;
    const at = v.state.doc.toString().indexOf('Typed here.');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let longest = 0;
    let on = true;
    let last = performance.now();
    const c = new MessageChannel();
    c.port1.onmessage = () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
      if (on) c.port2.postMessage(0);
    };
    c.port2.postMessage(0);
    await sleep(300);
    longest = 0;
    let keys = 0;
    for (const letter of ' We recieved it, and it allow us to see more. ') {
      v.dispatch({ changes: { from: at + 11 + keys++, insert: letter }, userEvent: 'input.type' });
      // What the page itself needs for a key is there without the checker too.
      last = performance.now();
      await sleep(40);
    }
    const typing = longest;
    longest = 0;
    await sleep(6000);
    on = false;
    return { typing: Math.round(typing), after: Math.round(longest) };
  });
await step('the writing checker finds slips, and nothing of it is loaded before', async () => {
  const asked = [];
  const note = (r) => asked.push(r.url());
  page.on('request', note);
  await type('Written without', 'We recieved it, and it allow us to go on. ');
  await page.waitForTimeout(1500);
  assert.deepEqual(
    asked.filter((u) => /harper|writingworker/.test(u)),
    [],
    'it is still off',
  );
  await page.locator('[data-rail=writing]').click();
  await picture('writing-off');
  await page.locator('.writing-start button').click();
  await page.locator('.cm-prose', { hasText: 'recieved' }).waitFor({ timeout: 90_000 });
  assert.ok(asked.some((u) => /harper-.*\.pack/.test(u)));
  await page.locator('.writing-row', { hasText: 'allows' }).waitFor();
  await picture('writing');
  await page.locator('.writing-row', { hasText: '“recieved”' }).getByRole('button', { name: 'received', exact: true }).click();
  await page.waitForFunction(() => window.__oolView.state.doc.toString().includes('We received it'));
  page.off('request', note);
});
await step('it works without a connection', async () => {
  await page.evaluate(
    async () =>
      (await navigator.serviceWorker.ready) &&
      new Promise((r) => (navigator.serviceWorker.controller ? r() : navigator.serviceWorker.addEventListener('controllerchange', r))),
  );
  await page.reload();
  await inPdf('Written without a server');
  await type('Written without', 'Offline. ');
  await inPdf('Offline.');
  server.kill();
  if (which !== 'webkit') await ctx.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.__oolView?.state.doc.toString().includes('Offline.'));
  await type('Offline.', 'Still ');
  await inPdf('Still Offline.');
  await page.locator('.cm-prose', { hasText: 'allow' }).waitFor({ timeout: 30_000 });
});
await step('typing in a thesis of 60,000 words is as smooth as without the checker', async () => {
  // A PDF of a hundred pages that comes in between would drown what is measured here.
  await page.evaluate(() => localStorage.setItem('ool.autoCompile', 'false'));
  await page.reload();
  await page.waitForFunction(() => window.__oolView?.state.doc.toString().includes('Offline.'));
  const main = await page.evaluate(() => window.__oolView.state.doc.toString());
  await page.evaluate(() => {
    const words = 'The \\emph{signal} of an $n$-body system was measured in the second run, and we compare it with theory in the last part of the paper. ';
    const body = Array.from({ length: 260 }, (_, i) => `\\section{Part ${i}}\n${words.repeat(10)}The run number ${i} was recieved late.\n\n`).join('');
    const v = window.__oolView;
    const at = v.state.doc.toString().indexOf('\\section{');
    v.dispatch({ changes: { from: at, insert: `Typed here.\n\n${body}` }, selection: { anchor: at } });
  });
  await page.locator('[data-rail=writing]').click();
  await page.locator('.writing-scope', { hasText: /\d+ to look at/ }).waitFor({ timeout: 180_000 });
  await page.waitForTimeout(4000);
  await picture('writing-thesis');
  const on = await pauses();
  await page.locator('.panel-head button', { hasText: 'Turn off' }).click();
  await page.waitForTimeout(3000);
  const off = await pauses();
  console.log(`     longest pause with the checker ${on.typing} ms while typing and ${on.after} ms after it, without it ${off.typing} and ${off.after} ms`);
  assert.ok(on.typing <= off.typing + 50 && on.after <= off.after + 50, 'the checker holds the page up');
  await page.evaluate((text) => {
    const v = window.__oolView;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, main);
});
await step('the projects page shows the paper and the backup holds it', async () => {
  await page.locator('.topbar .brand').click();
  await page.locator('.project-card img').first().waitFor();
  await picture('projects');
  await page.locator('.user-btn').click();
  await page.getByText('Your name and backup').click();
  await picture('this-browser');
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByText('Back up everything').click()]);
  assert.ok(fs.statSync(await d.path()).size > 500);
});

await browser.close();
server.kill();
// The step without a connection makes the browser complain about files it can't reach.
const real = problems.filter((p) => !/ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|NetworkError|Failed to load resource|access control checks/.test(p));
if (real.length) {
  console.log(`\n${real.join('\n')}`);
  process.exit(1);
}
console.log(`\nEverything works in ${which}.`);
