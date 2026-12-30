/** Reading a paper in the page: its remarks beside it, words picked on it, and the pages themselves drawn by pdf.js. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { client, signedIn, startServer, type Client } from './helpers.js';
import { bundleClient } from './ui-bundle.js';
import { openPage, type Page } from './ui-page.js';

const PAPER = String.raw`\documentclass{article}
\usepackage{hyperref}
\begin{document}
\section{Introduction}\label{intro}
Clock makers have known for centuries that wide swings run slow.

The effect is small, see section~\ref{model} and \href{https://example.org/clocks}{the web page}.
\newpage
\section{Model}\label{model}
For a swing of any angle, the pendulum obeys one equation.
\end{document}
`;
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let code: string;
let id: string;
const pages: Page[] = [];

/** What the server will answer about places on the page. Others are building it, so here it is a stand-in. */
let asked: { method: string; path: string; body: any }[] = [];
let extra: any[] = [];
const box = (page: number, v: number) => [{ page, h: 130, v, width: 200, height: 10 }];
function answer(method: string, path: string, body: any) {
  asked.push({ method, path, body });
  if (path.startsWith('/notes')) {
    if (method === 'GET') return { build: 'x', notes: [...notes(), ...extra] };
    const note = {
      ...notes()[1],
      id: `new${extra.length}`,
      body: body.body,
      quote: body.quote,
      file: body.page ? 'main.tex' : null,
      boxes: body.page ? box(body.page, body.y) : [],
    };
    extra.push(note);
    return { note, exact: true };
  }
  if (path.startsWith('/paragraph'))
    return method === 'GET'
      ? { file: 'main.tex', line: 5, from: 0, to: 10, text: 'Clock makers have known for centuries that wide swings run slow.', version: 1 }
      : { ok: true };
  if (path === '/finished') return method === 'GET' ? [{ user: { id: 'e', name: 'Emmy' }, at: Date.now() - 7_200_000 }] : { ok: true };
  if (path === '/outline')
    return [
      { kind: 'section', level: 2, number: '1', title: 'Introduction', file: 'main.tex', line: 4, page: 1 },
      { kind: 'figure', level: 0, number: '1', title: 'Swings of $\\theta$', file: 'main.tex', line: 5, page: 1 },
      { kind: 'section', level: 2, number: '2', title: 'Model', file: 'main.tex', line: 9, page: 2 },
    ];
  return null;
}
const emmy = { id: 'e', name: 'Emmy Noether', color: '#0a7a50' };
const notes = () => [
  {
    id: 's1',
    kind: 'suggestion',
    file: 'main.tex',
    line: 5,
    user: emmy,
    at: 5,
    inserted: 'large swings',
    deleted: 'wide swings',
    ids: ['s1'],
    boxes: box(1, 160),
    words: 'wide swings',
  },
  {
    id: 'c1',
    kind: 'comment',
    file: 'main.tex',
    line: 10,
    user: emmy,
    at: 6,
    body: 'Which angle?',
    quote: 'any angle',
    boxes: box(2, 160),
    words: 'any angle',
    replies: [],
  },
];

