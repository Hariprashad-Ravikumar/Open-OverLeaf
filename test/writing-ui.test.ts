/** The writing checker as someone uses it: turned on, a mark, a fix, a word learned, and the list. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, signedIn, type Client } from './helpers.js';
import { openPage, type Page } from './ui-page.js';
import { bundleClient } from './ui-bundle.js';
import { fakeWorker, linter } from './harper.js';

const MAIN = `\\documentclass{article}
\\begin{document}
The value was recieved here. It allow this, and the calibraton is new.

The calibraton is old. Another calibraton is no calibration.
\\input{other}
\\end{document}
`;
let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let emmy: Client;
let code: string;
let p: string;
before(async () => {
  await linter();
  code = await bundleClient();
  srv = await startServer();
  ada = await signedIn(srv.base);
  await ada.call('POST', '/api/admin/users', { username: 'emmy', name: 'Emmy', password: 'correct horse' });
  emmy = await signedIn(srv.base, 'emmy', false);
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, MAIN, true);
  await ada.call('PUT', `${p}/upload?path=other.tex`, 'The other file has definately one.\n', true);
});
after(() => srv.stop());

const workers: ReturnType<typeof fakeWorker>[] = [];
/** The editor in somebody's browser. With `on`, they turned the checker on some time ago. */
async function open(who: Client, on = false, base = srv.base, at = p): Promise<Page> {
  const page = openPage(base, code, `${at.replace('/api/projects', '/project')}?mode=write`, who.cookie, (w) => {
    w.__oolProse = async () => {
      const worker = fakeWorker();
      workers.push(worker);
      return { worker, url: 'harper' };
    };
    if (on) w.localStorage.setItem('ool.prefs', JSON.stringify({ fontSize: 13, vim: false, wrap: true, prose: { on: true } }));
  });
  await page.until(() => page.w.__oolView, 'the editor');
  return page;
}
const text = (page: Page): string => page.w.__oolView.state.doc.toString();
const marks = (page: Page) => page.$$('.cm-prose').map((m) => m.textContent);
const row = (page: Page, words: RegExp) => page.byText('.writing-row', words);
const button = (el: any, label: RegExp) => [...el.querySelectorAll('button')].find((b: any) => label.test(b.textContent.trim()));
/** Presses a button of a row, once the row is there. */
const act = async (page: Page, words: RegExp, label: RegExp) =>
  page.click(await page.until(() => button(row(page, words) ?? page.w.document.createElement('i'), label), `${words} ${label}`));
const selected = (page: Page): string => {
  const { state } = page.w.__oolView;
  return state.sliceDoc(state.selection.main.from, state.selection.main.to);
};

let page: Page;
test('it is off until someone turns it on, and nothing is loaded before that', async () => {
  page = await open(ada);
  await page.sleep(300);
  assert.equal(workers.length, 0);
  page.click(page.$('[data-rail=writing]'));
  await page.until(() => page.byText('.writing-start', /It runs in this browser, so your text is not sent anywhere/), 'what it is');
  assert.ok(!page.byText('.writing-start', /model/));
  await page.until(() => page.$('.panel-head h2') === page.w.document.activeElement, 'the focus on the heading');
  await page.press('.writing-start button', 'Turn on the writing checker');
  await page.until(() => marks(page).length >= 5, 'the marks');
  assert.equal(workers.length, 1);
  assert.deepEqual(marks(page), ['recieved', 'allow', 'calibraton', 'calibraton', 'calibraton']);
  assert.equal(page.$('.cm-content').getAttribute('spellcheck'), 'false', 'one line under a word is enough');
});

