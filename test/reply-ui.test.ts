/** Replying to reviewers, as someone sees it. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { ReplyPoint } from '../shared/reply.js';
import { startServer, signedIn, waitFor, type Client } from './helpers.js';
import { openApp } from './ui-page.js';

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let page: Awaited<ReturnType<typeof openApp>>;
let p: string;
const points = async () => (await ada.call<{ points: ReplyPoint[] }>('GET', `${p}/reply`)).points;
const card = (re: RegExp) => page.byText('.point', re);
const button = (el: any, re: RegExp) => [...el.querySelectorAll('button')].find((b: any) => re.test(b.textContent));

const PAPER = `\\documentclass{article}
\\begin{document}
Intro.

The new error analysis
covers all runs.
\\end{document}
`;
const LETTER = `Dear Ada,
thank you.

Reviewer #1:
1. Too long.
2. Show the errors. Explain the sign.

Reviewer #2: Fine as it is.`;

before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Paper' })).id}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, PAPER, true);
  page = await openApp(srv.base, ada.cookie, p.replace('/api/projects', '/project'));
});
after(async () => {
  page.close();
  await srv.stop();
});

test('a pasted letter is shown as points before it is used', async () => {
  await page.press('.modes button', 'Submit');
  await page.press('.submit-parts button', 'Reply to reviewers');
  page.type(await page.until(() => page.$('.paste-letter textarea'), 'the box for the letter'), LETTER);
  await page.until(() => /2 reviewers, 3 points/.test(page.text(page.$('.paste-found'))), 'the points');
  assert.match(page.text(page.$('.paste-found')), /The start of the letter, 2 lines, is left out/);
  await page.press('.paste-found button', 'Use these 3 points');
  await page.until(() => page.$$('.point').length === 3, 'the cards');
  assert.match(page.text(page.$('.reply-progress')), /0 of 3 points settled/);
  assert.deepEqual(page.errors, []);
});

test('answers save by themselves, and the state moves the progress', async () => {
  page.type(card(/Too long/).querySelector('textarea'), 'We cut it by half.');
  await waitFor(async () => (await points())[0].answer === 'We cut it by half.');
  page.click(button(card(/Too long/), /^Done$/));
  await page.until(() => /1 of 3 points settled/.test(page.text(page.$('.reply-progress'))), 'the progress');
  await page.press('.reply-tools .seg button', 'To do');
  await page.until(() => page.$$('.point').length === 2, 'only what is left');
  await page.press('.reply-tools .seg button', 'All');
});

test('an answer from a co-author shows up, and writing at the same time asks what to keep', async () => {
  const fine = (await points())[2];
  await ada.call('PATCH', `${p}/reply/${fine.id}`, { version: fine.version, answer: 'Thank you.' });
  await page.until(() => card(/Fine as it is/).querySelector('textarea')?.value === 'Thank you.', 'the answer from elsewhere');
  page.type(card(/Fine as it is/).querySelector('textarea'), 'Thank you. Mine.');
  const now = (await points())[2];
  await ada.call('PATCH', `${p}/reply/${fine.id}`, { version: now.version, answer: 'Thank you. Theirs.' });
  const clash = await page.until(() => card(/Fine as it is/).querySelector('.point-clash'), 'the question');
  page.click(button(clash, /Keep both/));
  await waitFor(async () => (await points())[2].answer === 'Thank you. Theirs.\n\nThank you. Mine.');
  await page.until(() => card(/Fine as it is/).querySelector('textarea'), 'the answer box');
});

test('a point is split at the cursor and joined again', async () => {
  page.click(card(/Show the errors/).querySelector('header .icon-btn'));
  await page.press('.menu button', 'Edit or split the text');
  const box = await page.until(() => page.$('.point-edit textarea'), 'the text');
  box.selectionStart = box.selectionEnd = 'Show the errors.'.length;
  await page.press('.point-edit button', 'Split at the cursor');
  await page.until(() => page.$$('.point').length === 4 && card(/Explain the sign/), 'two points');
  page.click(card(/Explain the sign/).querySelector('header .icon-btn'));
  await page.press('.menu button', 'Join to the point above');
  await page.until(() => page.$$('.point').length === 3, 'one point again');
  assert.equal((await points())[1].text, 'Show the errors.\n\nExplain the sign.');
});

test('deleting a point moves the focus on, and Undo brings it back with its answer', async () => {
  const gone = card(/Too long/);
  page.click(gone.querySelector('header .icon-btn'));
  await page.press('.menu button', 'Delete');
  await page.until(() => page.$$('.point').length === 2, 'two points');
  assert.equal(page.w.document.activeElement, card(/Show the errors/), 'the next card has the focus');
  assert.equal((await points()).length, 2);
  await page.press('.toast button', 'Undo');
  await page.until(() => card(/Too long/)?.querySelector('textarea')?.value === 'We cut it by half.', 'the point with its answer');
  assert.equal(page.$$('.point')[0], card(/Too long/), 'where it stood');
  // Nothing speaks each time an answer is saved.
  assert.equal(page.$$('.point [role=status]').length, 0);
});

test('a passage is linked, quoted, opened, and lands in the letter', async () => {
  page.click(card(/Show the errors/).querySelector('.point-link'));
  page.type(await page.until(() => page.field('Words from the passage'), 'the search'), 'error analysis');
  const choice = await page.until(() => page.byText('.choice', /main\.tex, line 5/), 'the passage');
  assert.match(choice.textContent, /The new error analysis\ncovers all runs\./);
  page.click(choice);
  await page.press('.link-picker footer button', 'Link the passage');
  await page.until(() => card(/Show the errors/).querySelector('.point-links li'), 'the link');
  await page.press('.reply-tools button', /Write the letter/);
  await page.press('.menu button', 'Save as .tex in this project');
  await page.until(() => page.byText('.toast', /Saved response-to-reviewers\.tex\. 1 point has no answer yet\./), 'the news');
  const tex = await (await ada.fetchRaw(`${p}/raw?path=response-to-reviewers.tex`)).text();
  assert.match(tex, /The new error analysis\ncovers all runs\./);
  page.click(page.byText('.point-links button.link', /main\.tex, line 5/));
  await page.until(() => !page.$('.submit-view') && page.w.__oolView, 'the paper');
  assert.deepEqual(page.errors, []);
});