function open(path: string, cookie: string, width = 1400) {
  const page = openPage(srv.base, code, path, cookie, (w) => {
    const real = w.fetch;
    w.fetch = async (input: any, init: any = {}) => {
      const m = /\/api\/projects\/[^/]+(\/(?:notes|paragraph|finished|outline)\b.*)$/.exec(String(input));
      const got = m && answer(init.method ?? 'GET', m[1], init.body && JSON.parse(init.body));
      return got ? new Response(JSON.stringify(got), { headers: { 'content-type': 'application/json' } }) : real(input, init);
    };
    // pdf.js takes these from the browser, and jsdom has none of them.
    Object.assign(w, {
      Uint8Array,
      ArrayBuffer,
      structuredClone,
      Response,
      Request,
      Headers,
      ReadableStream,
      Path2D: class {},
      DOMMatrix: class {},
      ImageData: class {},
    });
    // Everything is on screen, and drawing goes nowhere.
    w.IntersectionObserver = class {
      constructor(private fn: any) {}
      observe(el: any) {
        this.fn([{ isIntersecting: true, target: el }]);
      }
      disconnect() {}
    };
    const nothing: any = new Proxy(function () {}, {
      get: (_t, k) =>
        k === Symbol.toPrimitive ? () => 0 : k === 'measureText' ? () => ({ width: 10 }) : k === 'getImageData' ? () => ({ data: [] }) : nothing,
      set: () => true,
      apply: () => nothing,
    });
    w.HTMLCanvasElement.prototype.getContext = () => nothing;
    w.HTMLCanvasElement.prototype.toBlob = (done: any) => done(null);
    Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => width });
    // Every piece of text stands where the notes below say that it does.
    w.Range.prototype.getClientRects = function () {
      const r = { left: 40, top: 52, width: 60, height: 12, right: 100, bottom: 64 };
      return Object.assign([r], { item: () => r });
    };
    w.matchMedia = (q: string) => {
      const [min, max] = [/min-width: (\d+)/, /max-width: (\d+)/].map((re) => Number(re.exec(q)?.[1] ?? NaN));
      return { matches: !(width < min) && !(width > max) && !/dark|coarse|reduced/.test(q), addEventListener() {}, removeEventListener() {} };
    };
  });
  pages.push(page);
  return page;
}
async function person(username: string, role: string): Promise<Client> {
  await ada.call('POST', '/api/admin/users', { username, name: username, password: 'correct horse' });
  const c = client(srv.base);
  await c.call('POST', '/api/login', { username, password: 'correct horse' });
  await ada.call('POST', `/api/projects/${id}/members`, { username, role });
  return c;
}
/** Selects words on a page the way a mouse does. */
async function pick(page: Page, words: string) {
  const div = await page.until(() => page.$$('.textLayer span').find((s) => s.textContent.includes(words)), `"${words}" on the page`);
  const node = div.firstChild;
  const r = page.w.document.createRange();
  r.setStart(node, node.data.indexOf(words));
  r.setEnd(node, node.data.indexOf(words) + words.length);
  const s = page.w.getSelection();
  s.removeAllRanges();
  s.addRange(r);
  page.w.document.dispatchEvent(new page.w.Event('selectionchange'));
  await page.until(() => page.$('.page-tools'), 'what can be done with the words');
}

before(async () => {
  srv = await startServer();
  code = await bundleClient({ pages: true });
  ada = await signedIn(srv.base, 'ada');
  ({ id } = await ada.call('POST', '/api/projects', { name: 'Clocks', template: 'blank' }));
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(PAPER), true);
  await ada.call('POST', `/api/projects/${id}/compile`, {});
});
after(async () => {
  for (const p of pages) p.close();
  await srv.stop();
});

test('the paper stands with its contents on one side and its notes on the other', async () => {
  const p = open(`/project/${id}?mode=read`, ada.cookie);
  await p.until(() => p.$$('.pdf-page').length === 2, 'two pages');
  await p.until(() => p.$$('.page-notes .note-card').length === 2, 'two notes');
  assert.deepEqual(
    p.$$('.page-notes .note-card').map((n) => n.getAttribute('aria-label')),
    ['Suggestion by Emmy Noether', 'Remark by Emmy Noether'],
  );
  assert.ok(p.$('[aria-label="Accept Emmy\'s replacement"]'), 'the owner decides');
  assert.deepEqual(
    p
      .$$('.toc-line')
      .map((l) => [
        l.className.split(' ')[1],
        p.text(l.querySelector('.toc-number') ?? l.querySelector('.toc-title')).slice(0, 10),
        p.text(l.querySelector('.toc-page')),
      ]),
    [
      ['section', '1', 'page 1'],
      ['figure', 'Figure 1: ', 'page 1'],
      ['section', '2', 'page 2'],
    ],
  );
  await p.until(() => p.$('.toc-line.figure .katex'), 'the formula in a title');
  assert.equal(p.text(p.$('.toc-line.here .toc-title')), 'Introduction');
  assert.match(p.text(p.$('.pdf-toolbar')), /of 2.*100%|of 2.*\d+%/);
  await p.until(() => p.$('.read-by'), 'who has read it');
  assert.match(p.text(p.$('.read-by')), /Emmy has read it, 2 h ago/);
  // The words are marked on their own pages, and a mark opens its note.
  await p.until(() => p.$$('.page-mark').length === 2, 'the marks');
  assert.ok(p.$('[data-page="1"] .page-mark.insert') && p.$('[data-page="2"] .page-mark.comment'));
  assert.ok(!p.$('.page-mark.beside'), 'the words were found');
  p.click(p.$('.page-mark.comment'));
  await p.until(() => p.$('.note-card.active')?.dataset.note === 'c1', 'the note of the mark');
  assert.deepEqual(p.errors, []);
});

