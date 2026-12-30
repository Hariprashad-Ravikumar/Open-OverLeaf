import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { client, signedIn, startServer, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';

// The tools around the text, in the real browser app in jsdom against a real server.
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
let code = '';
const errors: string[] = [];

const MAIN = String.raw`\documentclass{article}
\usepackage{booktabs}
\begin{document}
\section{Start}
\label{sec:start}
See \ref{sec:start}, \eqref{eq:far} and \cite{noether}.

Some words here.

\begin{table}[ht]
  \centering
  \begin{tabular}{lr}
    \toprule
    Name & Size \\
    \midrule
    One & $x^2$ \\
    \bottomrule
  \end{tabular}
  \caption{What it shows}
  \label{tab:a}
\end{table}

\input{far}
Last line.
\end{document}
`;
const FAR = '\\begin{equation}\n  \\label{eq:far} a = b\n\\end{equation}\nIt is in \\ref{sec:start}.\n';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One person's browser with the project open. */
async function openAs(who: Client, prefs: Record<string, unknown> = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: `${srv.base}/project/${id}?mode=write`,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const w = dom.window as any;
  w.__oolTest = true;
  w.localStorage.setItem('ool.autoCompile', 'false');
  w.localStorage.setItem('ool.pageHidden', 'true');
  w.localStorage.setItem('ool.prefs', JSON.stringify({ fontSize: 14, vim: false, wrap: true, ...prefs }));
  w.fetch = async (input: any, init: any = {}) =>
    fetch(new URL(String(input), w.location.href), { ...init, headers: { ...(init.headers ?? {}), cookie: who.cookie }, signal: undefined });
  w.WebSocket = class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie: who.cookie } });
    }
  };
  w.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  w.IntersectionObserver = w.ResizeObserver;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.Element.prototype.scrollTo = function () {};
  w.Element.prototype.scrollIntoView = function () {};
  const none = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  w.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  w.Range.prototype.getBoundingClientRect = () => none;
  w.document.elementFromPoint = () => null;
  w.document.execCommand = () => true;
  w.addEventListener('error', (e: any) => errors.push(String(e.error?.stack ?? e.message)));
  w.console.error = (...a: any[]) => {
    const msg = a.map(String).join(' ');
    if (!/pdf|worker|canvas|Not implemented/i.test(msg)) errors.push(msg);
  };
  w.eval(code);
  const page = {
    w,
    $: (sel: string) => w.document.querySelector(sel),
    all: (sel: string): any[] => [...w.document.querySelectorAll(sel)],
    text: () => w.__oolView.state.doc.toString() as string,
    async until<T>(fn: () => T | null | undefined | false, what: string, ms = 10_000): Promise<T> {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = fn();
        if (v) return v;
        await sleep(25);
      }
      throw new Error(`Timed out waiting for ${what}\nPage: ${w.document.body.textContent.slice(0, 1200)}\nErrors: ${errors.join('\n')}`);
    },
    byText: (sel: string, t: string | RegExp) => page.all(sel).find((e) => (typeof t === 'string' ? e.textContent.trim() === t : t.test(e.textContent))),
    down(el: any, more = {}) {
      el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, ...more }));
    },
    click(el: any) {
      page.down(el);
      el.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
      el.click();
    },
    key(el: any, key: string, more = {}) {
      return el.dispatchEvent(
        new w.KeyboardEvent('keydown', {
          key,
          code: key,
          keyCode: { F12: 123, F2: 113, Tab: 9, Enter: 13, Escape: 27, F10: 121, ArrowDown: 40, ArrowLeft: 37, z: 90 }[key] ?? 0,
          bubbles: true,
          cancelable: true,
          ...more,
        }),
      );
    },
    type(el: any, value: string) {
      const proto = { TEXTAREA: w.HTMLTextAreaElement, SELECT: w.HTMLSelectElement }[el.tagName as string] ?? w.HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    },
    /** Puts the cursor just after a piece of the text. */
    at(piece: string, more = 0) {
      const pos = page.text().indexOf(piece) + piece.length + more;
      w.__oolView.dispatch({ selection: { anchor: pos }, userEvent: 'select' });
      w.__oolView.focus();
      return pos;
    },
    toasts: () =>
      page
        .all('.toast')
        .map((t) => t.textContent)
        .join('\n'),
    async command(label: string) {
      page.key(w.document.body, 'k', { ctrlKey: true });
      const input = await page.until(() => page.$('.palette input'), 'the command box');
      page.type(input, label);
      page.click(await page.until(() => page.all('.palette [role="option"]').find((e) => e.textContent.includes(label)), label));
      await sleep(30);
    },
    close: () => w.close(),
  };
  await page.until(() => w.__oolView?.state.doc.length > 10, 'the text');
  await sleep(150);
  return page;
}
type PageOf = Awaited<ReturnType<typeof openAs>>;

