/** Small decisions of the Read screen, each on its own. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { draftOf } from '../client/src/editor/notes/EditMessage';
import { newSince } from '../client/src/editor/page/Reading';
import { columnFor, keepOn, under } from '../client/src/editor/page/geometry';
import { wordsIn } from '../client/src/editor/page/links';
import { hasSigns } from '../client/src/editor/page/SourceBox';
import { steady } from '../client/src/editor/page/steady';

test('a link is named by the words it lies on', () => {
  const line = (str: string, x: number, y: number, width: number) => ({ str, transform: [10, 0, 0, 10, x, y], width });
  const pieces = [line('as shown by Huygens [1] and others in 1673.', 100, 500, 200), line('see Figure 2', 100, 480, 60)];
  assert.equal(wordsIn(pieces, [199, 498, 211, 508]), '[1]');
  assert.equal(wordsIn(pieces, [100, 478, 160, 489]), 'see Figure 2');
  assert.equal(wordsIn(pieces, [153, 478, 161, 489]), '2');
  assert.equal(wordsIn(pieces, [400, 498, 420, 508]), '');
});

test('a click finds the smallest mark under it, and a bar stays on the page', () => {
  const paragraph = { left: 10, top: 10, width: 400, height: 80, id: 'p' };
  const word = { left: 50, top: 20, width: 30, height: 12, id: 'w' };
  assert.equal(under([word, paragraph], 60, 25)!.id, 'w');
  assert.equal(under([word, paragraph], 200, 25)!.id, 'p');
  assert.equal(under([word, paragraph], 5, 5), null);
  assert.equal(keepOn(500, 220, 600), 372);
  assert.equal(keepOn(-20, 220, 600), 8);
  assert.equal(keepOn(100, 220, 600), 100);
  assert.deepEqual([1200, 860, 792, 770].map(columnFor), [324, 324, 292, 0]);
});

test('a selection holds on to the last words and not to the empty page', () => {
  const { window } = new JSDOM('<div class="textLayer"><span>One</span><span>Two</span><span>Three</span></div><p>Out</p>');
  Object.assign(globalThis, {
    window,
    document: window.document,
    Node: window.Node,
    Range: window.Range,
    HTMLElement: window.HTMLElement,
    AbortController: window.AbortController,
  });
  Object.assign(globalThis, { getSelection: () => window.getSelection() });
  const layer = window.document.querySelector<HTMLElement>('.textLayer')!;
  const stop = steady(layer);
  const order = () => [...layer.children].map((c) => (c.className === 'endOfContent' ? '|' : c.textContent)).join(' ');
  const spans = layer.querySelectorAll('span');
  const select = (from: Node, a: number, to: Node, b: number) => {
    const r = window.document.createRange();
    r.setStart(from, a);
    r.setEnd(to, b);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
    window.document.dispatchEvent(new window.Event('selectionchange'));
  };
  assert.equal(order(), 'One Two Three |');
  layer.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
  assert.ok(layer.classList.contains('selecting'));
  select(spans[0].firstChild!, 1, spans[0].firstChild!, 3);
  assert.equal(order(), 'One | Two Three');
  select(spans[0].firstChild!, 1, spans[1].firstChild!, 2);
  assert.equal(order(), 'One Two | Three');
  // At the start of the next piece nothing of it is selected yet.
  select(spans[0].firstChild!, 1, spans[2].firstChild!, 0);
  assert.equal(order(), 'One Two | Three');
  window.document.dispatchEvent(new window.Event('pointerup'));
  assert.equal(order(), 'One Two Three |');
  assert.ok(!layer.classList.contains('selecting'));
  stop();
  assert.equal(order(), 'One Two Three');
});

test('a message comes back as it was typed, and signs of LaTeX are told from words', () => {
  const people = [{ id: 'a1', name: 'Ada' }];
  assert.deepEqual(draftOf('Ask @[a1] or @[b2].', people, { b2: 'Bob' }), { text: 'Ask @Ada or @Bob.', picked: ['a1'] });
  assert.deepEqual(['ago~\\cite{x}.', 'one % in', 'plain words, and more.'].map(hasSigns), [true, true, false]);
});

test('"I am done again" shows only when there is something new', () => {
  const user = (id: string) => ({ id, name: id, color: '#000' });
  const note = (id: string, at: number, more = {}) => ({ id, kind: 'comment' as const, file: null, user: user('me'), at, ...more });
  assert.equal(newSince([note('a', 5)], 'me', 10), false);
  assert.equal(newSince([note('a', 15)], 'me', 10), true);
  assert.equal(newSince([note('a', 5, { replies: [{ id: 'r', user: user('x'), at: 12, body: '' }] })], 'me', 10), true);
  assert.equal(newSince([note('a', 5, { user: user('x'), since: true })], 'me', 10), true);
});
