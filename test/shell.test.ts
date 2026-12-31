/** What the editor screen decides without a page around it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { plain } from '../client/src/api.js';
import { headingNumbers, numbersIn, setNumbers } from '../client/src/editor/headingnumbers.js';
import { afterHit, beforeHit } from '../client/src/editor/SearchPanel.js';
import { modeKey, modeOf, modesFor, startMode, withMode } from '../client/src/editor/modes.js';
import { groups, stack } from '../client/src/editor/notes/stack.js';
import { changeName, clip, filterNotes, fromChanges, fromThreads, noteLabel, noteSays, start, step, type Note } from '../client/src/editor/notes/model.js';
import { headingAt, headingOnPage, outlineOf, titleParts, trailTo, type OutlineEntry } from '../client/src/editor/outline.js';
import { nextProblem, problemsOf, sayProblems } from '../client/src/editor/problems.js';
import { findWords, textBetween } from '../client/src/editor/page/words.js';
import { boxTop, pageTops, presentStep, safeLink, scaleFor } from '../client/src/editor/page/geometry.js';
import type { LogEntry } from '../client/src/api.js';

test('a project opens where it should', () => {
  const owner = { role: 'owner', guest: false } as const;
  const viewer = { role: 'viewer', guest: true } as const;
  assert.equal(startMode(null, null, owner, false), 'write');
  assert.equal(startMode(null, 'read', owner, false), 'read');
  assert.equal(startMode(null, 'submit', owner, false), 'write', 'a visit to Submit is not where someone lives');
  assert.equal(startMode(modeOf('/project/x?mode=history'), 'read', owner, false), 'history');
  assert.equal(modeOf('/project/x?mode=constructor'), null);
  assert.equal(withMode('/project/x?thread=a%26b&mode=read', 'write'), '/project/x?thread=a%26b&mode=write');
  assert.equal(withMode('/project/x', 'read'), '/project/x?mode=read');
  assert.equal(startMode(null, null, owner, true), 'read', 'on a phone');
  assert.equal(startMode(null, null, viewer, false), 'read');
  assert.equal(startMode(null, 'write', viewer, false), 'read', 'one look at the source is not where a reader wants to be next week');
  assert.equal(startMode(null, 'write', { role: 'reviewer', guest: true }, false), 'read');
  assert.equal(startMode(null, null, { role: 'reviewer', guest: false }, false), 'read');
  assert.equal(startMode('submit', null, viewer, false), 'read', 'a guest has no Submit, not from an address either');
  assert.equal(startMode('submit', null, { role: 'editor', guest: true }, false), 'write');
  assert.equal(startMode('submit', null, { role: 'viewer', guest: false }, false), 'submit');
  assert.deepEqual(modesFor(viewer).header, ['read']);
  assert.deepEqual(modesFor({ role: 'viewer', guest: false }).header, ['read', 'history']);
  assert.deepEqual(modesFor({ role: 'reviewer', guest: true }).menu[0], 'write');
  assert.deepEqual(modesFor({ role: 'editor', guest: true }), { header: ['write', 'read'], menu: ['history'] });
  assert.equal(modesFor(owner).header.length, 4);
});

test('the keys for the modes leave characters alone', () => {
  const key = (code: string, mods: Partial<KeyboardEvent> = {}) => ({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, code, ...mods });
  assert.equal(modeKey(key('Digit2', { altKey: true }), false), 'read');
  assert.equal(modeKey(key('Digit2', { altKey: true, ctrlKey: true }), false), null, 'AltGr');
  assert.equal(modeKey(key('Digit3', { altKey: true }), true), null, 'Option+3 types a character on a Mac');
  assert.equal(modeKey(key('Digit3', { ctrlKey: true }), true), 'history');
  assert.equal(modeKey(key('Digit5', { altKey: true }), false), null);
});

test('notes stand beside their words without overlap, and the active one stands exactly there', () => {
  const notes = [
    { id: 'a', want: 10, height: 28 },
    { id: 'b', want: 20, height: 100 },
    { id: 'c', want: 60, height: 28 },
    { id: 'd', want: 400, height: 28 },
  ];
  const clear = (tops: Map<string, number>) => {
    const list = notes.map((n) => [tops.get(n.id)!, n.height]);
    list.forEach(([top], i) => assert.ok(top >= 0 && (!i || top >= list[i - 1][0] + list[i - 1][1]), `note ${i} at ${top}`));
  };
  const free = stack(notes, null);
  clear(free);
  assert.deepEqual([...free.values()], [10, 44, 150, 400]);
  const d = stack(notes, 'd');
  assert.equal(d.get('d'), 400);
  clear(d);
  const far = notes.map((n) => ({ ...n, want: n.want + 300 }));
  const c = stack(far, 'c');
  assert.equal(c.get('c'), 360, 'pinned to its line');
  assert.equal(c.get('b'), 254, 'the one above moves up');
  assert.equal(c.get('a'), 220);
  clear(stack(notes, 'c'));
  assert.equal(stack([], 'x').size, 0);
  // With room between them, opening one leaves the others where they were.
  const roomy = [
    { id: 'a', want: 10, height: 28 },
    { id: 'b', want: 12, height: 28 },
    { id: 'c', want: 200, height: 90 },
  ];
  const [still, one] = [stack(roomy, null), stack(roomy, 'c')];
  assert.deepEqual([...one], [...still]);
  assert.deepEqual(
    groups(notes).map((g) => g.length),
    [2, 1, 1],
  );
});

const ada = { id: 'u1', name: 'Ada Lovelace', color: '#123456', username: 'ada', role: 'owner', guest: false } as const;
test('comments and changes become notes with names for their buttons', () => {
  const base = { file: 'main.tex', anchor: '{}', quote: 'words', resolved: 0, userId: 'u1', userName: 'old name' };
  const threads = fromThreads(
    [
      { ...base, id: 't', threadId: 't', body: 'First', createdAt: 1 },
      { ...base, id: 'r', threadId: 't', body: 'Second', createdAt: 2, userId: 'gone', userName: 'Emmy' },
    ],
    [ada],
  );
  assert.equal(threads.length, 1);
  assert.equal(noteLabel(threads[0]), 'Comment by Ada Lovelace');
  assert.equal(noteSays(threads[0]), 'Comment by Ada Lovelace: First, on "words"');
  assert.equal(threads[0].replies![0].user.name, 'Emmy');
  const change = { ids: ['x', 'y'], kind: 'replace' as const, from: 0, to: 3, user: 'u1', name: 'Ada', time: 5 };
  const [both] = fromChanges([{ ...change, inserted: 'new', deleted: 'old' }], 'main.tex', [ada]);
  assert.equal(both.id, 'x,y');
  assert.equal(changeName(both), "Ada's replacement");
  assert.equal(noteSays(both), 'Suggestion by Ada Lovelace: take out "old", put in "new"');
  assert.equal(start('only when it swings a little', 16), 'only when it…');
  assert.equal(start('short', 16), 'short');
  assert.equal(changeName({ ...both, inserted: '' }), "Ada's deletion");
  assert.equal(changeName({ ...both, deleted: '' }), "Ada's insertion");
  const all: Note[] = [threads[0], both, { ...threads[0], id: 'whole', file: null, resolved: true }];
  const f = { kind: 'all', user: '', file: null, resolved: false } as const;
  assert.deepEqual(filterNotes(all, f).length, 2);
  assert.deepEqual(filterNotes(all, { ...f, resolved: true, kind: 'comment' }).length, 2);
  assert.deepEqual(filterNotes(all, { ...f, user: 'gone' }).length, 1, 'who answered counts too');
  assert.deepEqual(filterNotes(all, { ...f, file: 'other.tex' }).length, 0);
  assert.equal(clip('a\n  b'), 'a ↵ b');
  assert.ok(clip('x'.repeat(500)).length < 180);
  assert.equal(step(['a', 'b'], null, 1), 'a');
  assert.equal(step(['a', 'b'], 'b', 1), 'a');
  assert.equal(step(['a', 'b'], 'a', -1), 'b');
  assert.equal(step([], 'a', 1), null);
});

test('the contents of one file are numbered the way the class does it', () => {
  const text =
    '\\section{One}\n\\subsection{In it}\n\\section*{No number}\n\\section{Two $\\alpha$}\n\\appendix\n\\section{More}\n\\subsection{Even more}\n\\paragraph{Small}';
  assert.deepEqual(
    outlineOf(text, 'main.tex').map((o) => o.number),
    ['1', '1.1', null, '2', 'A', 'A.1', null],
  );
  assert.deepEqual(
    outlineOf('\\part{P}\n\\chapter{One}\n\\section{In it}\n\\chapter{Two}\n\\section{In that}', 'x.tex').map((o) => o.number),
    [null, '1', '1.1', '2', '2.1'],
  );
  assert.deepEqual(titleParts('The case $\\gamma=0$ and \\$5'), [
    { text: 'The case ', math: false },
    { text: '\\gamma=0', math: true },
    { text: ' and \\$5', math: false },
  ]);
});

test('the place in the contents follows the cursor through included files and the pages', () => {
  const o = (file: string, line: number, page: number | null, level = 2, kind: OutlineEntry['kind'] = 'section'): OutlineEntry => ({
    kind,
    level,
    number: null,
    title: `${file}:${line}`,
    file,
    line,
    page,
  });
  const list = [o('main.tex', 5, 1), o('two.tex', 4, 1, 3), o('two.tex', 6, 2, 3, 'figure'), o('two.tex', 9, 3, 3), o('main.tex', 8, 3)];
  assert.equal(headingAt(list, 'main.tex', 2), -1);
  assert.equal(headingAt(list, 'main.tex', 6), 0);
  assert.equal(headingAt(list, 'two.tex', 1), 0, 'text before the first heading of an included file');
  assert.equal(headingAt(list, 'two.tex', 7), 1, 'a figure is no heading');
  assert.equal(headingAt(list, 'elsewhere.tex', 7), -1);
  assert.deepEqual(
    trailTo(list, 3).map((x) => x.line),
    [5, 9],
  );
  assert.equal(headingOnPage(list, 1), 0);
  assert.equal(headingOnPage(list, 2), 1);
  assert.equal(headingOnPage(list, 3), 3);
  assert.equal(headingOnPage([], 3), -1);
});

test('problems are counted in words and visited one after another', () => {
  const e = (severity: LogEntry['severity'], file: string | null, line: number | null): LogEntry => ({ severity, message: 'm', file, line, context: '' });
  const p = problemsOf([
    e('error', 'main.tex', 9),
    e('error', 'two.tex', 3),
    e('error', 'main.tex', 4),
    e('error', null, null),
    e('typesetting', 'main.tex', 1),
    e('warning', 'main.tex', 2),
  ]);
  assert.equal(sayProblems(p), '4 errors, 1 warning');
  assert.equal(sayProblems(problemsOf([])), 'No problems');
  const at = (x: LogEntry | null) => x && `${x.file}:${x.line}`;
  assert.equal(at(nextProblem(p, 'main.tex', 1)), 'main.tex:4');
  assert.equal(at(nextProblem(p, 'main.tex', 4)), 'main.tex:9');
  assert.equal(at(nextProblem(p, 'main.tex', 9)), 'two.tex:3');
  assert.equal(at(nextProblem(p, 'two.tex', 3)), 'main.tex:4');
  assert.equal(at(nextProblem(p, 'main.tex', 4, -1)), 'two.tex:3');
  assert.equal(at(nextProblem(problemsOf([e('warning', 'a.tex', 2)]), 'b.tex', 1)), 'a.tex:2');
  assert.equal(nextProblem(problemsOf([]), 'b.tex', 1), null);
  // What was marked while someone typed counts beside what TeX said, and comes first on the same line.
  const mark = { ...e('warning', 'main.tex', 9), from: 80 };
  assert.equal(nextProblem(p, 'main.tex', 4, 1, [mark]), mark);
  assert.equal(at(nextProblem(p, 'main.tex', 1, 1, [mark])), 'main.tex:4');
  assert.equal(nextProblem(problemsOf([]), 'main.tex', 9, 1, [mark]), mark);
});

test('words are found on a page whatever TeX did to them', () => {
  const page = [
    'Clock makers have known for cen-',
    'turies that the e',
    '\ufb00ect is small [1], and the re\u0301sume\u0301',
    ' of it. The e\ufb00ect is small',
  ];
  const cut = (f?: { from: { piece: number; offset: number }; to: { piece: number; offset: number } }) =>
    f &&
    page
      .map((s, i) => (i < f.from.piece || i > f.to.piece ? '' : s.slice(i === f.from.piece ? f.from.offset : 0, i === f.to.piece ? f.to.offset : undefined)))
      .join('|');
  assert.equal(cut(findWords(page, 'known for centuries')[0]), 'known for cen-|turies||');
  const both = findWords(page, 'The effect is small');
  assert.equal(both.length, 2);
  assert.equal(cut(both[1]), '|||The e\ufb00ect is small');
  assert.equal(cut(findWords(page, 'résumé')[0]), '||re\u0301sume|', 'accents do not count');
  assert.ok(findWords(page, 'the effect is small, and the résumé of it').length, 'a citation in the middle does not stop it');
  assert.deepEqual(findWords(page, 'nowhere at all to be seen'), []);
  assert.deepEqual(findWords(page, ''), []);
  assert.deepEqual(findWords([], 'words'), []);
});

test('a selection on the page has its words and what stands around them', () => {
  const t = textBetween(['One two', 'three four', 'five'], [true, true, false], { piece: 0, offset: 4 }, { piece: 1, offset: 5 });
  assert.deepEqual(t, { quote: 'two three', before: 'One ', after: ' four five' });
});

test('pages, places on them, links and slides', () => {
  const sizes = [
    { width: 600, height: 800 },
    { width: 600, height: 400 },
  ];
  assert.equal(scaleFor('width', sizes, 300, 0), 0.5);
  assert.equal(scaleFor('width', sizes, 3000, 0, 900), 1.5);
  assert.equal(scaleFor('page', sizes, 3000, 832), 1);
  assert.deepEqual(pageTops(sizes, 0.5), [0, 416]);
  assert.equal(boxTop([{ page: 2, h: 0, v: 110, width: 5, height: 10 }], [0, 416], 0.5), 466);
  assert.equal(boxTop([{ page: 9, h: 0, v: 110, width: 5, height: 10 }], [0, 416], 0.5), null);
  assert.equal(boxTop([], [0], 1), null);
  assert.equal(safeLink('https://example.org/a?b#c'), 'https://example.org/a?b#c');
  assert.equal(safeLink('mailto:a@example.org'), 'mailto:a@example.org');
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'main.tex', null])
    assert.equal(safeLink(bad), null, String(bad));
  assert.equal(presentStep('ArrowRight', 2, 2), 2);
  assert.equal(presentStep('click', 1, 2), 2);
  assert.equal(presentStep('ArrowUp', 1, 2), 1);
  assert.equal(presentStep('End', 1, 7), 7);
  assert.equal(presentStep('Escape', 1, 7), null);
  assert.equal(presentStep('q', 1, 7), undefined);
});

test('a hit of the search is cut between words, and says that the line goes on', () => {
  const long = 'and then the pendulum swings and compares itself with the clocks that Huygens made in sixteen hundred';
  assert.equal(beforeHit('short '), 'short ');
  assert.equal(beforeHit('wide swings take longer than '), '…than ');
  assert.equal(afterHit(' and that is all.'), ' and that is all.');
  assert.equal(afterHit(long, 34), 'and then the pendulum swings and…');
  assert.equal(afterHit('x'.repeat(100), 10), `${'x'.repeat(10)}…`);
});

test('what TeX says is quoted the way people quote', () => {
  const says = (message: string) => plain({ severity: 'error', message, file: null, line: null, context: '' });
  assert.equal(says("LaTeX Error: File `notapackage.sty' not found."), 'File “notapackage.sty” not found.');
  assert.equal(says("Missing } inserted, and it can't be helped"), "Missing } inserted, and it can't be helped");
});

test('the headings carry the numbers of the contents, and keep them while someone types above', () => {
  const section = (line: number, number: string | null, file = 'main.tex') => ({
    kind: 'section' as const,
    level: 2,
    number,
    title: 'x',
    file,
    line,
    page: null,
  });
  const list = numbersIn([section(2, '1'), section(3, null), section(1, '2', 'two.tex'), section(4, '3')], 'main.tex');
  assert.deepEqual(list, [
    { line: 2, number: '1' },
    { line: 4, number: '3' },
  ]);
  let state = EditorState.create({ doc: 'Text\n\\section{One}\n\\section*{None}\nMoved', extensions: headingNumbers });
  state = state.update({ effects: setNumbers.of(list) }).state;
  const marks = () => {
    const out: [number, string][] = [];
    state.field(headingNumbers).between(0, state.doc.length, (from, _to, d) => void out.push([from, d.spec.attributes['data-number']]));
    return out;
  };
  assert.deepEqual(marks(), [[5, '1']], 'a line that is no heading gets none');
  state = state.update({ changes: { from: 0, insert: 'New\n' } }).state;
  assert.deepEqual(marks(), [[9, '1']]);
});
