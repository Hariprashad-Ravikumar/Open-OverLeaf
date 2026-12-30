/** The keyboard and the focus: where they are after each step, for people who do not use a mouse. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { behind } from '../client/src/editor/measure.js';
import { signedIn, startServer, tempDir, waitFor, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, withPages, type Page } from './ui-page.js';

const MAIN = '\\documentclass{article}\n\\begin{document}\n\\section{One}\nHello wide words here.\n\\input{two}\n\\end{document}\n';
const TWO = '\\section{Two}\nSecond file text to comment on.\n';
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let code: string;
const pages: Page[] = [];

async function project(name: string, files: Record<string, string> = { 'main.tex': MAIN, 'two.tex': TWO }): Promise<string> {
  const { id } = await ada.call('POST', '/api/projects', { name, template: 'blank' });
  for (const [f, text] of Object.entries(files)) await ada.call('PUT', `/api/projects/${id}/upload?path=${encodeURIComponent(f)}`, Buffer.from(text), true);
  return id;
}
function open(
  path: string,
  { width = 1400, height = 900, auto = false, setUp }: { width?: number; height?: number; auto?: boolean; setUp?: (w: any) => void } = {},
) {
  const page = openPage(srv.base, code, path, ada.cookie, (w) => {
    w.localStorage.setItem('ool.autoCompile', String(auto));
    // Enough of a layout for the queries that ask for a width.
    w.matchMedia = (q: string) => {
      const asks = [...q.matchAll(/(min|max)-(width|height): (\d+)px/g)];
      const matches =
        asks.length > 0 &&
        asks.every(([, end, side, px]) => {
          const has = side === 'width' ? width : height;
          return end === 'min' ? has >= Number(px) : has <= Number(px);
        });
      return { matches, addEventListener() {}, removeEventListener() {} };
    };
    setUp?.(w);
  });
  pages.push(page);
  return page;
}
const view = (p: Page) => p.w.__oolView;
const text = (p: Page): string => view(p)?.state.doc.toString() ?? '';
const focus = (p: Page) => p.w.document.activeElement;
const say = (el: any) => `${el?.tagName} ${el?.className} "${el?.textContent?.slice(0, 40)}"`;
/** Whether the focus is on an element. Node would print the whole page if it compared the two. */
const at = (p: Page, el: any, what = 'the focus') => assert.ok(focus(p) === el, `${what}: ${say(focus(p))} in place of ${say(el)}`);
const opened = (p: Page, words: string) => p.until(() => text(p).includes(words), `the file with "${words}"`);
/** Leaves a comment on some words of the open file. */
async function comment(p: Page, words: string, body: string) {
  const at = text(p).indexOf(words);
  view(p).dispatch({ selection: { anchor: at, head: at + words.length } });
  await p.press('.format-bar button', 'Comment');
  await p.type(await p.until(() => p.$('.note-card.new textarea'), 'the field'), body);
  p.click(p.$('.note-card.new .note-actions button'));
  await p.until(() => p.byText('.cm-notes .comment-body', body), 'the comment');
}
async function command(p: Page, name: string) {
  p.w.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  await p.type(await p.until(() => p.$('.palette input'), 'the command box'), `>${name}`);
  await p.key(p.$('.palette input'), 'Enter');
}

before(async () => {
  srv = await startServer({ localGit: true });
  code = await bundleClient();
  ada = await signedIn(srv.base, 'ada');
});
after(async () => {
  for (const p of pages) p.close();
  await srv.stop();
});

