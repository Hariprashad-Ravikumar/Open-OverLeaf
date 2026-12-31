/** Writing with others: notes beside the lines they are about, problems under the text, and a screen that gets out of the way. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { client, signedIn, startServer, waitFor, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

const PAPER = String.raw`\documentclass{article}
\begin{document}
\section{Introduction}
Clock makers have known for centuries that wide swings run slow.
The effect is small.
\section{Model}
One equation is enough.
\end{document}
`;
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let emmy: Client;
let code: string;
let id: string;
const pages: Page[] = [];

/** What GET /notes answers. Null for a server that doesn't know that address. */
let onServer: unknown[] | null = null;

function open(path: string, cookie: string, width = 1000) {
  const page = openPage(srv.base, code, path, cookie, (w) => {
    w.localStorage.setItem('ool.autoCompile', 'false');
    const real = w.fetch;
    w.fetch = async (url: any, init: any) =>
      onServer && /\/notes\?all=1$/.test(String(url))
        ? new Response(JSON.stringify({ build: null, notes: onServer }), { headers: { 'content-type': 'application/json' } })
        : real(url, init);
    Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => width });
  });
  pages.push(page);
  return page;
}
const view = (p: Page) => p.w.__oolView;
const text = () => ada.fetchRaw(`/api/projects/${id}/raw?path=main.tex`).then((r) => r.text());
/** Selects words in the source and types over them. */
function typeOver(p: Page, words: string, next: string) {
  const v = view(p);
  const from = v.state.doc.toString().indexOf(words);
  assert.ok(from >= 0, words);
  v.dispatch({ changes: { from, to: from + words.length, insert: next }, userEvent: 'input.type' });
}
const labels = (p: Page) => p.$$('.cm-notes [data-note]').map((n) => p.text(n));

before(async () => {
  srv = await startServer();
  code = await bundleClient();
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Clocks', template: 'blank' }));
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(PAPER), true);
  await ada.call('POST', '/api/admin/users', { username: 'emmy', name: 'Emmy Noether', password: 'correct horse' });
  emmy = client(srv.base);
  await emmy.call('POST', '/api/login', { username: 'emmy', password: 'correct horse' });
  await ada.call('POST', `/api/projects/${id}/members`, { username: 'emmy', role: 'reviewer' });
});
after(async () => {
  for (const p of pages) p.close();
  await srv.stop();
});

test('suggestions stand beside their lines, and are decided there', async () => {
  const e = open(`/project/${id}?mode=write`, emmy.cookie);
  await e.until(() => view(e), 'the text');
  typeOver(e, 'for centuries', 'for ages');
  typeOver(e, 'small', 'large');
  typeOver(e, 'One equation', 'A single equation');
  await e.until(() => labels(e).length === 3, 'her notes');
  assert.ok(e.$('.cm-struck') && e.$('.cm-suggested'));

  const a = open(`/project/${id}`, ada.cookie);
  await a.until(() => labels(a).length === 3, 'the notes for the owner');
  assert.equal(a.$('.cm-notes').hidden, false);
  assert.match(a.$('.cm-notes').className, /wide/);
  assert.match(labels(a)[0], /^Suggestion by Emmy Take out: .*centuries.*Put in: .*ages/);
  assert.equal(a.$('.note-line').getAttribute('aria-label'), null, 'the words on it are its name');

  // F9 opens the next one from the cursor on, with the focus on it.
  await a.key(view(a).contentDOM, 'F9');
  const first = await a.until(() => a.$('.cm-notes .note-card.active'), 'the first note');
  assert.equal(a.w.document.activeElement, first);
  a.click(await a.until(() => a.$('[aria-label="Accept Emmy\'s replacement"]'), 'its button'));
  await a.until(() => labels(a).length === 2, 'one less');
  await a.until(() => a.w.document.activeElement?.classList.contains('note-card'), 'the next note with the focus');
  await a.key(a.w.document.activeElement, 'Escape');
  assert.ok(!a.$('.cm-notes .note-card'), 'Escape closes the note');
  assert.equal(a.w.document.activeElement, view(a).contentDOM, 'and goes back to the text');
  await waitFor(async () => /known for ages that/.test(await text()));

  // Putting the cursor in the words opens the note, and the focus stays in the text.
  const at = view(a).state.doc.toString().indexOf('large') + 2;
  view(a).dispatch({ selection: { anchor: at }, userEvent: 'select.pointer' });
  await a.until(() => a.$('.cm-notes .note-card.active'), 'the note of these words');
  assert.equal(a.w.document.activeElement, view(a).contentDOM);
  a.click(a.$('[aria-label="Reject Emmy\'s replacement"]'));
  await waitFor(async () => /The effect is small\./.test(await text()));
  assert.deepEqual([...a.errors, ...e.errors], []);
});

