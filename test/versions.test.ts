/** What History works out on its own: who did what, which versions to compare, and the marked text. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unifiedDiff, wordDiff } from '../shared/textdiff.js';
import { about, byDay, changeRows, chosen, folded, gathered, pairOf, type Row } from '../client/src/editor/versions.js';
import type { HistoryEntry } from '../client/src/api.js';

const say = (pieces: [number, string][]) => pieces.map(([op, t]) => (op ? (op < 0 ? `[-${t}-]` : `[+${t}+]`) : t)).join('');
const words = (a: string, b: string) => say(wordDiff(a, b));
const rows = (a: string, b: string) => changeRows(unifiedDiff(a, b, 1e6))!;
const show = (list: Row[]) => list.map((r) => `${r.line ?? '-'} ${r.kind === 'same' ? ' ' : '|'} ${say(r.pieces)}`);

test('whole words are marked, and a change around one space is one change', () => {
  assert.equal(words('It keeps good time.', 'It keeps bad time.'), 'It keeps [-good-][+bad+] time.');
  assert.equal(words('only when it swings', 'only for small swings'), 'only [-when it-][+for small+] swings');
  assert.equal(words('\\cite{a} and', '\\cite{b} and'), '\\cite{[-a-][+b+]} and');
  assert.equal(words('naïve $x^2$', 'naïve $x^3$'), 'naïve $x^[-2-][+3+]$');
  assert.equal(words('a b', 'a b'), 'a b');
});

test('a paragraph that was only wrapped again has no words marked', () => {
  assert.equal(words('one two\nthree four', 'one two three\nfour'), 'one two three\nfour');
  assert.equal(words('one\n\ntwo', 'one two'), 'one[-\n\n-][+ +]two');
});

test('a changed line reads as one line, with its number in the newer text', () => {
  assert.deepEqual(show(rows('a\nThe mass is small.\nz\n', 'a\nThe mass is large.\nz\n')), ['1   a', '2 | The mass is [-small-][+large+].', '3   z']);
});

test('lines that have nothing in common stand one after the other', () => {
  assert.deepEqual(show(rows('A short summary of the question.\n', 'Clock makers knew this.\n')), [
    '- | [-A short summary of the question.-]',
    '1 | [+Clock makers knew this.+]',
  ]);
  assert.deepEqual(show(rows('a\nb\n', 'a\n')), ['1   a', '- | [-b-]']);
  assert.deepEqual(show(rows('', 'a\n\nb\n')), ['1 | [+a+]', '2 | ', '3 | [+b+]']);
});

test('in a list each line is compared with the one it came from', () => {
  const before = '\\usepackage{amsmath,amssymb}\n\\usepackage{natbib}\nOne line that goes away for good.\n';
  const after = '\\usepackage{amsmath}\n\\usepackage[numbers]{natbib}\n';
  assert.deepEqual(show(rows(before, after)), [
    '1 | \\usepackage{amsmath[-,amssymb-]}',
    '2 | \\usepackage[+[numbers]+]{natbib}',
    '- | [-One line that goes away for good.-]',
  ]);
});

test('a paragraph set to a new width shows the one new word', () => {
  const before = 'We measure how the\nperiod grows with the\nsize of the swing.\n';
  const after = 'We measure exactly how\nthe period grows with\nthe size of the swing.\n';
  assert.deepEqual(show(rows(before, after)), ['1 | We measure [+exactly +]how', '2 | the period grows with', '3 | the size of the swing.']);
});

test('what stayed the same is folded, and says which section comes next', () => {
  const text = (n: string) => ['\\section{Model}', ...Array.from({ length: 30 }, (_, i) => `line ${i}`), n, 'end'].join('\n');
  const list = folded(rows(text('old words here'), text('new words here')));
  assert.equal(list[0].fold, 'same');
  assert.equal(list[0].rows.length, 28);
  assert.equal(list[0].section, 'Model');
  assert.equal(list[1].fold, null);
  assert.equal(list[1].rows.length, 5);
  assert.equal(list.length, 2);
  // Two lines are not worth a button.
  assert.equal(folded(rows('1\n2\n3\n4\n5\n', '1\n2\n3\n4\nfive\n')).length, 1);
});

test('a long new file shows its start', () => {
  const list = folded(rows('', Array.from({ length: 900 }, (_, i) => `line ${i}`).join('\n')));
  assert.deepEqual(
    list.map((f) => [f.fold, f.rows.length]),
    [
      [null, 300],
      ['changed', 600],
    ],
  );
});

test('files that are not text have no rows', () => {
  assert.equal(changeRows('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n'), null);
  assert.deepEqual(changeRows(''), []);
});

test('a very large change is still quick', () => {
  const many = (w: string) => Array.from({ length: 4000 }, (_, i) => `${w}${i} ${w}x${i * 7} and more ${w}`).join('\n');
  const start = Date.now();
  assert.ok(rows(many('a'), many('b')).length >= 4000);
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
});

const entry = (e: Partial<HistoryEntry>): HistoryEntry => ({
  sha: 'a',
  kind: 'snapshot',
  author: 'Ada Lovelace',
  email: '',
  time: 0,
  message: 'Edits',
  parent: null,
  files: [{ status: 'M', path: 'main.tex' }],
  name: null,
  ...e,
});

test('a version says who did what in one line', () => {
  const parts = (e: Parameters<typeof about>[0]) => (({ who, what }) => ({ who, what }))(about(e));
  assert.deepEqual(parts(entry({ message: 'Edits by Ada Lovelace, Emmy Noether' })), { who: 'Ada Lovelace and Emmy Noether', what: 'main.tex' });
  assert.equal(about(entry({ message: 'Edits by Ada Lovelace, Emmy Noether' })).says, 'Ada Lovelace and Emmy Noether changed main.tex');
  const files = ['main.tex', 'ch/one.tex', 'refs.bib'].map((path) => ({ status: 'M', path }));
  assert.equal(about(entry({ files: files.slice(0, 2) })).what, 'main.tex and one.tex');
  assert.equal(about(entry({ files })).what, 'main.tex and 2 more files');
  assert.deepEqual(parts(entry({ kind: 'commit', message: 'Shorten the title', files })), { who: 'Ada Lovelace', what: 'Shorten the title' });
  assert.deepEqual(parts(entry({ kind: 'commit', message: 'Edits in Open-OverLeaf by Emmy' })), { who: 'Emmy', what: 'main.tex' });
});

test('versions are looked for by name, person and file, and by day', () => {
  const now = new Date(2026, 11, 30, 12).getTime();
  const day = 86_400_000;
  const list = [
    entry({ sha: '1', time: now, message: 'Edits by Emmy Noether' }),
    entry({ sha: '2', time: now - day, name: 'Sent to the journal' }),
    entry({ sha: '3', time: now - day - 1000, files: [{ status: 'A', path: 'refs.bib' }] }),
  ];
  const found = (named: boolean, query: string) => chosen(list, named, query).map((e) => e.sha);
  assert.deepEqual(found(false, ''), ['1', '2', '3']);
  assert.deepEqual(found(true, ''), ['2']);
  assert.deepEqual(found(false, 'emmy'), ['1']);
  assert.deepEqual(found(false, 'journal sent'), ['2']);
  assert.deepEqual(found(false, 'refs.bib'), ['3']);
  assert.deepEqual(
    byDay(list, now).map(([label, l]) => [label, l.length]),
    [
      ['Today', 1],
      ['Yesterday', 2],
    ],
  );
});

test('many versions in a row from a synced folder take two lines, and the others show when asked for', () => {
  const folder = (sha: string, seconds: number, more = {}) =>
    entry({ sha, time: 1e12 - seconds * 1000, message: 'Before changes from the synced folder', ...more });
  const show = (list: ReturnType<typeof entry>[], keep = '') =>
    gathered(list, (e) => e.sha === keep)
      .map(({ entry: e, more }) => e.sha + (more.length ? `+${more.map((m) => m.sha).join('')}` : ''))
      .join(' ');
  const run = ['a', 'b', 'c', 'd', 'e'].map((sha, i) => folder(sha, i * 5));
  assert.equal(show([entry({ sha: '1', time: 1e12 + 1 }), ...run, entry({ sha: '2', time: 1 })]), '1 a+bcd e 2');
  assert.equal(show(run, 'a'), 'a+bcd e');
  assert.equal(show(run, 'c'), 'a b c d e');
  assert.equal(show(run.slice(1)), 'b c d e');
  // A name, or a longer pause, ends a run.
  assert.equal(show(run.map((e) => (e.sha === 'c' ? { ...e, name: 'Sent' } : e))), 'a b c d e');
  assert.equal(show([...run, folder('f', 5000)]), 'a+bcd e f');
});

test('two versions are always compared from the older to the newer', () => {
  const [old, sel, late] = [1, 2, 3].map((n) => entry({ sha: String(n), time: n, parent: n > 1 ? String(n - 1) : null }));
  const all = [late, sel, old];
  assert.deepEqual(pairOf(sel, 'before', all), { from: '1', to: '2' });
  assert.deepEqual(pairOf(sel, 'now', all), { from: '2', to: 'WORKTREE' });
  assert.deepEqual(pairOf(sel, '3', all), { from: '2', to: '3' });
  assert.deepEqual(pairOf(late, '1', all), { from: '1', to: '3' });
  assert.deepEqual(pairOf(old, 'before', all), { from: null, to: '1' });
  assert.deepEqual(pairOf(sel, 'gone', all), { from: '1', to: '2' });
});
