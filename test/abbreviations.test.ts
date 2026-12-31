import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snippet } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { EXAMPLES, matching, template, type Abbreviation } from '../client/src/editor/abbreviations.js';

const make = (key: string, more: Partial<Abbreviation> = {}): Abbreviation => ({ key, text: 'x', auto: false, math: false, on: true, ...more });
const found = (list: Abbreviation[], before: string, auto = false, math = false) => matching(list, before, auto, () => math)?.key ?? null;

test('an abbreviation counts as a whole word, and only where it is wanted', () => {
  const list = [make('ali'), make('i'), make('al', { on: false }), make(';a', { auto: true, math: true }), make('//', { auto: true })];
  assert.equal(found(list, 'some ali'), 'ali');
  assert.equal(found(list, 'ali'), 'ali');
  assert.equal(found(list, 'Somali'), null);
  assert.equal(found(list, '\\ali'), null);
  assert.equal(found(list, 'al'), null, 'switched off');
  assert.equal(found(list, 'x;a', true, true), ';a', 'signs work right after a letter');
  assert.equal(found(list, 'x;a', true, false), null);
  assert.equal(found(list, 'ali', true), null, 'waits for Tab');
  assert.equal(found(list, 'a//', true), '//');
});

/** What the editor makes of it: the text, and the cursor at the first stop. */
function put(text: string, doc = '') {
  let state = EditorState.create({ doc, selection: { anchor: doc.length } });
  snippet(template(text))(
    { state, dispatch: (tr: ReturnType<EditorState['update']>) => void (state = tr.state) } as unknown as Parameters<ReturnType<typeof snippet>>[0],
    null,
    doc.length,
    doc.length,
  );
  const { from, to } = state.selection.main;
  const s = state.doc.toString();
  return `${s.slice(0, from)}|${from === to ? '' : `${s.slice(from, to)}|`}${s.slice(to)}`;
}

test('tab stops are places, and everything else is kept as typed', () => {
  assert.equal(put('\\frac{$1}{$2}$0'), '\\frac{|}{}');
  assert.equal(put('$$1$'), '$|$');
  assert.equal(put('\\left\\{$1\\right\\}'), '\\left\\{|\\right\\}');
  assert.equal(put('a ${x} #{y} \\$5 $0 b'), 'a ${x} #{y} \\$5 | b');
  assert.equal(put('\\alpha'), '\\alpha|');
  assert.equal(put('\\begin{a}\n  $1\n\\end{a}', '    '), '    \\begin{a}\n      |\n    \\end{a}');
});

test('the examples are off until someone turns them on', () => {
  assert.ok(EXAMPLES.length >= 5 && EXAMPLES.every((e) => !e.on && e.key && e.text));
  for (const e of EXAMPLES) assert.doesNotMatch(put(e.text), /\$\d/);
});
