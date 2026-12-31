import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { applyTextDiff } from '../shared/textdiff.js';
import { applyPlain, applyTracked, deletionMap, listChanges, readRuns, settle, textBefore, viewWithout } from '../shared/tracking.js';

// Two reviewers who strike and replace words next to each other.

const LINE = 'a b c d e f g h i j k l m n o p \n';
const make = (s: string) => {
  const d = new Y.Doc();
  d.getText('content').insert(0, s);
  return d;
};
const copy = (d: Y.Doc) => {
  const c = new Y.Doc();
  Y.applyUpdate(c, Y.encodeStateAsUpdate(d));
  return c;
};
const text = (d: Y.Doc) => d.getText('content').toString();
const person = (id: string) => ({ id, name: id });

/** Strikes words as a suggestion, and says whether everything else stayed as it was. */
function strike(d: Y.Doc, who: string, words: string, insert = ''): boolean {
  const from = text(d).indexOf(words);
  assert.ok(from >= 0, words);
  return edit(d, who, from, from + words.length, insert);
}
function edit(d: Y.Doc, who: string, from: number, to: number, insert: string): boolean {
  const before = viewWithout(d, who);
  d.transact(() => applyTracked(d, [{ from, to, insert }], person(who)));
  return viewWithout(d, who) === before;
}
const seeded = (seed: number) => (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 9) % n;
/** Up to three words next to each other, somewhere in the text. */
function someWords(d: Y.Doc, rnd: (n: number) => number): { from: number; to: number } | null {
  const words = [...text(d).matchAll(/\S+ ?/g)];
  if (!words.length) return null;
  const i = rnd(words.length);
  const last = words[Math.min(words.length - 1, i + rnd(3))];
  return { from: words[i].index, to: last.index + last[0].length };
}

test('a reviewer can strike words on both sides of what another one struck', () => {
  const d = make('one two three four five six seven eight nine ten eleven twelve\n');
  assert.ok(strike(d, 'bob', 'eight nine ten '));
  assert.ok(strike(d, 'ann', 'seven '));
  assert.ok(strike(d, 'bob', 'four five six '));
  assert.ok(strike(d, 'ann', 'three ', 'few '));
  assert.equal(text(d), 'one two few eleven twelve\n');
  assert.equal(textBefore(d), 'one two three four five six seven eight nine ten eleven twelve\n');
});

test('two reviewers at random in one line: nothing is refused, and the text without them stays the same', () => {
  let refused = 0;
  for (let run = 1; run <= 1500; run++) {
    const rnd = seeded(run * 7919);
    const d = make(LINE);
    for (let k = 0; k < 6; k++) {
      const at = someWords(d, rnd);
      if (!at) break;
      if (!edit(d, `u${rnd(2)}`, at.from, at.to, rnd(2) ? `X${k} ` : '')) refused++;
      assert.equal(textBefore(d), LINE, `run ${run} step ${k}`);
    }
    settle(d, null, false);
    assert.equal(text(d), LINE, `run ${run}`);
    assert.equal(readRuns(d).length, 1);
  }
  assert.equal(refused, 0);
});

test('deciding on one suggestion at a time keeps the words in their order', () => {
  const letters = (s: string) => s.replace(/X\d+|\s/g, '');
  for (let run = 1; run <= 500; run++) {
    const rnd = seeded(run * 104729);
    const d = make(LINE);
    let left = letters(LINE);
    for (let k = 0; k < 12; k++) {
      const at = someWords(d, rnd);
      const list = listChanges(d);
      if (at && (rnd(3) || !list.length)) edit(d, `u${rnd(2)}`, at.from, at.to, rnd(2) ? `X${k} ` : '');
      else if (list.length) {
        const c = list[rnd(list.length)];
        const before = textBefore(d);
        const accept = !!rnd(2);
        settle(d, c.ids, accept);
        if (accept) left = [...left].filter((x) => !letters(c.deleted).includes(x)).join('');
        else assert.equal(textBefore(d), before, `run ${run} step ${k}`);
      }
      assert.equal(letters(textBefore(d)), left, `run ${run} step ${k}`);
      const c = copy(d);
      settle(c, null, false);
      assert.equal(text(c), textBefore(d), `run ${run} step ${k}`);
    }
  }
});

test('a reviewer can take back a strike that touches one of somebody else', () => {
  const d = make(LINE);
  strike(d, 'bob', 'c d ');
  strike(d, 'ann', 'e ', 'X ');
  const before = viewWithout(d, 'bob');
  const own = listChanges(d).find((c) => c.user === 'bob')!;
  settle(d, own.ids, false);
  assert.equal(viewWithout(d, 'bob'), before);
  assert.equal(textBefore(d), LINE);
});

