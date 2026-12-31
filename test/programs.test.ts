/** Another program, a merge in git or a synced folder writes a file anew while several people suggest, decide and undo in it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { mend } from '../shared/letters.js';
import { applyTextDiff } from '../shared/textdiff.js';
import { applyTracked, listChanges, readRuns, settle } from '../shared/tracking.js';
import { Undo } from '../shared/undo.js';
import { LINE, look, seeded, Table, textOf } from './together.js';

const RUNS = Number(process.env.RUNS ?? 400);
/** What the other program writes: one sign for each time, that nobody else has. */
const sign = (k: number) => String.fromCharCode(0x4e00 + k);

/** Writes the file anew. `was` is the document as it was when the file was read, as in `reloadFromDisk`. */
function rewrite(t: Table, was: Uint8Array | null, change: (text: string) => string) {
  if (!was) {
    const now = change(textOf(t.hub));
    t.hub.transact(() => applyTextDiff(t.hub.getText('content'), textOf(t.hub), now), 'disk');
    assert.equal(textOf(t.hub), now, 'the text is what the other program wrote');
  } else {
    const fork = new Y.Doc();
    Y.applyUpdate(fork, was);
    const known = Y.encodeStateVector(fork);
    const now = change(textOf(fork));
    fork.transact(() => applyTextDiff(fork.getText('content'), textOf(fork), now));
    assert.equal(textOf(fork), now, 'the text is what the other program wrote');
    Y.applyUpdate(t.hub, Y.encodeStateAsUpdate(fork, known), 'disk');
  }
  mend(t.hub, 'server');
}

for (const [mode, roles] of [
  ['server', ['editor', 'editor']],
  ['server', ['editor', 'reviewer']],
  ['relay', ['editor', 'editor']],
] as const)
  test(`${2 * RUNS} times another program writes between the steps of ${roles.join(' and ')}, ${mode}: nothing of it becomes a suggestion or is lost`, () => {
    for (let r = 1; r <= 2 * RUNS; r++) {
      const rnd = seeded(r * 7919);
      const t = new Table(mode, [...roles]);
      const log: string[] = [];
      const gone = new Set<string>();
      const wrote: string[] = [];
      const lose = (s: string) => [...s].forEach((c) => gone.add(c));
      let was: Uint8Array | null = null;
      try {
        for (let k = 0; k < 14; k++) {
          if (!rnd(4)) {
            rewrite(t, was, (text) => {
              const words = [...text.matchAll(/\S+ /g)];
              if (!words.length) return `${sign(k)} ${text}`;
              const w = words[rnd(words.length)];
              const what = rnd(3);
              const insert = what ? `${sign(k)} ` : '';
              const to = what === 1 ? w.index : w.index + w[0].length;
              lose(text.slice(w.index, to));
              if (insert) wrote.push(sign(k));
              log.push(`file: ${JSON.stringify(text)}, ${JSON.stringify(text.slice(w.index, to))} becomes ${JSON.stringify(insert)}`);
              return text.slice(0, w.index) + insert + text.slice(to);
            });
            was = null;
          } else {
            const who = rnd(roles.length);
            const s = t.choose(who, k, rnd);
            if (s.do === 'write') lose(textOf(t.people[who].doc).slice(s.from, s.to));
            if (s.do === 'accept') lose(s.deleted);
            log.push(`${t.act(s)} ${JSON.stringify(s)} -> ${JSON.stringify(textOf(t.people[who].doc))}`);
            if (!was && !rnd(3)) was = Y.encodeStateAsUpdate(t.hub);
          }
          if (rnd(2)) t.meet();
          else for (let i = rnd(3); i > 0; i--) rnd(2) ? t.send(rnd(roles.length)) : t.hear(rnd(roles.length));
        }
        t.meet();
        const all = look(t.hub);
        for (const p of t.people) assert.deepEqual(look(p.doc), all, 'everybody sees the same');
        for (const [name, text] of Object.entries({ paper: all.text, rejected: all.rejected }))
          for (const c of [...LINE.replaceAll(' ', ''), ...wrote]) {
            const n = text.split(c).length - 1;
            assert.ok(n < 2, `${name}: ${c} is there ${n} times`);
            if (name === 'rejected') assert.ok(n || gone.has(c), `${c} is lost`);
          }
        for (const run of readRuns(t.hub)) if (run.ins) for (const c of run.s) assert.ok(!wrote.includes(c), `${c} became a part of a suggestion`);
      } catch (e) {
        throw new Error(`run ${r}: ${(e as Error).message}\n${log.join('\n')}\n${JSON.stringify(readRuns(t.hub))}`);
      }
    }
  });

const emmy = { id: 'g', name: 'Emmy' };
const paul = { id: 'p', name: 'Paul' };
const twin = (doc: Y.Doc) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, Y.encodeStateAsUpdate(doc));
  return d;
};

test('what somebody types at the moment in which another program writes over a suggestion does not become a part of the next one', () => {
  for (const order of [0, 1]) {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, 'one  two');
    applyTracked(doc, [{ from: 4, to: 4, insert: 'Begin' }], emmy);
    applyTracked(doc, [{ from: 9, to: 9, insert: 'Later' }], paul);
    const [file, typing] = [twin(doc), twin(doc)];
    applyTextDiff(file.getText('content'), 'one BeginLater two', 'one xxBxxnLater two');
    typing.transact(() => typing.getText('content').insert(9, ' and ', {}));
    const [a, b] = [Y.encodeStateAsUpdate(file), Y.encodeStateAsUpdate(typing)];
    for (const u of order ? [a, b] : [b, a]) Y.applyUpdate(doc, u);
    settle(doc, null, false);
    assert.equal(textOf(doc), 'one xxBxxn and  two');
  }
});

test('words that were accepted stay accepted when another program writes over them, and an undo of that suggests only what is left', () => {
  const doc = new Y.Doc();
  const t = doc.getText('content');
  t.insert(0, 'one two');
  applyTracked(doc, [{ from: 4, to: 4, insert: 'Begin ' }], emmy);
  const undo = new Undo(doc, { trackedOrigins: new Set(['me']), captureTimeout: 0 });
  doc.transact(() => settle(doc, null, true), 'me');
  doc.transact(() => applyTextDiff(t, t.toString(), 'one Begonias two'), 'disk');
  assert.deepEqual(listChanges(doc), []);
  undo.undo();
  settle(doc, null, false);
  assert.match(textOf(doc), /^one .*onas ?two$/);
});

test('an undo of what somebody typed leaves the letters that another program made words of its own from', () => {
  const doc = new Y.Doc();
  const t = doc.getText('content');
  t.insert(0, 'Start writing here.');
  const undo = new Undo(doc, { trackedOrigins: new Set(['me']), captureTimeout: 0 });
  doc.transact(() => applyTracked(doc, [{ from: 0, to: 5, insert: 'Begin' }], emmy), 'me');
  doc.transact(() => applyTextDiff(t, t.toString(), 'Begonias grow in here'), 'disk');
  undo.undo();
  assert.equal(textOf(doc).replace('Start', ''), 'Begonias grow in here');
  assert.deepEqual(listChanges(doc), []);
});