test('links work, and there is a way back', async () => {
  const p = pages[0];
  const links = await p.until(() => p.$$('.page-link').length >= 2 && p.$$('.page-link'), 'the links');
  const out = links.find((l) => l.tagName === 'A');
  assert.deepEqual([out.href, out.target, out.rel], ['https://example.org/clocks', '_blank', 'noopener noreferrer']);
  p.click(links.find((l) => l.tagName === 'BUTTON'));
  await p.until(() => p.byText('.pdf-return', /Back to page 1/), 'the way back');
  p.click(p.$('.pdf-return'));
  await p.until(() => !p.$('.pdf-return'), 'the place from before');
});

test('words picked on the page become a remark, or a change to their source', async () => {
  const p = pages[0];
  await pick(p, 'known for centuries');
  assert.deepEqual(
    p.$$('.page-tools button').map((b) => p.text(b)),
    ['Remark', 'Suggest a change', 'Edit'],
  );
  await p.press('.page-tools button', 'Remark');
  const field = await p.until(() => p.$('.page-notes .note-card.new textarea'), 'room for the remark');
  assert.equal(p.w.document.activeElement, field);
  await p.type(field, 'By whom?');
  asked = [];
  await p.key(field, 'Enter', { ctrlKey: true });
  await p.until(() => p.byText('.note-card .comment-body', 'By whom?'), 'the remark');
  const sent = asked.find((a) => a.method === 'POST')!;
  assert.equal(sent.path, '/notes');
  assert.equal(sent.body.quote, 'known for centuries');
  assert.equal(sent.body.page, 1);
  assert.match(sent.body.before, /Clock makers have $/);
  assert.match(sent.body.after, /^ that wide/);
  assert.ok(sent.body.x > 0 && sent.body.y > 0);

  await pick(p, 'wide swings');
  await p.press('.page-tools button', 'Edit');
  const source = await p.until(() => p.$('.source-field'), 'the source');
  assert.match(source.getAttribute('aria-label'), /main\.tex, line 5/);
  assert.equal(source.value.slice(source.selectionStart, source.selectionEnd), 'wide swings', 'the words are ready to type over');
  assert.ok(p.byText('.source-box button', 'Save').disabled, 'nothing to save yet');
  await p.type(source, 'Clock makers have known for ages that wide swings run slow.');
  await p.key(source, 'Escape');
  assert.ok(p.$('.source-box'), 'Escape does not throw work away');
  asked = [];
  await p.press('.source-box button', 'Save');
  await p.until(() => !p.$('.source-box'), 'the box to close');
  const change = asked.find((a) => a.path === '/paragraph' && a.method === 'POST')!.body;
  assert.deepEqual(change, {
    file: 'main.tex',
    from: 0,
    to: 10,
    version: 1,
    old: 'Clock makers have known for centuries that wide swings run slow.',
    text: 'Clock makers have known for ages that wide swings run slow.',
    suggest: false,
  });
});

test('a click on a paragraph offers a pencil, and the whole paper can have a remark', async () => {
  const p = pages[0];
  p.w.getSelection().removeAllRanges();
  p.click(p.$('[data-page="1"] canvas'));
  const pencil = await p.until(() => p.$('.pencil'), 'the pencil');
  assert.equal(pencil.getAttribute('aria-label'), 'Edit this paragraph');
  p.click(pencil);
  await p.until(() => p.$('.source-box'), 'the source');
  await p.press('.source-box button', 'Cancel');
  await p.press('.pdf-toolbar button', /Remark on the whole paper/);
  await p.type(await p.until(() => p.$('.note-card.new textarea'), 'the field'), 'Reads well.');
  asked = [];
  await p.press('.note-card.new button', 'Add remark');
  await p.until(() => p.byText('.note-card .comment-body', 'Reads well.'), 'the remark');
  assert.deepEqual(asked.find((a) => a.method === 'POST')!.body, { body: 'Reads well.' });
  assert.deepEqual(p.errors, []);
});