test('the list has them by kind, a word once, and one press goes there', async () => {
  await page.until(() => row(page, /calibraton/), 'the row');
  assert.deepEqual(page.$$('.writing-list section h3').map(page.text), ['Spelling 4', 'Grammar 1', 'My words']);
  assert.equal(page.$$('.writing-row').filter((r) => /“calibraton”/.test(r.textContent)).length, 1);
  assert.equal(page.text(row(page, /“calibraton”/).querySelector('.writing-acts button')), 'calibration, all 3', 'one press for three places');
  page.click(row(page, /takes “allows”/).querySelector('.writing-go'));
  await page.until(() => selected(page) === 'allow', 'the word');
});

test('a fix is one edit that can be undone, and a word can be learned', async () => {
  await act(page, /“recieved”/, /^received$/);
  await page.until(() => text(page).includes('The value was received here.'), 'the fix');
  await page.until(() => !marks(page).includes('recieved'), 'the mark to go');
  page.w.__oolView.focus();
  await page.key(page.w.__oolView.contentDOM, 'z', { ctrlKey: true, keyCode: 90 });
  await page.until(() => text(page).includes('recieved'), 'the undo');
  await page.until(() => marks(page).includes('recieved'), 'the mark to come back');
  await act(page, /“calibraton”/, /Add to my words/);
  await page.until(() => !marks(page).includes('calibraton'), 'the word to be known');
  assert.deepEqual(JSON.parse(page.w.localStorage.getItem('ool.words')), ['calibraton']);
  await act(page, /takes “allows”/, /Not a mistake/);
  await page.until(() => !marks(page).includes('allow'), 'the mark to be put away');
  await page.press('.writing-own button', 'Show it again');
  await page.until(() => marks(page).includes('allow'), 'the mark to be there again');
});

test('the menu in the text has the choices of the card', async () => {
  const view = page.w.__oolView;
  view.focus();
  view.dispatch({ selection: { anchor: text(page).indexOf('recieved') + 3 } });
  await page.key(view.contentDOM, 'F10', { shiftKey: true, keyCode: 121 });
  const menu = await page.until(() => page.$('.text-menu'), 'the menu');
  const labels = [...menu.querySelectorAll('button')].map(page.text);
  assert.ok(labels[0].startsWith('The checker doesn’t know “recieved”.'), labels.join());
  assert.equal(labels[1], 'received');
  assert.ok(labels.includes('Add to my words') && labels.includes('Not a mistake'), labels.join());
  assert.ok(!labels.includes('Rewrite this sentence'), 'without a model');
  page.click(button(menu, /^received$/));
  await page.until(() => text(page).includes('was received here'), 'the fix');
});

test('the whole paper has the other files too', async () => {
  await page.press('.writing-scope button', 'Whole paper');
  const other = await page.until(() => row(page, /“definately”/), 'the word in the other file');
  assert.match(page.text(other), /other\.tex/);
  page.click(other.querySelector('.writing-go'));
  await page.until(() => text(page).startsWith('The other file'), 'the other file');
  await page.until(() => marks(page).includes('definately'), 'its mark');
  await page.press('.writing-scope button', 'This file');
  await page.key(page.w, 'k', { ctrlKey: true });
  await page.type(await page.until(() => page.$('.palette input'), 'the command box'), '>Next writing');
  await page.key(page.$('.palette input'), 'Enter');
  await page.until(() => selected(page) === 'definately', 'the next mark');
  assert.deepEqual(page.errors, []);
});

test('turned off, the marks and the worker go', async () => {
  await page.press('.panel-head button', 'Turn off');
  await page.until(() => !marks(page).length, 'the marks to go');
  assert.ok(workers.at(-1)!.over());
  page.close();
});

test('someone who suggests makes a suggestion with a fix', async () => {
  await ada.call('PUT', `${p}/upload?path=main.tex`, MAIN, true);
  await ada.call('POST', `${p}/members`, { username: 'emmy', role: 'reviewer' });
  const her = await open(emmy, true);
  await her.until(() => marks(her).includes('recieved'), 'the mark');
  her.click(her.$('[data-rail=writing]'));
  her.click(button(await her.until(() => row(her, /“recieved”/), 'the row'), /^received$/));
  await her.until(() => her.$('.cm-struck') && her.$('.cm-suggested'), 'the suggestion');
  assert.deepEqual(her.errors, []);
  her.close();
});

