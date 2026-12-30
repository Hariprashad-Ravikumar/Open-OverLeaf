/** The keyboard and the focus: where they are after each step, for people who do not use a mouse. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { client, signedIn, startServer, waitFor, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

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
function open(path: string, { width = 1400, cookie = ada.cookie, setUp }: { width?: number; cookie?: string; setUp?: (w: any) => void } = {}) {
  const page = openPage(srv.base, code, path, cookie, (w) => {
    w.localStorage.setItem('ool.autoCompile', 'false');
    // Enough of a layout for the queries that ask for a width.
    w.matchMedia = (q: string) => {
      const max = /max-width: (\d+)px/.exec(q);
      const min = /min-width: (\d+)px/.exec(q);
      const matches = (!!max || !!min) && (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]));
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
  srv = await startServer();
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
