// Records docs/screenshots/demo.gif: a reviewer suggests an edit, the author accepts it, compiles and
// switches to the visual editor. Needs Playwright and ffmpeg:
//   npm i --no-save playwright && npx playwright install chromium
//   OPEN_OVERLEAF_ALLOW_SIGNUP=true OPEN_OVERLEAF_DATA_DIR=/tmp/demo node dist/server/index.js &
//   node scripts/demo.mjs http://127.0.0.1:3210 docs/screenshots
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const base = process.argv[2] ?? 'http://127.0.0.1:3210';
const outDir = process.argv[3] ?? 'docs/screenshots';
const size = { width: 1280, height: 720 };
const headers = { 'x-open-overleaf': '1' };
const paper = path.join(import.meta.dirname, 'demo-paper');

const browser = await chromium.launch(process.env.LAUNCH ? JSON.parse(process.env.LAUNCH) : {});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'));
const adaCtx = await browser.newContext({ viewport: size, deviceScaleFactor: 2 });
const emmyCtx = await browser.newContext({ viewport: size });
for (const ctx of [adaCtx, emmyCtx])
  await ctx.addInitScript(() => {
    window.__oolTest = true;
    localStorage.setItem('ool.theme', 'light');
  });
const call = async (ctx, method, url, data) => {
  const res = await ctx.request.fetch(base + url, { method, headers, data });
  if (!res.ok()) throw new Error(`${url}: ${await res.text()}`);
  return res.json();
};
await call(adaCtx, 'POST', '/api/setup', { username: 'ada', name: 'Ada', email: 'ada@example.com', password: 'demo-password' });
await call(emmyCtx, 'POST', '/api/signup', { username: 'emmy', name: 'Emmy', email: 'emmy@example.com', password: 'demo-password' });
const { id } = await call(adaCtx, 'POST', '/api/projects', { name: 'Pendulum paper', template: 'article' });
for (const f of fs.readdirSync(paper))
  await call(adaCtx, 'PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(f)}`, fs.readFileSync(path.join(paper, f), 'utf8'));
await call(adaCtx, 'POST', `/api/projects/${id}/members`, { username: 'emmy', role: 'reviewer' });
await call(adaCtx, 'POST', `/api/projects/${id}/compile`, {});

const open = async (ctx) => {
  const page = await ctx.newPage();
  await page.goto(`${base}/project/${id}`);
  await page.waitForFunction(() => window.__oolView);
  await page.waitForSelector('.pdf-page canvas', { timeout: 60_000 });
  return page;
};
const select = (page, text, collapse = false) =>
  page.evaluate(
    ([t, c]) => {
      const v = window.__oolView;
      const at = v.state.doc.toString().indexOf(t);
      v.focus();
      v.dispatch({ selection: { anchor: c ? at + t.length : at, head: at + t.length } });
      v.scrollDOM.scrollTop = v.lineBlockAt(v.state.doc.toString().indexOf('\\begin{abstract}')).top - 30;
    },
    [text, collapse],
  );
const emmy = await open(emmyCtx);
const ada = await open(adaCtx);
await select(ada, 'worked out long ago', true);
await ada.waitForTimeout(1200);

// Take a picture every 125 ms, with the time each one was taken.
const frames = [];
let recording = true;
const recorder = (async () => {
  while (recording) {
    const at = Date.now();
    const file = path.join(tmp, `${String(frames.length).padStart(4, '0')}.png`);
    await ada.screenshot({ path: file });
    frames.push({ file, at });
    await new Promise((r) => setTimeout(r, Math.max(0, 125 - (Date.now() - at))));
  }
})();
const wait = (ms) => ada.waitForTimeout(ms);
await wait(700);
await select(emmy, 'only when it swings a little');
await Promise.all([
  emmy.keyboard.type('only for small swings', { delay: 95 }),
  (async () => {
    await wait(300);
    await ada.keyboard.type(' by Huygens', { delay: 130 });
  })(),
]);
await wait(500);
await ada.click('button[title="Suggestions and comments"]');
const card = ada.locator('.change-card', { hasText: 'small swings' });
await card.waitFor();
await wait(1500);
await card.getByText('Accept', { exact: true }).click();
await wait(700);
await ada.click('button[title="Suggestions and comments"]');
await wait(300);
const compiled = ada.waitForResponse((r) => r.url().includes('/compile') && r.request().method() === 'POST');
await ada.keyboard.press('Control+Enter');
await compiled;
await wait(1800);
await ada.getByText('Visual', { exact: true }).click();
await wait(2600);
recording = false;
await recorder;
await browser.close();

const list = frames.map((f, i) => `file '${f.file}'\nduration ${(((frames[i + 1]?.at ?? f.at + 1200) - f.at) / 1000).toFixed(3)}`).join('\n');
fs.writeFileSync(path.join(tmp, 'list.txt'), `${list}\nfile '${frames.at(-1).file}'\n`);
const gif = path.join(outDir, 'demo.gif');
execFileSync(
  'ffmpeg',
  ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt'), '-vf']
    .concat('fps=8,scale=1100:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none:diff_mode=rectangle')
    .concat(gif),
  { stdio: 'inherit' },
);
console.log(
  'saved',
  gif,
  Math.round(fs.statSync(gif).size / 1024),
  'KB',
  `${frames.length} frames`,
  `${((frames.at(-1).at - frames[0].at) / 1000).toFixed(1)} s`,
);