const put = (path: string, text: string) => ada.call('PUT', `/api/projects/${id}/upload?path=${path}`, Buffer.from(text), true);
const saved = async (path: string) => (await ada.fetchRaw(`/api/projects/${id}/raw?path=${path}`)).text();
async function person(username: string, role: string): Promise<Client> {
  await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
  const c = client(srv.base);
  await c.call('POST', '/api/login', { username, password: 'correct horse' });
  await ada.call('POST', `/api/projects/${id}/members`, { username, role });
  return c;
}

let page: PageOf;
before(async () => {
  srv = await startServer();
  code = await bundleClient();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Paper' }));
  await put('main.tex', MAIN);
  await put('far.tex', FAR);
  await put('refs.bib', '@article{noether,\n  author = {Emmy Noether}, title = {Invariante Variationsprobleme}, year = 1918\n}\n');
  page = await openAs(ada, {
    abbreviations: [
      { key: 'ali', text: '\\begin{align}\n  $1\n\\end{align}\n$0', auto: false, math: false, on: true },
      { key: ';a', text: '\\alpha', auto: true, math: true, on: true },
    ],
  });
});
after(async () => {
  page?.close();
  await srv.stop();
});

const cells = (p: PageOf) => p.all('.tg td').map((td) => td.querySelector('textarea')?.value ?? td.textContent);

test('a table in the visual editor is typed in like a form', async () => {
  const { w, $, until, key, type } = page;
  page.click(page.byText('.format-bar button', 'Visual'));
  await until(() => $('.tg'), 'the grid');
  assert.equal(page.all('.tg td').length, 4);
  assert.ok($('.tg td .katex'), 'the formula is drawn');
  page.down(page.all('.tg td')[2]);
  const box = await until(() => $('.tg textarea'), 'an open cell');
  assert.equal(box.value, 'One');
  type(box, '5% & two');
  key(box, 'Tab');
  assert.match(page.text(), /^ {4}5\\% \\& two & \$x\^2\$ \\\\$/m);
  const next = $('.tg textarea');
  assert.equal(next.value, '$x^2$', 'Tab goes to the next cell, and the grid is still the same one');
  assert.equal(w.document.activeElement, next);
  key(next, 'Tab');
  assert.match(page.text(), /\$x\^2\$ \\\\\n {4}& \\\\\n {4}\\bottomrule/, 'a new row after the last cell');
  type($('.tg textarea'), 'New');
  key($('.tg textarea'), 'Enter');
  assert.equal($('.tg textarea'), null);
  assert.equal(w.document.activeElement.textContent, 'New');
  assert.match(page.text(), /^ {4}New & \\\\$/m);
  for (let i = 0; i < 200 && !/New & /.test(await saved('main.tex')); i++) await sleep(20);
  assert.match(await saved('main.tex'), /New & /);
});

test('a mistake in a cell is said and nothing is written, and Escape puts the cell back', async () => {
  const { $, key, type } = page;
  const before = page.text();
  page.down(page.all('.tg td')[4]);
  type($('.tg textarea'), 'a {b');
  key($('.tg textarea'), 'Enter');
  assert.match($('.tg-note').textContent, /not closed/);
  assert.equal(page.text(), before);
  key($('.tg textarea'), 'Escape');
  assert.equal($('.tg textarea'), null);
  assert.equal(page.text(), before);
});

test('a cell that is open stays with its row when someone adds one above', async () => {
  const { w, $, key, type } = page;
  page.down(page.byText('.tg td', 'New'));
  const box = $('.tg textarea');
  type(box, 'Newish');
  const at = page.text().indexOf('    5\\% ');
  w.__oolView.dispatch({ changes: { from: at, insert: '    Other & 1 \\\\\n' } });
  assert.equal($('.tg textarea').value, 'Newish');
  assert.equal(w.document.activeElement, $('.tg textarea'));
  key($('.tg textarea'), 'Enter');
  assert.match(page.text(), /Other & 1 \\\\\n {4}5.*\n {4}Newish & \\\\/);
  page.down(page.byText('.tg td', 'Newish'));
  type($('.tg textarea'), 'New');
  key($('.tg textarea'), 'Enter');
});