test('someone who only reads sees marks and no fixes', async () => {
  await ada.call('PUT', `${p}/upload?path=main.tex`, MAIN, true);
  const { id } = (await ada.call('GET', `${p}/members`)).find((m: any) => m.username === 'emmy');
  await ada.call('PATCH', `${p}/members/${id}`, { role: 'viewer' });
  const her = await open(emmy, true);
  await her.until(() => marks(her).includes('recieved'), 'the mark');
  her.click(her.$('[data-rail=writing]'));
  const there = await her.until(() => row(her, /“recieved”/), 'the row');
  assert.equal(button(there, /^received$/), undefined);
  her.close();
});

test('a paper in German is not read, and the browser goes on checking its words', async () => {
  await ada.call('PATCH', p, { spelling: 'de-DE' });
  const before = workers.length;
  const his = await open(ada, true);
  his.click(his.$('[data-rail=writing]'));
  await his.until(() => his.byText('.writing-start', /reads English only\. This paper is in German\./), 'the reason');
  assert.equal(workers.length, before);
  assert.equal(his.$('.cm-content').getAttribute('spellcheck'), 'true');
  his.close();
});

test('with a model, a whole sentence can be sent to it, and only when someone asks', async () => {
  const other = await startServer({ aiUrl: 'http://127.0.0.1:9', aiModel: 'none' });
  try {
    const eve = await signedIn(other.base, 'eve');
    const at = `/api/projects/${(await eve.call('POST', '/api/projects', { name: 'Paper', template: 'blank' })).id}`;
    await eve.call('PUT', `${at}/upload?path=main.tex`, MAIN.replace('It allow this', 'In $x$ and $y$, it allow this~\\cite{a}'), true);
    // Where a model is set up, the page says what goes to it, and where there is none it says nothing.
    const first = await open(eve, false, other.base, at);
    first.click(first.$('[data-rail=writing]'));
    await first.until(() => first.byText('.writing-start', /that sentence goes to the model/), 'what is sent');
    first.close();
    const hers = await open(eve, true, other.base, at);
    await hers.until(() => marks(hers).includes('allow'), 'the mark');
    const view = hers.w.__oolView;
    view.dispatch({ selection: { anchor: text(hers).indexOf('allow') + 2 } });
    await hers.key(view.contentDOM, 'F10', { shiftKey: true, keyCode: 121 });
    const menu = await hers.until(() => hers.$('.text-menu'), 'the menu');
    hers.click(button(menu, /^Rewrite this sentence$/));
    const sentence = await hers.until(() => hers.$('.modal .assist-text'), 'the window');
    assert.equal(sentence.textContent, 'In $x$ and $y$, it allow this~\\cite{a}, and the calibraton is new.');
    assert.equal(hers.$('#assist-ask').value, 'Make this sentence clearer. Keep every fact, number, command and citation.');
    hers.close();
  } finally {
    await other.stop();
  }
});

test('the settings have the switch, and what else to point out', async () => {
  await ada.call('PATCH', p, { spelling: null });
  const page = await open(ada);
  page.click(page.$('[data-rail=settings]'));
  await page.press('.settings-tabs button', 'Editor');
  const at = (label: string) => page.$(`.settings [role=switch][aria-label="${label}"]`);
  assert.equal(at('Point out the passive voice'), null);
  page.click(at('Check grammar and style'));
  await page.until(() => at('Point out the passive voice')?.getAttribute('aria-checked') === 'false', 'the switch for the passive voice');
  assert.equal(at('Point out long sentences').getAttribute('aria-checked'), 'true');
  await page.until(() => marks(page).includes('recieved'), 'the marks');
  page.close();
});
