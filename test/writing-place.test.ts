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
test('a piece of another word is no place', () => {
  const old = 'We see it, and it can be seen that it allow more.';
  const m = markOf(old, 'allow');
  assert.equal(whereNow(old.replace('allow', 'allows'), m), -1);
  assert.equal(whereNow('Nevertheless, it is historic.', markOf('We have less readings of it.', 'less')), -1);
  assert.equal(whereNow('It is a historic day.', markOf('We go too see it.', 'to', 6)), -1);
});
test('the same words in another sentence are other words', () => {
  const m = markOf('The value is less then ten. We use less particles than before.', 'less', 35);
  assert.equal(whereNow('The value is less than ten. It takes less time.', m), -1);
  assert.equal(whereNow('We go to the store.', markOf('This allows us to sees it. We go on.', 'to')), -1);
});
test('a change on one side of the words leaves them where they are', () => {
  const old = 'We look at the long list, and it allow this for all of them.';
  const m = markOf(old, 'allow');
  for (const now of [old.replace('and it', 'and this'), old.replace('this for', 'that for'), `More. ${old}`, old.replace(/ this.*/, '')])
    assert.equal(at(now, whereNow(now, m), 5), 'allow', now);
});
test('in a short file there is less around the words to go by', () => {
  assert.equal(whereNow('It allow this.', markOf('It allow this.', 'allow')), 3);
  assert.equal(whereNow('recieved', markOf('recieved', 'recieved')), 0);
});