test('the buttons change rows, columns, lines and the caption, and undo takes one step at a time', async () => {
  const { w, $, key } = page;
  const press = (label: string) => page.click($(`.tg-bar [aria-label="${label}"]`));
  const start = page.text();
  press('Add a column on the right');
  assert.match(page.text(), /\{lrr\}|\{llr\}/);
  press('Center the column');
  assert.match(page.text(), /\{lcr\}/);
  assert.equal($('.tg-bar [aria-label="Center the column"]').getAttribute('aria-pressed'), 'true');
  press('Merge with the cell on the right');
  assert.match(page.text(), /\\multicolumn\{2\}/);
  key(w.document.activeElement, 'z', { ctrlKey: true });
  assert.doesNotMatch(page.text(), /multicolumn/);
  key(w.document.activeElement, 'z', { ctrlKey: true });
  assert.match(page.text(), /\{llr\}|\{lrr\}/);
  key(w.document.activeElement, 'z', { ctrlKey: true });
  assert.equal(page.text(), start);
  const [lines, place] = page.all('.tg-bar select');
  assert.equal(lines.value, 'booktabs');
  assert.equal(place.value, 'below');
  page.type(place, 'above');
  assert.match(page.text(), /\\label\{tab:a\}\n {2}\\begin\{tabular\}/);
  page.type(lines, 'all');
  assert.match(page.text(), /\{\|l\|r\|\}/);
  assert.ok($('.tg'), 'the grid stays');
});

test('arrow keys go from the text into the table and out again', async () => {
  const { w, $, key, until } = page;
  page.at('Some words here.');
  // The lines around the table show themselves as the cursor gets to them.
  const table = page.text().indexOf('  \\begin{tabular}');
  w.__oolView.dispatch({ selection: { anchor: table - 1 } });
  key(w.__oolView.contentDOM, 'ArrowDown');
  await until(() => w.document.activeElement.closest?.('.tg'), 'the table');
  assert.equal(w.document.activeElement.dataset.r, '0');
  key(w.document.activeElement, 'ArrowDown');
  assert.equal(w.document.activeElement.dataset.r, '1');
  key(w.document.activeElement, 'Escape');
  assert.ok(!w.document.activeElement.closest('.tg'));
  page.click($('.tg-bar button.small'));
  assert.equal($('.tg'), null, 'its code');
  page.click(page.byText('.format-bar button', 'Source'));
  await sleep(100);
});

test('the same grid opens in a window from the source, and a new table gets a size', async () => {
  const { w, $, until, key, type } = page;
  page.at('Name & Si');
  await page.command('Edit as a table');
  await until(() => $('.modal .tg td'), 'the window');
  page.down(page.byText('.modal .tg td', 'New'));
  type($('.modal .tg textarea'), 'Newer');
  page.click(page.byText('.modal footer button', 'Done'));
  await until(() => !$('.modal'), 'the window to close');
  assert.match(page.text(), /^ {4}Newer & \\\\$/m);
  page.at('Last line.');
  await page.command('Table');
  const picker = await until(() => $('.size-picker'), 'the sizes');
  key(picker.querySelector('[tabindex="0"]'), 'ArrowDown');
  await until(() => /4 rows, 3 columns/.test($('.size-picked').textContent), 'a bigger size');
  page.click(w.document.activeElement);
  const cell = await until(() => $('.modal .tg textarea'), 'the first cell');
  type(cell, 'First');
  key(cell, 'Tab');
  page.click(page.byText('.modal footer button', 'Done'));
  await until(() => !$('.modal'), 'the window to close');
  assert.match(page.text(), /Last line\.\n\\begin\{table\}\[ht\][^]*\\toprule\n {4}First & & \\\\\n {4}\\midrule/);
});

test('a reference shows what it is, and leads there and back', async () => {
  const { w, $, until, key } = page;
  const from = page.at('\\eqref{eq:');
  key(w.__oolView.contentDOM, 'Enter', { altKey: true });
  const card = await until(() => $('.lookup .katex') && $('.lookup'), 'the formula');
  assert.match(card.textContent, /^Equation/);
  assert.match(card.textContent, /far\.tex, line 2/);
  key(w.__oolView.contentDOM, 'Escape');
  assert.equal($('.lookup'), null);
  key(w.__oolView.contentDOM, 'F12');
  await until(() => w.__oolView.state.doc.toString().startsWith('\\begin{equation}'), 'the other file');
  await until(() => w.__oolView.state.selection.main.head > 0, 'its line');
  key(w.__oolView.contentDOM, 'ArrowLeft', { altKey: true });
  await until(() => page.text().includes('\\documentclass') && w.__oolView.state.selection.main.head === from, 'the place before');
});