test('replying to a comment in another file leaves the text alone', async () => {
  const id = await project('Replies');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  p.click(await p.until(() => p.byText('.tree-row', /two\.tex/), 'two.tex'));
  await opened(p, 'Second');
  await comment(p, 'Second file', 'Which file?');
  p.click(p.byText('.tree-row', /main\.tex/));
  await opened(p, 'Hello');
  await command(p, 'All notes');
  p.click(await p.until(() => p.byText('.all-notes-list button', 'Reply'), 'Reply'));
  await p.sleep(700);
  assert.equal(focus(p).tagName, 'TEXTAREA', 'the focus stays in the field');
  assert.ok(focus(p).closest('.note-answer'));
  assert.ok(text(p).includes('Hello'), 'and the file that was open stays open');
  await p.type(focus(p), 'The one with the clocks');
  await p.key(focus(p), 'Enter');
  await waitFor(async () => (await ada.call('GET', `/api/projects/${id}/comments`)).length === 2);

  // Someone who goes to the words and answers before the file is there keeps the field too.
  await p.until(() => !p.$('.note-answer'), 'the field to close');
  p.click(p.$('.all-notes-list .note-place'));
  p.click(p.byText('.all-notes-list button', 'Reply'));
  await opened(p, 'Second');
  await p.sleep(200);
  assert.ok(focus(p).closest('.note-answer'), 'a file that opens late does not take the focus');
  assert.deepEqual(p.errors, []);
});

test('the panels, the menus and small steps never drop the focus', async () => {
  const id = await project('Focus');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  const name = () => p.text(focus(p));

  // A panel takes the focus with its heading. Its button leads back to what opened it, and Escape to the text.
  p.click(p.$('[data-rail=refs]'));
  await p.until(() => name() === 'References' && focus(p).tagName === 'H2', 'the heading of the panel');
  p.click(p.$('.panel-head .back'));
  await p.until(() => focus(p).dataset?.rail === 'refs', 'the button again');
  p.click(p.$('[data-rail=chat]'));
  await p.until(() => name() === 'Chat', 'the chat');
  assert.equal(p.$('.chat-list').getAttribute('role'), 'log');
  await p.key(focus(p), 'Escape');
  at(p, view(p).contentDOM);

  // Tab in a menu goes on from its button.
  const title = p.$('.project-title');
  assert.equal(title.getAttribute('aria-expanded'), 'false');
  p.click(title);
  await p.until(() => p.$('.menu'), 'the menu');
  assert.equal(title.getAttribute('aria-expanded'), 'true');
  assert.ok(p.$$('.menu button, .menu a').every((b) => b.getAttribute('role') === 'menuitem'));
  await p.key(focus(p), 'Tab');
  await p.until(() => !p.$('.menu'), 'the menu to close');
  at(p, title);
  p.click(p.$('.compile-more'));
  assert.equal((await p.until(() => p.$('.menu input'), 'the choices')).getAttribute('role'), 'menuitemcheckbox');
  await p.key(focus(p), 'Escape');

  // Comments: resolving one goes to the next, and the last one to the text.
  await comment(p, 'Hello', 'First');
  await comment(p, 'words', 'Second');
  p.click(p.$('.cm-notes .note-line'));
  const resolve = () => p.byText('.cm-notes .note-card.active button', 'Resolve');
  (await p.until(resolve, 'the open comment')).focus();
  p.click(resolve());
  await p.until(() => p.$$('.cm-notes [data-note]').length === 1 && focus(p).closest('.cm-notes'), 'the next comment with the focus');
  if (!resolve()) p.click(p.$('.cm-notes .note-line'));
  (await p.until(resolve, 'the other comment')).focus();
  p.click(resolve());
  await p.until(() => !p.$('.cm-notes [data-note]'), 'no comment left');
  at(p, view(p).contentDOM);
  assert.deepEqual(p.errors, []);
});

