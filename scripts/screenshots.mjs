// Takes the pictures in docs/screenshots with a real browser. Needs Playwright:
//   npm i --no-save playwright && npx playwright install chromium
//   OPEN_OVERLEAF_ALLOW_SIGNUP=true OPEN_OVERLEAF_DATA_DIR=/tmp/shots node dist/server/index.js &
//   node scripts/screenshots.mjs http://127.0.0.1:3210 docs/screenshots
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const base = process.argv[2] ?? 'http://127.0.0.1:3210';
const outDir = process.argv[3] ?? 'docs/screenshots';
const headers = { 'x-open-overleaf': '1' };
const paper = path.join(import.meta.dirname, 'demo-paper');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch(process.env.LAUNCH ? JSON.parse(process.env.LAUNCH) : {});
async function person(username, name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await ctx.addInitScript(() => {
    window.__oolTest = true;
    localStorage.setItem('ool.theme', new URLSearchParams(location.search).get('theme') ?? 'light');
  });
  const page = await ctx.newPage();
  page.api = async (method, url, data) => {
    const r = await ctx.request.fetch(base + url, { method, headers, data });
    if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
    return r.headers()['content-type']?.includes('json') ? r.json() : r.text();
  };
  await page.api('POST', username === 'ada' ? '/api/setup' : '/api/signup', { username, name, email: `${username}@example.com`, password: 'demo-password' });
  page.open = async (id, theme = 'light') => {
    await page.goto(`${base}/project/${id}?mode=write&theme=${theme}`);
    await page.waitForFunction(() => window.__oolView);
    await page.waitForSelector('.pdf-page canvas', { timeout: 60_000 });
  };
  page.select = (text, collapse = false, at = 'center') =>
    page.evaluate(
      ([t, c, y]) => {
        const v = window.__oolView;
        const i = v.state.doc.toString().indexOf(t);
        if (i < 0) throw new Error(`No "${t}" in the text`);
        v.focus();
        v.dispatch({ selection: { anchor: i, head: c ? i : i + t.length }, scrollIntoView: true });
        if (y === 'top') v.scrollDOM.scrollTop = v.lineBlockAt(i).top - 40;
      },
      [text, collapse, at],
    );
  page.shot = async (file) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outDir, `${file}.png`) });
    console.log('saved', file);
  };
  return page;
}
const upload = (p, id, file, text) => p.api('PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(file)}`, text);
const raw = (p, id, file) => p.api('GET', `/api/projects/${id}/raw?path=${encodeURIComponent(file)}`);
const pendulum = async (p, name) => {
  const { id } = await p.api('POST', '/api/projects', { name, template: 'article' });
  for (const f of fs.readdirSync(paper)) await upload(p, id, f, fs.readFileSync(path.join(paper, f), 'utf8'));
  await p.api('POST', `/api/projects/${id}/compile`, {});
  return id;
};

const ada = await person('ada', 'Ada Lovelace');
const emmy = await person('emmy', 'Emmy Noether');
const id = await pendulum(ada, 'Pendulum paper');
await ada.api('POST', `/api/projects/${id}/members`, { username: 'emmy', role: 'reviewer' });

// The visual editor and the references, before anyone suggests anything.
await ada.open(id);
await ada.waitForSelector('.compile-status.success', { timeout: 60_000 });
await ada.select('\\section{Model}', true, 'top');
await ada.shot('editor');
await ada.getByText('Visual', { exact: true }).click();
await ada.locator('.v-math-block .katex').first().waitFor();
await ada.select('\n\\end{abstract}', true);
await ada.evaluate(() => (window.__oolView.scrollDOM.scrollTop = 0));
await ada.shot('visual');
await ada.getByText('Source', { exact: true }).click();
await ada.select('long ago~\\cite{huygens1673}.', true, 'top');
await ada.evaluate(() => {
  const v = window.__oolView;
  const at = v.state.doc.toString().indexOf('{huygens1673}') + '{huygens1673'.length;
  v.dispatch({ selection: { anchor: at } });
});
await ada.keyboard.type(',noether 19');
await ada.locator('.cm-tooltip-autocomplete li', { hasText: 'noether1918' }).waitFor();
await ada.shot('references');
await ada.keyboard.press('Escape');
for (let i = 0; i < ',noether 19'.length; i++) await ada.keyboard.press('Backspace');

await ada.click('[data-rail=search]');
await ada.fill('.find-form input', 'swing');
await ada.click('.panel-actions button[aria-label="Replace"]');
await ada.fill('.find-form input[aria-label="Replace with"]', 'oscillation');
await ada.waitForSelector('.find-hit');
await ada.shot('search');
await ada.click('[data-rail=files]');
await ada.click('[data-mode=submit]');
await ada.click('button:has-text("Check before you submit")');
await ada.waitForSelector('.finding', { timeout: 60_000 });
await ada.shot('check');
await ada.keyboard.press('Escape');
await ada.click('[data-mode=write]');
await ada.click('.project-title');
await ada.click('.menu button:has-text("Work in your own")');
await ada.waitForSelector('.modal');
await ada.shot('tools');
await ada.keyboard.press('Escape');

// A reviewer suggests three edits.
await emmy.open(id);
await emmy.select('only when it swings a little');
await emmy.keyboard.type('only for small swings');
await emmy.select(' and compare it with theory');
await emmy.keyboard.press('Delete');
await emmy.select('Clock makers have known for centuries that wide swings run slow.');
await emmy.keyboard.press('End');
await emmy.select(' The effect is small', true);
await emmy.keyboard.type(' Huygens fixed it with curved cheeks.');
await ada.select('\\begin{abstract}', true, 'top');
await ada.locator('.cm-notes .note-line', { hasText: 'small swings' }).click();
await ada.waitForSelector('.compile-status.success', { timeout: 60_000 });
await ada.waitForTimeout(1500);
await ada.shot('review');

// The same paper to read, with a remark that is being looked at.
await emmy.select('Clock makers');
await emmy.click('.format-bar button[aria-label="Comment"]');
await emmy.fill('.note-card.new textarea', 'Which clock makers? A reference would help here.');
await emmy.click('.note-card.new button:has-text("Add remark")');
await ada.click('[data-mode=read]');
await ada.locator('.page-notes .note-card.comment').click();
await ada.waitForSelector('.page-mark.comment');
await ada.shot('read');
await ada.click('[data-mode=write]');

const dark = await pendulum(ada, 'Pendulum paper (dark)');
await ada.open(dark, 'dark');
await ada.waitForSelector('.compile-status.success', { timeout: 60_000 });
await ada.select('\\section{Model}', true, 'top');
await ada.shot('editor-dark');
await ada.api('DELETE', `/api/projects/${dark}`);

// Two copies of one paper in one repository, changed on the same line.
const remote = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')), 'paper.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
const { id: a } = await ada.api('POST', '/api/projects', { name: 'Joint thesis', template: 'thesis' });
await ada.api('POST', `/api/projects/${a}/sync/link`, { remote });
await ada.api('POST', `/api/projects/${a}/sync`, { message: 'First draft' });
const { id: b } = await emmy.api('POST', '/api/projects/import-git', { url: remote, name: 'Joint thesis' });
const intro = 'chapters/introduction.tex';
const retitle = async (p, pid, title) => upload(p, pid, intro, (await raw(p, pid, intro)).replace('\\chapter{Introduction}', `\\chapter{${title}}`));
await retitle(emmy, b, 'Introduction and motivation');
await emmy.api('POST', `/api/projects/${b}/sync`, { message: 'Rename the first chapter' });
await retitle(ada, a, 'Overview');
await ada.api('POST', `/api/projects/${a}/sync`, { message: 'Shorter chapter title' });
await ada.api('POST', `/api/projects/${a}/compile`, {});
await ada.open(a);
await ada.click('[data-rail=github]');
await ada.waitForSelector('.conflict-row');
await ada.shot('conflict');

const typo = await pendulum(ada, 'Draft with a typo');
await upload(ada, typo, 'main.tex', (await raw(ada, typo, 'main.tex')).replace('The effect is small', 'The effect is \\textbff{small}'));
await ada.api('POST', `/api/projects/${typo}/compile`, {});
await ada.open(typo);
await ada.waitForSelector('.error-strip', { timeout: 60_000 });
await ada.click('.error-strip button.small');
await ada.shot('errors');

// The projects page draws its cards from the first pages, which the editor saves.
const slides = (await ada.api('POST', '/api/projects', { name: 'Group meeting slides', template: 'beamer' })).id;
const thesis = (await ada.api('POST', '/api/projects', { name: 'Doctoral thesis', template: 'thesis' })).id;
await ada.api('PUT', `/api/projects/${id}/tags`, { tags: ['physics', 'with Emmy'] });
await ada.api('PUT', `/api/projects/${thesis}/tags`, { tags: ['physics'] });
for (const x of [slides, thesis]) {
  const saved = ada.waitForResponse((r) => r.url().endsWith('/thumb') && r.request().method() === 'PUT', { timeout: 60_000 });
  await ada.open(x);
  await saved;
}
await ada.goto(`${base}/`);
await ada.waitForFunction(() => document.querySelectorAll('.project-card img').length > 3);
await ada.waitForLoadState('networkidle');
await ada.shot('projects');

await browser.close();
