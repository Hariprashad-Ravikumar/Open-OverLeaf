import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareName, findPeople, guestName, keepMentions, mentionedIn, readable, splitMentions, typedMention, writeMentions } from '../shared/people.js';

const ada = { id: 'a-1', name: 'Ada', username: 'ada' };
const lovelace = { id: 'a_2', name: 'Ada Lovelace', username: 'lovelace' };
const emmy = { id: 'g3', name: 'Emmy (guest)' };
const people = [ada, lovelace, emmy];

test('a guest can not hide that they are one', () => {
  assert.equal(guestName('  Emmy \n Noether '), 'Emmy Noether (guest)');
  assert.equal(guestName('Ada (guest) (Guest)'), 'Ada (guest)');
  assert.equal(guestName('Ada\u202e\u200b\u3164'), 'Ada (guest)', 'nothing that turns text around or takes room without showing');
  assert.equal(guestName('x'.repeat(300)), `${'x'.repeat(40)} (guest)`);
  assert.equal(bareName('Emmy (guest)'), 'Emmy');
  for (const nothing of ['', '   ', '\u200b', '...', '(guest)', null]) assert.equal(bareName(nothing), '');
  assert.equal(bareName('Émilie du Châtelet'), 'Émilie du Châtelet');
  assert.equal(bareName('陳景潤'), '陳景潤');
});

test('a typed name becomes a mention that keeps the id, the longest name first', () => {
  assert.equal(writeMentions('@Ada Lovelace and @ada, see @Emmy (guest).', people), '@[a_2] and @[a-1], see @[g3].');
  assert.equal(writeMentions('mail me@ada or @Adam', people), 'mail me@ada or @Adam');
  assert.equal(writeMentions('@lovelace?', people), '@[a_2]?');
  const twins = [
    { id: 'x', name: 'Wei Chen' },
    { id: 'y', name: 'Wei Chen' },
  ];
  assert.equal(writeMentions('@Wei Chen then @Wei Chen', twins, ['y', 'x']), '@[y] then @[x]');
  assert.equal(writeMentions('@everyone', []), '@everyone');
});

test('a stored message comes apart into text and people', () => {
  assert.deepEqual(splitMentions('Hi @[a-1], ok?'), ['Hi ', { id: 'a-1' }, ', ok?']);
  assert.deepEqual(splitMentions('plain'), ['plain']);
  assert.deepEqual(mentionedIn('@[a-1] @[g3] @[a-1]'), ['a-1', 'g3']);
  assert.equal(
    keepMentions('@[a-1] @[nobody]', (id) => id === 'a-1'),
    '@[a-1] @nobody',
  );
  assert.equal(
    readable('@[a-1] and @[gone]', (id) => people.find((p) => p.id === id)?.name),
    '@Ada and @someone',
  );
});

test('the list of people opens at an @ and closes again', () => {
  assert.deepEqual(typedMention('hi @', 4), { from: 3, query: '' });
  assert.deepEqual(typedMention('hi @Ada Lo', 10), { from: 3, query: 'Ada Lo' });
  assert.equal(typedMention('me@ad', 5), null);
  assert.equal(typedMention('@ada\nnext', 9), null);
  assert.equal(typedMention('no at', 5), null);
  assert.equal(typedMention('hi @ there', 10), null);
  assert.deepEqual(
    findPeople('love', people).map((p) => p.id),
    ['a_2'],
  );
  assert.deepEqual(
    findPeople('', people).map((p) => p.id),
    ['a-1', 'a_2', 'g3'],
  );
  assert.deepEqual(findPeople('zz', people), []);
});
