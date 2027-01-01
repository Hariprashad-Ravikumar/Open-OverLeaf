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
let read: any[] = [{ user: { id: 'e', name: 'Emmy' }, at: Date.now() - 7_200_000 }];
let outcome: any = null;
let age: any = null;
let since: any = null;
/** Printed on the pages, when that is something else than the sheets. */
let folios: (string | null)[] = [];
/** Who looks at the page. */
let me = '';
let markAt: any = null;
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
  if (path === '/finished') {
    if (method === 'POST') read = [{ user: { id: me, name: 'Me' }, at: Date.now() + 1000, remarks: 0, body: body.body ?? '' }, ...read];
    return method === 'GET' ? read : { ok: true };
  }
  if (path === '/outcome') return outcome;
  if (path === '/pages') return age;
  if (path.startsWith('/since')) return since;
  if (path.startsWith('/place')) return box(2, 300)[0];
  if (path === '/outline')
    return [
      { kind: 'section', level: 2, number: '1', title: 'Introduction', file: 'main.tex', line: 4, page: 1, folio: folios[0] },
      { kind: 'figure', level: 0, number: '1', title: 'Swings of $\\theta$', file: 'main.tex', line: 5, page: 1 },
      { kind: 'section', level: 2, number: '2', title: 'Model', file: 'main.tex', line: 9, page: 2, folio: folios[1] },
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

function open(path: string, cookie: string, width = 1400, setUp?: (w: any) => void) {
  const page = openPage(srv.base, code, path, cookie, (w) => {
    setUp?.(w);
    const web = w.fetch;
    w.fetch = async (input: any, init: any = {}) => {
      const m = /\/api\/projects\/[^/]+(\/(?:notes|paragraph|finished|outline|outcome|pages|since|place)\b.*)$/.exec(String(input));
      const got = m && answer(init.method ?? 'GET', m[1], init.body && JSON.parse(init.body));
      return got ? new Response(JSON.stringify(got), { headers: { 'content-type': 'application/json' } }) : web(input, init);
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
    // jsdom has no layout, so the marks lie nowhere until a test says that one is under the pointer.
    const real = w.HTMLElement.prototype.getBoundingClientRect;
    w.HTMLElement.prototype.getBoundingClientRect = function () {
      if (!this.classList.contains('page-mark')) return real.call(this);
      const here = this === markAt;
      return { left: here ? -5 : 500, top: here ? -5 : 500, width: 10, height: 10, right: 510, bottom: 510, x: 0, y: 0 };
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
/** A change makes new pages, and what is selected on the old ones goes away with them. */
async function still(page: Page) {
  await page.sleep(100);
  await page.until(() => !page.$('.pdf-progress'), 'the compile to end', 40_000);
  await page.sleep(500);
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
    ['Suggestion by Emmy Noether', 'Comment by Emmy Noether'],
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
  // A finger or a mouse meets the words under the mark, and the click finds the note.
  p.click(p.$('[data-page="1"] canvas'));
  await p.until(() => p.$('.note-card.active')?.dataset.note !== 'c1', 'the note to be put away');
  markAt = p.$('.page-mark.comment');
  p.click(p.$('[data-page="2"] .textLayer span'));
  await p.until(() => p.$('.note-card.active')?.dataset.note === 'c1', 'the note under the click');
  markAt = null;
  assert.deepEqual(
    p
      .$$('.pdf-page')
      .map((x) => [x.getAttribute('role'), p.text(p.w.document.getElementById(x.getAttribute('aria-labelledby'))), x.querySelectorAll('h2').length]),
    [
      ['group', 'Page 1 of 2', 1],
      ['group', 'Page 2 of 2', 1],
    ],
    'a long paper is a list of headings, not of landmarks',
  );
  assert.deepEqual(p.errors, []);
});

test('links work, and there is a way back', async () => {
  const p = pages[0];
  const links = await p.until(() => p.$$('.page-link').length >= 2 && p.$$('.page-link'), 'the links');
  const out = links.find((l) => l.tagName === 'A');
  assert.deepEqual(
    links.map((l) => l.getAttribute('aria-label')),
    ['2', 'the web page'],
    'a link is named by its words',
  );
  assert.deepEqual([out.href, out.target, out.rel], ['https://example.org/clocks', '_blank', 'noopener noreferrer']);
  p.click(links.find((l) => l.tagName === 'BUTTON'));
  await p.until(() => p.byText('.pdf-return', /Back to page 1/), 'the way back');
  p.click(p.$('.pdf-return'));
  await p.until(() => !p.$('.pdf-return'), 'the place from before');
  assert.equal(p.w.document.activeElement, p.$('[data-page="1"]'));
  await p.press('.toc-line', /Model/);
  assert.equal(p.w.document.activeElement, p.$('[data-page="2"]'), 'from the contents, reading goes on where they led');
});

test('words picked on the page become a comment, or a change to their source', async () => {
  const p = pages[0];
  await pick(p, 'known for centuries');
  assert.deepEqual(
    p.$$('.page-tools button').map((b) => p.text(b)),
    ['Comment', 'Suggest a change', 'Edit'],
  );
  await p.press('.page-tools button', 'Comment');
  const field = await p.until(() => p.$('.page-notes .note-card.new textarea'), 'room for the remark');
  assert.equal(p.w.document.activeElement, field);
  assert.ok(p.$('[data-page="1"] span.page-mark.comment.on'), 'the words stay marked');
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
  assert.match(p.text(source.closest('label')), /^Replace these words with/);
  assert.equal(source.value, 'wide swings', 'only the words that were picked');
  assert.equal(source.value.slice(source.selectionStart, source.selectionEnd), 'wide swings', 'they are ready to type over');
  assert.ok(p.byText('.source-box button', 'Save').disabled, 'nothing to save yet');
  assert.ok(!p.byText('.source-box p', /belong to LaTeX/), 'there are no signs to explain');
  await p.type(source, 'large swings');
  await p.press('.source-box button', 'Show the paragraph');
  const all = await p.until(() => /The paragraph/.test(p.$('.source-label')?.textContent) && p.$('.source-field'), 'the paragraph');
  assert.equal(all.value, 'Clock makers have known for centuries that large swings run slow.', 'with the new words in it');
  await p.type(all, 'Clock makers have known for ages that wide swings run slow.');
  await p.key(all, 'Escape');
  assert.ok(p.$('.source-box'), 'Escape does not throw work away');
  asked = [];
  await p.press('.source-box button', 'Save');
  await p.until(() => !p.$('.source-box'), 'the box to close');
  const change = asked.find((a) => a.path === '/paragraph' && a.method === 'POST')!.body;
  assert.deepEqual(change, {
    file: 'main.tex',
    line: 5,
    from: 0,
    to: 10,
    version: 1,
    old: 'Clock makers have known for centuries that wide swings run slow.',
    text: 'Clock makers have known for ages that wide swings run slow.',
    suggest: false,
    latex: false,
  });
});

test('signs that someone types are words, and the box says so', async () => {
  const p = pages[0];
  await still(p);
  await pick(p, 'wide swings');
  await p.press('.page-tools button', 'Suggest a change');
  const source = await p.until(() => p.$('.source-field'), 'the source');
  assert.ok(!p.$('.source-signs'), 'nothing to say yet');
  await p.type(source, '5% of T_max');
  await p.until(() => /The page will show the signs % _ as you typed them\./.test(p.text(p.$('.source-signs'))), 'what becomes of the signs');
  asked = [];
  await p.press('.source-box button', 'Suggest it');
  await p.until(() => !p.$('.source-box'), 'the box to close');
  const sent = asked.find((a) => a.path === '/paragraph' && a.method === 'POST')!.body;
  assert.deepEqual([sent.text, sent.latex], ['Clock makers have known for centuries that 5% of T_max run slow.', false]);

  await still(p);
  await pick(p, 'wide swings');
  await p.press('.page-tools button', 'Suggest a change');
  await p.type(await p.until(() => p.$('.source-field'), 'the source'), '$n$ swings');
  p.click(await p.until(() => p.$('.source-signs input'), 'the way to say that it is LaTeX'));
  await p.until(() => p.$('.source-signs input').checked && !/The page will show/.test(p.text(p.$('.source-signs'))), 'the choice');
  asked = [];
  await p.press('.source-box button', 'Suggest it');
  await p.until(() => !p.$('.source-box'), 'the box to close');
  assert.equal(asked.find((a) => a.path === '/paragraph' && a.method === 'POST')!.body.latex, true);
  await still(p);
});

test('a click offers a comment where there are no words, a pencil for a paragraph, and the whole paper has room too', async () => {
  const p = pages[0];
  p.w.getSelection().removeAllRanges();
  p.click(p.$('[data-page="1"] .textLayer span'));
  const pencil = await p.until(() => p.$('.pencil'), 'the pencil');
  assert.equal(pencil.getAttribute('aria-label'), 'Edit this paragraph');
  assert.ok(!p.byText('.page-tools button', 'Comment here'), 'words are for selecting');
  p.click(pencil);
  await p.until(() => p.$('.source-box'), 'the source');
  assert.match(p.text(p.$('.source-label')), /^The paragraph/);
  await p.press('.source-box button', 'Cancel');

  p.click(p.$('[data-page="2"] canvas'));
  await p.press('.page-tools button', 'Comment here');
  await p.type(await p.until(() => p.$('.note-card.new textarea'), 'the field'), 'The axis has no label.');
  assert.ok(p.$('[data-page="2"] span.page-mark.pin'), 'the point stays marked');
  asked = [];
  await p.press('.note-card.new button', 'Comment');
  await p.until(() => p.byText('.note-card .comment-body', 'The axis has no label.'), 'the comment');
  const sent = asked.find((a) => a.method === 'POST')!.body;
  assert.deepEqual([sent.page, typeof sent.x, typeof sent.y, sent.quote], [2, 'number', 'number', undefined]);

  await p.press('.pdf-toolbar button', /^Comment/);
  await p.press('.menu button', 'Comment on the whole paper');
  await p.type(await p.until(() => p.$('.note-card.new textarea'), 'the field'), 'Reads well.');
  asked = [];
  await p.press('.note-card.new button', 'Comment');
  await p.until(() => p.byText('.note-card .comment-body', 'Reads well.'), 'the comment');
  assert.deepEqual(asked.find((a) => a.method === 'POST')!.body, { body: 'Reads well.' });
  assert.deepEqual(p.errors, []);
});

test('the keyboard comments on words that the search found', async () => {
  const p = pages[0];
  await p.press('.pdf-toolbar button', /^Comment/);
  await p.press('.menu button', 'Comment on a passage');
  const find = await p.until(() => p.field('Find in the PDF')?.tagName === 'INPUT' && p.field('Find in the PDF'), 'the search');
  await p.until(() => p.w.document.activeElement === find, 'the focus in it');
  await p.type(find, 'swing of any');
  await p.press('.pdf-find button', 'Comment on this');
  const field = await p.until(() => p.$('.note-card.new textarea'), 'the field');
  assert.ok(p.w.document.activeElement === field);
  assert.equal(p.text(p.$('.note-card.new blockquote')), 'swing of any');
  await p.type(field, 'Which?');
  // Neither Escape nor a reload throws the words away.
  await p.key(field, 'Escape');
  assert.equal(p.$('.note-card.new textarea')?.value, 'Which?');
  const again = open(`/project/${id}?mode=read`, ada.cookie, 1400, (w) => {
    for (const k of Object.keys(p.w.sessionStorage)) w.sessionStorage.setItem(k, p.w.sessionStorage.getItem(k));
  });
  await again.until(() => again.$('.note-card.new textarea')?.value === 'Which?', 'the words after a reload');
  assert.equal(again.text(again.$('.note-card.new blockquote')), 'swing of any');
  asked = [];
  await again.press('.note-card.new button', 'Comment');
  await again.until(() => !again.$('.note-card.new'), 'it to be sent');
  assert.deepEqual([asked.find((a) => a.method === 'POST')!.body.quote, asked.find((a) => a.method === 'POST')!.body.page], ['swing of any', 2]);
  assert.ok(!Object.keys(again.w.sessionStorage).some((k) => /new\.|making\./.test(k)), 'nothing is kept once it was sent');
  await p.press('.note-card.new button', 'Cancel');
  assert.ok(!p.$('.note-card.new'));
  p.click(p.$('[aria-label="Close search"]'));
  assert.deepEqual([...p.errors, ...again.errors], []);
});

test('what became of the notes stands above the pages, and resolved ones can be shown', async () => {
  extra = [{ ...notes()[1], id: 'c9', body: 'Add units.', quote: '0.03', words: 'any angle', moved: true, resolved: true, at: 7 }];
  outcome = {
    since: Date.now() - 86400_000 * 3,
    comments: { total: 6, resolved: 2, answered: 1 },
    suggestions: { accepted: 1, rejected: 0 },
    decided: [{ id: 'x', file: 'main.tex', inserted: 'large', deleted: 'wide', accepted: true, by: 'Maya', at: Date.now() - 60_000 }],
  };
  me = (await ada.call('GET', '/api/me')).user.id;
  const p = open(`/project/${id}?open=outcome&mode=read`, ada.cookie);
  const line = await p.until(() => p.$('.read-outcome'), 'the line');
  assert.match(p.text(line), /^Since you read it on \d+ \w+( \d{4})?: 2 of your 6 comments are resolved, 1 has an answer, 1 suggestion was accepted\./);
  // The address asked for it, so the list is open at once.
  await p.until(() => /Accepted.*wide.*large.*Maya/.test(p.text(p.$('.read-outcome'))), 'the suggestions that were decided');
  const old = await p.until(() => p.$('.page-notes [data-note="c9"]'), 'the resolved one');
  assert.match(p.text(old), /The text here has changed\. This was about: “0\.03”/);
  // The list has this person's own notes, with those first that something happened to.
  await p.until(() => p.$('.note-filters'), 'the list');
  assert.equal(p.$('.note-filters [aria-label="Person"]').value, me);
  asked = [];
  p.click(p.$('.read-outcome li button'));
  await p.until(() => asked.some((a) => a.path === '/place?file=main.tex&quote=large'), 'the words of the suggestion');
  await p.press('.show-resolved', 'Hide resolved');
  await p.until(() => !p.$('.page-notes [data-note="c9"]'), 'it to go');
  await p.press('.show-resolved', 'Show resolved (1)');
  await p.until(() => p.$('.page-notes [data-note="c9"]'), 'it to come back');
  extra = [];
  outcome = null;
  assert.deepEqual(p.errors, []);
});

test('printing opens the PDF of the paper, and the menu says what is in it', async () => {
  const p = pages[0];
  p.click(p.$('[aria-label="More for the PDF"]'));
  assert.equal(p.text(await p.until(() => p.$('.menu a'), 'the first line')), 'Download the PDF, suggestions included');
  assert.ok(p.byText('.menu a', 'Download the PDF without suggestions'));
  await p.press('.menu button', 'Print this section with its notes');
  assert.match(p.$('iframe.print-frame').getAttribute('src'), /pages=1-2$/);
  p.click(p.$('[aria-label="Download the PDF"]'));
  await p.until(() => p.byText('.menu a', 'With the undecided suggestion'), 'the choice');
  assert.match(p.byText('.menu a', 'Without it').getAttribute('href'), /clean=1/);
  await p.key(p.w.document.activeElement, 'Escape');
  p.click(p.$('[aria-label="More for the PDF"]'));
  await p.press('.menu button', 'Print with the notes');
  assert.match(p.$('iframe.print-frame').getAttribute('src'), /\/notes\.pdf\?inline=1$/);
  await p.key(p.w.document.body, 'p', { ctrlKey: true });
  assert.equal(p.$$('iframe.print-frame').length, 1);
  assert.match(p.$('iframe.print-frame').getAttribute('src'), /\/output\.pdf\?build=/);
  const pdf = await ada.fetchRaw(p.$('iframe.print-frame').getAttribute('src'));
  assert.match(pdf.headers.get('content-disposition')!, /^inline/);
});

test('the pages fill the screen for a talk', async () => {
  const p = pages[0];
  p.click(p.$('[aria-label="More for the PDF"]'));
  assert.ok(await p.until(() => p.byText('.menu a', /PDF with the (notes|comments)/), 'the PDF with the notes'));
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

test('a reviewer suggests and finishes, and a viewer reads and comments', async () => {
  const rosa = await person('rosa', 'reviewer');
  me = (await rosa.call('GET', '/api/me')).user.id;
  const r = open(`/project/${id}`, rosa.cookie);
  await r.until(() => r.$('.read-pane .note-card'), 'a reviewer starts with the pages');
  assert.match(r.w.location.search, /mode=read/);
  assert.ok(r.byText('.read-hint', /Select words, or click a figure, to leave a comment/));
  assert.ok(!r.$('[aria-label^="Accept"]') && !r.$('[aria-label^="Reject"]'));
  await pick(r, 'swing of any');
  assert.deepEqual(
    r.$$('.page-tools button').map((b) => r.text(b)),
    ['Comment', 'Suggest a change'],
  );
  asked = [];
  await r.press('.pdf-toolbar button', "Tell ADA I'm done");
  await r.type(await r.until(() => r.$('.modal textarea'), 'room for a last word'), 'Nearly there.');
  await r.press('.modal footer button', 'Tell ADA');
  await r.until(() => r.byText('.pdf-toolbar .read-by', /^You finished on \d+ \w+$/), 'when it was');
  assert.deepEqual(
    asked.find((a) => a.method === 'POST'),
    { method: 'POST', path: '/finished', body: { body: 'Nearly there.' } },
  );
  assert.ok(!r.byText('.pdf-toolbar button', /done/), 'there is nothing new to tell');

  const vic = await person('vic', 'viewer');
  const v = open(`/project/${id}`, vic.cookie);
  await v.until(() => v.$('.read-pane .note-card'), 'the pages');
  assert.deepEqual(
    v.$$('.modes button').map((b) => b.dataset.mode),
    ['read', 'history'],
  );
  assert.equal(v.text(v.$('.topbar .tag')), 'Read and comment');
  await pick(v, 'swing of any');
  assert.deepEqual(
    v.$$('.page-tools button').map((b) => v.text(b)),
    ['Comment'],
  );
  v.w.getSelection().removeAllRanges();
  v.click(v.$('[data-page="1"] canvas'));
  await v.until(() => v.byText('.page-tools button', 'Comment here'), 'a comment on a figure');
  assert.ok(!v.$('.pencil'));
  assert.deepEqual([...r.errors, ...v.errors], []);
});

test('news about a comment opens the page that it is on', async () => {
  const { note } = await ada.call('POST', `/api/projects/${id}/notes`, { body: 'On page 2' });
  extra = [{ ...note, file: 'main.tex', quote: 'any angle', words: 'any angle', boxes: box(2, 700) }];
  const went: number[] = [];
  const p = open(`/project/${id}?mode=read&thread=${note.id}`, ada.cookie, 1400, (w) => {
    w.Element.prototype.scrollTo = (to: any) => void went.push(to?.top);
  });
  await p.until(() => p.$('.note-card.active')?.dataset.note === note.id, 'the comment');
  await p.until(() => went.some((top) => top > 150), 'its place on the page');
  await ada.call('DELETE', `/api/projects/${id}/comments/${note.id}`);
  extra = [];
  assert.deepEqual(p.errors, []);
});

test('a guest sees the pages, how old they are and what changed, and no source', async () => {
  const { token } = await ada.call('POST', `/api/projects/${id}/share-links`, { role: 'viewer', guests: true });
  const gwen = client(srv.base);
  await gwen.call('POST', `/api/join/${token}/guest`, { name: 'Gwen' });
  me = (await gwen.call('GET', '/api/me')).user.id;
  const day = 86400_000;
  age = { at: Date.now() - 3 * day, old: true };
  since = { version: 'a'.repeat(40), at: Date.now() - 2 * day };
  folios = [null, '1'];
  extra = [{ ...notes()[1], id: 'pin', body: 'No label.', boxes: box(2, 200), spot: { page: 2, x: 100, y: 120 }, words: 'Model' }];
  let compiles = 0;
  const p = open(`/project/${id}`, gwen.cookie, 1400, (w) => {
    w.localStorage.setItem(`ool.mode.${id}`, '"write"');
    const web = w.fetch;
    w.fetch = (url: any, init: any) => {
      if (String(url).endsWith('/compile') && init?.method === 'POST') compiles++;
      return web(url, init);
    };
  });
  await p.until(() => p.byText('.read-age', /^These pages are from \d+ \w+( \d{4})?\. The text has changed since/), 'how old they are');
  await p.until(() => compiles === 1, 'new pages of the whole paper');
  assert.match(p.w.location.search, /mode=read/, 'whoever reads starts with the pages');
  await p.until(() => p.byText('.read-outcome', /^The text has changed since you read it on \d+ \w+( \d{4})?\. See what changed$/), 'what changed');
  await p.until(() => p.$('[data-page="2"] .page-mark.pin'), 'the dot on the figure');
  assert.equal(p.$$('[data-page="2"] .page-mark').length, 2, 'and no words of its caption');
  // The page that says 1 is the second sheet.
  await p.until(() => /\(1 of 2\)/.test(p.text(p.$('.pdf-pages'))), 'the printed numbers');
  assert.equal(p.$('.pdf-pages input').value, '');
  assert.deepEqual(
    p.$$('.pdf-page h2').map((h) => p.text(h)),
    ['Sheet 1 of 2', 'Page 1, sheet 2 of 2'],
  );
  await p.press('.pdf-toolbar button', /^Notes/);
  await p.until(() => p.byText('.all-notes-list .note-place', '2 Model, page 1'), 'where a note is, in words of the paper');
  assert.ok(!p.$('.note-filters [aria-label="File"]'));
  assert.ok(!p.$('.presence button'), 'nobody leads to the source');
  age = since = null;
  folios = [];
  extra = [];
  assert.deepEqual(p.errors, []);
});

test('the search on the page keeps its buttons together, and the place is remembered', async () => {
  const p = open(`/project/${id}?mode=read`, ada.cookie, 1400, (w) => {
    w.localStorage.setItem(`ool.place.${id}`, '[2,0.25]');
    const proto = w.HTMLElement.prototype;
    Object.defineProperty(proto, 'offsetTop', {
      get(this: any) {
        return this.dataset?.page === '2' ? 1000 : 0;
      },
    });
    Object.defineProperty(proto, 'offsetHeight', {
      get(this: any) {
        return this.dataset?.page ? 800 : 0;
      },
    });
  });
  await p.until(() => p.$$('.pdf-page').length === 2, 'the pages');
  await p.until(() => p.$('.pdf-scroll').scrollTop === 1200, 'the place from last time');
  await p.key(p.$('.pdf-scroll'), 'f', { ctrlKey: true });
  await p.type(await p.until(() => p.$('.pdf-find input'), 'the field'), 'equation');
  const acts = await p.until(() => p.$('.pdf-find > .pdf-find-acts:last-child'), 'the buttons, after the arrows');
  assert.equal(acts.children.length, 2);
  // The notes beside the page can be put away, for more room.
  p.click(p.$('[aria-label="More for the PDF"]'));
  await p.press('.menu button', 'Hide the notes beside the page');
  await p.until(() => !p.$('.page-notes'), 'more room');
  assert.ok(p.byText('.pdf-toolbar button', /^Notes/));
  assert.deepEqual(p.errors, []);
});

test('on a tablet the notes have a button, and one without a place still shows', async () => {
  extra = [{ ...notes()[1], id: 'w1', body: 'A fine paper.', quote: '', words: '', file: null, boxes: [], at: 9 }];
  const p = open(`/project/${id}?mode=read`, ada.cookie, 770);
  await p.until(() => p.$('.pdf-page'), 'the pages');
  assert.ok(!p.$('.page-notes'), 'there is no room beside the page');
  await p.press('.pdf-toolbar button', 'Notes (3)');
  const card = await p.until(() => p.$('.all-notes-list [data-note="w1"]'), 'the list');
  p.click(card.querySelector('.note-place'));
  await p.until(() => p.$('.page-note [data-note="w1"]'), 'the comment where someone is reading');
  extra = [];
  assert.deepEqual(p.errors, []);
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
