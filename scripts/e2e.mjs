// Drives the built app in real browsers, the way a few co-authors would. Needs Playwright:
//   npm i --no-save playwright && npx playwright install chromium
//   npm run build && node scripts/e2e.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const headers = { 'x-open-overleaf': '1' };
const port = Number(process.env.PORT ?? 4310);
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ool-e2e-'));
const start = () =>
  spawn('node', ['--disable-warning=ExperimentalWarning', 'dist/server/index.js'], {
    env: { ...process.env, OPEN_OVERLEAF_PORT: String(port), OPEN_OVERLEAF_DATA_DIR: data, OPEN_OVERLEAF_ALLOW_SIGNUP: 'true' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
const ready = async () => {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/status`)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('The server did not start');
};
let server = start();
await ready();
const browser = await chromium.launch(process.env.LAUNCH ? JSON.parse(process.env.LAUNCH) : {});
const problems = [];

async function person(username, name, options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, ...options });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${username}: ${e.message}`));
  page.api = async (method, url, body) => {
    const r = await ctx.request.fetch(base + url, { method, headers, data: body });
    if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  await page.api('POST', username === 'ada' ? '/api/setup' : '/api/signup', { username, name, email: '', password: 'e2e-password' });
  await page.addInitScript(() => (window.__oolTest = true));
  page.open = async (id) => {
    await page.goto(`${base}/project/${id}?mode=write`);
    await page.waitForFunction(() => window.__oolView);
  };
  page.text = () => page.evaluate(() => window.__oolView.state.doc.toString());
  /** Puts the cursor on some text, or selects it. */
  page.select = (text, collapse = false) =>
    page.evaluate(
      ([t, c]) => {
        const v = window.__oolView;
        const at = v.state.doc.toString().indexOf(t);
        if (at < 0) throw new Error(`No "${t}" in the text`);
        v.focus();
        v.dispatch({ selection: { anchor: at, head: c ? at : at + t.length }, scrollIntoView: true });
      },
      [text, collapse],
    );
  return page;
}
const until = async (what, fn, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out: ${what}`);
};
let step = 0;
const check = async (name, fn) => {
  const t = Date.now();
  await fn();
  console.log(`ok ${++step} ${name} (${Date.now() - t} ms)`);
};

try {
  const ada = await person('ada', 'Ada');
  const emmy = await person('emmy', 'Emmy');
  const rosa = await person('rosa', 'Rosa');
  const { id } = await ada.api('POST', '/api/projects', { name: 'Paper', template: 'article' });
  await ada.api('POST', `/api/projects/${id}/members`, { username: 'emmy', role: 'editor' });
  await ada.api('POST', `/api/projects/${id}/members`, { username: 'rosa', role: 'reviewer' });
  const all = [ada, emmy, rosa];
  await Promise.all(all.map((p) => p.open(id)));

  await check('three people type at once and end with the same text', async () => {
    await ada.select('Summarize what you found.');
    await emmy.select('State the problem and why it matters.');
    await rosa.select('Equations get numbers and labels:');
    await Promise.all([ada.keyboard.type('Ada concludes this.'), emmy.keyboard.type('Emmy opens this.'), rosa.keyboard.type('Rosa suggests this:')]);
    await until('same text', async () => {
      const [a, b, c] = await Promise.all(all.map((p) => p.text()));
      return a === b && b === c && ['Ada concludes this.', 'Emmy opens this.', 'Rosa suggests this:'].every((s) => a.includes(s));
    });
  });

  await check('a reviewer’s edit is a suggestion that an editor accepts', async () => {
    assert.equal(await rosa.locator('.mode-select').isDisabled(), true);
    await ada.locator('.cm-notes .note-line', { hasText: 'Rosa suggests this:' }).click();
    assert.match(await ada.locator('.cm-struck').first().textContent(), /Equations get numbers/);
    await ada.locator('.cm-notes .note-card').getByText('Accept', { exact: true }).click();
    await until('settled', async () => (await rosa.locator('.cm-suggested').count()) === 0);
    assert.match(await emmy.text(), /Rosa suggests this:/);
  });

  await check('a rejected suggestion restores the text, and undo brings the suggestion back', async () => {
    await emmy.selectOption('.mode-select', 'suggest');
    await emmy.select('main result');
    await emmy.keyboard.type('key finding');
    const reject = async () => {
      await ada.locator('.cm-notes .suggestion', { hasText: 'key finding' }).click();
      await ada.locator('.cm-notes .note-card').getByText('Reject', { exact: true }).click();
    };
    await reject();
    await until('restored', async () => /method and the main result\./.test(await emmy.text()));
    await ada.select('\\maketitle', true);
    await ada.keyboard.press('Control+z');
    await reject();
    await until('restored again', async () => /method and the main result\./.test(await emmy.text()));
    await emmy.selectOption('.mode-select', 'edit');
  });

  await check('the visual editor changes the look and not the LaTeX', async () => {
    const before = await emmy.text();
    await emmy.getByText('Visual', { exact: true }).click();
    await emmy.locator('.v-title').waitFor();
    await emmy.locator('.v-math-block .katex').waitFor();
    assert.equal(await emmy.text(), before);
    await emmy.select('Emmy opens this.');
    await emmy.click('button[aria-label="Bold"]');
    assert.match(await emmy.text(), /\\textbf\{Emmy opens this\.\}/);
    await until('others see it', async () => /\\textbf\{Emmy opens this\.\}/.test(await ada.text()));
    await emmy.getByText('Source', { exact: true }).click();
  });

  await check('symbols go into math, and references are found by author', async () => {
    await emmy.click('.format-bar button[aria-label="Symbols"]');
    await emmy.fill('input[aria-label="Search symbols"]', 'tensor');
    await emmy.select('Ada concludes', true);
    await emmy.click('.symbol-grid button[title="\\\\otimes"]');
    assert.match(await emmy.text(), /\$\\otimes\$Ada concludes/);
    await emmy.click('.symbol-palette button[aria-label="Close symbols"]');
    await emmy.select('Ada concludes', true);
    await emmy.keyboard.type('\\cite{donald 84');
    await emmy.locator('.cm-tooltip-autocomplete li', { hasText: 'knuth1984' }).waitFor();
    await emmy.keyboard.press('Enter');
    await until('cited', async () => /\\cite\{knuth1984\}?/.test(await emmy.text()));
  });

  await check('typing while offline and through a server restart is kept', async () => {
    server.kill('SIGTERM');
    await new Promise((r) => server.on('exit', r));
    await ada.locator('.banner', { hasText: 'No connection to the server' }).waitFor();
    await ada.select('\\end{document}', true);
    await ada.keyboard.type('Written offline by Ada. ');
    await emmy.select('\\end{document}', true);
    await emmy.keyboard.type('Written offline by Emmy. ');
    server = start();
    await ready();
    await until(
      'both kept',
      async () => {
        const [a, b] = await Promise.all([ada.text(), emmy.text()]);
        return a === b && a.includes('offline by Ada') && a.includes('offline by Emmy');
      },
      20_000,
    );
  });

  await check('a phone gets a usable editor', async () => {
    const phone = await person('pia', 'Pia', { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
    await ada.api('POST', `/api/projects/${id}/members`, { username: 'pia', role: 'editor' });
    const shot = (name) => process.env.SHOTS && phone.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
    await phone.open(id);
    await shot('phone1');
    const box = await phone.locator('.cm-content').boundingBox();
    assert.ok(box.width > 250, `the text is ${Math.round(box.width)} px wide`);
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(wide <= 392, `the page is ${wide} px wide`);
    await phone.click('.phone-bar [data-rail=read]');
    await phone.waitForSelector('.pdf-page canvas');
    await shot('phone2');
    await phone.click('.phone-bar [data-rail=write]');
    await phone.waitForFunction(() => document.querySelector('.cm-content'));
    await phone.getByText('Visual', { exact: true }).click();
    await phone.locator('.v-title').waitFor();
    await shot('phone3');
    await phone.click('.phone-bar [data-rail=notes]');
    await shot('phone4');
  });

  assert.deepEqual(problems, []);
  console.log('All browser checks passed');
} catch (e) {
  console.error(e);
  if (problems.length) console.error(problems);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