test('a remark is written, answered, resolved and found again', async () => {
  const [e, a] = pages;
  const v = view(e);
  const from = v.state.doc.toString().indexOf('Clock makers');
  v.dispatch({ selection: { anchor: from, head: from + 12 } });
  await e.press('.format-bar button', 'Comment');
  const field = await e.until(() => e.$('.cm-notes .note-card.new textarea'), 'the field beside the words');
  assert.ok(e.$('.cm-comment-mark.now'), 'the words are marked while someone writes');
  await e.type(field, 'Which ones, @ad');
  await e.key(field, 'Enter');
  assert.match(field.value, /@ADA/);
  await e.key(field, 'Enter', { ctrlKey: true });
  await e.until(() => e.byText('.cm-notes .comment-body', /Which ones, @ADA/), 'the remark');
  assert.equal(e.w.document.activeElement, view(e).contentDOM);

  const line = await a.until(() => a.$('.cm-notes .note-line.comment'), 'the remark on the other screen');
  assert.match(a.text(a.$('.modes [data-mode=read]')), /, 2 open notes$/);
  a.click(line);
  a.click(await a.until(() => a.$('[aria-label="Reply to Emmy Noether"]'), 'Reply'));
  const box = await a.until(() => a.$('.note-answer textarea'), 'room for an answer');
  await a.type(box, 'Huygens, for one.');
  await a.key(box, 'Enter');
  await a.until(() => a.$$('.cm-notes .note-message').length === 2, 'the answer');
  a.click(a.$('[aria-label="Resolve Emmy\'s comment"]'));
  await a.until(() => !a.$('.cm-comment-mark'), 'the mark to go');

  a.click(a.$('[data-rail=review]'));
  const listed = () => a.$$('.all-notes-list .note-card').length;
  await a.until(() => listed() === 1, 'only what is open');
  a.click(a.field(/^Resolved$/));
  await a.until(() => listed() === 2, 'the resolved one too');
  a.choose(a.field('Kind'), 'comment');
  await a.until(() => listed() === 1 && a.$('.all-notes-list .note-card.resolved'), 'only the remark');
  a.click(a.$('[aria-label="Reopen Emmy\'s comment"]'));
  await a.until(() => a.$('.cm-comment-mark'), 'the mark again');
  await a.key(a.$('.left-column select'), 'Escape');
  await a.until(() => a.$('.contents-box'), 'Escape goes back to the contents');
  assert.deepEqual([...a.errors, ...e.errors], []);
});

test('without room the notes are marks, and a mark opens its note', async () => {
  const p = open(`/project/${id}?mode=write`, ada.cookie, 480);
  await p.until(() => p.$$('.note-mark').length > 0, 'the marks');
  assert.match(p.$('.cm-notes').className, /marks/);
  const mark = p.$('.note-mark');
  p.click(mark);
  await p.until(() => p.$('.note-pop .note-card'), 'the note');
  await p.until(() => p.$('.note-mark[aria-expanded="true"]'), 'the mark to say so');
  p.close();
});

test('a suggestion can be decided while reading, and taken back', async () => {
  const known = pages[1].$('.cm-notes .suggestion').dataset.note;
  const user = { id: 'e', name: 'Emmy Noether', color: '#0a7a50' };
  // The server lists the notes of files that nobody has open. That part is a stand-in here.
  onServer = [
    {
      id: known,
      ids: known.split(','),
      kind: 'suggestion',
      file: 'main.tex',
      line: 7,
      user,
      at: 1,
      inserted: 'A single equation',
      deleted: 'One equation',
      boxes: [],
    },
  ];
  const p = open(`/project/${id}?mode=read`, ada.cookie);
  await p.until(() => p.$('.read-pane'), 'the paper');
  p.w.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  await p.type(await p.until(() => p.$('.palette input'), 'the command box'), '>all notes');
  await p.key(p.$('.palette input'), 'Enter');
  const change = await p.until(() => p.$('.all-notes-list .note-card.suggestion'), 'the suggestion');
  onServer = null;
  p.click(change.querySelector('[aria-label="Accept Emmy\'s replacement"]'));
  await waitFor(async () => /A single equation/.test(await text()) && !(await ada.call('GET', `/api/projects/${id}/changes`)).length);
  await p.press('.toast button', 'Undo');
  await waitFor(async () => (await ada.call('GET', `/api/projects/${id}/changes`)).some((c: any) => c.path === 'main.tex'));
  assert.deepEqual(p.errors, []);
  p.close();
});