test('files are renamed, made and moved without a mouse', async () => {
  const id = await project('Files');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  const row = (name: string) => p.$(`.tree-row[data-path="${name}"]`);
  row('two.tex').focus();
  await p.key(focus(p), 'F2');
  assert.equal(focus(p).getAttribute('aria-label'), 'New name for two.tex');
  await p.key(focus(p), 'Escape');
  at(p, row('two.tex'));
  p.click(p.$('[aria-label="New folder"]'));
  await p.type(await p.until(() => p.$('[aria-label="Name of the new folder"]'), 'the field'), 'chapters');
  await p.key(focus(p), 'Enter');
  await p.until(() => row('chapters') && focus(p) === row('chapters'), 'the new folder with the focus');

  p.click(row('two.tex').querySelector('.row-menu button'));
  await p.press('.menu button', 'Move to a folder');
  const select = await p.until(() => p.$('.modal select'), 'the folders');
  assert.deepEqual(
    [...select.options].map((o: any) => o.value),
    ['chapters'],
  );
  await p.press('.modal button', 'Move');
  await p.until(() => focus(p) === row('chapters/two.tex'), 'the file in its folder, with the focus');
  // And out again.
  p.click(row('chapters/two.tex').querySelector('.row-menu button'));
  await p.press('.menu button', 'Move to a folder');
  assert.equal(p.text(await p.until(() => p.$('.modal option'), 'the top')), 'The top of the project');
  await p.press('.modal button', 'Move');
  await p.until(() => focus(p) === row('two.tex'), 'the file at the top');
  await p.key(focus(p), 'Delete');
  await p.press('.modal button', 'Delete');
  await p.until(() => !row('two.tex') && focus(p).classList.contains('tree-row'), 'a row next to it');
  assert.deepEqual(p.errors, []);
});

test('the arrow keys go along the tabs, Enter opens and Delete closes', async () => {
  const id = await project('Tabs');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  p.click(p.byText('.tree-row', /two\.tex/));
  await opened(p, 'Second');
  await p.until(() => focus(p) === view(p).contentDOM, 'the text');
  const tab = (name: string) => p.$$('[role=tab].tab-name').find((t) => t.title === name);
  tab('two.tex').focus();
  await p.key(focus(p), 'ArrowLeft');
  await p.sleep(200);
  at(p, tab('main.tex'), 'the focus moves and nothing opens');
  assert.ok(text(p).includes('Second'));
  assert.equal(tab('main.tex').tabIndex, 0);
  p.click(focus(p));
  await opened(p, 'Hello');
  await p.until(() => focus(p) === view(p).contentDOM, 'the text, which someone asked for');
  assert.equal(p.$('.editor-main').getAttribute('role'), 'tabpanel');
  assert.equal(tab('main.tex').getAttribute('aria-controls'), p.$('.editor-main').id);
  await command(p, 'Move the tab to the right');
  assert.deepEqual(
    p.$$('.tab-name').map((t) => t.title),
    ['two.tex', 'main.tex'],
  );
  tab('two.tex').focus();
  await p.key(focus(p), 'Delete');
  await p.until(() => !p.$('.tab'), 'one file, which needs no tabs');
  assert.ok(focus(p) !== p.w.document.body);
  assert.ok(text(p).includes('Hello'));
  assert.deepEqual(p.errors, []);
});

test('More on a phone, and at a high zoom, works from the keyboard', async () => {
  const id = await project('Small');
  const p = open(`/project/${id}?mode=write`, { width: 320 });
  await p.until(() => p.$('.phone-bar'), 'the bar');
  const more = p.$('[data-rail=more]');
  more.focus();
  p.click(more);
  const list = await p.until(() => p.$('.palette-list'), 'the list');
  at(p, list, 'the focus is in the window');
  const chosen = () => p.$('.palette [aria-selected=true]');
  const first = p.text(chosen());
  await p.key(list, 'ArrowDown');
  assert.notEqual(p.text(chosen()), first);
  assert.equal(list.getAttribute('aria-activedescendant'), chosen().id);
  await p.key(list, 'Tab');
  assert.ok(focus(p).closest('.palette'), 'Tab stays in the window');
  await p.key(focus(p), 'Escape');
  await p.until(() => !p.$('.palette'), 'the window to close');
  at(p, more);
  p.click(more);
  await p.key(await p.until(() => p.$('.palette-list'), 'the list again'), 's');
  at(p, p.$('.palette input'), 'a letter starts the search');
  await p.type(focus(p), 'project settings');
  assert.match(p.text(p.$('.palette [role=status]')), /match/);
  await p.key(focus(p), 'Enter');
  await p.until(() => p.$('.settings'), 'the settings');
  assert.deepEqual(p.errors, []);
});

