// Records docs/screenshots/demo.gif: two people edit one paper and compile it. Needs Playwright and ffmpeg:
//   npm i --no-save playwright && npx playwright install chromium
//   OPEN_OVERLEAF_ALLOW_SIGNUP=true OPEN_OVERLEAF_DATA_DIR=/tmp/demo node dist/server/index.js &
//   node scripts/demo.mjs http://127.0.0.1:3210 docs/screenshots
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:3210';
const outDir = process.argv[3] ?? 'docs/screenshots';
const size = { width: 1280, height: 720 };
const headers = { 'x-open-overleaf': '1' };

const browser = await chromium.launch(process.env.DEMO_LAUNCH ? JSON.parse(process.env.DEMO_LAUNCH) : {});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'));
const adaCtx = await browser.newContext({ viewport: size, recordVideo: { dir: tmp, size } });
const emmyCtx = await browser.newContext({ viewport: size });
await adaCtx.addInitScript(() => localStorage.setItem('ool.theme', 'light'));

const post = async (ctx, url, data) => {
  const res = await ctx.request.post(base + url, { headers, data });
  if (!res.ok()) throw new Error(`${url}: ${await res.text()}`);
  return res.json();
};
await post(adaCtx, '/api/setup', { username: 'ada', name: 'Ada', email: 'ada@example.com', password: 'demo-password' });
await post(emmyCtx, '/api/signup', { username: 'emmy', name: 'Emmy', email: 'emmy@example.com', password: 'demo-password' });
const { id } = await post(adaCtx, '/api/projects', { name: 'Joint paper', template: 'article' });
const source = await (await adaCtx.request.get(`${base}/api/projects/${id}/raw?path=main.tex`)).text();
await adaCtx.request.put(`${base}/api/projects/${id}/upload?path=main.tex`, {
  headers,
  // Short lines, so nothing wraps in the recording.
  data: source
    .replace('A short summary of the question, the method and the main result.', 'Abstract goes here.')
    .replace('State the problem and why it matters. Cite', 'Why it matters.\nCite'),
});
await post(adaCtx, `/api/projects/${id}/members`, { username: 'emmy', role: 'editor' });
await post(adaCtx, `/api/projects/${id}/compile`, {});

const open = async (ctx) => {
  const page = await ctx.newPage();
  await page.goto(`${base}/project/${id}`);
  await page.waitForSelector('.cm-content');
  await page.waitForSelector('.pdf-page canvas', { timeout: 60000 });
  return page;
};
/** Selects one whole line of the source by its text. */
const selectLine = async (page, text) => {
  await page.locator('.cm-line', { hasText: text }).first().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
};

const emmy = await open(emmyCtx);
const recordingStart = Date.now();
const ada = await open(adaCtx);
await selectLine(ada, 'Abstract goes here');
await ada.waitForTimeout(1200);
const start = (Date.now() - recordingStart) / 1000;
await selectLine(emmy, 'Why it matters');
await Promise.all([
  ada.keyboard.type('Two people can write one paper at the same time.', { delay: 55 }),
  emmy.keyboard.type('Emailing drafts back and forth is slow.', { delay: 75 }),
]);
await ada.waitForTimeout(500);
const compiled = ada.waitForResponse((r) => r.url().endsWith('/compile') && r.request().method() === 'POST');
await ada.keyboard.press('Control+Enter');
await compiled;
await ada.waitForTimeout(3000);
const length = (Date.now() - recordingStart) / 1000 - start;
await adaCtx.close();
await browser.close();

const video = path.join(
  tmp,
  fs.readdirSync(tmp).find((f) => f.endsWith('.webm')),
);
const gif = path.join(outDir, 'demo.gif');
execFileSync(
  'ffmpeg',
  // Recording starts when the page opens, so skip the loading part.
  ['-y', '-loglevel', 'error', '-ss', start.toFixed(2), '-t', length.toFixed(2), '-i', video, '-vf']
    .concat('fps=8,scale=1100:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none')
    .concat(gif),
  { stdio: 'inherit' },
);
console.log('saved', gif, Math.round(fs.statSync(gif).size / 1024), 'KB');
