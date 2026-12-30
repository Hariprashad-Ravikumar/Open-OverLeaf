import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterAt, differ, foliosOf, pageName, sheetOf } from '../shared/folios.js';

const at = (page: number, folio: string) => ({ page, folio });

test('each sheet has the number that is printed on it, as far as the headings tell', () => {
  assert.deepEqual(foliosOf([at(1, '1'), at(3, '3')], 4), ['1', '2', '3', '4']);
  // A title page without a number, then the numbers from one on.
  assert.deepEqual(foliosOf([at(2, '1'), at(4, '3')], 5), [null, '1', '2', '3', '4']);
  // A foreword with roman numbers, and an appendix that counts for itself.
  assert.deepEqual(foliosOf([at(3, 'i'), at(4, 'ii'), at(8, '2'), at(10, 'A1')], 11), [null, null, 'i', 'ii', 'iii', 'iv', '1', '2', '3', 'A1', 'A2']);
  assert.deepEqual(foliosOf([at(1, 'XCIX')], 2), ['XCIX', 'C']);
  assert.deepEqual(foliosOf([], 2), [null, null]);
  assert.deepEqual([differ(['1', '2']), differ([null, '1']), differ([null, null])], [false, true, false]);
});

test('a page is named by its number, and the sheet is told where that helps', () => {
  const folios = [null, 'i', '1', '2'];
  assert.deepEqual(
    [1, 2, 4].map((p) => pageName(folios, p)),
    ['Sheet 1 of 4', 'Page i, sheet 2 of 4', 'Page 2, sheet 4 of 4'],
  );
  assert.equal(pageName(['1', '2'], 2), 'Page 2');
  assert.deepEqual(
    ['1', 'I', '2', '4', '9', '', 'x'].map((s) => sheetOf(folios, s)),
    [3, 2, 4, 4, null, null, null],
  );
});

test('the chapter around a page, or the section in a short paper', () => {
  const head = (level: number, page: number) => ({ kind: 'section' as const, level, page, title: '' });
  const book = [head(1, 3), head(2, 4), head(1, 7), head(2, 9), head(1, 12)];
  assert.deepEqual(chapterAt(book, 8, 15), { from: 7, to: 11, level: 1 });
  assert.deepEqual(chapterAt(book, 14, 15), { from: 12, to: 15, level: 1 });
  assert.deepEqual(chapterAt(book, 1, 15), { from: 1, to: 2, level: 1 });
  assert.deepEqual(chapterAt([head(2, 1), head(2, 3), head(2, 3)], 1, 4), { from: 1, to: 3, level: 2 });
  assert.equal(chapterAt([head(2, 1)], 1, 4), null);
});