test('a low window offers the text alone', async () => {
  const id = await project('Low');
  const p = open(`/project/${id}?mode=write`, { width: 320, height: 180 });
  p.click(await p.until(() => p.$('.phone-bar [data-rail=focus]'), 'the button'));
  await p.until(() => !p.$('.topbar') && !p.$('.phone-bar') && p.$('.cm-content'), 'only the text');
  p.click(p.$('.leave-focus'));
  await p.until(() => p.$('.topbar'), 'the bars');
  assert.ok(!open(`/project/${id}?mode=write`, { width: 320 }).$('[data-rail=focus]'));
});

test('a compile error is said once, and again only to someone who asks', async () => {
  const id = await project('Errors', { 'main.tex': MAIN.replace('Hello', '\\nosuchthing Hello').replace('\\input{two}\n', '') });
  const p = open(`/project/${id}?mode=write`, { auto: true });
  await opened(p, 'Hello');
  await p.until(() => p.$('.error-strip'), 'the message', 30_000);
  assert.ok(!p.$('[role=alert]'), 'nothing interrupts');
  const strip = p.$('.error-strip');
  const said: string[] = [];
  const status = p.$('.pdf-toolbar [role=status]');
  await p.until(() => /^1 error\. Undefined control sequence.*line 4$/.test(p.text(status)), 'the error, said once');
  new p.w.MutationObserver(() => said.push(p.text(status))).observe(status, { subtree: true, childList: true, characterData: true });
  let compiles = 0;
  const real = p.w.fetch;
  p.w.fetch = (url: any, init: any) => (/\/compile$/.test(String(url)) && init?.method === 'POST' && compiles++, real(url, init));
  for (const word of ['One ', 'two ']) {
    view(p).dispatch({ changes: { from: text(p).indexOf('Hello'), insert: word }, userEvent: 'input.type' });
    const n = compiles;
    await p.until(() => compiles > n, 'the next compile');
    await p.until(() => p.text(p.$('.compile-btn')) === 'Compile', 'its end', 30_000);
  }
  assert.deepEqual(said, [], 'the same error is no news');
  assert.ok(p.$('.error-strip') === strip, 'and its message stays where it is');
  p.click(p.$('.compile-btn'));
  await p.until(() => said.some((s) => /^1 error/.test(s)), 'the answer to the button', 30_000);
  // Someone puts it away, and it stays away.
  p.click(p.$('[aria-label="Hide this message"]'));
  p.click(p.$('.compile-btn'));
  await p.until(() => p.text(p.$('.compile-btn')) === 'Stop', 'a compile');
  await p.until(() => p.text(p.$('.compile-btn')) === 'Compile', 'its end', 30_000);
  assert.ok(!p.$('.error-strip'));
  assert.deepEqual(p.errors, []);
});

test('a comment says what it is about', async () => {
  const id = await project('Words');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  await comment(p, 'wide words', 'How wide?');
  const card = p.$('.cm-notes .note-card');
  assert.equal(card.getAttribute('aria-label'), 'Comment by ADA');
  assert.equal(p.w.document.getElementById(card.getAttribute('aria-describedby')).textContent, 'on "wide words"');
  assert.equal(p.$('.cm-notes').getAttribute('aria-label'), 'Notes');
  await p.key(card, 'Escape');
  assert.equal(p.text(p.$('.note-line')), 'Comment by ADA How wide?, on "wide words"');

  // A cursor that comes into the words hears about it once.
  const at = text(p).indexOf('wide words');
  const go = (n: number) => view(p).dispatch({ selection: { anchor: at + n }, userEvent: 'select' });
  const said = () => p.$$('.cm-announced').map(p.text).join('|');
  go(-3);
  go(2);
  await p.until(() => /Comment by ADA: How wide\?, on "wide words"/.test(said()), 'the comment');
  assert.deepEqual(p.errors, []);
});