test('problems are counted under the text, listed there, and one key goes to the next', async () => {
  const [, a] = pages;
  const v = view(a);
  const at = v.state.doc.toString().indexOf('A single equation');
  v.dispatch({ changes: { from: at, insert: '\\nosuchthing ' }, selection: { anchor: 0 } });
  await a.until(() => a.$('.compile-group.due'), 'the button in ink when nothing compiles by itself');
  assert.equal(a.text(a.$('.compile-btn')), 'Compile');
  await waitFor(async () => /nosuchthing/.test(await text()));
  a.click(a.$('.compile-btn'));
  const problems = await a.until(() => a.byText('.editor-foot button', /1 error/), 'the count', 30_000);
  assert.equal(a.text(a.$('.compile-status')), '1 error');
  a.click(problems);
  const item = await a.until(() => a.$('.problem-list .problem'), 'the list');
  assert.match(a.text(item), /Undefined control sequence.*main\.tex, line 7/);
  a.click(item);
  await a.until(() => v.state.doc.lineAt(v.state.selection.main.head).number === 7, 'the line');
  v.dispatch({ selection: { anchor: 0 } });
  await a.key(v.contentDOM, 'F8');
  await a.until(() => v.state.doc.lineAt(v.state.selection.main.head).number === 7, 'the line again');
  const line = v.state.doc.line(7);
  v.dispatch({ changes: { from: line.from, to: line.from + '\\nosuchthing '.length } });
  assert.deepEqual(a.errors, []);
});

test('focus leaves only the text, and the keys move between the parts', async () => {
  const [, a] = pages;
  const v = view(a);
  await a.key(v.contentDOM, 'Enter', { ctrlKey: true, shiftKey: true });
  assert.ok(!a.$('.topbar') && !a.$('.left-column') && !a.$('.pdf-pane') && !a.$('.format-bar'));
  assert.equal(view(a), v, 'the same editor goes on');
  await a.key(v.contentDOM, 'Escape');
  await a.until(() => a.$('.topbar') && a.$('.pdf-pane'), 'the rest of the screen');
  assert.equal(view(a), v);

  const region = () => a.w.document.activeElement.closest('[data-region]').dataset.region;
  // A message is a part of its own while it is there.
  for (const x of a.$$('[aria-label="Close this message"]')) a.click(x);
  await a.until(() => !a.$('.toast'), 'the messages to go');
  v.focus();
  const seen = [region()];
  for (let i = 0; i < 6 && (i === 0 || region() !== 'text'); i++) {
    await a.key(a.w.document.activeElement, 'F6');
    seen.push(region());
  }
  assert.deepEqual(seen, ['text', 'notes', 'page', 'header', 'column', 'text']);

  await a.key(v.contentDOM, '\\', { ctrlKey: true });
  assert.ok(!a.$('.left-column'));
  assert.equal(a.$('.topbar [aria-label="Contents and files"]').getAttribute('aria-pressed'), 'false');
  await a.key(v.contentDOM, '\\', { ctrlKey: true });
  assert.ok(a.$('.left-column'));
  a.click(a.$('[aria-label="Hide the page"]'));
  await a.until(() => !a.$('.pdf-pane'), 'more room');
  a.click(a.$('[aria-label="Show the page"]'));
  await a.until(() => a.$('.pdf-pane'), 'the page again');
  await a.key(v.contentDOM, '3', { altKey: true, code: 'Digit3' });
  await a.until(() => a.$('.history-side'), 'the history');
  assert.match(a.w.location.search, /mode=history/);
  a.w.history.back();
  await a.until(() => a.$('.cm-content'), 'the text, one step back');
  assert.deepEqual(a.errors, []);
});

test('the source has a short bar, the visual editor a longer one, and skipping pictures is a choice', async () => {
  const [, a] = pages;
  const names = () => a.$$('.format-bar > button, .format-bar .menu-wrap > button').map((b) => b.getAttribute('aria-label') ?? a.text(b));
  assert.deepEqual(names(), ['Insert', 'Cite', 'Symbols', 'Comment']);
  await a.press('.format-bar .seg button', 'Visual');
  await a.until(() => names().includes('Bold'), 'the buttons for text');
  assert.deepEqual(names(), ['Heading', 'Bold', 'Italic', 'Insert', 'Cite', 'Symbols', 'Comment']);
  await a.press('.format-bar .seg button', 'Source');
  a.click(a.$('.compile-more'));
  a.click(await a.until(() => a.field(/Draft: skip pictures/), 'the choice'));
  await a.until(() => a.text(a.$('.compile-status')) === 'Without pictures', 'the draft', 30_000);
  a.click(a.field(/Draft: skip pictures/));
  await a.until(() => a.text(a.$('.compile-status')) === 'Up to date', 'the whole paper', 30_000);
  assert.deepEqual(a.errors, []);
});
