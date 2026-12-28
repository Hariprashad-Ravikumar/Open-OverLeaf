import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { applyPlain, applyTracked, listChanges, readRuns, settle, viewWithout, deletionMap, type Edit } from '../shared/tracking.js';

const ada = { id: 'a', name: 'Ada' };
const bob = { id: 'b', name: 'Bob' };
const make = (s: string) => {
  const d = new Y.Doc();
  d.getText('content').insert(0, s);
  return d;
};
const text = (d: Y.Doc) => d.getText('content').toString();
const at = (from: number, to: number, insert = ''): Edit[] => [{ from, to, insert }];

test('a suggested replacement can be accepted or rejected', () => {
  for (const accept of [true, false]) {
    const d = make('The cat sat.');
    applyTracked(d, at(4, 7, 'dog'), ada);
    assert.equal(text(d), 'The dog sat.');
    const [c, ...rest] = listChanges(d);
    assert.equal(rest.length, 0);
    assert.deepEqual([c.kind, c.deleted, c.inserted], ['replace', 'cat', 'dog']);
    settle(d, c.ids, accept);
    assert.equal(text(d), accept ? 'The dog sat.' : 'The cat sat.');
    assert.equal(listChanges(d).length, 0);
  }
});

test('typing and backspacing letter by letter makes one change each', () => {
  const d = make('hello world');
  for (let i = 11; i > 6; i--) applyTracked(d, at(i - 1, i), ada);
  for (const [i, ch] of [...'there'].entries()) applyTracked(d, at(6 + i, 6 + i, ch), ada);
  const list = listChanges(d);
  assert.equal(list.length, 1);
  assert.equal(list[0].deleted, 'world');
  assert.equal(list[0].inserted, 'there');
  // Removing your own suggested text leaves no trace of it.
  applyTracked(d, at(6, 11), ada);
  assert.equal(listChanges(d)[0].kind, 'delete');
  settle(d, null, false);
  assert.equal(text(d), 'hello world');
});

test('text typed next to a suggestion without tracking is not part of it', () => {
  const d = make('ab');
  applyTracked(d, at(1, 1, 'XX'), ada);
  applyPlain(d, at(3, 3, 'y'), true);
  applyPlain(d, at(1, 1, 'z'), true);
  assert.equal(text(d), 'azXXyb');
  assert.equal(listChanges(d)[0].inserted, 'XX');
  settle(d, null, false);
  assert.equal(text(d), 'azyb');
});

test('one person deleting text another suggested keeps both decisions open', () => {
  const d = make('start end');
  applyTracked(d, at(6, 6, 'middle '), ada);
  applyTracked(d, at(6, 13), bob);
  assert.equal(text(d), 'start end');
  const del = listChanges(d).find((c) => c.kind === 'delete')!;
  settle(d, del.ids, false);
  assert.equal(text(d), 'start middle end');
  assert.equal(listChanges(d)[0].user, 'a');
  settle(d, null, false);
  assert.equal(text(d), 'start end');
});

test('suggestions made at the same time in two places merge', () => {
  const d1 = make('one two three');
  const d2 = new Y.Doc();
  Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
  applyTracked(d1, at(4, 7, '2'), ada);
  applyTracked(d2, at(0, 3, '1'), bob);
  applyTracked(d2, at(d2.getText('content').length, d2.getText('content').length, '!'), bob);
  Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
  Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2));
  assert.equal(text(d1), '1 2 three!');
  assert.equal(text(d2), text(d1));
  assert.deepEqual(listChanges(d1), listChanges(d2));
  settle(d1, null, false);
  assert.equal(text(d1), 'one two three');
});

test('undo takes back a tracked deletion together with its record', () => {
  const d = make('keep this text');
  const um = new Y.UndoManager([d.getText('content'), deletionMap(d)], { trackedOrigins: new Set(['me']), captureTimeout: 0 });
  d.transact(() => applyTracked(d, at(5, 10), ada), 'me');
  assert.equal(listChanges(d).length, 1);
  um.undo();
  assert.equal(text(d), 'keep this text');
  assert.equal(listChanges(d).length, 0);
  um.redo();
  assert.equal(text(d), 'keep text');
  assert.equal(listChanges(d)[0].deleted, 'this ');
});

test('random suggestions never change what the text says without them', () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 60; round++) {
    const base = 'Lorem ipsum dolor sit amet, consectetur.';
    const d = make(base);
    if (round % 2) applyTracked(d, at(6, 11, 'IPSUM'), bob);
    const before = viewWithout(d, 'a');
    for (let k = 0; k < 30; k++) {
      const len = d.getText('content').length;
      const from = rnd(len + 1);
      const to = Math.min(len, from + rnd(6));
      applyTracked(d, at(from, to, rnd(2) ? 'xyz'.slice(0, 1 + rnd(3)) : ''), ada);
      assert.equal(viewWithout(d, 'a'), before, `round ${round} step ${k}`);
    }
    settle(
      d,
      [
        ...new Set(
          listChanges(d)
            .filter((c) => c.user === 'a')
            .flatMap((c) => c.ids),
        ),
      ],
      false,
    );
    settle(d, null, false);
    assert.equal(text(d), base);
    assert.equal(readRuns(d).length, 1);
  }
});

test('two people suggesting over each other can always be rolled back', () => {
  let seed = 99;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 60; round++) {
    const base = 'The quick brown fox jumps over the lazy dog.';
    const d = make(base);
    for (let k = 0; k < 24; k++) {
      const who = rnd(2) ? ada : bob;
      const before = viewWithout(d, who.id);
      const len = d.getText('content').length;
      const from = rnd(len + 1);
      applyTracked(d, at(from, Math.min(len, from + rnd(9)), rnd(2) ? 'mn' : ''), who);
      assert.equal(viewWithout(d, who.id), before, `round ${round} step ${k}`);
      // Now and then one suggestion is turned down on its own.
      const list = listChanges(d);
      if (rnd(6) === 0 && list.length) settle(d, list[rnd(list.length)].ids, false);
    }
    settle(d, null, false);
    assert.equal(text(d), base, `round ${round}`);
    assert.equal(listChanges(d).length, 0);
  }
});

test('the reviewer check notices a direct edit, an acceptance and a forged name', () => {
  const d = make('fixed text');
  applyTracked(d, at(0, 0, 'Not '), ada);
  const before = viewWithout(d, 'a');
  const tryOn = (fn: (c: Y.Doc) => void) => {
    const c = new Y.Doc();
    Y.applyUpdate(c, Y.encodeStateAsUpdate(d));
    fn(c);
    return viewWithout(c, 'a') !== before;
  };
  assert.ok(tryOn((c) => c.getText('content').insert(6, 'zz', {})));
  assert.ok(tryOn((c) => settle(c, null, true)));
  assert.ok(tryOn((c) => applyTracked(c, at(8, 9), bob)));
  assert.ok(tryOn((c) => c.getText('content').insertEmbed(0, { x: 1 }, { ins: { id: 'q', u: 'a', n: 'A', t: 1 } })));
  assert.ok(!tryOn((c) => settle(c, null, false)));
});