test('mistakes marked while writing are reached and fixed from the keyboard', async () => {
  const id = await project('Checks', {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nSee \\ref{sec:on} here.\n\n\\section{One}\\label{sec:one}\nMore.\n\\end{document}\n',
  });
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'See');
  await p.until(() => p.byText('.foot-btn', /1 to check/), 'the count');
  await p.key(view(p).contentDOM, 'F8');
  const at = text(p).indexOf('sec:on}');
  assert.equal(view(p).state.selection.main.head, at);
  await p.sleep(900);
  assert.ok(p.$('.cm-check'), 'the mark stays while someone looks at it');
  await p.key(view(p).contentDOM, 'F10', { shiftKey: true });
  const fix = await p.until(() => p.byText('.menu button', 'Change to sec:one'), 'the fix in the menu');
  assert.match(p.text(p.$('.menu button')), /There is no label called sec:on/);
  // The same keys once more leave the browser's own menu alone.
  await p.key(fix, 'F10', { shiftKey: true });
  assert.ok(!p.$('.menu'));
  const own = new p.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  view(p).contentDOM.dispatchEvent(own);
  assert.ok(!own.defaultPrevented);

  p.click(p.byText('.foot-btn', /1 to check/));
  p.click(await p.until(() => p.byText('.problem-list button', 'Change to sec:one'), 'the fix in the list'));
  await p.until(() => /See \\ref\{sec:one\} here/.test(text(p)), 'the right label');
  assert.deepEqual(p.errors, []);
});

test('messages with something to press wait for an answer, and give the focus back', async () => {
  for (const name of ['Trash one', 'Trash two']) await project(name);
  const p = open('/');
  await p.until(() => p.$$('.project-card').length > 1, 'the projects');
  const card = p.$$('.project-card').find((c) => /Trash two/.test(p.text(c)));
  p.click(card.querySelector('[aria-label="Actions for Trash two"]'));
  await p.press('.menu button', 'Move to trash');
  await p.until(() => !p.byText('.project-card', /Trash two/), 'the project to go');
  assert.ok(focus(p).classList.contains('project-name'), 'the one that took its place has the focus');
  const message = await p.until(() => p.byText('.toast', /Moved to the trash/), 'the message');
  assert.ok(message.querySelector('[aria-label="Close this message"]'));
  const name = focus(p);
  const undo = p.byText('.toast button', 'Undo');
  undo.focus();
  p.click(undo);
  await p.until(() => p.byText('.project-card', /Trash two/), 'the project again');
  assert.ok(focus(p) !== p.w.document.body);
  assert.ok(name.isConnected);
  assert.deepEqual(p.errors, []);
});

test('the lines are measured again when the text gets another width', async () => {
  const id = await project('Width');
  const watched: { el: any; cb: () => void }[] = [];
  let width = 700;
  const p = open(`/project/${id}?mode=write`, {
    setUp: (w) => {
      w.ResizeObserver = class {
        constructor(private cb: () => void) {}
        observe(el: any) {
          watched.push({ el, cb: this.cb });
        }
        unobserve() {}
        disconnect() {}
      };
      Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => width });
    },
  });
  await opened(p, 'Hello');
  const mine = () => watched.filter((x) => x.el === view(p).contentDOM).forEach((x) => x.cb());
  mine();
  const before = view(p).themeClasses;
  mine();
  assert.equal(view(p).themeClasses, before, 'the same width is no news');
  width = 500;
  mine();
  assert.notEqual(view(p).themeClasses, before, 'a new theme, which measures every line');
});