test('a label is renamed in every file after the count is shown', async () => {
  const { w, $, until, key, type } = page;
  page.at('\\label{sec:st');
  key(w.__oolView.contentDOM, 'F2');
  await until(() => /It is in 3 places in 2 files/.test($('.modal')?.textContent ?? ''), 'the count');
  const field = $('.modal input');
  type(field, 'tab:a');
  await until(() => /already a label/.test($('.modal').textContent), 'a name that is taken');
  assert.ok($('.modal footer .primary').disabled);
  type(field, 'sec:first');
  await until(() => !$('.modal footer .primary').disabled, 'the button');
  assert.equal($('.modal footer .primary').textContent, 'Rename in 3 places');
  page.click($('.modal footer .primary'));
  await until(() => /Renamed in 3 places/.test(page.toasts()), 'the result');
  assert.match(page.text(), /\\label\{sec:first\}\nSee \\ref\{sec:first\}/);
  assert.match(await saved('far.tex'), /\\ref\{sec:first\}/);
});

test('mistakes are underlined once the line is left, with a fix', async () => {
  const { w, until, all } = page;
  const pos = page.at('Some words here.');
  w.__oolView.dispatch({
    changes: { from: pos, insert: ' See \\ref{sec:frist} and \\cite{nobody}.' },
    selection: { anchor: pos + 5 },
    userEvent: 'input.type',
  });
  await sleep(900);
  assert.equal(all('.cm-check').length, 0, 'not on the line that is being typed');
  page.at('\\section{Start}');
  await until(() => all('.cm-check').length === 2, 'two marks');
  assert.deepEqual(
    all('.cm-check').map((e) => e.textContent),
    ['sec:frist', 'nobody'],
  );
  // What is not known yet may have been written in another file a moment ago.
  await put('far.tex', `${FAR.replace('sec:start', 'sec:first')}\\section{x}\\label{sec:frist}\n`);
  page.at('Last');
  await until(() => all('.cm-check').length === 1, 'one mark less', 12_000);
});

test('short words become LaTeX', async () => {
  const { w, key } = page;
  const pos = page.at('Last line.');
  w.__oolView.dispatch({ changes: { from: pos, insert: '\nali' }, selection: { anchor: pos + 4 }, userEvent: 'input.type' });
  key(w.__oolView.contentDOM, 'Tab');
  assert.match(page.text(), /Last line\.\n\\begin\{align\}\n {2}\n\\end\{align\}\n/);
  assert.equal(w.__oolView.state.selection.main.head, page.text().indexOf('\\begin{align}\n') + 16);
  const at = w.__oolView.state.selection.main.head;
  w.__oolView.dispatch({ changes: { from: at, insert: 'x;a' }, selection: { anchor: at + 3 }, userEvent: 'input.type' });
  await sleep(50);
  assert.match(page.text(), /\\begin\{align\}\n {2}x\\alpha\n/);
  key(w.__oolView.contentDOM, 'Tab');
  assert.equal(w.__oolView.state.selection.main.head, page.text().indexOf('\\end{align}\n') + 12);
});

test('the menu under the right button knows what is there', async () => {
  const { w, $, until, all, key } = page;
  const labels = () => all('.text-menu button').map((b) => b.querySelector('span').textContent);
  page.at('\\ref{sec:fi');
  key(w.__oolView.contentDOM, 'F10', { shiftKey: true });
  await until(() => $('.text-menu'), 'the menu');
  assert.deepEqual(labels(), ['Cut', 'Copy', 'Paste', 'Comment on this', 'Show in the PDF', 'Show what this is', 'Go to the definition', 'Rename everywhere']);
  assert.ok(all('.text-menu button')[0].disabled, 'nothing is selected');
  key(w.document.activeElement, 'Escape');
  await until(() => !$('.text-menu'), 'the menu to close');
  assert.ok(w.__oolView.hasFocus);
  page.at('Name & Si');
  const right = new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  w.__oolView.contentDOM.dispatchEvent(right);
  assert.ok(right.defaultPrevented);
  await until(() => $('.text-menu'), 'the menu');
  key(w.document.activeElement, 'Escape');
  await sleep(30);
  const shifted = new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, shiftKey: true });
  w.__oolView.contentDOM.dispatchEvent(shifted);
  assert.ok(!shifted.defaultPrevented, "the browser's own menu");
});

