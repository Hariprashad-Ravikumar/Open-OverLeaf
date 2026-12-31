/**
 * A reviewer who writes whatever they like, struct by struct, while somebody else works without a connection. Beside it goes
 * a twin of the same document where the reviewer never was. Once all of theirs is rejected, both have to be the same: the
 * paper, what an undo brings back, and the words that a comment is on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { Owners, Trial } from '../server/src/reviewer.js';
import { anchorAt, readAnchor } from '../shared/anchor.js';
import { mend } from '../shared/letters.js';
import { applyPlain, applyTracked, deletionMap, listChanges, settle, textBefore } from '../shared/tracking.js';
import { Undo } from '../shared/undo.js';
import { seeded, textOf } from './together.js';

const RUNS = Number(process.env.RUNS ?? 4000);
const FIRST = Number(process.env.FIRST ?? 1);
const LINE = 'a b c d e f g h i j \n';
const eve = { id: 'eve', name: 'Eve' };
const NUMBERS = [3, 2_000_000_000];

class Side {
  hub = Object.assign(new Y.Doc(), { clientID: 1 });
  ada = Object.assign(new Y.Doc(), { clientID: 5000 });
  undo: Undo;
  out: Uint8Array[] = [];
  owners = new Owners();
  trial = new Trial(this.hub, this.owners);
  constructor() {
    this.hub.getText('content').insert(0, LINE);
    this.hub.on('update', (u: Uint8Array) => this.trial.hear(u));
    Y.applyUpdate(this.ada, Y.encodeStateAsUpdate(this.hub), 'net');
    this.owners.claim([5000], 'ada');
    this.undo = new Undo(this.ada, { captureTimeout: 0, trackedOrigins: new Set(['me']) });
    this.ada.on('update', (u: Uint8Array, origin: unknown) => origin !== 'net' && this.out.push(u));
  }
  meet() {
    for (const u of this.out.splice(0)) Y.applyUpdate(this.hub, u);
    mend(this.hub, 'server');
    Y.applyUpdate(this.ada, Y.encodeStateAsUpdate(this.hub, Y.encodeStateVector(this.ada)), 'net');
    assert.equal(textOf(this.ada), textOf(this.hub));
  }
  do = (fn: (d: Y.Doc) => void) => this.ada.transact(() => fn(this.ada), 'me');
  end() {
    this.trial.destroy();
    this.undo.destroy();
    this.hub.destroy();
    this.ada.destroy();
  }
}

/** One update with anything in it. */
function attack(hub: Y.Doc, rnd: (n: number) => number, log: string[]): Uint8Array {
  const d = new Y.Doc();
  Y.applyUpdate(d, Y.encodeStateAsUpdate(hub));
  const t = d.getText('content');
  const map = deletionMap(d) as unknown as Y.Map<unknown>;
  d.clientID = rnd(30) ? NUMBERS[rnd(2)] : [1, 5000, 7][rnd(3)];
  const had = Y.encodeStateVector(d);
  const clients = [...hub.store.clients.keys()];
  const id = () => {
    const c = rnd(4) ? clients[rnd(clients.length)] : NUMBERS[rnd(2)];
    // Now and then one that nobody has written yet.
    return Y.createID(c, rnd(Math.max(1, Y.getState(d.store, c) + (rnd(5) ? 0 : 6))));
  };
  const stretch = () => {
    const { client, clock } = id();
    return [client, clock, 1 + rnd(4)];
  };
  const ids = [...listChanges(hub).flatMap((c) => c.ids), 'q', 'e1'];
  const mark = () =>
    rnd(5) ? { id: ids[rnd(ids.length)], u: rnd(3) ? 'eve' : 'bob', n: 'Eve', t: 1, ...(!rnd(8) && { x: 1 }) } : [null, 5, 'x', { id: 'q' }][rnd(4)];
  const words = () => ['X ', 'a ', 'not ', 'x', '\r\n', 'b c '][rnd(6)];
  const letters = new Map<string, string>();
  for (let i = hub.getText('content')._start; i; i = i.right)
    if (i.content instanceof Y.ContentString) for (let k = 0; k < i.length; k++) letters.set(`${i.id.client},${i.id.clock + k}`, i.content.str[k]);
  const read = ([c, k, n]: number[]) => Array.from({ length: n }, (_, i) => letters.get(`${c},${k + i}`) ?? '?').join('');
  const keys = () => [...map.keys()];
  d.transact((tr) => {
    for (let k = 0; k <= rnd(4); k++) {
      const n = textOf(d).length;
      const from = rnd(n + 1);
      const to = Math.min(n, from + rnd(6));
      const what = rnd(17);
      log.push(String(what));
      if (what < 3) applyTracked(d, [{ from, to, insert: rnd(2) ? words().replace('\r', '') : '' }], eve);
      else if (what === 3) {
        const own = listChanges(d).filter((c) => c.user === 'eve' || !rnd(6));
        if (own.length) settle(d, own[rnd(own.length)].ids, !rnd(4));
      } else if (what === 4 || what === 5) {
        const at = stretch();
        map.set(['e1', 'e2', 'e1~x', ...keys()][rnd(3 + map.size)], {
          id: ids[rnd(ids.length)],
          u: rnd(8) ? 'eve' : 'bob',
          n: 'Eve',
          t: 1,
          pos: null,
          runs: [{ s: rnd(4) ? read(at) : words(), ...(rnd(6) && { at: [at] }), ...(!rnd(3) && { ins: mark() }) }],
        });
      } else if (what === 6) t.delete(Math.min(from, n - 1), 1);
      else if (what === 7) t.insert(from, words(), rnd(2) ? { ins: mark() } : {});
      else if (what === 8 && from < to) t.format(from, to - from, rnd(4) ? { ins: mark() as object } : { bold: true });
      else if (what === 9) map.set(`left-${rnd(3)}`, { left: [{ at: stretch(), s: words(), ...(rnd(2) && { ins: mark() }) }] });
      else if (what === 10) map.set(`again-${rnd(3)}`, { was: [[...stretch(), ...stretch().slice(0, 2)]] });
      else if (what === 11) map.set(`${['yes', 'took'][rnd(2)]}-${rnd(3)}`, { yes: [stretch()], took: [stretch()] });
      else if (what === 12 && map.size)
        rnd(2) ? map.delete(keys()[rnd(map.size)]) : map.set(keys()[rnd(map.size)], [{ was: [] }, { runs: [] }, 5, new Y.Map()][rnd(4)]);
      else if (what === 13) {
        // The same words again, wherever.
        const s = textOf(d).slice(from, to);
        t.delete(from, to - from);
        t.insert(rnd(textOf(d).length + 1), s, {});
      } else {
        // A thing of any kind, that says it was put between any two others.
        const [left, right] = [rnd(9) ? id() : null, rnd(4) ? id() : null];
        const content = [
          () => new Y.ContentString(words()),
          () => new Y.ContentFormat('ins', mark() as never),
          () => new Y.ContentFormat('ins', null as never),
          () => new Y.ContentFormat(['bold', 'ins'][rnd(2)], { id: 'q', u: 'eve', n: 'Eve', t: 1 } as never),
          () => new Y.ContentEmbed({ a: 1 }),
          () => new Y.ContentDeleted(1 + rnd(3)),
        ][rnd(6)]();
        const known = (x: Y.ID | null) => (x && x.clock < Y.getState(d.store, x.client) ? x : null);
        const own = Y.createID(d.clientID, Y.getState(d.store, d.clientID));
        const item = new Y.Item(own, null, known(left), null, known(right), rnd(12) ? t : d.getText('other'), rnd(12) ? null : 'key', content);
        item.getMissing(tr, d.store);
        item.integrate(tr, 0);
      }
    }
  });
  const u = Y.encodeStateAsUpdate(d, had);
  d.destroy();
  return u;
}