test('reading: the search, the page number, the panels and the notes keep the focus', async () => {
  const id = await project('Reading', { 'main.tex': MAIN.replace('\\input{two}', '\\newpage Two pages.') });
  await ada.call('POST', `/api/projects/${id}/compile`, {});
  const p = openPage(srv.base, await bundleClient({ pages: true }), `/project/${id}?mode=read`, ada.cookie, (w) => {
    withPages(w, 1400);
    w.localStorage.setItem('ool.autoCompile', 'false');
  });
  pages.push(p);
  await p.until(() => p.$$('.pdf-page').length === 2, 'the pages');
  assert.equal(p.$$('h1').length, 1);
  assert.equal(p.text(p.$('h1')), 'Reading, Read');
  assert.equal(p.w.document.title, 'Reading, Read · Open-OverLeaf');
  assert.ok(p.$('main .read-pane'));
  const scroller = p.$('.pdf-scroll');

  const number = p.$('.pdf-pages input');
  await p.type(number, '2');
  await p.key(number, 'Enter');
  at(p, number);
  scroller.focus();
  await p.key(scroller, 'f', { ctrlKey: true });
  await p.until(() => focus(p).closest('.pdf-find'), 'the search');
  await p.key(focus(p), 'Escape');
  at(p, scroller);
  p.click(p.$('[data-rail=refs]'));
  await p.until(() => focus(p).tagName === 'H2', 'the references');
  p.click(p.$('.panel-head .back'));
  await p.until(() => focus(p).dataset?.rail === 'refs', 'the button that opened them');

  // Both notes stand beside the page. A new one takes the focus, and a resolved one passes it on.
  for (const body of ['Reads well.', 'Too short.']) {
    await p.press('.pdf-toolbar button', /^Comment/);
    await p.press('.menu button', 'Comment on the whole paper');
    await p.type(await p.until(() => p.$('.note-card.new textarea'), 'the field'), body);
    await p.key(focus(p), 'Enter', { ctrlKey: true });
    await p.until(() => focus(p).matches('.note-card') && p.text(focus(p)).includes(body), `"${body}" with the focus`);
  }
  assert.equal(p.w.document.getElementById(focus(p).getAttribute('aria-describedby')).textContent, 'on the whole paper');
  for (const left of [1, 0]) {
    const card = focus(p).closest('.note-card');
    const button = (says: string) => [...card.querySelectorAll('button')].find((b: any) => p.text(b) === says) as any;
    button('Resolve').focus();
    p.click(button('Resolve'));
    // An open one stays until it is closed, in case that was a slip.
    await p.until(() => !card.isConnected || button('Reopen'), 'the way back');
    if (card.isConnected) {
      assert.ok(card.contains(focus(p)), 'the focus stays with it');
      await p.key(focus(p), 'Escape');
    }
    await p.until(() => p.$$('.page-notes .note-card').length === left, `${left} left`);
    await p.until(() => focus(p) === (left ? p.$('.page-notes .note-card') : p.$('.show-resolved')), 'the next note, or what stands where the last one was');
  }
  assert.match(p.text(p.$('.read-none')), /^No open comments\./);

  // The way out of the log stands where the page number was, and never closes the page.
  p.click(p.$('[data-mode=write]'));
  await p.until(() => p.$('.cm-content') && focus(p) === view(p).contentDOM, 'the text, for whoever pressed Write');
  p.click(await p.until(() => p.$('button.compile-status'), 'what the compile said'));
  await p.until(() => p.$('.log-panel'), 'the log');
  await p.press('.pdf-toolbar button', 'Pages');
  assert.ok(!p.$('.log-panel') && p.$('.pdf-pane'));
  at(p, p.$('.pdf-scroll'));
  assert.deepEqual(p.errors, []);
});

test('a narrow History shows a version or the list, and the focus goes along', async () => {
  const id = await project('Versions');
  const p = open(`/project/${id}?mode=history`, { width: 390 });
  p.click(await p.until(() => p.$('.history-item'), 'the versions'));
  await p.until(() => focus(p).matches('.history-what h2'), 'the name of the version');
  await p.press('.history-back', 'All versions');
  assert.ok(focus(p).matches('.history-item[aria-selected="true"]'));
  assert.deepEqual(p.errors, []);
});

