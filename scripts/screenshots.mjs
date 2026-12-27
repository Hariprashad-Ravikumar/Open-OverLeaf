// Takes the screenshots in docs/ with a real browser. Needs Playwright:
//   npm i --no-save playwright && npx playwright install chromium
//   OPEN_OVERLEAF_SINGLE_USER=1 OPEN_OVERLEAF_DATA_DIR=/tmp/shots node dist/server/index.js &
//   node scripts/screenshots.mjs http://127.0.0.1:3210 docs
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:3210';
const outDir = process.argv[3] ?? 'docs';
fs.mkdirSync(outDir, { recursive: true });

const api = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: { 'x-open-overleaf': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${url}: ${JSON.stringify(data)}`);
  return data;
};
const upload = (id, file, text) =>
  fetch(`${base}/api/projects/${id}/upload?path=${encodeURIComponent(file)}`, { method: 'PUT', headers: { 'x-open-overleaf': '1' }, body: text });
const raw = async (id, file) => (await fetch(`${base}/api/projects/${id}/raw?path=${encodeURIComponent(file)}`)).text();

await api('PATCH', '/api/me', { name: 'Ada Lovelace', email: 'ada@example.com' });
const { id } = await api('POST', '/api/projects', { name: 'Notes on the Analytical Engine', template: 'article' });
await upload(
  id,
  'main.tex',
  (await raw(id, 'main.tex'))
    .replace(
      'A short summary of the question, the method and the main result.',
      'We describe a machine that computes Bernoulli numbers, and the program that drives it.',
    )
    .replace(
      'State the problem and why it matters.',
      'The engine can arrange and combine its numerical quantities as if they were letters or any other general symbols.',
    ),
);
await api('POST', `/api/projects/${id}/compile`, {});

// A second project with a merge conflict, made by two "authors" sharing one bare repository.
const remote = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')), 'paper.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
const { id: a } = await api('POST', '/api/projects', { name: 'Joint paper', template: 'thesis' });
await api('POST', `/api/projects/${a}/sync/link`, { remote });
await api('POST', `/api/projects/${a}/sync`, { message: 'First draft' });
const { id: b } = await api('POST', '/api/projects/import-git', { url: remote, name: 'Joint paper (co-author copy)' });
await upload(
  b,
  'chapters/introduction.tex',
  (await raw(b, 'chapters/introduction.tex')).replace('\\chapter{Introduction}', '\\chapter{Introduction and motivation}'),
);
await api('POST', `/api/projects/${b}/sync`, { message: 'Rename the first chapter' });
await upload(a, 'chapters/introduction.tex', (await raw(a, 'chapters/introduction.tex')).replace('\\chapter{Introduction}', '\\chapter{Overview}'));
await api('POST', `/api/projects/${a}/sync`, { message: 'Shorter chapter title' });

const browser = await chromium.launch();
const shoot = async (theme, name, fn) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2, colorScheme: theme });
  await ctx.addInitScript((t) => localStorage.setItem('ool.theme', t), theme);
  const page = await ctx.newPage();
  await fn(page);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await ctx.close();
  console.log('saved', name);
};

const openEditor = async (page, pid) => {
  await page.goto(`${base}/project/${pid}`);
  await page.waitForSelector('.cm-content');
  await page.waitForSelector('.pdf-page canvas', { timeout: 60000 });
  await page.waitForTimeout(1500);
};

await shoot('light', 'editor-light', (p) => openEditor(p, id));
await shoot('dark', 'editor-dark', (p) => openEditor(p, id));
await shoot('light', 'projects', async (p) => {
  await p.goto(base + '/');
  await p.waitForSelector('.project-table');
});
await shoot('light', 'conflict', async (p) => {
  await openEditor(p, a);
  await p.click('.editor-header button:has-text("GitHub")');
  await p.waitForSelector('.conflict-row');
});
await shoot('light', 'history', async (p) => {
  await openEditor(p, b);
  await p.click('.editor-header button:has-text("History")');
  await p.waitForSelector('.diff-line');
});
await shoot('light', 'errors', async (p) => {
  const { id: e } = await api('POST', '/api/projects', { name: 'Draft with a typo', template: 'article' });
  await upload(
    e,
    'main.tex',
    (await raw(e, 'main.tex')).replace('\\section{Results}', '\\section{Results}\n\\begin{itemize}\n\\item A result with a typo in \\textbff{bold}\n'),
  );
  await p.goto(`${base}/project/${e}`);
  await p.waitForSelector('.cm-content');
  await p.waitForSelector('.preview-tabs .count.error', { timeout: 60000 });
  await p.click('.preview-tabs button:has-text("Logs")');
  await p.waitForSelector('.log-entry.error');
  await p.waitForTimeout(500);
});
await browser.close();
