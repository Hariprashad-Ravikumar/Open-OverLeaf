/** How the check of a finished paper is put in order, and what is said about the package. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANY_JOURNAL, lengths, packText, packUrl, sortReport, verdict } from '../client/src/editor/submission.js';
import type { FullReport } from '../shared/report.js';
import type { Finding } from '../shared/submit.js';

const f = (level: Finding['level'], title: string, more: Partial<Finding> = {}): Finding => ({ level, title, detail: '', ...more });
const report = (change: Partial<FullReport> = {}): FullReport => ({
  status: 'ok',
  arxiv: [f('ok', 'It compiles from scratch'), f('advice', 'A suggestion is not decided')],
  layout: [f('problem', 'A font is missing')],
  access: [],
  used: ['main.tex', 'fig.png'],
  unused: ['old.tex'],
  measures: { pages: 9, refs: { page: 8, alone: true }, abstract: 180 },
  blind: { names: [], findings: [f('advice', 'Your own earlier work'), f('advice', 'The author block', { handled: true })], changes: [] },
  ...change,
});
const titles = (list: Finding[]) => list.map((x) => x.title);

test('results are sorted by what someone has to do about them', () => {
  const s = sortReport(report(), ANY_JOURNAL);
  assert.deepEqual(
    [titles(s.fix), titles(s.look), titles(s.fine), titles(s.handled)],
    [['A font is missing'], ['A suggestion is not decided'], ['It compiles from scratch'], []],
  );
  assert.equal(s.fix[0].area, 'Pages');
});

test('names count only when reviewers must not see them, and limits only when they are set', () => {
  const s = sortReport(report(), { blind: true, pages: '6', countRefs: false, abstract: 'about 200' });
  assert.deepEqual(titles(s.fix), ['7 pages before the references, and the limit is 6', 'A font is missing']);
  assert.deepEqual(titles(s.look), ['Your own earlier work', 'A suggestion is not decided']);
  assert.deepEqual(titles(s.handled), ['The author block']);
});

test('the verdict says what is left to do', () => {
  const say = (r: FullReport) => Object.values(verdict(sortReport(r, ANY_JOURNAL))).join(' / ');
  assert.equal(say(report()), '1 thing to fix / Fix this before you send the paper. 1 more thing is worth a look.');
  assert.equal(say(report({ layout: [] })), 'Ready to send, after a look / Nothing here should stop the paper. 1 thing is worth a look.');
  assert.equal(say(report({ layout: [], arxiv: [] })), 'Ready to send / Nothing was found that should stop the paper.');
});

test('the lengths and the package are told in a sentence', () => {
  assert.equal(lengths(report().measures), 'Now: 9 pages, references from page 8, 180 words in the abstract.');
  assert.equal(lengths({ pages: null, refs: null, abstract: null }), '');
  const pack = { blind: false, comments: false, all: false };
  assert.match(packText(report(), pack), /^A \.zip with the 2 files that the paper uses\. Your LaTeX comments are taken out/);
  assert.match(packText(report(), { ...pack, all: true, comments: true }), /uses, and 1 file that it does not use\. Your LaTeX comments are still in it/);
  assert.match(packText(report(), { blind: true, comments: true, all: true }), /The authors, the thanks and the comments are taken out/);
  assert.equal(packUrl('p', pack), '/api/projects/p/submission.zip');
  assert.equal(packUrl('p', { ...pack, comments: true, all: true }), '/api/projects/p/submission.zip?comments=1&all=1');
  assert.equal(packUrl('p', { blind: true, comments: true, all: true }), '/api/projects/p/submission.zip?blind=1');
});
