/** Two people who strike, suggest, undo and decide in the same words at the same time. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Y from 'yjs';
import { Letters, mend } from '../shared/letters.js';
import { applyTracked, deletionMap, listChanges, settle, textBefore, viewWithout } from '../shared/tracking.js';
import { adopt } from '../shared/adopt.js';
import { Undo } from '../shared/undo.js';

const LINE = 'a b c d e f g h i j k l m n o p \n';
const text = (d: Y.Doc) => d.getText('content').toString();
const seeded = (seed: number) => (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 9) % n;
/** The words of the line that are still known, in the text or struck, whatever mark they have. */
const known = (d: Y.Doc) => {
  const l = new Letters(d);
  return [...l.text(), ...l.gone.filter((g) => !g.live.length)]
    .sort((a, b) => a.rank - b.rank)
    .map((p) => p.s)
    .join('')
    .replace(/X\d+ /g, '');
};

function two(line = LINE) {
  const base = new Y.Doc();
  base.clientID = 1;
  base.getText('content').insert(0, line);
  const docs = [10, 11].map((id) => {
    const d = new Y.Doc();
    d.clientID = id;
    Y.applyUpdate(d, Y.encodeStateAsUpdate(base), 'kept');
    return d;
  });
  const undo = docs.map((d) => new Undo(d, { captureTimeout: 0, trackedOrigins: new Set(['me']) }));
  const swap = () => {
    const now = docs.map((d) => Y.encodeStateAsUpdate(d));
    Y.applyUpdate(docs[0], now[1], 'kept');
    Y.applyUpdate(docs[1], now[0], 'kept');
  };
  const meet = () => {
    for (let i = 0; i < 3; i++) {
      swap();
      for (const d of docs) mend(d, 'kept');
    }
    assert.equal(text(docs[0]), text(docs[1]));
  };
  const strike = (who: number, words: string, insert = '') => {
    const from = text(docs[who]).indexOf(words);
    assert.ok(from >= 0, words);
    docs[who].transact(() => applyTracked(docs[who], [{ from, to: from + words.length, insert }], { id: `u${who}`, name: `u${who}` }), 'me');
  };
  const decide = (who: number, whose: number, accept: boolean) => {
    const ids = listChanges(docs[who]).flatMap((c) => (c.user === `u${whose}` ? c.ids : []));
    docs[who].transact(() => settle(docs[who], ids, accept), 'me');
  };
  return { docs, undo, meet, strike, decide };
}

test('two people strike the same words at once: rejected, they are back once', () => {
  const { docs, meet, strike, decide } = two();
  strike(0, 'c d e ');
  strike(1, 'd e f ', 'X1 ');
  meet();
  assert.equal(textBefore(docs[0]), LINE);
  decide(0, 0, false);
  // What the other one struck stays struck.
  assert.equal(text(docs[0]), 'a b c X1 g h i j k l m n o p \n');
  decide(0, 1, false);
  meet();
  assert.equal(text(docs[1]), LINE);
});

test('two people reject the same strike at once: the words are back once', () => {
  const { docs, meet, strike, decide } = two();
  strike(0, 'c d e ');
  meet();
  decide(0, 0, false);
  decide(1, 0, false);
  meet();
  assert.equal(text(docs[0]), LINE);
  assert.equal(textBefore(docs[0]), LINE);
});

test('one takes a strike back while the other rejects it or strikes the same words', () => {
  const { docs, undo, meet, strike, decide } = two();
  strike(0, 'c d ');
  meet();
  undo[0].undo();
  decide(1, 0, false);
  meet();
  assert.equal(text(docs[0]), LINE);
  strike(0, 'g h ');
  strike(1, 'h i ');
  meet();
  undo[0].undo();
  meet();
  assert.equal(text(docs[1]), 'a b c d e f g j k l m n o p \n');
  undo[1].undo();
  meet();
  assert.equal(text(docs[1]), LINE);
});

test('two people give back the same words at once, each while the other still has them struck', () => {
  for (const way of ['undo', 'reject']) {
    const { docs, undo, meet, strike, decide } = two();
    strike(0, 'c d e ');
    strike(1, 'd e f ');
    meet();
    for (const who of [0, 1]) way === 'undo' ? undo[who].undo() : decide(who, who, false);
    meet();
    assert.equal(text(docs[0]), LINE, way);
    // Deleted after that, they stay away.
    docs[0].transact(() => docs[0].getText('content').delete(4, 8), 'me');
    meet();
    assert.equal(text(docs[1]), LINE.replace('c d e f ', ''), way);
  }
  const { docs, meet, strike, decide } = two();
  strike(0, 'c d ');
  strike(1, 'c d ');
  meet();
  decide(0, 0, false);
  decide(1, 1, true);
  meet();
  assert.equal(text(docs[0]), LINE.replace('c d ', ''), 'one of them was accepted');
});

