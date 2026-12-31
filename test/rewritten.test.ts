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

test('what is left of a suggestion is still one when another program takes the larger part of it out', () => {
  for (const [added, gone] of [
    ['strong and statistically significant ', 'and statistically significant '],
    ['strong and clear ', 'clear '],
  ]) {
    const q = suggested('We find an effect here.\n', '', '');
    const at = 'We find an '.length;
    applyTracked(q.doc, [{ from: at, to: at, insert: added }], emmy);
    q.change(q.t.toString().replace(gone, ''));
    assert.equal(listChanges(q.doc)[0]?.inserted, added.replace(gone, ''));
    settle(q.doc, null, false);
    assert.equal(q.t.toString(), 'We find an effect here.\n');
  }
});

test('struck words never come back in the middle of a word that another program wrote', () => {
  for (const [line, struck, now] of [
    ['note found note now in string.', 'now ', 'no thesis.'],
    ['strong where sing begin.\nnote found note now in string.\n', 'now ', 'strong where sing begin.\nno thesis.\n'],
    ['the known results here', 'known ', 'these results here'],
  ]) {
    const p = suggested(line, struck, '');
    p.change(now);
    assert.equal(p.t.toString(), now);
    settle(p.doc, null, false);
    const words = (s: string) => s.match(/\p{L}+/gu)!;
    assert.deepEqual(words(p.t.toString()).sort(), [...words(now), struck.trim()].sort(), p.t.toString());
  }
});

test('a word that another program puts beside struck ones stands in front of them or behind them', () => {
  const line = 'We find no strong and clear effect here.\n';
  const p = suggested(line, 'strong and clear ', '');
  // A part of them was away and is back, so there are marks and other letters between them.
  settle(p.doc, null, false);
  applyTracked(p.doc, [{ from: 18, to: 22, insert: 'X ' }], { id: 'h', name: 'Hal' });
  settle(p.doc, null, false);
  const at = line.indexOf('strong');
  applyTracked(p.doc, [{ from: at, to: at + 'strong and clear '.length, insert: '' }], emmy);
  p.change('We find no real effect here.\n');
  settle(p.doc, null, false);
  assert.match(p.t.toString(), /^We find no (real strong and clear|strong and clear real) effect here\.\n$/);
  // One in the place of the word before them stands where that one was.
  const q = suggested(line, 'strong and clear ', '');
  q.change('We find some effect here.\n');
  settle(q.doc, null, false);
  assert.equal(q.t.toString(), 'We find some strong and clear effect here.\n');
});
