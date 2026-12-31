/** Where a mark of another file stands after someone else changed that file. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whereNow } from '../client/src/editor/prose/place.js';

const markOf = (text: string, words: string, from = text.indexOf(words)) => ({
  from,
  source: [text.slice(Math.max(0, from - 40), from), words, text.slice(from + words.length, from + words.length + 40)] as [string, string, string],
});
const at = (text: string, i: number, n: number) => text.slice(i, i + n);

test('the words are found again after a sentence came in front of them', () => {
  const old = 'We looked at them, and then we recieved it.\n';
  const m = markOf(old, 'recieved');
  const now = `Here is a sentence, and many of them, are new. ${old}`;
  const i = whereNow(now, m);
  assert.equal(at(now, i, 8), 'recieved');
});
test('of several places it is the one with the same text around it', () => {
  const old = 'One recieved here. Two recieved there.';
  const m = markOf(old, 'recieved', old.lastIndexOf('recieved'));
  const now = `${'x'.repeat(30)} ${old}`;
  assert.equal(whereNow(now, m), now.lastIndexOf('recieved'));
});
test('words that are gone are nowhere', () => {
  assert.equal(whereNow('We received it, and more.', markOf('We recieved it.', 'recieved')), -1);
});