test('an undo brings nothing back that somebody else has accepted, and always what was simply deleted', () => {
  const { docs, undo, meet, strike, decide } = two();
  strike(0, 'c d ');
  meet();
  decide(1, 0, true);
  meet();
  undo[0].undo();
  meet();
  assert.equal(text(docs[0]), 'a b e f g h i j k l m n o p \n');
  docs[0].transact(() => docs[0].getText('content').delete(0, 2), 'me');
  undo[0].undo();
  assert.equal(text(docs[0]), 'a b e f g h i j k l m n o p \n');
});

test('accepting can be undone and done again, and the marks beside it stay as they are', () => {
  const { docs, undo, strike, decide, meet } = two();
  strike(0, 'c d ', 'X1 ');
  strike(1, 'f g ', 'X2 ');
  meet();
  const list = () => listChanges(docs[0]).map((c) => [c.user, c.deleted, c.inserted]);
  const all = list();
  decide(0, 1, true);
  const left = list();
  assert.deepEqual(left, [['u0', 'c d ', 'X1 ']]);
  undo[0].undo();
  assert.deepEqual(list(), all);
  undo[0].redo();
  assert.deepEqual(list(), left);
  undo[0].undo();
  meet();
  settle(docs[1], null, false);
  assert.equal(text(docs[1]), LINE);
});

for (const [name, late, undos] of [
  ['always connected', 1, false],
  ['always connected, with undo', 1, true],
  ['now and then connected', 4, false],
  ['now and then connected, with undo', 4, true],
] as const)
  test(`1000 runs in one short line, ${name}: every word is there once and in its place`, () => {
    for (let r = 1; r <= Number(process.env.RUNS ?? 1000); r++) {
      const rnd = seeded(r * 7919);
      const { docs, undo, meet } = two();
      for (let k = 0; k < 14; k++) {
        const w = rnd(2);
        const d = docs[w];
        const what = undos ? rnd(5) : 9;
        const words = [...text(d).matchAll(/\S+ ?/g)];
        if (what === 0) undo[w].undo();
        else if (what === 1) undo[w].redo();
        else if (words.length) {
          const i = rnd(words.length);
          const last = words[Math.min(words.length - 1, i + rnd(3))];
          const edit = { from: words[i].index, to: last.index + last[0].length, insert: rnd(2) ? `X${k} ` : '' };
          d.transact(() => applyTracked(d, [edit], { id: `u${w}`, name: `u${w}` }), 'me');
        }
        if (!rnd(late)) meet();
      }
      meet();
      for (const d of docs) assert.equal(known(d), LINE, `run ${r}`);
      assert.equal(textBefore(docs[0]), LINE, `run ${r}: no mark on another word`);
      const all = textBefore(docs[1]);
      settle(docs[1], null, false);
      assert.equal(text(docs[1]), all, `run ${r}`);
    }
  });

test('suggestions that 0.2.1 saved get letters, and go on as before, also beside new ones', () => {
  const saved: [string, string][] = JSON.parse(fs.readFileSync(new URL('./fixtures/suggestions-0.2.1.json', import.meta.url), 'utf8'));
  for (const [i, [paper, state]] of saved.entries())
    for (let r = 1; r <= 10; r++) {
      const rnd = seeded((i * 10 + r) * 104729);
      const d = new Y.Doc();
      Y.applyUpdate(d, Buffer.from(state, 'base64'));
      const list = () =>
        listChanges(d)
          .map((c) => [c.user, c.deleted, c.inserted].join('|'))
          .sort();
      const was = list();
      assert.ok(was.length > 1);
      assert.equal(textBefore(d), LINE, 'read as it is');
      if (r % 2) {
        assert.ok(adopt(d));
        assert.ok(!adopt(d), 'once is enough');
        assert.deepEqual(list(), was);
      }
      assert.equal(text(d), paper);
      for (let k = 0; k < 6; k++) {
        const words = [...text(d).matchAll(/\S+ ?/g)];
        const changes = listChanges(d);
        if (words.length && rnd(2)) {
          const at = words[rnd(words.length)];
          const who = `u${rnd(3)}`;
          applyTracked(d, [{ from: at.index, to: at.index + at[0].length, insert: rnd(2) ? `X${k}n ` : '' }], { id: who, name: who });
        } else if (changes.length) settle(d, changes[rnd(changes.length)].ids, false);
        assert.equal(textBefore(d), LINE, `document ${i}, run ${r}, step ${k}`);
      }
      settle(d, null, false);
      assert.equal(text(d), LINE);
    }
});

test('nobody can say of somebody else’s words that they are there twice', () => {
  const { docs } = two();
  const [d] = docs;
  const before = viewWithout(d, 'u0');
  deletionMap(d).set('again-x', { was: [[1, 4, 2, 1, 8]] } as never);
  assert.notEqual(viewWithout(d, 'u0'), before);
  for (const was of [null, 5, [null], [[1]], [['a', 1, 1, 1, 1]], [[1, -1, 1, 1, 1]], [[99, 5, 1e9, 98, 5]]]) deletionMap(d).set('again-y', { was } as never);
  mend(d, 'x');
  listChanges(d);
});
