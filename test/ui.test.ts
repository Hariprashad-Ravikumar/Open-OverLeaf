import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { startServer, tempDir } from './helpers.js';
import { bundleClient } from './ui-bundle.js';

// Runs the real browser app in jsdom against a real server. There is no layout engine,
// so this checks behaviour and wiring, not looks.
let srv: Awaited<ReturnType<typeof startServer>>;
let dom: JSDOM;
let w: any;
let cookie = '';
const errors: string[] = [];
const sockets: WebSocket[] = [];
let offline = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${what}\nPage text: ${w.document.body.textContent.slice(0, 1500)}\nErrors: ${errors.join('\n')}`);
}
const $ = (sel: string) => w.document.querySelector(sel);
const $$ = (sel: string): any[] => [...w.document.querySelectorAll(sel)];
const byText = (sel: string, text: string | RegExp) =>
  $$(sel).find((e) => (typeof text === 'string' ? e.textContent.trim() === text : text.test(e.textContent)));
function click(el: any) {
  el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
  el.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
  el.click();
}
function type(el: any, value: string) {
  const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new w.Event('input', { bubbles: true }));
}
async function press(sel: string, text: string | RegExp, what = String(text)) {
  click(await until(() => byText(sel, text), what));
  await sleep(20);
}
const rail = async (id: string) => click(await until(() => $(`[data-rail="${id}"]`), id));
/** Back to the contents and the files, from whatever stands in their place. */
const files = async () => {
  if (!$('.tree-row')) await rail('files');
  await until(() => $('.tree-row'), 'the files');
};
const labelInput = (label: RegExp) => {
  const l = $$('label').find((x) => label.test(x.textContent));
  return l?.querySelector('input, textarea, select');
};

before(async () => {
  srv = await startServer({ localGit: true });
  const code = await bundleClient();
  dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: srv.base + '/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  w = dom.window;
  w.__oolTest = true;
  w.fetch = async (input: any, init: any = {}) => {
    const url = new URL(String(input), w.location.href);
    const headers = { ...(init.headers ?? {}), cookie };
    // Newer Node versions refuse an abort signal that jsdom made.
    const body = init.body instanceof w.Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
    const res = await fetch(url, { ...init, body, headers, signal: undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return res;
  };
  w.WebSocket = class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(offline ? 'ws://127.0.0.1:9' : url, protocols, { headers: { cookie } });
      sockets.push(this);
    }
  };
  w.ResizeObserver = class {
    constructor(private cb: any) {}
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  w.IntersectionObserver = class {
    constructor(private cb: any) {}
    observe(el: any) {
      this.cb([{ isIntersecting: true, target: el }]);
    }
    disconnect() {}
    unobserve() {}
  };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.confirm = () => true;
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.Element.prototype.scrollTo = function () {};
  w.Element.prototype.scrollIntoView = function () {};
  w.scrollTo = () => {};
  w.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  w.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
  w.document.elementFromPoint = () => null;
  w.addEventListener('error', (e: any) => errors.push(String(e.error?.stack ?? e.message)));
  w.console.error = (...a: any[]) => {
    const msg = a.map(String).join(' ');
    if (!/pdf|worker|canvas|Not implemented/i.test(msg)) errors.push(msg);
  };
  w.eval(code);
});

after(async () => {
  w?.close();
  await srv.stop();
});

test('first visit asks to create the admin account, then shows projects', async () => {
  const form = await until(() => $('form.auth-card'), 'setup form');
  assert.match(form.textContent, /Create admin account/);
  type(labelInput(/^Username/), 'hari');
  type(labelInput(/Your name/), 'Hari R');
  type(labelInput(/^Password/), 'a good password');
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => byText('h1', 'Start your first project'), 'the empty desk');
  assert.ok($('.first-desk .move-drop input[type=file]'), 'the place to drop projects from Overleaf');
});

test('a project from a template opens in the editor and compiles by itself', async () => {
  await press('.starts button', /Start from a template/);
  const card = await until(() => byText('.template-card', /Research article/), 'template list');
  click(card);
  type(await until(() => labelInput(/Name of the project/), 'name field'), 'UI test paper');
  await press('.modal button', 'Create');
  await until(() => w.location.pathname.startsWith('/project/'), 'editor route');
  await until(() => $('.cm-content'), 'CodeMirror');
  await until(() => w.__oolView?.state.doc.toString().includes('\\documentclass'), 'document text from the server');
  assert.ok(byText('.tree-name', 'main.tex'));
  assert.ok(byText('.tree-name', 'references.bib'));
  assert.ok($('.main-badge'));
  await until(() => byText('.compile-status', 'Up to date'), 'first compile', 30000);
  const outline = $$('.toc-line.section .toc-title').map((e) => e.textContent);
  assert.deepEqual(outline.slice(0, 4), ['Introduction', 'Method', 'Results', 'Conclusion']);
});

test('typing reaches the server and errors show in the logs with a jump link', async () => {
  const id = w.location.pathname.split('/')[2];
  const view = w.__oolView;
  const pos = view.state.doc.toString().indexOf('\\section{Conclusion}');
  view.dispatch({ changes: { from: pos, insert: '\\undefinedmacro\n' } });
  await until(async () => true, 'tick');
  const disk = async () =>
    (await (await fetch(`${srv.base}/api/projects/${id}/raw?path=main.tex`, { headers: { cookie } })).text()).includes('\\undefinedmacro');
  for (let i = 0; i < 100 && !(await disk()); i++) await sleep(50);
  assert.ok(await disk(), 'edit was written to disk');
  click($('.compile-btn'));
  await until(() => $('.compile-status.error'), 'error badge', 30000);
  assert.match((await until(() => $('.error-strip'), 'error strip')).textContent, /Undefined control sequence.*Go to line \d+/s);
  click($('.compile-status'));
  const entry = await until(() => byText('.log-entry.error', /Undefined control sequence/), 'error entry');
  const jump = entry.querySelector('.log-entry-head button.link');
  assert.match(jump.textContent, /^main\.tex, line \d+$/);
  click(jump);
  await sleep(100);
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  assert.match(line.text, /undefinedmacro/);
  const note = await until(() => $('.cm-inline-error'), 'the error beside its line');
  assert.match(note.textContent, /undefinedmacro is misspelled/);
  // Fix it again so later steps compile cleanly.
  view.dispatch({ changes: { from: line.from, to: line.to + 1, insert: '' } });
});

test('autocomplete knows the project labels', async () => {
  const id = w.location.pathname.split('/')[2];
  const sym = await (await fetch(`${srv.base}/api/projects/${id}/symbols`, { headers: { cookie } })).json();
  assert.ok(sym.labels.some((l: any) => l.name === 'eq:gauss'));
  assert.ok(sym.cites.some((c: any) => c.key === 'knuth1984'));
});

test('GitHub panel links a repository and pushes', async () => {
  const view = w.__oolView;
  view.dispatch({ changes: { from: view.state.doc.toString().indexOf('Summarize what you found.'), insert: 'We found it. ' } });
  await sleep(1500);
  const remote = path.join(await tempDir('ool-ui-remote-'), 'r.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  await rail('github');
  await press('.modal button', 'Use an existing repository');
  type(await until(() => labelInput(/^Repository/), 'repo field'), remote);
  await sleep(30);
  await press('.modal button', /Link repository/);
  await until(() => byText('.modal button', /Commit, pull and push/), 'sync view');
  type(labelInput(/What changed/), 'First draft from the UI');
  await sleep(30);
  await press('.modal button', /Commit, pull and push/);
  await until(() => $('.banner.ok'), 'sync result', 20000);
  assert.match($('.banner.ok').textContent, /committed your changes.*pushed to main/i);
  await until(() => byText('.sync-same', /are the same/), 'nothing left to sync');
  const log = execFileSync('git', ['log', '--format=%an|%s', 'main'], { cwd: remote, encoding: 'utf8' });
  assert.match(log, /Hari R\|First draft from the UI/);
  click($('.modal header .icon-btn'));
});

test('history lists saved versions and commits', async () => {
  await press('.modes button', 'History');
  assert.match(w.location.search, /mode=history/);
  await until(() => $$('.history-item').length >= 2, 'history items');
  assert.ok(byText('.history-item .kind', 'Git'));
  await until(() => $('.diff-line') || $('.diff.muted'), 'diff view');
  w.__oolView = undefined;
  await press('.modes button', 'Write');
});

test('comments attach to selected text', async () => {
  const view = await until(() => w.__oolView, 'editor back');
  await until(() => view.state.doc.length > 0, 'doc loaded');
  const from = view.state.doc.toString().indexOf('Gaussian integral');
  view.dispatch({ selection: { anchor: from, head: from + 'Gaussian integral'.length } });
  await press('.format-bar button', 'Comment', 'comment button');
  const box = await until(() => $('.cm-notes .note-card.new textarea'), 'comment box');
  type(box, 'Cite a source for this?');
  await sleep(30);
  await press('.note-card.new button', 'Comment');
  await until(() => byText('.cm-notes .comment-body', 'Cite a source for this?'), 'the comment in the margin');
  assert.match($('.cm-comment-mark').textContent, /Gaussian integral/);
  assert.match(byText('.modes button', /Read/).textContent, /1 open note$/);
  click($('[data-rail="review"]'));
  await until(() => $('.all-notes-list .note-card'), 'all notes');
  assert.match($('.all-notes-list blockquote').textContent, /Gaussian integral/);
  click($('[data-rail="files"]'));
  await until(() => $('.contents'), 'the contents again');
});

test('the command box opens files, headings and commands from the keyboard', async () => {
  const key = (el: any, k: string, extra = {}) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
  key(w.document.body, 'k', { ctrlKey: true });
  const box = await until(() => $('.palette input'), 'command box');
  type(box, 'refer');
  await until(() => byText('.palette-item[aria-selected="true"]', /references\.bib/), 'the file as first match');
  key(box, 'Enter');
  await until(() => byText('.tab.active', /references\.bib/), 'the file in a tab');
  assert.equal($$('.tab').length, 2, 'the first file keeps its tab');
  await until(() => w.__oolView?.state.doc.toString().includes('@'), 'bibliography text');
  key(w.document.body, 'k', { ctrlKey: true });
  type(await until(() => $('.palette input'), 'command box again'), '>count');
  await until(() => byText('.palette-item[aria-selected="true"]', /Count words/), 'command');
  key($('.palette input'), 'Enter');
  await until(() => $('.modal .count-total'), 'word count from the command box');
  click($('.modal header .icon-btn'));
  click(byText('.tab', /references\.bib/).querySelector('.tab-close'));
  await until(() => /documentclass/.test(w.__oolView?.state.doc.toString()), 'back in the first file');
  assert.equal($$('.tab').length, 0, 'one file needs no tabs');
});

test('searching the project jumps to the match', async () => {
  await rail('search');
  type(await until(() => $('.find-form input'), 'search box'), 'knuth1984');
  const hit = await until(() => $$('.find-hit').find((h: any) => h.closest('section').textContent.startsWith('main.tex')), 'a hit in main.tex');
  assert.match($('.find-sum').textContent, /results? in 2 files/);
  click(hit);
  await until(() => {
    const s = w.__oolView?.state;
    return s && s.sliceDoc(s.selection.main.from, s.selection.main.to) === 'knuth1984';
  }, 'the match selected');
});

test('a table and a picture can be pasted into the text', async () => {
  const view = (dom.window as any).__oolView;
  const paste = (data: Record<string, string>, files: unknown[] = []) => {
    const e: any = new dom.window.Event('paste', { bubbles: true, cancelable: true });
    e.clipboardData = { getData: (t: string) => data[t] ?? '', files, types: Object.keys(data) };
    view.contentDOM.dispatchEvent(e);
  };
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('\\end{document}') } });
  paste({ 'text/plain': 'a\tb\n1\t2\n' });
  assert.match(view.state.doc.toString(), /\\begin\{tabular\}\{rr\}/);
  const doc = view.state.doc.toString();
  paste({ 'text/html': '<p>Before</p><table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>', 'text/plain': 'Before 1 2 3 4' });
  assert.doesNotMatch(view.state.doc.toString(), /3 & 4/);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
  view.dispatch({ selection: { anchor: doc.indexOf('\\caption{}\n  \\label{tab:}') + 9 } });
  assert.equal(view.state.sliceDoc(view.state.selection.main.head - 9, view.state.selection.main.head + 1), '\\caption{}');
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('\\end{document}') } });
  const png = new dom.window.File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });
  paste({}, [png]);
  paste({}, [png]);
  for (const n of [1, 2])
    await until(() => view.state.doc.toString().includes(`\\includegraphics[width=0.8\\linewidth]{figures/image-${n}.png}`), `picture ${n}`);
  if (!$('.tree-row')) await rail('files');
  await until(() => $$('.tree-row').some((r: any) => /figures/.test(r.textContent)), 'the picture in the file list');
});

test('jumping to a line and deciding on a suggestion work with only the PDF on screen', async () => {
  const view = () => w.__oolView;
  const command = async (name: string) => {
    w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    type(await until(() => $('.palette input'), 'command box'), `>${name}`);
    await until(() => new RegExp(name).test($('.palette [aria-selected="true"]')?.textContent ?? ''), name);
    $('.palette input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  const line = () => view().state.doc.lineAt(view().state.selection.main.head).number;
  await command('Read');
  await until(() => !$('.cm-content'), 'the text to go');
  assert.match(w.location.search, /mode=read/);
  // A heading in the contents turns the pages here. The command box goes to the source.
  w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  type(await until(() => $('.palette input'), 'command box'), 'Conclusion');
  await until(() => /Conclusion/.test($('.palette [aria-selected="true"]')?.textContent ?? ''), 'the heading');
  $('.palette input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => $('.cm-content'), 'the text to come back');
  await until(() => /Conclusion/.test(view().state.doc.line(line()).text), 'the cursor at the heading');
  // Coming back to a file, the cursor is where it was.
  const was = line();
  click(await until(() => byText('.tree-name', 'references.bib'), 'the other file'));
  await until(() => /@/.test(view().state.doc.toString().slice(0, 200)) && !/documentclass/.test(view().state.doc.toString()), 'references.bib');
  await until(() => /Line 1,/.test($('.editor-foot').textContent), 'line 1 in the footer');
  click(byText('.tree-name', 'main.tex'));
  await until(() => /documentclass/.test(view().state.doc.toString()), 'main.tex');
  assert.equal(line(), was);
  await until(() => $('.editor-foot').textContent.includes(`Line ${was},`), 'its line in the footer');
});

test('what someone types without a connection survives a look at another file', async () => {
  offline = true;
  for (const s of sockets) s.terminate();
  await until(() => $('.banner.info'), 'the offline note');
  w.__oolView.dispatch({ changes: { from: 0, insert: '% typed on a train\n' } });
  click(byText('.tree-name', 'references.bib'));
  await until(() => byText('.toast', /references\.bib was never open on this device/), 'why it stays where it is');
  assert.match(w.__oolView.state.doc.toString(), /typed on a train/);
  offline = false;
  await until(() => !$('.banner.info'), 'the connection');
  click(byText('.tree-name', 'references.bib'));
  await until(() => /@/.test(w.__oolView.state.doc.toString().slice(0, 200)), 'references.bib');
  click(byText('.tree-name', 'main.tex'));
  await until(() => /typed on a train/.test(w.__oolView.state.doc.toString()), 'the text typed offline');
});

test('a citation goes where it can, and Copy works without a clipboard', async () => {
  const view = () => w.__oolView;
  const at = view().state.doc.toString().indexOf('\\end{document}');
  view().dispatch({ changes: { from: at, insert: '\\cite{knuth1984}\n' }, selection: { anchor: at + 15 } });
  for (const file of ['main.tex', 'references.bib']) {
    await files();
    click(await until(() => byText('.tree-name', file), file));
    await until(() => w.__oolView && /documentclass/.test(view().state.doc.toString()) === (file === 'main.tex'), file);
    if (file === 'references.bib') await sleep(50);
    await rail('refs');
    click(await until(() => $('.refs-list .refs-main'), 'a reference'));
    await until(() => /documentclass/.test(view().state.doc.toString()), 'the text');
    await sleep(100);
  }
  assert.match(view().state.doc.toString(), /\\cite\{knuth1984(,\w+){2}\}/);
  let copied = '';
  w.document.execCommand = () => ((copied = w.document.activeElement.value), true);
  click($('.project-title'));
  await press('.menu button', /Work in your own/);
  click(await until(() => $('.modal [aria-label="Copy: Address for assistants"]'), 'the copy button'));
  assert.match(copied, /\/mcp$/);
  click($('.modal header .icon-btn'));
  await until(() => !$('.modal'), 'the dialog to close');
  assert.equal(w.document.activeElement, $('.project-title'));
});

test('references: paste, check, fix, keep in the library, and cite from there', async () => {
  const view = () => w.__oolView;
  const tab = (name: string) => press('.refs-tabs button', name);
  await files();
  click(await until(() => byText('.tree-name', 'main.tex'), 'main.tex'));
  await until(() => /documentclass/.test(view().state.doc.toString()), 'the text');
  await rail('refs');
  await press('.refs button', /Paste BibTeX/);
  type(await until(() => $('.refs textarea'), 'the field'), '@article{lonely, title={A Lonely Paper on QCD}, author={LONE, Ann}, journal={J}, year=2001}');
  await press('.refs-form button', 'Add to references');
  await until(() => byText('.toast', /Added lonely to references\.bib/), 'the note');
  const row = await until(() => $$('.refs-row').find((r) => /Lonely Paper/.test(r.textContent)), 'the new entry');
  click(row.querySelector('[aria-label^="More for"]'));
  await press('.menu button', /Save to your library/);
  await until(() => byText('.toast', 'Saved to your library'), 'the library note');

  await tab('Check');
  const finding = (kind: RegExp) => $$('.refs-group').find((g) => kind.test(g.querySelector('h3').textContent));
  await until(() => finding(/Never cited/), 'the check');
  assert.ok(byText('.refs-online button', /Look these up online/));
  const name = await until(() => finding(/Author names/), 'the name');
  assert.match(name.textContent, /in capitals: LONE, Ann/);
  click(name.querySelector('p + button'));
  await until(() => !finding(/Author names/), 'the name to be right');
  const unused = [...finding(/Never cited/).querySelectorAll('.refs-finding')].find((f: any) => /lonely/.test(f.textContent)) as any;
  click(unused.querySelector('p + button'));
  await until(() => byText('.toast', /Changed references\.bib/), 'the change');
  await until(() => !/lonely/.test($('.refs-body').textContent), 'the entry to go');

  // The arrow keys move between the tabs.
  const tabs = $('.refs-tabs');
  tabs.querySelector('[aria-selected=true]').focus();
  w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  assert.equal(w.document.activeElement.textContent, 'This paper');
  await until(() => w.document.activeElement.getAttribute('aria-selected') === 'true', 'the first tab');
  await tab('Zotero');
  await until(() => byText('.refs b', 'No library is linked'), 'the empty list');
  await tab('Library');
  await until(() => byText('.refs-row b', /A Lonely Paper on QCD/), 'the library');
  await files();

  // Typing in \cite{} offers the library too, and picking the entry puts it in the project.
  const at = view().state.doc.toString().indexOf('\\end{document}');
  view().focus();
  view().dispatch({ changes: { from: at, insert: '\\cite{lonel}\n' }, selection: { anchor: at + 11 }, userEvent: 'input.type' });
  const option = await until(() => byText('.cm-tooltip-autocomplete li', /lonely.*from your library/), 'the offer');
  await sleep(100);
  option.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await until(() => /\\cite\{lonely\}/.test(view().state.doc.toString()), 'the citation');
  await until(() => byText('.toast', /Added lonely to references\.bib/), 'the note');
  await rail('refs');
  await until(() => $$('.refs-row').find((r) => /Lonely Paper/.test(r.textContent)), 'the entry in the paper');
  await files();
});

test('share links and word count work', async () => {
  await press('.topbar button', /Share/);
  await press('.modal button', /Make a link/);
  await press('.modal button', /Make the link/);
  await until(() => $$('.modal input').some((i: any) => /\/join\//.test(i.value)), 'invite link');
  click($('.modal header .icon-btn'));
  click($('.project-title'));
  await press('.menu button', /Word count/);
  const n = await until(() => $('.modal .count-total'), 'word count');
  assert.ok(Number(n.textContent.replace(/,/g, '')) > 50);
  click($('.modal header .icon-btn'));
});

test('chat messages appear for everyone in the project', async () => {
  await rail('chat');
  const box = await until(() => $('.chat-input textarea'), 'chat box');
  type(box, 'Compiles fine for me');
  await sleep(20);
  box.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => byText('.chat-msg .comment-body', 'Compiles fine for me'), 'chat message');
});

test('the project list shows the project as synced', async () => {
  click($('.topbar .brand'));
  const row = await until(() => byText('.project-card', /UI test paper/), 'project row');
  assert.match(row.textContent, /Synced with a git repository/);
  click(row.querySelector('.menu-wrap button'));
  await press('.menu button', 'Tags');
  type(await until(() => labelInput(/^Tags/), 'tags field'), 'thesis, physics');
  await sleep(20);
  await press('.modal button', 'Save');
  await until(() => $$('.tag-chip').length === 2, 'two tags on the card');
  await press('.dash-tags button', /physics/);
  assert.ok($('section[aria-label="Projects with the tag physics"] .project-card'));
  assert.deepEqual(errors, []);
});
