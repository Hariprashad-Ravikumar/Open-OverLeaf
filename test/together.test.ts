/** Several people suggest, accept, reject, undo and type in one line, with and without a server. A simple model says what should come out. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listChanges } from '../shared/tracking.js';
import { apart, expected, look, Model, seeded, Table, textOf, type Step } from './together.js';

const RUNS = Number(process.env.RUNS ?? 400);
const TABLES = [
  ['server', ['editor', 'editor']],
  ['server', ['editor', 'reviewer']],
  ['server', ['editor', 'reviewer', 'reviewer']],
  ['relay', ['editor', 'editor']],
  ['relay', ['editor', 'editor', 'editor']],
] as const;
const say = ([mode, roles]: (typeof TABLES)[number]) => `${mode === 'server' ? 'on a server' : 'without a server'}, ${roles.join(', ')}`;

for (const table of TABLES)
  test(`${RUNS} times 16 steps, everybody connected, ${say(table)}: the words are what the model says after each step`, () => {
    const [mode, roles] = table;
    let undone = 0;
    for (let r = 1; r <= RUNS; r++) {
      const rnd = seeded(r * 7919);
      const [t, m] = [new Table(mode, [...roles]), new Model(roles.length)];
      const steps: Step[] = [];
      for (let k = 0; k < 16; k++) {
        const s = t.choose(rnd(roles.length), k, rnd);
        steps.push(s);
        const did = t.act(s);
        const why = `run ${r}: ${JSON.stringify(steps)}`;
        assert.equal(did, m.act(s), why);
        if (did && s.do === 'undo') undone++;
        t.meet();
        assert.equal(t.refused, 0, why);
        assert.deepEqual(look(t.hub), expected(m), why);
      }
    }
    assert.ok(undone > RUNS, `${undone} undos`);
  });

for (const table of TABLES)
  test(`${2 * RUNS} times up to 14 steps, now and then connected, ${say(table)}: no word is lost, twice, moved or marked as another’s`, () => {
    const [mode, roles] = table;
    let refused = 0;
    for (let r = 1; r <= 2 * RUNS; r++) {
      const t = new Table(mode, [...roles]);
      const log: string[] = [];
      try {
        apart(t, r, { steps: r % 2 ? 14 : 6, late: 2 + (r % 5) }, log);
      } catch (e) {
        throw new Error(`run ${r}: ${(e as Error).message}\n${log.join('\n')}`);
      }
      refused += t.refused;
    }
    // Words that two people brought back apart from each other can still be more than the server can tell. Their window opens anew.
    assert.ok(refused <= RUNS / 40, `${refused} changes of reviewers were turned down`);
  });

test('a reviewer’s new word that two people bring back at the same moment is suggested once', () => {
  // Found among 100,000 tests like the ones above.
  for (const seed of [601807, 611477, 616199, 1010227])
    apart(new Table('server', ['editor', 'reviewer', 'reviewer']), seed, { steps: seed % 2 ? 14 : 6, late: 2 + ((seed >> 1) % 5) });
});

const words = (d: Parameters<typeof textOf>[0]) => [textOf(d), listChanges(d).map((c) => [c.user, c.deleted, c.inserted])];
const LINE = 'a b c d e f g h i j ';
for (const mode of ['server', 'relay'] as const)
  test(`an undo after somebody rejected it leaves every word where it is, ${mode}`, () => {
    const t = new Table(mode, ['editor', 'editor']);
    const go = (s: Step) => (t.act(s), t.meet());
    // Two words next to each other, one after the other, become one suggestion.
    go({ who: 1, do: 'strike', from: 6, to: 8, insert: '' });
    go({ who: 1, do: 'strike', from: 4, to: 6, insert: '' });
    go({ who: 0, do: 'reject', whose: 1, deleted: 'c d ', inserted: '' });
    go({ who: 1, do: 'undo' });
    assert.deepEqual(words(t.hub), [LINE, []]);
    go({ who: 0, do: 'undo' });
    assert.deepEqual(words(t.hub), [LINE.replace('c d ', ''), [['u1', 'c d ', '']]]);
    go({ who: 0, do: 'redo' });
    assert.deepEqual(words(t.hub), [LINE, []]);
  });

for (const mode of ['server', 'relay'] as const)
  test(`two people who strike and reject the same words at one moment find them in their order, ${mode}`, () => {
    for (const first of [0, 1]) {
      const t = new Table(mode, ['editor', 'editor']);
      t.act({ who: 0, do: 'strike', from: 4, to: 10, insert: '' });
      t.act({ who: 1, do: 'strike', from: 6, to: 8, insert: '' });
      t.act({ who: 1, do: 'reject', whose: 1, deleted: 'd ', inserted: '' });
      t.act({ who: 0, do: 'reject', whose: 0, deleted: 'c d e ', inserted: '' });
      t.send(first);
      t.meet();
      assert.deepEqual(words(t.hub), [LINE, []]);
    }
  });
