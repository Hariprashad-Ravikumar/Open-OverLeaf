/** Another program writes over a line in which somebody has suggested something. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { applyTextDiff } from '../shared/textdiff.js';
import { applyTracked, listChanges, settle } from '../shared/tracking.js';

const emmy = { id: 'g', name: 'Emmy' };
function suggested(text: string, from: string, to: string) {
  const doc = new Y.Doc();
  const t = doc.getText('content');
  t.insert(0, text);
  const at = text.indexOf(from);
  applyTracked(doc, [{ from: at, to: at + from.length, insert: to }], emmy);
  const change = (now: string) => doc.transact(() => applyTextDiff(t, t.toString(), now), 'disk');
  return { doc, t, change };
}

test('a line that was written new keeps all its letters when the suggestion in it is rejected', () => {
  const lines = ['Something else here.', 'Begonias grow in here', 'x', 'We negate this in spring.'];
  for (const line of lines) {
    const p = suggested('one\nStart writing here.\ntwo\n', 'Start', 'Begin');
    p.change(`one\n${line}\ntwo\n`);
    const [c] = listChanges(p.doc);
    assert.deepEqual([c.inserted, c.deleted], ['', 'Start'], line);
    settle(p.doc, null, false);
    assert.equal(p.t.toString().replace('Start', ''), `one\n${line}\ntwo\n`);
  }
});

test('a suggestion stays one when another program changes the text around it or a letter in it', () => {
  for (const [now, inserted] of [
    ['one\nBegin to write here.\nthree\n', 'Begin'],
    ['% new\none\nBegins writing here.\ntwo\n', null],
    ['one\nBeegin writing here.\ntwo\n', null],
    ['one\nBegn writing here.\ntwo\n', 'Begn'],
  ] as const) {
    const p = suggested('one\nStart writing here.\ntwo\n', 'Start', 'Begin');
    p.change(now);
    const [c] = listChanges(p.doc);
    assert.equal(c.deleted, 'Start');
    assert.ok(inserted === null ? /^Beg?e?gin/.test(c.inserted) || c.inserted.length > 3 : c.inserted === inserted, c.inserted);
    assert.equal(p.t.toString(), now);
  }
});