test('nothing that goes away by itself leaves the focus at the top of the page', async () => {
  const id = await project('Kept');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  const body = p.w.document.body;
  const press = (key: string, extra: object) => p.key(focus(p), key, extra);

  // The same keys that open the command box close it, and nothing behind it hears the others.
  view(p).focus();
  await press('k', { ctrlKey: true });
  await p.until(() => p.$('.palette'), 'the command box');
  await press('F9', {});
  await press('2', { altKey: true, code: 'Digit2' });
  assert.ok(focus(p).closest('.palette') && p.$('.mode-write'), 'the keys stay with the window');
  await press('k', { ctrlKey: true });
  await p.until(() => !p.$('.palette'), 'the command box to close');
  at(p, view(p).contentDOM);

  // The stages without a text say where someone is.
  await press('3', { altKey: true, code: 'Digit3' });
  await p.until(() => focus(p) === p.$('.history-side'), 'the versions');
  await command(p, 'Check before you submit');
  await p.until(() => focus(p).matches('.submit-parts button.active'), 'the parts of Submit');

  // A form in a window that closes, and what it made.
  p.click(p.byText('.topbar button', 'Share'));
  const make = await p.until(() => p.$('[aria-label="Make a link to read"]'), 'the button');
  make.focus();
  p.click(make);
  const no = await p.until(() => p.byText('.link-who button', 'Cancel'), 'the question');
  no.focus();
  p.click(no);
  await p.until(() => focus(p) === p.$('[aria-label="Make a link to read"]'), 'the button that asked');
  p.click(focus(p));
  const yes = await p.until(() => p.byText('.link-who button', 'Make the link'), 'the question');
  yes.focus();
  p.click(yes);
  await p.until(() => p.$('[aria-label="Turn off the link to read"]'), 'the link');
  assert.ok(focus(p).closest('.invite-link') && focus(p) !== body, say(focus(p)));
  assert.deepEqual(p.errors, []);
});

test('a wrong name in Share is said beside the field, and errors leave by themselves', async () => {
  const id = await project('Wrong');
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  p.click(p.byText('.topbar button', 'Share'));
  const field = await p.until(() => p.$('.share-add input'), 'the field');
  await p.type(field, 'nobody');
  p.click(p.byText('.share-add button', 'Add'));
  await p.until(() => field.getAttribute('aria-invalid') === 'true', 'the mark on the field');
  assert.match(p.text(p.w.document.getElementById(field.getAttribute('aria-describedby'))), /No account has that username/);
  assert.ok(!p.$('.toast'));
  await p.type(field, 'nobod');
  assert.equal(field.getAttribute('aria-invalid'), 'false');
  await p.key(field, 'Escape');

  // A message is a stop for F6 while it is there, and only what is new in it is read.
  const box = p.$('.toasts');
  assert.equal(box.getAttribute('aria-atomic'), 'false');
  assert.ok(!box.dataset.region);
  p.$('.tree-row[data-path="two.tex"]').focus();
  await p.key(focus(p), 'F2');
  await p.type(focus(p), 'main.tex');
  await p.key(focus(p), 'Enter');
  await p.until(() => p.byText('.toast', /already exists/), 'the message');
  at(p, p.$('.tree-row[data-path="two.tex"]'), 'a name that is taken leaves the focus on the file');
  for (let i = 0; i < 6 && !focus(p).closest('.toasts'); i++) await p.key(focus(p), 'F6');
  assert.equal(focus(p).getAttribute('aria-label'), 'Close this message');
  p.click(focus(p));
  await p.until(() => !p.$('.toast'), 'it to go');
  assert.ok(focus(p) !== p.w.document.body);
  assert.deepEqual(p.errors, []);
});

test('focus gives the focus to the text, and the bar of a phone shows more than a color', async () => {
  const id = await project('Low two', { 'main.tex': MAIN.replace('\\input{two}\n', '') });
  const p = open(`/project/${id}?mode=write`, { width: 320, height: 180 });
  await opened(p, 'Hello');
  const button = p.$('.phone-bar [data-rail=focus]');
  button.focus();
  p.click(button);
  await p.until(() => focus(p) === view(p).contentDOM, 'the text');
  p.$('.leave-focus').focus();
  p.click(p.$('.leave-focus'));
  await p.until(() => focus(p).closest('.phone-bar'), 'the bar again');
  // The line someone types on stays above the bar that lies over the text.
  assert.equal(behind({ bottom: 230 }, { top: 142, height: 38 }), 38);
  assert.equal(behind({ bottom: 142 }, { top: 142, height: 38 }), 0);
  assert.equal(behind({ bottom: 800 }, undefined), 0);
  p.click(p.$('[data-rail=more]'));
  await p.until(() => p.byText('.palette-item', /Edit as a table/), 'the last of the commands');
  assert.deepEqual(p.errors, []);
});