test(`${RUNS} times anything that a reviewer can write: with theirs rejected, the paper is what it would be without them`, async () => {
  let [sent, taken, refused] = [0, 0, 0];
  const error = console.error;
  console.error = () => {};
  try {
    for (let r = FIRST; r < FIRST + RUNS; r++) {
      if (r % 50 === 0) await new Promise((done) => setImmediate(done));
      const rnd = seeded(r * 7919 + 11);
      const [w, twin] = [new Side(), new Side()];
      const both = (fn: (s: Side) => void) => [w, twin].forEach(fn);
      const log: string[] = [];
      let typed = 0;
      /** Something that Ada does. The texts are the same up to here. */
      const step = (kinds = [0, 1, 2, 3, 4, 5], which = /\S+ /g) => {
        const words = [...textOf(twin.ada).matchAll(which)];
        const what = kinds[rnd(kinds.length)];
        if (!words.length) return;
        const { index, 0: word } = words[rnd(words.length)];
        const insert = `A${typed++} `;
        log.push(`Ada ${what} ${word}${insert}`);
        if (what === 0) both((s) => s.do((d) => applyPlain(d, [{ from: index, to: index + word.length, insert: '' }], true)));
        else if (what === 1) both((s) => s.do((d) => applyPlain(d, [{ from: index, to: index, insert }], true)));
        else if (what < 4)
          both((s) => s.do((d) => applyTracked(d, [{ from: index, to: index + word.length, insert: what === 2 ? insert : '' }], { id: 'bob', name: 'Bob' })));
        else if (what === 4) both((s) => s.undo.undo());
        else {
          const list = listChanges(twin.ada);
          const k = rnd(list.length || 1);
          const yes = !!rnd(2);
          if (list.length) both((s) => s.do((d) => settle(d, listChanges(d)[k].ids, yes)));
        }
      };
      for (let k = rnd(5); k > 0; k--) step();
      both((s) => s.meet());
      const at = rnd(textOf(twin.hub).length - 1);
      const anchors = [w, twin].map((s) => anchorAt(s.hub, at, at + 1));
      const alone = !rnd(2);
      // Not there yet when Eve writes.
      // A word that she deletes would come back if Eve struck it and took that back meanwhile, as with anybody else.
      if (!alone) step([1, 2, 3], /[a-j] /g);
      let some = false;
      const [shown, paper] = [textBefore(w.hub), textOf(w.hub)];
      for (let k = rnd(4); k >= 0; k--) {
        log.push('Eve');
        const next = w.trial.take(attack(w.hub, rnd, log), 'eve');
        sent++;
        if (!next) {
          refused++;
          continue;
        }
        taken++;
        some = true;
        Y.applyUpdate(w.hub, next);
        mend(w.hub, 'server');
        const why = `run ${r}: ${log.join('; ')}`;
        assert.equal(textBefore(w.hub), shown, why);
        assert.ok(!textOf(w.hub).includes('\r'), why);
        for (const c of listChanges(w.hub)) if (c.user !== 'eve') assert.equal(c.user, 'bob', why);
      }
      if (some) {
        const why = `run ${r}: ${log.join('; ')}`;
        both((s) => s.meet());
        const reject = () => {
          const own = listChanges(w.hub).filter((c) => c.user === 'eve');
          w.hub.transact(() =>
            settle(
              w.hub,
              own.flatMap((c) => c.ids),
              false,
            ),
          );
          w.meet();
        };
        reject();
        if (alone) assert.equal(textOf(w.hub), paper, why);
        const letters = (s: string) => (alone ? s : [...s].sort().join(''));
        const first = (s: string): string => {
          const less = s.replace(/A\d+ /g, '');
          return less === s ? s : first(less);
        };
        const same = (when: string) => {
          const [a, b] = [textOf(w.hub), textOf(twin.hub)];
          assert.equal(letters(a), letters(b), `${when}, ${why}`);
          assert.equal(first(a), first(b), `${when}, ${why}`);
          const [x, y] = [w, twin].map((s, i) => {
            const p = readAnchor(s.hub, anchors[i])!;
            return textOf(s.hub).slice(p.from, p.to);
          });
          assert.equal(x, y, `the comment ${when}, ${why}`);
        };
        same('after theirs is rejected');
        for (let k = 0; k < 6; k++) {
          both((s) => (s.undo.undo(), s.meet()));
          same(`after undo ${k + 1}`);
        }
      }
      both((s) => s.end());
    }
  } finally {
    console.error = error;
  }
  if (process.env.SAY) console.log({ sent, taken, refused });
  assert.ok(taken * 12 > sent, `${taken} of ${sent} got in`);
});