test('the pages fill the screen for a talk', async () => {
  const p = pages[0];
  p.click(p.$('[aria-label="More for the PDF"]'));
  assert.ok(await p.until(() => p.byText('.menu a', /PDF with the remarks/), 'the PDF with the remarks'));
  assert.match(p.byText('.menu a', /tab that follows/).getAttribute('href'), /\?view=pages$/);
  await p.press('.menu button', /Present full screen/);
  const said = () => p.text(p.$('.present [role=status]'));
  await p.until(() => p.$('.present'), 'the slides');
  assert.equal(said(), 'Page 1 of 2');
  await p.key(p.$('.present'), 'ArrowRight');
  assert.equal(said(), 'Page 2 of 2');
  p.click(p.$('.present'));
  assert.equal(said(), 'Page 2 of 2');
  await p.key(p.$('.present'), 'Escape');
  await p.until(() => !p.$('.present'), 'the end');
});

test('a reviewer suggests and finishes, and a viewer reads and remarks', async () => {
  const rosa = await person('rosa', 'reviewer');
  const r = open(`/project/${id}`, rosa.cookie);
  await r.until(() => r.$('.read-pane .note-card'), 'a reviewer starts with the pages');
  assert.match(r.w.location.search, /mode=read/);
  assert.ok(r.byText('.read-hint', /Select any words on the page/));
  assert.ok(!r.$('[aria-label^="Accept"]') && !r.$('[aria-label^="Reject"]'));
  await pick(r, 'swing of any');
  assert.deepEqual(
    r.$$('.page-tools button').map((b) => r.text(b)),
    ['Remark', 'Suggest a change'],
  );
  asked = [];
  await r.press('.pdf-toolbar button', 'I have read it');
  await r.until(() => r.byText('.pdf-toolbar button', 'Read')?.disabled, 'the thanks');
  assert.deepEqual(asked[0].path, '/finished');

  const vic = await person('vic', 'viewer');
  const v = open(`/project/${id}`, vic.cookie);
  await v.until(() => v.$('.read-pane .note-card'), 'the pages');
  assert.deepEqual(
    v.$$('.modes button').map((b) => b.dataset.mode),
    ['read', 'history'],
  );
  await pick(v, 'swing of any');
  assert.deepEqual(
    v.$$('.page-tools button').map((b) => v.text(b)),
    ['Remark'],
  );
  v.click(v.$('[data-page="1"] canvas'));
  await v.sleep(50);
  assert.ok(!v.$('.pencil'));
  assert.deepEqual([...r.errors, ...v.errors], []);
});

test('a phone shows one thing at a time and starts with the pages', async () => {
  const p = open(`/project/${id}`, ada.cookie, 390);
  await p.until(() => p.$('.read-pane .pdf-page'), 'the pages');
  assert.deepEqual(
    p.$$('.phone-bar button').map((b) => b.dataset.rail),
    ['read', 'write', 'contents', 'notes', 'more'],
  );
  assert.ok(!p.$('.page-notes') && !p.$('.modes'));
  p.click(await p.until(() => p.$('[data-page="2"] .page-mark.comment'), 'a mark'));
  await p.until(() => p.$('.sheet .note-card')?.dataset.note === 'c1', 'the note from the bottom');
  p.click(p.$('.sheet-close'));
  p.click(p.$('.phone-bar [data-rail=contents]'));
  await p.until(() => p.$('.left-column .toc-line'), 'the contents');
  p.click(p.$('.phone-bar [data-rail=notes]'));
  await p.until(() => p.$('.sheet .all-notes-list .note-card'), 'all notes');
  p.click(p.$('.phone-bar [data-rail=write]'));
  await p.until(() => p.$('.cm-content') && !p.$('.sheet') && !p.$('.left-column'), 'the text');
  assert.ok(p.$('.format-bar [aria-label="Undo"]'), 'no keyboard, so undo has a button');
  assert.deepEqual(p.errors, []);
});

test('the pages in a tab of their own follow the next compile', async () => {
  const p = open(`/project/${id}?view=pages`, ada.cookie);
  await p.until(() => p.$$('.pdf-page').length === 2, 'the pages');
  assert.ok(!p.$('.topbar'));
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(PAPER.replace('\\end{document}', '\\newpage Third.\\end{document}')), true);
  await ada.call('POST', `/api/projects/${id}/compile`, {});
  await p.until(() => p.$$('.pdf-page').length === 3, 'the third page', 30_000);
  assert.deepEqual(p.errors, []);
});