test('strikes made at the same time by two people always come to an end', () => {
  for (let run = 1; run <= 1000; run++) {
    const rnd = seeded(run);
    const docs = [make(LINE)];
    docs.push(copy(docs[0]));
    const meet = () => {
      const [a, b] = docs.map((d) => Y.encodeStateAsUpdate(d));
      Y.applyUpdate(docs[0], b);
      Y.applyUpdate(docs[1], a);
    };
    for (let k = 0; k < 8; k++) {
      const who = rnd(2);
      const at = someWords(docs[who], rnd);
      if (!rnd(3)) meet();
      else if (at) edit(docs[who], `u${who}`, at.from, at.to, '');
    }
    meet();
    for (const who of ['u0', 'u1']) assert.equal(viewWithout(docs[0], who), viewWithout(docs[1], who));
    const c = copy(docs[0]);
    settle(c, null, false);
    assert.equal(text(c), textBefore(docs[1]), `run ${run}`);
  }
});

test('what is no suggestion of their own still shows, also beside their own strikes', () => {
  const d = make(LINE);
  strike(d, 'bob', 'h i ');
  strike(d, 'ann', 'g ');
  strike(d, 'bob', 'e f ');
  const before = viewWithout(d, 'bob');
  const shows = (change: (c: Y.Doc) => void) => {
    const c = copy(d);
    change(c);
    return viewWithout(c, 'bob') !== before;
  };
  const anns = (c: Y.Doc) => [...deletionMap(c).entries()].find(([, x]) => x.u === 'ann')!;
  const pinAt = (c: Y.Doc, index: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(c.getText('content'), index, -1));
  assert.ok(!shows(() => {}));
  assert.ok(shows((c) => c.getText('content').delete(8, 2)));
  assert.ok(shows((c) => c.getText('content').insert(8, 'z', {})));
  assert.ok(shows((c) => deletionMap(c).delete(anns(c)[0])));
  assert.ok(shows((c) => deletionMap(c).set(anns(c)[0], { ...anns(c)[1], runs: [{ s: 'q ' }] })));
  assert.ok(shows((c) => deletionMap(c).set(anns(c)[0], { ...anns(c)[1], n: 'Someone' })));
  // Moved to another place, by its letters, or by its pin where it doesn't name them.
  assert.ok(
    shows((c) => {
      for (const [id, x] of [...deletionMap(c).entries()]) deletionMap(c).set(id, { ...x, runs: x.runs.map(({ at: _at, ...r }) => r) });
      for (const [id, x] of [...deletionMap(c).entries()]) deletionMap(c).set(id, { ...x, inner: x.inner?.filter(([k]) => k !== anns(c)[0]) });
      deletionMap(c).set(anns(c)[0], { ...anns(c)[1], pos: pinAt(c, 2) });
    }),
  );
  assert.ok(
    shows((c) => {
      const [id, x] = anns(c);
      const [[client, clock, n]] = x.runs[0].at!;
      deletionMap(c).set(id, { ...x, runs: [{ ...x.runs[0], at: [[client, clock - 2, n]] }] });
    }),
  );
  assert.ok(shows((c) => settle(c, [anns(c)[0]], true)));
  assert.ok(shows((c) => settle(c, [anns(c)[0]], false)));
});

test('undoing a replacement leaves the one behind it as it was', () => {
  const d = make(LINE);
  const e = copy(d);
  const both = () => (Y.applyUpdate(d, Y.encodeStateAsUpdate(e)), Y.applyUpdate(e, Y.encodeStateAsUpdate(d)));
  const undo = new Y.UndoManager([d.getText('content'), deletionMap(d)], { trackedOrigins: new Set(['me']) });
  d.transact(() => strike(d, 'bob', 'f g ', 'X '), 'me');
  both();
  strike(e, 'ann', 'h i ', 'Y ');
  both();
  undo.undo();
  both();
  assert.equal(text(d), 'a b c d e f g Y j k l m n o p \n');
  // The words behind it are not part of the suggestion.
  assert.deepEqual(
    listChanges(e).map((c) => [c.user, c.deleted, c.inserted]),
    [['ann', 'h i ', 'Y ']],
  );
  settle(e, null, false);
  assert.equal(text(e), LINE);
});

test('taking out words right behind a suggestion of someone else leaves the rest of the file alone', () => {
  const start = make(LINE);
  for (const [i, c] of [...'new '].entries()) applyTracked(start, [{ from: 6 + i, to: 6 + i, insert: c }], person('bob'));
  const ways: ((d: Y.Doc) => void)[] = [
    (d) => applyPlain(d, [{ from: 10, to: 12, insert: '' }], true),
    (d) => applyTracked(d, [{ from: 10, to: 12, insert: '' }], person('ann')),
    (d) => applyTextDiff(d.getText('content'), text(d), text(d).replace('d ', '')),
  ];
  for (const way of ways) {
    // As it arrives at someone else.
    const d = copy(start);
    way(d);
    assert.equal(text(d), 'a b c new e f g h i j k l m n o p \n');
    assert.deepEqual(
      readRuns(d).map((r) => [r.s, r.ins?.u]),
      [['a b c ', undefined], ['new ', 'bob'], ['e f g h i j k l m n o p \n', undefined]], // prettier-ignore
    );
  }
});
