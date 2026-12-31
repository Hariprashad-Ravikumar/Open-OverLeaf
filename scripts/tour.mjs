// Opens every screen in a real browser, light and dark, wide and narrow, and fails on console errors,
// sideways scrolling and controls without a name. With a folder, it also saves a picture of each.
//   npm i --no-save playwright && npx playwright install chromium
//   npm run build && node scripts/tour.mjs [folder]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const outDir = process.argv[2];
if (outDir) fs.mkdirSync(outDir, { recursive: true });
// Git hosts for the pictures of syncing, on this machine.
const { tsImport } = await import('tsx/esm/api');
const { certificate, coAuthor, standIn } = await tsImport('../test/githost.ts', import.meta.url);
const cert = certificate();
const port = Number(process.env.PORT ?? 4320);
const base = `http://127.0.0.1:${port}`;
const headers = { 'x-open-overleaf': '1' };
const paper = path.join(import.meta.dirname, 'demo-paper');
const server = spawn('node', ['--disable-warning=ExperimentalWarning', 'dist/server/index.js'], {
  env: {
    ...process.env,
    OPEN_OVERLEAF_PORT: String(port),
    OPEN_OVERLEAF_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ool-tour-')),
    OPEN_OVERLEAF_ALLOW_SIGNUP: 'true',
    OPEN_OVERLEAF_GIT_HOSTS: '127.0.0.1',
    ...cert.trust,
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const started = async (at) => {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${at}/api/status`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 100));
  }
};
await started(base);
// The same as someone runs it on their own computer, where a project can use any folder.
const soloBase = `http://127.0.0.1:${port + 1}`;
const soloData = fs.mkdtempSync(path.join(os.tmpdir(), 'ool-tour-solo-'));
let solo = null;
const startSolo = async (more = {}) => {
  if (solo) await new Promise((r) => (solo.once('exit', r), solo.kill('SIGTERM')));
  solo = spawn('node', ['--disable-warning=ExperimentalWarning', 'dist/server/index.js'], {
    env: { ...process.env, OPEN_OVERLEAF_PORT: String(port + 1), OPEN_OVERLEAF_DATA_DIR: soloData, OPEN_OVERLEAF_SINGLE_USER: '1', ...more },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await started(soloBase);
};

const browser = await chromium.launch(process.env.LAUNCH ? JSON.parse(process.env.LAUNCH) : {});
const problems = [];
const gitHosts = [];
const cookies = {};

/** Runs in the page: what a person with a keyboard, a screen reader or a small screen would trip over. */
function audit() {
  const out = [];
  const seen = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const name = (el) =>
    el.getAttribute('aria-label') ||
    el.labels?.[0]?.textContent.trim() ||
    el.title ||
    el.placeholder ||
    el.textContent.trim() ||
    el.querySelector('img[alt]')?.alt ||
    '';
  for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button]'))
    if (seen(el) && !el.closest('.cm-editor') && !name(el)) out.push(`no name: ${el.outerHTML.slice(0, 120)}`);
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`scrolls sideways: ${document.documentElement.scrollWidth} px in ${innerWidth}`);
  // Contrast of text on its background, by the usual 4.5 to 1.
  const lum = (c) => {
    const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const rgb = (s) => (s.match(/[\d.]+/g) ?? []).map(Number);
  const paint = (el) => {
    let color = [255, 255, 255];
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (!c.startsWith('rgb')) return null;
      const [r, g, b, a = 1] = rgb(c);
      if (a > 0) layers.push([r, g, b, a]);
      if (a === 1) break;
    }
    for (const [r, g, b, a] of layers.reverse()) color = [r, g, b].map((v, i) => v * a + color[i] * (1 - a));
    return color;
  };
  const low = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (!seen(el) || el.closest('.textLayer, .katex, .cm-editor, .pdf-page, [disabled], .visually-hidden, .avatar, .modal-backdrop ~ *')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    if (!own) continue;
    const s = getComputedStyle(el);
    if (Number(s.opacity) < 1 || !s.color.startsWith('rgb(')) continue;
    if (document.querySelector('.modal-backdrop') && !el.closest('.modal-backdrop')) continue;
    const bg = paint(el);
    if (!bg) continue;
    const [a, b] = [lum(rgb(s.color)), lum(bg)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.6 && Number(s.fontWeight) >= 700);
    if (ratio < (big ? 3 : 4.5)) low.add(`contrast ${ratio.toFixed(2)}: .${el.className || el.tagName} "${el.textContent.trim().slice(0, 30)}"`);
  }
  // Line numbers stand beside their lines.
  const content = document.querySelector('.cm-content');
  if (content && seen(content)) {
    const box = content.closest('.cm-scroller').getBoundingClientRect();
    const lines = [...content.querySelectorAll(':scope > .cm-line')].map((l) => l.getBoundingClientRect().top);
    const numbers = [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter(
      (g) => seen(g) && g.getBoundingClientRect().top > box.top && g.getBoundingClientRect().bottom < box.bottom,
    );
    const off = numbers.filter((g) => !lines.some((t) => Math.abs(t - g.getBoundingClientRect().top) < 6));
    if (off.length > 1)
      out.push(
        `line numbers ${off.map((g) => `${g.textContent} at ${Math.round(g.getBoundingClientRect().top)}`)} stand beside no line (${lines.map(Math.round)})`,
      );
  }
  return [...out, ...low];
}

async function person(who, { theme = 'light', width = 1440, height = 860, phone = false } = {}, base = `http://127.0.0.1:${port}`) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', storageState: cookies[who] });
  await ctx.addInitScript((t) => {
    window.__oolTest = true;
    if (!sessionStorage.getItem('tour')) {
      sessionStorage.setItem('tour', '1');
      localStorage.setItem('ool.theme', t);
    }
  }, theme);
  const page = await ctx.newPage();
  let at = '';
  page.on('pageerror', (e) => problems.push(`${at}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/status of 40[049]/.test(m.text()) && problems.push(`${at}: console: ${m.text()}`));
  page.api = async (method, url, data) => {
    const r = await ctx.request.fetch(base + url, { method, headers, data });
    if (!r.ok()) throw new Error(`${method} ${url}: ${r.status()} ${await r.text()}`);
    return r.headers()['content-type']?.includes('json') ? r.json() : r.text();
  };
  // A step that doesn't work is written down, and the tour goes on to the next screen.
  for (const step of ['click', 'fill', 'waitForSelector', 'waitForFunction']) {
    const real = page[step].bind(page);
    const at4 = step === 'waitForFunction';
    page[step] = (what, ...more) =>
      real(what, ...(at4 && more.length < 1 ? [undefined] : more), ...(more.some((m) => m?.timeout) ? [] : [{ timeout: 8000 }])).catch((e) =>
        problems.push(`after ${at}: ${step} ${String(what).slice(0, 80)}: ${e.message.split('\n')[0]}`),
      );
  }
  page.go = (url) => page.goto(base + url);
  page.open = async (id) => {
    await page.go(`/project/${id}?mode=write`);
    await page.waitForFunction(() => window.__oolView);
  };
  page.read = async (id) => {
    await page.go(`/project/${id}?mode=read`);
    await page.waitForSelector('.pdf-page canvas');
    await page.waitForTimeout(600);
  };
  /** Runs something by its name. */
  page.command = async (name) => {
    await page.keyboard.press('Control+k');
    await page.fill('.palette input', `>${name}`);
    await page.keyboard.press('Enter');
  };
  page.shot = async (name) => {
    at = name;
    await page.waitForTimeout(350);
    const found = await page.evaluate(audit);
    for (const p of found) problems.push(`${name}: ${p}`);
    if (outDir) await page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 82 });
    console.log('seen', name);
  };
  page.esc = async () => {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
  };
  page.select = (text) =>
    page.evaluate((t) => {
      const v = window.__oolView;
      const i = v.state.doc.toString().indexOf(t);
      v.focus();
      v.dispatch({ selection: { anchor: i, head: i + t.length }, scrollIntoView: true, userEvent: 'select' });
    }, text);
  return page;
}

try {
  let p = await person('ada');
  await p.go('/');
  await p.waitForSelector('.auth-card');
  await p.shot('01-setup');
  await p.api('POST', '/api/setup', { username: 'ada', name: 'Ada Lovelace', email: 'ada@example.com', password: 'tour-password' });
  await p.go('/');
  await p.waitForSelector('.first-desk');
  await p.shot('02-projects-empty');
  for (const [name, look] of [
    ['03-empty-dark', { theme: 'dark' }],
    ['04-empty-tablet', { width: 820, height: 1100 }],
    ['05-empty-phone', { width: 390, height: 800, phone: true }],
  ]) {
    cookies.ada = await p.context().storageState();
    const q = await person('ada', look);
    await q.go('/');
    await q.waitForSelector('.first-desk');
    await q.shot(name);
    await q.context().close();
  }
  cookies.ada = await p.context().storageState();
  const emmy = await person('emmy');
  await emmy.api('POST', '/api/signup', { username: 'emmy', name: 'Emmy Noether', email: 'emmy@example.com', password: 'tour-password' });

  const make = async (name, template, files = {}) => {
    const { id } = await p.api('POST', '/api/projects', { name, template });
    for (const [f, text] of Object.entries(files)) await p.api('PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(f)}`, text);
    return id;
  };
  const demo = Object.fromEntries(fs.readdirSync(paper).map((f) => [f, fs.readFileSync(path.join(paper, f), 'utf8')]));
  const thesis = await make('Doctoral thesis', 'thesis');
  const slides = await make('Group meeting slides', 'beamer');
  const typo = await make('Draft with a typo', 'article', {
    ...demo,
    'main.tex': demo['main.tex'].replace('The effect is small', 'The effect is \\textbff{small}'),
  });
  const broken = await make('Does not compile', 'blank', {
    'main.tex': '\\documentclass{article}\n\\usepackage{notapackage}\n\\begin{document}\nHello\n\\end{document}\n',
  });
  // Some slips for the writing checker to find.
  const proof = await make('Draft to proofread', 'article', {
    ...demo,
    'main.tex': demo['main.tex']
      .replace('The effect is small', 'In order to see it, we recieved better clocks, and the PIV of it are new. The effect are small')
      .replace(
        '\\end{document}',
        'The PIV gives the colour of the bob, and the behavior of its color. It is well known that long swings decay.\n\\end{document}',
      ),
  });
  // Numbers that differ, for the part "Claims" of Submit.
  const claims = await make('Paper with claims', 'blank', {
    'main.tex': String.raw`\documentclass{article}
\begin{document}
\begin{abstract}We measure the free fall of a brass bob and find $g = 9.812(14)$~m/s$^2$ and a period of $2.007(3)$~s, which is 12.7\% better than before.\end{abstract}
\section{Results}
The fit to all swings gives $g = 9.812(41)$~m/s$^2$. The mean period is $2.0068(31)$~s.
An earlier experiment found $9.79(5)$~m/s$^2$~\cite{huygens1673} and a later one $9.8067(2)$~m/s$^2$~\cite{later}.
Its authors say that the air slows the bob more than the thread does~\cite{huygens1673}.
\bibliography{references}
\end{document}`,
    'references.bib': `@article{huygens1673, title={The pendulum clock}, author={Huygens, Christiaan}, year=1673}
@article{later, title={Gravity with a long wire}, author={Later, Ann and Other, Bo}, year=2019, eprint={1901.00001}, archiveprefix={arXiv}}`,
  });
  await p.api('PUT', `/api/projects/${claims}/claims/paper?key=huygens1673`, {
    pages: ['The clock and its bob. '.repeat(15), 'From forty swings we get 9.79(3) m/s2 for the fall, where the thread slows the bob more than the air does.'],
  });
  const id = await make('Pendulum paper', 'article', demo);
  for (const x of [thesis, slides, typo, broken, id]) await p.api('POST', `/api/projects/${x}/compile`, {});
  await p.api('POST', `/api/projects/${id}/members`, { username: 'emmy', role: 'reviewer' });
  await p.api('PUT', `/api/projects/${id}/tags`, { tags: ['physics', 'with Emmy'] });
  await p.api('PUT', `/api/projects/${thesis}/tags`, { tags: ['physics'] });
  for (const x of [thesis, slides, typo]) {
    await p.open(x);
    const saved = p.waitForResponse((r) => r.url().endsWith('/thumb') && r.request().method() === 'PUT', { timeout: 60_000 });
    await p.waitForSelector('.pdf-page canvas');
    await saved;
  }

  // Someone suggests two edits and leaves a comment.
  await emmy.open(id);
  await emmy.select('only when it swings a little');
  await emmy.keyboard.type('only for small swings');
  await emmy.select(' and compare it with theory');
  await emmy.keyboard.press('Delete');
  await emmy.select('Clock makers');
  await emmy.click('.format-bar button[aria-label="Comment"]');
  await emmy.fill('.note-card.new textarea', 'Which clock makers? A reference would help here.');
  await emmy.shot('10-new-remark');
  await emmy.click('.note-card.new button:has-text("Comment")');
  await emmy.api('POST', `/api/projects/${id}/chat`, { body: 'I suggested two small edits in the introduction.' });
  await emmy.shot('10-reviewer');

  await p.open(id);
  await p.waitForSelector('.pdf-page canvas', { timeout: 60_000 });
  await p.waitForSelector('.compile-status.success', { timeout: 60_000 });
  await p.waitForSelector('.cm-notes.wide .note-line');
  await p.shot('11-editor');
  await p.click('.note-line.suggestion');
  await p.shot('11-note-open');
  await p.keyboard.press('F9');
  await p.keyboard.press('F9');
  await p.click('.note-actions button:has-text("Reply")');
  await p.shot('11-note-reply');
  await p.esc();
  await p.esc();
  await p.select('Clock makers have known for centuries');
  await p.shot('12-selection');
  await p.keyboard.press('Control+k');
  await p.shot('13-commands');
  await p.fill('.palette input', 'fig');
  await p.shot('14-commands-search');
  await p.esc();
  await p.click('[data-rail=search]');
  await p.fill('.find-form input', 'pendulum');
  await p.click('.panel-actions button[aria-label="Replace"]');
  await p.waitForSelector('.find-hit');
  await p.shot('15-search');
  await p.click('[data-rail=review]');
  await p.shot('16-all-notes');
  await p.selectOption('.note-filters select[aria-label="Kind"]', 'comment');
  await p.shot('17-only-remarks');
  await p.click('[data-rail=files]');
  await p.click('[data-rail=chat]');
  await p.shot('18-chat');
  await p.click('[data-rail=files]');
  await p.click('[data-rail=refs]');
  await p.shot('19-references');
  for (const [i, t] of ['Library', 'Find', 'Check', 'Zotero'].entries()) {
    await p.click(`.refs-tabs button:has-text("${t}")`);
    await p.shot(`19-references-${i + 2}`);
  }
  await p.click('[data-rail=files]');
  await p.click('[data-rail=writing]');
  await p.waitForSelector('.writing-start button');
  await p.shot('19-writing-off');
  await p.click('.writing-start button');
  await p.waitForSelector('.writing-list .small-empty', { timeout: 90_000 });
  await p.shot('19-writing-nothing');
  await p.open(proof);
  await p.waitForSelector('.cm-prose', { timeout: 90_000 });
  await p.click('[data-rail=writing]');
  await p.waitForSelector('.writing-row');
  await p.shot('19-writing');
  await p.hover('.cm-prose.wrong');
  await p.waitForSelector('.cm-diagnostic');
  await p.shot('19-writing-card');
  await p.click('.writing-own button.fold');
  await p.shot('19-writing-words');
  await p.click('.writing-row:last-of-type .writing-go');
  await p.keyboard.press('Shift+F10');
  await p.waitForSelector('.text-menu');
  await p.shot('19-writing-menu');
  await p.esc();
  await p.open(id);
  await p.click('[data-rail=github]');
  await p.waitForSelector('.link-form');
  await p.shot('20-github');
  await p.esc();
  await p.click('.topbar button:has-text("Share")');
  await p.shot('21-share');
  await p.esc();
  await p.click('[data-rail=settings]');
  await p.shot('22-settings');
  await p.click('.settings-tabs button:has-text("Editor")');
  await p.shot('23-settings-editor');
  await p.click('.settings-tabs button:has-text("Keyboard")');
  await p.shot('24-settings-keys');
  await p.esc();
  await p.click('.project-title');
  await p.shot('25-project-menu');
  await p.click('.menu button:has-text("Work in your own")');
  await p.shot('26-git-access');
  await p.esc();
  await p.click('[data-mode=submit]');
  await p.shot('26-submit-start');
  await p.command('Check before you submit');
  await p.waitForSelector('.finding', { timeout: 60_000 });
  await p.shot('26-submit');
  await p.click('.submit-parts button:has-text("Reply")');
  await p.waitForSelector('.paste-letter textarea');
  await p.shot('26-submit-reply');
  await p.esc();
  for (const [name, look] of [
    ['26-claims', { height: 1400 }],
    ['26-claims-dark', { theme: 'dark', height: 1400 }],
    ['26-claims-phone', { width: 390, height: 1900, phone: true }],
    ['26-claims-narrow', { width: 300, height: 1900, phone: true }],
  ]) {
    const q = await person('ada', look);
    await q.go(`/project/${claims}?mode=submit`);
    await q.click('.submit-parts button:has-text("Claims")');
    await q.waitForSelector('.claim');
    await q.shot(name);
    await q.context().close();
  }
  await p.click('[data-mode=write]');
  await p.waitForSelector('.cm-content');
  await p.click('.compile-more');
  await p.shot('27-compile-menu');
  await p.esc();
  await p.click('button[aria-label="More for the PDF"]');
  await p.shot('27-page-menu');
  await p.esc();
  await p.click('button[aria-label="Find in the PDF"]');
  await p.fill('.pdf-find input', 'swing');
  await p.shot('28-pdf-find');
  await p.click('.pdf-find button[aria-label="Close search"]');
  await p.click('.format-bar button[aria-label="Symbols"]');
  await p.shot('29-symbols');
  await p.click('button[aria-label="Close symbols"]');
  await p.getByText('Visual', { exact: true }).click();
  await p.locator('.v-math-block .katex').first().waitFor();
  await p.shot('30-visual');
  await p.getByText('Source', { exact: true }).click();
  await p.click('.cm-content');
  await p.keyboard.press('Control+f');
  await p.shot('31-find');
  await p.esc();
  await p.click('.tree-row:has-text("references.bib")');
  await p.waitForTimeout(500);
  await p.shot('32-two-tabs');
  await p.click('.tree-row:has-text("main.tex")');
  await p.waitForTimeout(500);
  await p.command('Focus on the text');
  await p.waitForTimeout(200);
  await p.shot('32-focus');
  await p.click('.leave-focus');
  await p.command('Focus on the text and the page');
  await p.shot('32-focus-both');
  await p.click('.leave-focus');
  await p.keyboard.press('Control+\\');
  await p.click('button[aria-label="Hide the page"]');
  await p.shot('32-text-only');
  await p.click('button[aria-label="Show the page"]');
  await p.keyboard.press('Control+\\');
  await p.command('Present full screen');
  await p.waitForSelector('.present canvas');
  await p.shot('32-present');
  await p.keyboard.press('Escape');
  await p.click('[data-mode=history]');
  await p.waitForSelector('.diff-line, .diff.muted');
  await p.shot('33-history');
  await p.open(thesis);
  await p.waitForSelector('.pdf-page canvas');
  await p.shot('34-thesis');

  // Reading: as the owner, as a reviewer, as a guest, and the pages alone.
  await p.read(id);
  await p.waitForSelector('.page-notes .note-card');
  await p.shot('35-read');
  await p.click('.page-notes .note-card.comment');
  await p.shot('35-read-note');
  /** Selects the first piece of text on the page that holds some words. */
  const pick = (page, words) =>
    page.evaluate((t) => {
      const span = [...document.querySelectorAll('.textLayer span')].find((x) => x.textContent.includes(t));
      getSelection().selectAllChildren(span);
    }, words);
  await pick(p, 'Clock makers');
  await p.waitForSelector('.page-tools');
  await p.shot('35-read-words');
  await p.click('.page-tools button:has-text("Comment")');
  await p.shot('35-read-comment');
  await p.esc();
  await pick(p, 'Clock makers');
  await p.click('.page-tools button:has-text("Suggest a change")');
  await p.waitForSelector('.source-field, .note-error');
  await p.shot('35-read-source');
  await p.click('.source-box button:has-text("Cancel")');
  await p.read(thesis);
  await p.shot('35-read-thesis');
  await p.go(`/project/${id}?view=pages`);
  await p.waitForSelector('.pdf-page canvas');
  await p.shot('35-pages-alone');
  await emmy.read(id);
  await emmy.shot('36-read-reviewer');
  await p.api('POST', `/api/projects/${id}/share-links`, { role: 'viewer', guests: true }).then(
    async (link) => {
      const guest = await person('guest');
      await guest.go(`/join/${link.token}`);
      await guest.fill('.auth-card input', 'Prof. Hilbert');
      await guest.keyboard.press('Enter');
      await guest.waitForSelector('.pdf-page canvas');
      await guest.shot('37-read-guest');
      await guest.click('.pdf-toolbar button:has-text("done")');
      await guest.shot('37-read-done');
      await guest.esc();
      await guest.click('.project-title');
      await guest.shot('37-guest-menu');
      await guest.click('.menu button:has-text("Use another device")');
      await guest.click('.device-link button');
      await guest.waitForSelector('.device-link svg.qr');
      await guest.shot('37-guest-device');
    },
    (e) => console.log('no guest', e.message),
  );

  await p.open(typo);
  await p.waitForSelector('.error-strip', { timeout: 60_000 });
  await p.click('.error-strip button.small');
  await p.shot('40-error');
  await p.click('.editor-foot .problems');
  await p.shot('40-problems');
  await p.esc();
  await p.click('.compile-status');
  await p.shot('41-log');
  await p.open(broken);
  await p.click('.compile-btn');
  await p.waitForSelector('.log-entry.error', { timeout: 60_000 });
  await p.shot('42-no-pdf');
  await p.go('/project/nothere');
  await p.waitForSelector('.auth-card h1');
  await p.shot('43-missing-project');

  await p.go('/');
  await p.waitForSelector('.project-card img');
  await p.shot('50-projects');
  await p.click('.project-card:has-text("Pendulum") .menu-wrap button');
  await p.shot('51-project-actions');
  await p.esc();
  await p.click('button[aria-label="List"]');
  await p.shot('52-projects-list');
  await p.check('input[aria-label="Select Doctoral thesis"]');
  await p.check('input[aria-label="Select Pendulum paper"]');
  await p.shot('52-projects-selected');
  await p.click('.pick-bar button:has-text("Clear")');
  await p.fill('input[aria-label="Search projects"]', 'zzz');
  await p.shot('53-projects-none');
  await p.fill('input[aria-label="Search projects"]', '');
  await p.click('button[aria-label="Pages"]');
  await p.click('.dash-filters button:has-text("Archived")');
  await p.shot('53-projects-archive-empty');
  await p.click('.new-btn');
  await p.shot('54-new-menu');
  await p.click('.menu button:has-text("template")');
  await p.waitForSelector('.template-card');
  await p.waitForLoadState('networkidle');
  await p.shot('55-templates');
  await p.click('.template-card:has-text("Poster")');
  await p.shot('55-template-name');
  await p.esc();
  await p.click('.new-btn');
  await p.click('.menu button:has-text("from git")');
  await p.shot('56-import');
  await p.esc();
  await p.click('.new-btn');
  await p.click('.menu button:has-text("Overleaf")');
  await p.shot('56-move-in');
  await p.esc();
  await p.go('/account');
  await p.waitForSelector('.part');
  await p.shot('57-account');
  await p.selectOption('label:has-text("Git host") select', 'https://gitlab.com');
  await p.shot('57-account-gitlab');
  await p.selectOption('label:has-text("Git host") select', 'other');
  await p.fill('label:has-text("Address of the server") input', 'git.example.org');
  await p.shot('57-account-server');

  p = await person('ada', { theme: 'dark' });
  await p.go('/');
  await p.waitForSelector('.project-card img');
  await p.shot('60-dark-projects');
  await p.open(id);
  await p.waitForSelector('.pdf-page canvas');
  await p.click('.note-line');
  await p.shot('61-dark-editor');
  await p.getByText('Visual', { exact: true }).click();
  await p.locator('.v-math-block .katex').first().waitFor();
  await p.shot('61-dark-visual');
  await p.getByText('Source', { exact: true }).click();
  await p.keyboard.press('Control+k');
  await p.shot('62-dark-commands');
  await p.esc();
  await p.click('[data-rail=settings]');
  await p.shot('63-dark-settings');
  await p.esc();
  await p.click('[data-mode=history]');
  await p.waitForSelector('.diff-line, .diff.muted');
  await p.shot('64-dark-history');
  await p.read(id);
  await p.shot('64-dark-read');
  await p.open(proof);
  await p.click('[data-rail=writing]');
  await p.click('.writing-start button');
  await p.waitForSelector('.writing-row', { timeout: 90_000 });
  await p.hover('.cm-prose.wrong');
  await p.waitForSelector('.cm-diagnostic');
  await p.shot('64-dark-writing');
  await p.open(typo);
  await p.waitForSelector('.error-strip');
  await p.click('.compile-status');
  await p.shot('65-dark-log');
  await p.go('/account');
  await p.shot('66-dark-account');

  p = await person('ada', { width: 1024, height: 768 });
  await p.open(id);
  await p.waitForSelector('.pdf-page canvas');
  await p.shot('70-tablet-editor');
  await p.click('.note-mark');
  await p.shot('70-tablet-marks');
  await p.click('button[aria-label="Contents and files"]');
  await p.shot('70-tablet-column');
  await p.read(id);
  await p.shot('70-tablet-read');
  await p.go('/');
  await p.waitForSelector('.project-card img');
  await p.shot('71-tablet-projects');
  await p.go('/account');
  await p.waitForSelector('.part');
  await p.shot('72-tablet-account');

  p = await person('ada', { width: 390, height: 800, phone: true });
  await p.go('/');
  await p.waitForSelector('.project-card img');
  await p.shot('80-phone-projects');
  await p.click('button[aria-label="List"]');
  await p.shot('80-phone-projects-list');
  await p.click('button[aria-label="Pages"]');
  await p.go('/account');
  await p.waitForSelector('.part');
  await p.shot('80-phone-account');
  await p.go(`/project/${id}`);
  await p.waitForSelector('.pdf-page canvas');
  await p.shot('81-phone-read');
  await p
    .locator('.page-mark')
    .first()
    .waitFor({ timeout: 5000 })
    .then(
      async () => {
        // The words under a mark take the pointer, so this presses where the mark lies.
        const mark = await p.locator('.page-mark').first().boundingBox();
        await p.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
        await p.shot('81-phone-note');
        await p.click('.sheet-close');
      },
      () => console.log('no marks on the page'),
    );
  await p.click('.phone-bar [data-rail=write]');
  await p.waitForSelector('.cm-content');
  await p.shot('82-phone-text');
  await p.click('.phone-bar [data-rail=contents]');
  await p.shot('83-phone-contents');
  await p.go(`/project/${proof}?mode=write`);
  await p.waitForFunction(() => window.__oolView);
  await p.click('.phone-bar [data-rail=contents]');
  await p.click('[data-rail=writing]');
  await p.shot('83-phone-writing-off');
  await p.click('.writing-start button');
  await p.waitForSelector('.writing-row', { timeout: 90_000 });
  await p.shot('83-phone-writing');
  await p.click('.writing-go');
  await p.shot('83-phone-writing-text');
  await p.open(id);
  await p.click('.phone-bar [data-rail=notes]');
  await p.shot('84-phone-notes');
  await p.click('.phone-bar [data-rail=notes]');
  await p.click('.phone-bar [data-rail=more]');
  await p.shot('85-phone-more');
  await p.click('.palette-item:has-text("Project settings")');
  await p.shot('86-phone-settings');
  await p.esc();
  await p.click('.project-title');
  await p.shot('87-phone-menu');
  await p.click('.menu button:has-text("Share")');
  await p.shot('88-phone-share');

  // A window of 1280 by 720 at a zoom of 400%: the text gets what there is.
  p = await person('ada', { width: 320, height: 180 });
  await p.open(id);
  await p.shot('89-low-text');
  await p.click('.phone-bar [data-rail=focus]');
  await p.shot('89-low-focus');
  await p.click('.leave-focus');
  await p.click('.phone-bar [data-rail=read]');
  await p.waitForSelector('.pdf-page canvas');
  await p.shot('89-low-read');

  // Several git hosts. The browser is told the names that people would see there.
  const names = [
    ['forgejo', 'https://codeberg.org', 'Codeberg'],
    ['gitlab', 'https://gitlab.com', 'GitLab'],
    ['forgejo', 'https://git.physics.example.edu', 'git.physics.example.edu'],
  ];
  for (const [kind, origin, name] of names) gitHosts.push(Object.assign(await standIn(kind, cert), { kind, shown: origin, name }));
  const [berg, lab, own] = gitHosts;
  const day = (n) => new Date(Date.UTC(2026, 11, 28) - n * 86_400_000).toISOString();
  for (const [i, name] of ['pendulum', 'field-notes', 'group/clocks/period-of-a-pendulum-with-large-swings', 'slides'].entries())
    berg.repos.set(name.includes('/') ? name : `ada-l/${name}`, { private: i % 2 === 0, at: day(i) });
  for (let i = 0; i < 260; i++) berg.repos.set(`ada-l/exercise-${String(i + 1).padStart(3, '0')}`, { private: i % 3 === 0, at: day(10 + i) });
  for (const [i, name] of ['optics/papers/lens', 'optics/papers/mirror', 'ada-l/thesis'].entries()) lab.repos.set(name, { private: true, at: day(i) });
  for (const h of gitHosts) await p.api('PUT', '/api/me/hosts', { kind: h.kind, origin: h.origin, token: h.token });
  const linked = {};
  for (const [h, title, repo] of [
    [berg, 'Pendulum on Codeberg', 'pendulum-paper'],
    [lab, 'Lens on GitLab', 'lens-paper'],
  ]) {
    const project = (linked[h.name] = await make(title, 'article', demo));
    await p.api('POST', `/api/projects/${project}/sync/create-repo`, { name: repo, origin: h.origin });
  }
  // One is the same on both sides, and the other has news on both.
  coAuthor(path.join(berg.root, 'ada-l/pendulum-paper.git')).push('notes.tex', 'The long pendulum needs a second look.\n');
  await p.api('PUT', `/api/projects/${linked.Codeberg}/upload?path=appendix.tex`, 'The clocks that were used.\n');
  for (const [end, look] of [
    ['', {}],
    ['-dark', { theme: 'dark' }],
    ['-phone', { width: 390, height: 800, phone: true }],
    ['-dark-phone', { theme: 'dark', width: 390, height: 800, phone: true }],
  ]) {
    const q = await person('ada', look);
    await q.route(/\/api\/(me\/hosts|hosts\/|projects(\/[^/]+(\/sync.*)?)?$)/, async (route) => {
      let [url, data] = [route.request().url(), route.request().postData()];
      for (const h of gitHosts) {
        url = url.replaceAll(encodeURIComponent(h.shown), encodeURIComponent(h.origin));
        data = data?.replaceAll(h.shown, h.origin);
      }
      const answer = await route.fetch({ url, postData: data ?? undefined });
      let body = await answer.text();
      for (const h of gitHosts) body = body.replaceAll(h.origin, h.shown).replaceAll(h.origin.slice(8), h.name);
      await route.fulfill({ response: answer, body });
    });
    const see = (selector) => q.locator(selector).first().scrollIntoViewIfNeeded();
    const choose = (name) => q.selectOption('.modal label:has-text("Git host") select', { label: name });
    const git = async (project) => {
      await q.go(`/project/${project}?mode=write`);
      await q.waitForFunction(() => window.__oolView);
      if (look.phone) {
        await q.click('.phone-bar [data-rail=more]');
        await q.click('.palette-item:has-text("Git sync")');
      } else await q.click('[data-rail=github]');
      await q.waitForSelector('.modal .link-form, .modal .sync-view');
    };

    await q.go('/account');
    await q.waitForSelector('.host-row');
    await see('.host-row');
    await q.shot(`96-hosts${end}`);
    await q.click('button:has-text("Connect another git host")');
    await q.selectOption('label:has-text("Git host") select', 'other');
    await q.fill('label:has-text("Address of the server") input', 'https://example.org/gitlab');
    await q.fill('label:has(+ #host-error) input', 'a-token');
    await see('#host-error + .row');
    await q.shot(`96-hosts-address${end}`);
    await q.click('button:has-text("Cancel")');
    await q.click('button[aria-label="Replace the token for Codeberg"]');
    await q.fill('label:has(+ #host-error) input', 'glpat-for-another-host');
    await q.click('#host-error + .row button');
    await q.waitForSelector('#host-error.field-error');
    await see('#host-error + .row');
    await q.shot(`96-hosts-replace${end}`);

    await q.go('/');
    await q.click('.new-btn');
    await q.click('.menu button:has-text("from git")');
    await choose('Codeberg');
    await q.waitForSelector('.repo-list button:has-text("pendulum")');
    await q.shot(`97-import-hosts${end}`);
    await q.fill('.modal input[type=search]', 'pend');
    await q.click('.repo-list button:has-text("period-of-a-pendulum")');
    await see('.repo-pick > :last-child');
    await q.shot(`97-import-found${end}`);
    await q.fill('.modal input[aria-describedby*=import-hint]', 'ada-l/one');
    await q.fill('.modal input[type=search]', 'nothing like it');
    await see('#import-hint');
    await q.shot(`97-import-short${end}`);

    await git(thesis);
    await choose('git.physics.example.edu');
    await q.shot(`98-sync-new${end}`);
    await q.click('.link-form button:has-text("Use an existing")');
    await choose('GitLab');
    await q.waitForSelector('.repo-list button:has-text("mirror")');
    await q.shot(`98-sync-existing${end}`);
    await choose('Codeberg');
    await q.waitForSelector('.repo-list button:has-text("pendulum")');
    await q.locator('.repo-list button').first().focus();
    await q.keyboard.press('ArrowDown');
    await see('.link-form > .row.end');
    await q.shot(`98-sync-existing-many${end}`);
    await git(linked.GitLab);
    await q.shot(`98-sync-gitlab${end}`);
    await git(linked.Codeberg);
    await q.shot(`98-sync-codeberg${end}`);
    await q.context().close();
  }

  // A folder on one's own computer, and everything that can be wrong with it.
  await startSolo();
  const papers = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ool-tour-folders-')), 'Dropbox/Papers with a long name/The period of a pendulum');
  const looks = [
    ['', {}],
    ['-dark', { theme: 'dark' }],
    ['-phone', { width: 390, height: 800, phone: true }],
    ['-dark-phone', { theme: 'dark', width: 390, height: 800, phone: true }],
  ];
  const tools = async (q, look) => {
    if (look.phone) {
      await q.click('.phone-bar [data-rail=more]');
      await q.click('.palette-item:has-text("Work in your own tools")');
    } else {
      await q.click('.project-title');
      await q.click('.menu button:has-text("Work in your own tools")');
    }
    await q.waitForSelector('.modal h3:has-text("folder")');
    await q.locator('.modal h3:has-text("folder")').first().scrollIntoViewIfNeeded();
  };
  const kept = {};
  for (const [end, look] of looks) {
    const q = await person('solo', look, soloBase);
    const { id: pid } = await q.api('POST', '/api/projects', { name: 'Pendulum', template: 'article' });
    for (const [f, text] of Object.entries(demo)) await q.api('PUT', `/api/projects/${pid}/upload?path=${encodeURIComponent(f)}`, text);
    const folder = path.join(`${papers}${end}`, 'manuscript');
    kept[end] = pid;
    fs.mkdirSync(folder, { recursive: true });
    for (const f of ['main.tex', 'notes.txt', 'main.aux']) fs.writeFileSync(path.join(folder, f), 'From before.\n');
    await q.open(pid);
    await tools(q, look);
    await q.fill('.folder-form input', 'papers/pendulum');
    await q.click('.folder-form button');
    await q.waitForSelector('.modal .field-error');
    await q.shot(`99-folder-path${end}`);
    await q.fill('.folder-form input', folder);
    await q.click('.folder-form button');
    await q.waitForSelector('.modal .note');
    await q.locator('.modal .note .row').scrollIntoViewIfNeeded();
    await q.shot(`99-folder-asks${end}`);
    await q.click('.modal .note button.primary');
    await q.waitForSelector('.modal .folder-name');
    await q.locator('.modal .folder-name').scrollIntoViewIfNeeded();
    await q.shot(`99-folder-in-step${end}`);
    const trouble = async (name) => {
      await q.waitForSelector('.modal .banner');
      await q.locator('.modal .banner').scrollIntoViewIfNeeded();
      await q.shot(`99-folder-${name}${end}`);
    };
    const fine = () => q.waitForFunction(() => !document.querySelector('.modal .banner'));
    fs.writeFileSync(path.join(folder, 'back\\slash.tex'), 'x');
    await trouble('refused');
    fs.rmSync(path.join(folder, 'back\\slash.tex'));
    await fine();
    fs.renameSync(`${papers}${end}`, `${papers}${end}-away`);
    await trouble('gone');
    await q.esc();
    await q.shot(`99-folder-gone-bar${end}`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'holiday.txt'), 'x');
    await q.waitForSelector('.ed > .banner:has-text("files are gone")');
    await q.shot(`99-folder-empty-bar${end}`);
    await tools(q, look);
    await trouble('empty');
    await q.esc();
    // The right one is back, and then a file in it is older than what was written here.
    fs.rmSync(`${papers}${end}`, { recursive: true });
    fs.renameSync(`${papers}${end}-away`, `${papers}${end}`);
    await q.waitForFunction(() => !document.querySelector('.ed > .banner'));
    const before = fs.readFileSync(path.join(folder, 'main.tex'), 'utf8');
    await q.api('PUT', `/api/projects/${pid}/upload?path=main.tex`, before.replace('\\begin{document}', '\\begin{document}\nWritten here.'));
    for (let i = 0; i < 50 && fs.readFileSync(path.join(folder, 'main.tex'), 'utf8') === before; i++) await q.waitForTimeout(200);
    fs.writeFileSync(path.join(folder, 'main.tex'), before);
    await q.waitForSelector('text=What was here before is in History');
    await q.shot(`99-folder-older${end}`);
    for (let i = 0; i < 7; i++) {
      fs.writeFileSync(path.join(folder, 'notes.txt'), `Note ${i}\n`);
      await q.waitForTimeout(3200);
    }
    await q.go(`/project/${pid}?mode=history`);
    await q.waitForSelector('.history-more');
    await q.shot(`99-folder-history${end}`);
    // A co-author on git changed the same line, and the folder waits until someone has chosen.
    const bare = path.join(`${papers}${end}`, 'paper.git');
    const run = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Emmy', '-c', 'user.email=emmy@example.com', ...args], { cwd, stdio: 'ignore' });
    run(os.tmpdir(), 'init', '-q', '--bare', '-b', 'main', bare);
    await q.api('POST', `/api/projects/${pid}/sync/link`, { remote: bare, branch: 'main' });
    await q.api('POST', `/api/projects/${pid}/sync`, { message: 'First' });
    const clone = path.join(`${papers}${end}`, 'clone');
    run(os.tmpdir(), 'clone', '-q', bare, clone);
    fs.writeFileSync(path.join(clone, 'notes.txt'), 'From Emmy\n');
    run(clone, 'commit', '-qam', 'Notes');
    run(clone, 'push', '-q');
    await q.api('PUT', `/api/projects/${pid}/upload?path=notes.txt`, 'From here\n');
    await q.api('POST', `/api/projects/${pid}/sync`, { message: 'Second' });
    await q.open(pid);
    await q.waitForSelector('.ed > .banner:has-text("until the merge is over")');
    await q.shot(`99-folder-merge-bar${end}`);
    await q.api('POST', `/api/projects/${pid}/sync/abort`, {});
    await q.context().close();
  }
  await startSolo({ OPEN_OVERLEAF_HOSTS: 'paper.example.org' });
  for (const [end, look] of looks) {
    const q = await person('solo', look, soloBase);
    await q.open(kept[end]);
    await q.waitForSelector('.ed > .banner');
    await q.shot(`99-folder-off-bar${end}`);
    await tools(q, look);
    await q.waitForSelector('.modal .banner');
    await q.locator('.modal .banner').scrollIntoViewIfNeeded();
    await q.shot(`99-folder-off${end}`);
    await q.context().close();
  }

  const out = await person('nobody');
  await out.go('/login');
  await out.shot('90-sign-in');
  await out.go('/signup');
  await out.shot('91-sign-up');
  await out.go('/join/no-such-link');
  await out.waitForSelector('.auth-card h1');
  await out.shot('92-link-did-not-work');
  const { token } = await p.api('POST', `/api/projects/${id}/share-links`, { role: 'reviewer', guests: true });
  for (const [name, look] of [
    ['93-guest-name', {}],
    ['94-guest-name-dark-phone', { theme: 'dark', width: 390, height: 800, phone: true }],
  ]) {
    const g = await person('nobody', look);
    await g.go(`/join/${token}`);
    await g.waitForSelector('.auth-card input');
    await g.shot(name);
    if (look.phone) continue;
    await g.api('POST', `/api/join/${token}/guest`, { name: 'David' });
    await g.go('/');
    await g.waitForSelector('.guest-projects');
    await g.shot('95-guest-papers');
  }
} catch (e) {
  problems.push(String(e.stack ?? e));
} finally {
  await browser.close();
  for (const h of gitHosts) h.close();
  server.kill('SIGTERM');
  solo?.kill('SIGTERM');
}
const list = [...new Set(problems)];
if (outDir) fs.writeFileSync(path.join(outDir, 'problems.txt'), list.join('\n') + '\n');
if (list.length) {
  console.error(`${list.length} problems\n${list.join('\n')}`);
  process.exitCode = 1;
} else console.log('Every screen opened without a problem');
