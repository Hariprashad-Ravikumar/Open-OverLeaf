/** What the projects page says about a paper, and how its list is filtered, sorted and selected. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeskPaper } from '../shared/desk.js';
import { cropTo } from '../client/src/crop.js';
import { compileSays, inFilter, lastOpen, leaves, length, nameList, pick, search, sortPapers, tagsOf, waits, withWhom } from '../client/src/pages/desk.js';

const who = (name: string) => ({ id: name, name, color: '#000' });
const paper = (over: Partial<DeskPaper> = {}): DeskPaper => ({
  id: over.name ?? 'p',
  name: 'Paper',
  role: 'owner',
  owner: 'Ada',
  updatedAt: 1,
  createdAt: 1,
  trashed: false,
  archived: false,
  remote: null,
  thumb: null,
  tags: [],
  pages: null,
  words: null,
  wordGoal: null,
  compile: null,
  suggestions: 0,
  remarks: 0,
  visitedAt: null,
  online: 0,
  here: [],
  people: [],
  others: 0,
  ...over,
});

test('length says words, the goal or limit and pages, and leaves out what is not known', () => {
  assert.equal(length(paper()), '');
  assert.equal(length(paper({ words: 1, pages: 1 })), '1 word, 1 page');
  assert.equal(length(paper({ words: 1240, pages: 2, wordGoal: { words: 4000, kind: 'goal' } })), '1,240 of 4,000 words, 2 pages');
  assert.equal(length(paper({ words: 4100, wordGoal: { words: 4000, kind: 'limit' } })), '4,100 words, 100 over the limit of 4,000');
  assert.equal(length(paper({ words: 100, wordGoal: { words: 4000, kind: 'limit' } })), '100 words, the limit is 4,000');
  assert.equal(length(paper({ pages: 3 })), '3 pages');
});

test('the last compile is said in words', () => {
  const said = (state: 'success' | 'failure' | 'timeout' | 'error', errors = 0) => compileSays(paper({ compile: { state, errors, at: 1 } })).text;
  assert.equal(compileSays(paper()).text, 'Not compiled yet');
  assert.equal(said('success'), 'Compiles without errors');
  assert.equal(said('failure', 1), 'The last compile had 1 error');
  assert.equal(said('error', 3), 'The last compile had 3 errors');
  assert.equal(said('error', 0), 'The last compile made no PDF');
  assert.equal(said('timeout'), 'The last compile took too long and was stopped');
  assert.equal(compileSays(paper({ compile: { state: 'failure', errors: 1, at: 1 } })).bad, true);
});

test('what waits and who is in it', () => {
  assert.equal(waits(paper()), '');
  assert.equal(waits(paper({ suggestions: 1 })), '1 suggestion waits');
  assert.equal(waits(paper({ remarks: 2 })), '2 comments are open');
  assert.equal(waits(paper({ suggestions: 2, remarks: 1 })), '2 suggestions and 1 comment wait');
  assert.equal(nameList(['Emmy'], 1), 'Emmy');
  assert.equal(nameList(['Emmy', 'David'], 2), 'Emmy and David');
  assert.equal(nameList(['Emmy', 'David', 'Max'], 3), 'Emmy, David and Max');
  assert.equal(nameList(['Emmy', 'David', 'Max', 'Lise'], 9), 'Emmy, David and 7 others');
  assert.equal(withWhom(paper()), '');
  assert.equal(withWhom(paper({ people: [who('Emmy'), who('David')], others: 2 })), 'With Emmy and David');
});

test('a paper in the trash or the archive is nowhere else', () => {
  const [mine, shared, old, gone] = [paper(), paper({ role: 'editor' }), paper({ archived: true, role: 'viewer' }), paper({ trashed: true, archived: true })];
  const seen = (f: Parameters<typeof inFilter>[1]) => [mine, shared, old, gone].map((p) => inFilter(p, f));
  assert.deepEqual(seen('all'), [true, true, false, false]);
  assert.deepEqual(seen('mine'), [true, false, false, false]);
  assert.deepEqual(seen('shared'), [false, true, false, false]);
  assert.deepEqual(seen('archived'), [false, false, true, false]);
  assert.deepEqual(seen('trash'), [false, false, false, true]);
  assert.deepEqual(tagsOf([paper({ tags: ['b', 'a'] }), paper({ tags: ['b'] }), paper({ tags: ['c'], trashed: true })]), [
    ['a', 1],
    ['b', 2],
  ]);
});

test('search finds every word in the title, the tags and the people, with or without accents', () => {
  const list = [paper({ name: 'Schrödinger notes', tags: ['physics'] }), paper({ name: 'Thesis', people: [who('Emmy Noether')], others: 1 })];
  const names = (q: string) => search(list, q).map((p) => p.name);
  assert.deepEqual(names(''), ['Schrödinger notes', 'Thesis']);
  assert.deepEqual(names('schrod phys'), ['Schrödinger notes']);
  assert.deepEqual(names('NOETHER'), ['Thesis']);
  assert.deepEqual(names('thesis physics'), []);
});

test('sorting', () => {
  const list = [
    paper({ name: 'Part 10', updatedAt: 3, createdAt: 1, words: 5, visitedAt: 2 }),
    paper({ name: 'part 2', updatedAt: 1, createdAt: 3, words: 50 }),
    paper({ name: 'Áb', updatedAt: 2, createdAt: 2, visitedAt: 9 }),
  ];
  const names = (by: Parameters<typeof sortPapers>[1]) => sortPapers(list, by).map((p) => p.name);
  assert.deepEqual(names('edited'), ['Part 10', 'Áb', 'part 2']);
  assert.deepEqual(names('name'), ['Áb', 'part 2', 'Part 10']);
  assert.deepEqual(names('created'), ['part 2', 'Áb', 'Part 10']);
  assert.deepEqual(names('opened'), ['Áb', 'Part 10', 'part 2']);
  assert.deepEqual(names('words'), ['part 2', 'Part 10', 'Áb']);
});

test('the paper on top is the one last open, then the one last edited', () => {
  assert.equal(lastOpen([]), null);
  assert.equal(lastOpen([paper({ trashed: true })]), null);
  assert.equal(lastOpen([paper({ name: 'a', updatedAt: 5 }), paper({ name: 'b', updatedAt: 9 })])!.name, 'b');
  assert.equal(lastOpen([paper({ name: 'a', updatedAt: 5, visitedAt: 2 }), paper({ name: 'b', updatedAt: 9 })])!.name, 'a');
  assert.equal(lastOpen([paper({ name: 'a', visitedAt: 7, archived: true }), paper({ name: 'b', visitedAt: 2 })])!.name, 'b');
});

test('selecting one, a range and back', () => {
  const shown = ['a', 'b', 'c', 'd', 'e'];
  let s = pick({ ids: new Set(), last: null }, shown, 'b', false);
  assert.deepEqual([...s.ids], ['b']);
  s = pick(s, shown, 'd', true);
  assert.deepEqual([...s.ids].sort(), ['b', 'c', 'd']);
  s = pick(s, shown, 'c', false);
  assert.deepEqual([...s.ids].sort(), ['b', 'd']);
  // The start of a range that is no longer shown counts for nothing.
  s = pick({ ids: new Set(['x']), last: 'x' }, shown, 'a', true);
  assert.deepEqual([...s.ids].sort(), ['a', 'x']);
  // A range from one that was just taken out takes the rest out as well.
  s = pick(pick({ ids: new Set(shown), last: null }, shown, 'b', false), shown, 'd', true);
  assert.deepEqual([...s.ids], ['a', 'e']);
});

test('the question before several go to the trash says which are left instead', () => {
  assert.equal(leaves([paper(), paper()]), 0);
  assert.equal(leaves([paper(), paper({ role: 'editor' }), paper({ role: 'viewer' })]), 2);
});

test('a page is cut close to its text, the same from both sides, and a blank one is left whole', () => {
  const page = (w: number, h: number, dark: [number, number][]) => {
    const px = new Array(w * h * 4).fill(255);
    for (const [x, y] of dark) px.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
    return cropTo(px, w, h);
  };
  assert.deepEqual(page(100, 130, []), { left: 0, top: 0, width: 100 });
  const text = page(100, 130, [
    [15, 20],
    [84, 60],
  ]);
  assert.deepEqual([text.left, Math.round(text.width), text.top], [9, 82, 11]);
  // An address in the right corner doesn't pull the page to the right.
  const letter = page(100, 130, [
    [70, 20],
    [85, 60],
  ]);
  assert.equal(letter.left, (100 - letter.width) / 2);
  assert.ok(letter.width >= 60);
});
