/** The walk through a text is made from the one before it. It has to be the same as a new one. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { isSign, valueOf, walkOf } from '../shared/walk.js';
import { applyPlain, applyTracked, listChanges, settle } from '../shared/tracking.js';
import { mend } from '../shared/letters.js';
import { Undo } from '../shared/undo.js';
import { seeded, textOf } from './together.js';

/** What a walk should be, without a look at the last one. */
function check(doc: Y.Doc, why: string) {
  const w = walkOf(doc);
  const [items, ranks, starts, signs, marks]: [Y.Item[], number[], number[], number[], unknown[]] = [[], [], [], [], []];
  let [rank, length] = [0, 0];
  for (let item = doc.getText('content')._start; item; item = item.right) {
    items.push(item);
    ranks.push(rank);
    starts.push(length);
    if (isSign(item)) (signs.push(rank), marks.push(valueOf(item)));
    else if (!item.deleted && item.countable) length += item.length;
    rank += item.length;
  }
  assert.equal(w.items.length, items.length, why);
  assert.ok(
    items.every((x, i) => w.items[i] === x && w.lineOf(x) === i),
    why,
  );
  assert.deepEqual([w.ranks, w.starts, w.signs, w.marks, w.length], [ranks, starts, signs, marks, length], why);
}

test('after each of many changes the walk is what a new one would be', () => {
  let followed = 0;
  for (let r = 1; r <= Number(process.env.RUNS ?? 150); r++) {
    const rnd = seeded(r * 7919 + 1);
    const docs = [5, 900].map((id) => Object.assign(new Y.Doc(), { clientID: id }));
    docs[0].getText('content').insert(0, 'The effect is not significant here and nobody disagrees.\n'.repeat(1 + (r % 4)));
    const undos = docs.map((d) => new Undo(d, { captureTimeout: rnd(2) ? 0 : 500, trackedOrigins: new Set(['me']) }));
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    let why = '';
    // With another change waiting nobody asks for it. See `Letters.of`.
    for (const d of docs) d.on('afterTransaction', () => d._transactionCleanups.length > 1 || check(d, `${why}, before Yjs is done`));
    for (let k = 0; k < 40; k++) {
      const i = rnd(2);
      const d = docs[i];
      const [n, what, name] = [textOf(d).length, rnd(9), `u${i}`];
      const from = rnd(n + 1);
      const edit = [{ from, to: Math.min(n, from + rnd(6)), insert: rnd(3) ? 'xy'.slice(rnd(2)) : '' }];
      why = `run ${r}, step ${k}, ${what}`;
      const was = walkOf(d).items;
      if (what < 3) d.transact(() => applyTracked(d, edit, { id: name, name }), 'me');
      else if (what < 5) d.transact(() => applyPlain(d, edit, true), 'me');
      else if (what === 5) undos[i][rnd(3) ? 'undo' : 'redo']();
      else if (what === 6) {
        const c = listChanges(d)[rnd(4)];
        if (c) d.transact(() => settle(d, c.ids, !!rnd(2)), 'me');
      } else if (what === 7) {
        // One end after the other, as Yjs does it by itself.
        d.transact(() => {
          d.getText('content').insert(from, 'q');
          d.getText('content').delete(0, Math.min(3, n));
        });
      } else {
        const other = docs[1 - i];
        Y.applyUpdate(d, Y.encodeStateAsUpdate(other, Y.encodeStateVector(d)), 'net');
        mend(d, 'here');
      }
      if (walkOf(d).items !== was) followed++;
      check(d, why);
    }
    undos.forEach((u) => u.destroy());
    docs.forEach((d) => d.destroy());
  }
  assert.ok(followed > 1000, `${followed} walks`);
});