test('a conflict with GitHub says so, and one decision leads to the next', async () => {
  const remote = path.join(await tempDir('ool-remote-'), 'paper.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const names = ['one.tex', 'two.tex'];
  const put = (id: string, says: string) =>
    Promise.all(names.map((f) => ada.call('PUT', `/api/projects/${id}/upload?path=${f}`, Buffer.from(`Line from ${says}.\n`), true)));
  const [mine, theirs] = [await project('Mine'), await project('Theirs')];
  await put(mine, 'the start');
  await ada.call('POST', `/api/projects/${mine}/sync/link`, { remote, branch: 'main' });
  await ada.call('POST', `/api/projects/${mine}/sync`, { message: 'Start' });
  await put(theirs, 'the start');
  await ada.call('POST', `/api/projects/${theirs}/sync/link`, { remote, branch: 'main' });
  await ada.call('POST', `/api/projects/${theirs}/sync`, { message: 'Same' });
  await put(theirs, 'them');
  await ada.call('POST', `/api/projects/${theirs}/sync`, { message: 'Theirs' });
  await put(mine, 'me');

  const p = open(`/project/${mine}?mode=write`);
  await opened(p, 'Hello');
  p.click(p.$('[data-rail=github]'));
  const sync = await p.until(() => p.byText('.sync-view button', 'Commit, pull and push'), 'the button');
  sync.focus();
  p.click(sync);
  await p.sleep(30);
  assert.ok(sync.getAttribute('aria-disabled') && !sync.disabled, 'busy, and still there');
  at(p, sync);
  assert.equal(p.text(p.$('.modal [role=status]')), 'Syncing with the repository');
  await p.until(() => p.text(focus(p)) === '2 files need a decision', 'the heading of the conflict', 30_000);
  const keep = p.$('[aria-label="Keep mine, one.tex"]');
  keep.focus();
  p.click(keep);
  await p.until(() => p.$$('.conflict-row').length === 1 && focus(p).closest('.conflict-row'), 'the other file');
  p.click(focus(p));
  await p.until(() => p.text(focus(p)) === 'Finish the merge and push', 'the end of it');
  assert.equal(p.text(p.$('.conflict-view h3')), 'All files are decided');
  assert.deepEqual(p.errors, []);
});

test('the visual editor shows the numbers of the headings, and a phone has every tool of the bar', async () => {
  const id = await project('Numbers', { 'main.tex': MAIN.replace('\\input{two}', '\\section{Next}\nMore.') });
  const p = open(`/project/${id}?mode=write`);
  await opened(p, 'Hello');
  await p.press('.format-bar button', 'Visual');
  await p.until(() => p.$$('.v-h').length === 2, 'the headings');
  await p.until(() => p.$$('.v-h').every((h) => h.dataset.number), 'their numbers');
  assert.deepEqual(
    p.$$('.v-h').map((h) => `${h.dataset.number} ${p.text(h)}`),
    ['1 One', '2 Next'],
  );
  assert.deepEqual(p.errors, []);

  const q = open(`/project/${id}?mode=write`, { width: 390 });
  await opened(q, 'Hello');
  assert.deepEqual(
    q.$$('.format-bar button, .format-bar select').map((b) => b.getAttribute('aria-label') ?? q.text(b)),
    ['Source', 'Visual', 'Undo', 'Redo', 'Comment', 'Insert', 'Cite', 'Symbols', 'Editing mode'],
  );
  q.click(q.$('.format-bar [aria-label=Insert]'));
  await q.until(() => q.byText('.menu button', 'Figure'), 'what can be inserted');
  assert.deepEqual(q.errors, []);
});