test('the word count follows the typing and a limit is kept', async () => {
  const { w, $, until, type } = page;
  const shown = () => $('.writing-count')?.textContent ?? '';
  await until(() => /\d+ words/.test(shown()), 'a count');
  const before = Number(/(\d+) words/.exec(shown())![1]);
  const pos = page.at('Some words here.');
  w.__oolView.dispatch({ changes: { from: pos, insert: ' And three more.' }, userEvent: 'input.type' });
  await until(() => shown() === `${before + 3} words`, 'three more');
  w.__oolView.dispatch({ selection: { anchor: pos, head: pos + 16 } });
  await until(() => shown() === `3 of ${before + 3} words`, 'the selection');
  w.__oolView.dispatch({ selection: { anchor: pos } });
  page.click($('.writing-count'));
  await until(() => $('.count-goal input'), 'the details');
  type($('.count-goal input'), '10');
  await sleep(20);
  page.click(page.byText('.count-goal button', 'Save'));
  await until(() => shown().includes('over the limit'), 'the limit');
  assert.deepEqual((await ada.call('GET', `/api/projects/${id}`)).wordGoal, { words: 10, kind: 'limit' });
  page.click($('.modal header .icon-btn'));
});

test('a list of shortcuts is made in Settings', async () => {
  const { $, until, all, type } = page;
  await page.command('Editor settings');
  page.click(await until(() => page.byText('.settings-tabs button', 'Your shortcuts'), 'the tab'));
  await until(() => all('[aria-label="Your shortcuts"] li').length === 2, 'the list');
  page.click($('[aria-label="Use sec"]'));
  await until(() => all('[aria-label="Your shortcuts"] li').length === 3, 'an example switched on');
  page.click(page.byText('.abbr button', /Add a shortcut/));
  page.click(await until(() => page.byText('.abbr-form button', 'Save'), 'the form'));
  await until(() => $('.abbr-wrong'), 'what is missing');
  type($('.abbr-form input'), 'eg');
  type($('.abbr-form textarea'), 'for example, $0');
  await sleep(20);
  page.click(page.byText('.abbr-form button', 'Save'));
  await until(() => all('[aria-label="Your shortcuts"] li').length === 4, 'the new one');
  assert.equal(JSON.parse(page.w.localStorage.getItem('ool.prefs')).abbreviations[3].key, 'eg');
  page.click($('.modal header .icon-btn'));
});

test("a reviewer's edits in a table are suggestions, and a viewer only looks", async () => {
  const rev = await openAs(await person('rev', 'reviewer'));
  rev.click(rev.byText('.format-bar button', 'Visual'));
  await rev.until(() => rev.$('.tg td'), 'the grid');
  rev.down(rev.byText('.tg td', 'Newer'));
  rev.type(rev.$('.tg textarea'), 'Newest');
  rev.key(rev.$('.tg textarea'), 'Enter');
  await rev.until(() => rev.$('.tg-suggested'), 'the color of a suggestion');
  assert.ok(cells(rev).includes('Newest'));
  let changes: { path: string; count: number }[] = [];
  for (let i = 0; i < 100 && !changes.length; i++) {
    await sleep(30);
    changes = await ada.call('GET', `/api/projects/${id}/changes`);
  }
  assert.equal(changes[0].path, 'main.tex');
  rev.close();

  const vic = await openAs(await person('vic', 'viewer'), {});
  vic.at('\\label{sec:fi');
  vic.key(vic.w.__oolView.contentDOM, 'F2');
  await sleep(50);
  assert.equal(vic.$('.modal'), null, 'no renaming');
  vic.key(vic.w.__oolView.contentDOM, 'F10', { shiftKey: true });
  await vic.until(() => vic.$('.text-menu'), 'the menu');
  assert.deepEqual(
    vic.all('.text-menu button').map((b) => b.querySelector('span').textContent),
    ['Copy', 'Show in the PDF', 'Show what this is', 'Go to the definition'],
  );
  vic.close();
});

test('nothing went wrong on the way', () => {
  assert.deepEqual(errors, []);
});
