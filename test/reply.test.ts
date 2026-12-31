/** Splitting decision letters into points, and writing the answer. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { macrosOf, paragraphAt, passagesOf, pointName, relocate, ReplyBook, splitLetter, type NewPoint } from '../shared/reply.js';
import { letterInput, letterMarkdown, letterTex, type LetterInput } from '../shared/letter.js';

/** One line for each point: who, which part, the reviewer's own number, and how it starts. */
const outline = (letter: string, words = 4) =>
  splitLetter(letter).points.map((p) => [p.reviewer, p.part, p.label, p.text.split(/\s+/).slice(0, words).join(' ')].filter(Boolean).join(' | '));

test('an Elsevier letter: "Reviewer #1:" with the text on the same line, numbered points', () => {
  const letter = `Ms. Ref. No.: JCP-D-24-00123
Title: Engines
Journal of Computational Physics

Dear Dr. Lovelace,

Reviewers have now commented on your paper. You will see that they are advising that you revise your manuscript.

For your guidance, reviewers' comments are appended below.

Yours sincerely,

Jane Doe
Associate Editor
Journal of Computational Physics

Reviewers' comments:

Reviewer #1: The manuscript presents a new engine. I recommend publication after minor changes.

1. The abstract is too long. Please
shorten it.

2. Figure 3 is hard to read. The labels are too small, and
the colors cannot be told apart in print.

This matters for color-blind readers too.

3. Reference 12 lacks a year.



Reviewer #2: This is an interesting paper, but I have two concerns.

1) The error analysis covers only 2 of the 5 runs.
2) Why was 1.5 mm chosen in Eq. (3)?


In compliance with data protection regulations, you may request that we remove your personal registration details at any time.`;
  assert.deepEqual(outline(letter), [
    'Reviewer 1 | The manuscript presents a',
    'Reviewer 1 | 1 | The abstract is too',
    'Reviewer 1 | 2 | Figure 3 is hard',
    'Reviewer 1 | 3 | Reference 12 lacks a',
    'Reviewer 2 | This is an interesting',
    'Reviewer 2 | 1 | The error analysis covers',
    'Reviewer 2 | 2 | Why was 1.5 mm',
  ]);
  const { points, before } = splitLetter(letter);
  assert.equal(points[1].text, 'The abstract is too long. Please shorten it.');
  assert.match(points[2].text, /told apart in print\.\n\nThis matters for color-blind readers too\.$/);
  assert.equal(points[6].text, 'Why was 1.5 mm chosen in Eq. (3)?');
  assert.match(before, /^Ms\. Ref\. No/);
  assert.match(before, /Associate Editor/);
});

test('an APS letter: referees with letters, points in prose and in parentheses', () => {
  const letter = `Re: DZE1051
    Conformal algebra of engines
    by Ada Lovelace

Dear Dr. Lovelace,

The above manuscript has been reviewed by two of our referees.

Yours sincerely,
Urs Someone
Associate Editor
Physical Review D

----------------------------------------------------------------------
Report of Referee A -- DZE1051/Lovelace
----------------------------------------------------------------------

In this work the author studies engines.

The results are new and correct as far as I can tell.

----------------------------------------------------------------------
Second Report of Referee B -- DZE1051/Lovelace
----------------------------------------------------------------------

The author has answered most of my questions. Two remain:

(1) The sign in Eq. (7) is still wrong.

(2) The limit m -> 0 is not discussed.

I can recommend the paper once these are settled.`;
  assert.deepEqual(outline(letter), [
    'Referee A | In this work the',
    'Referee A | The results are new',
    'Referee B | The author has answered',
    'Referee B | 1 | The sign in Eq.',
    'Referee B | 2 | The limit m ->',
  ]);
});

test('ScholarOne: "Reviewer: 1", "Comments to the Author", major and minor lists that start over', () => {
  const letter = `Reviewer(s)' Comments to Author:

Associate Editor
Comments to the Author:
Please answer all points in detail.

Reviewer: 1

Comments to the Author
The paper is well written.

Major comments:
1. The baseline is weak.
2. There is no ablation.

Minor comments:
1. Typo in line 3.
2. "its" should be "it's" in line 40.
3. The caption of Fig. 2.

Reviewer: 2

Recommendation: Major Revision

Comments:
I have the following remarks.
- The code is not available.
- The data are
  not described.`;
  assert.deepEqual(outline(letter), [
    'Associate editor | Please answer all points',
    'Reviewer 1 | The paper is well',
    'Reviewer 1 | Major comments | 1 | The baseline is weak.',
    'Reviewer 1 | Major comments | 2 | There is no ablation.',
    'Reviewer 1 | Minor comments | 1 | Typo in line 3.',
    'Reviewer 1 | Minor comments | 2 | "its" should be "it\'s"',
    'Reviewer 1 | Minor comments | 3 | The caption of Fig.',
    'Reviewer 2 | I have the following',
    'Reviewer 2 | The code is not',
    'Reviewer 2 | The data are not',
  ]);
});

test('EasyChair and OpenReview reviews, with their dashed and starred headings', () => {
  const easy = `SUBMISSION: 12
TITLE: Engines

----------------------- REVIEW 1 ---------------------
SUBMISSION: 12
TITLE: Engines
AUTHORS: Ada Lovelace

----------- Overall evaluation -----------
SCORE: 1 (weak accept)
----- TEXT:
The paper is fine.

Q1: What is the cost?
Q2: Does it scale?

----------------------- REVIEW 2 ---------------------
SUBMISSION: 12
TITLE: Engines
AUTHORS: Ada Lovelace

----------- Overall evaluation -----------
SCORE: -1 (weak reject)
----- TEXT:
I am not convinced.`;
  assert.deepEqual(outline(easy), [
    'Reviewer 1 | The paper is fine.',
    'Reviewer 1 | 1 | What is the cost?',
    'Reviewer 1 | 2 | Does it scale?',
    'Reviewer 2 | I am not convinced.',
  ]);
  const open = `Official Review of Submission1234 by Reviewer aB3d

**Summary:**
The paper proposes an engine.

**Strengths:**
- Clear writing.
- Good results.

**Weaknesses:**
1. Limited baselines.
2. No theory.

**Questions:**
How does it compare with steam?`;
  assert.deepEqual(outline(open), [
    'Reviewer aB3d | Summary | The paper proposes an',
    'Reviewer aB3d | Strengths | Clear writing.',
    'Reviewer aB3d | Strengths | Good results.',
    'Reviewer aB3d | Weaknesses | 1 | Limited baselines.',
    'Reviewer aB3d | Weaknesses | 2 | No theory.',
    'Reviewer aB3d | Questions | How does it compare',
  ]);
});

test('a web form pasted with headings and text on one line, ratings apart and sign-offs left out', () => {
  const letter = `Official Review of Submission12 by Reviewer aB3d
Summary: The paper is ok.
Weaknesses: Not novel.
Questions: None
Rating: 3
Confidence: 4

Official Review of Submission12 by Reviewer Xy9z
**Summary:** Engines are studied.
**Soundness:** 3 good
**Weaknesses:**
1. No baseline.
2. No theory.
**Questions:** How does it scale?
Does it halt?
**Flag For Ethics Review:** No ethics review needed.
**Rating:**
6: marginally above the acceptance threshold
**Confidence:** 4
**Code Of Conduct:** Yes`;
  assert.deepEqual(outline(letter), [
    'Reviewer aB3d | Summary | The paper is ok.',
    'Reviewer aB3d | Weaknesses | Not novel.',
    'Reviewer Xy9z | Summary | Engines are studied.',
    'Reviewer Xy9z | Weaknesses | 1 | No baseline.',
    'Reviewer Xy9z | Weaknesses | 2 | No theory.',
    'Reviewer Xy9z | Questions | How does it scale?',
  ]);
  const { points, ratings } = splitLetter(letter);
  assert.equal(points.at(-1)!.text, 'How does it scale?\nDoes it halt?');
  assert.deepEqual(
    ratings.map((r) => `${r.reviewer}: ${r.text}`),
    [
      'Reviewer aB3d: Rating: 3',
      'Reviewer aB3d: Confidence: 4',
      'Reviewer Xy9z: Soundness: 3 good',
      'Reviewer Xy9z: Rating: 6: marginally above the acceptance threshold',
      'Reviewer Xy9z: Confidence: 4',
    ],
  );
  const journal = splitLetter(`Reviewer 1
1. Shorten it.
2. The significance: it is unclear to me.
We look forward to receiving your revised manuscript.

Yours sincerely,
The Editors
Journal of Engines`);
  assert.deepEqual(
    journal.points.map((p) => p.text),
    ['Shorten it.', 'The significance: it is unclear to me.'],
  );
  assert.equal(splitLetter('Reviewer 1\nBest regards,\nA\n\n1. Point one.\n2. Point two.').points.length >= 2, true, 'text after a sign-off is not lost');
});

test('Nature and PLOS: long headings, and answers to a form that are no points', () => {
  const letter = `Reviewer #1 (Remarks to the Author):

The authors show a striking effect. However:

Point 1. The sample is small.
Point 2: Controls are missing.

Reviewer #2 (Comments to the Author (Required)):

See attached.`;
  assert.deepEqual(outline(letter), [
    'Reviewer 1 | The authors show a',
    'Reviewer 1 | 1 | The sample is small.',
    'Reviewer 1 | 2 | Controls are missing.',
    'Reviewer 2 | See attached.',
  ]);
  const plos = `1. Is the manuscript technically sound, and do the data support the conclusions?

Reviewer #1: Yes

Reviewer #2: Partly

**********

2. Has the statistical analysis been performed appropriately and rigorously?

Reviewer #1: Yes

Reviewer #2: No

**********

5. Review Comments to the Author

Reviewer #1: 1. Define the cohort.
2. Give the age range.

Reviewer #2: The statistics need work.`;
  assert.deepEqual(outline(plos), ['Reviewer 1 | 1 | Define the cohort.', 'Reviewer 1 | 2 | Give the age range.', 'Reviewer 2 | The statistics need work.']);
});

test('a sentence that begins with a reviewer is no heading', () => {
  const letter = `Reviewer 1:
Reviewer 2 and I seem to disagree on this. I find the proof complete.

Reviewer 2 has raised the same point before.

Referee B
1. Reviewer 1 is right about the proof.`;
  assert.deepEqual(outline(letter, 6), [
    'Reviewer 1 | Reviewer 2 and I seem to',
    'Reviewer 1 | Reviewer 2 has raised the same',
    'Referee B | 1 | Reviewer 1 is right about the',
  ]);
});

test('numbers in the text are not taken for points', () => {
  const letter = `Reviewer 1
1. The mass is
2. This is a separate point, although the line above ends early.
3. In 2019 the group published
2020. That is a year at the start of a line.
4. The value
1.5 is wrong.
[1] A. Bee, Title, 2001.`;
  assert.deepEqual(outline(letter, 3), [
    'Reviewer 1 | 1 | The mass is',
    'Reviewer 1 | 2 | This is a',
    'Reviewer 1 | 3 | In 2019 the',
    'Reviewer 1 | 4 | The value 1.5',
  ]);
  // Sub-points stay with their point.
  const nested = `Reviewer 1
1. The method:
 a) is slow,
 b) is not described.
2. The results:
 - are few
 - are old`;
  assert.deepEqual(outline(nested, 2), ['Reviewer 1 | 1 | The method:', 'Reviewer 1 | 2 | The results:']);
  assert.match(splitLetter(nested).points[0].text, /a\) is slow,\n\s*b\) is not described\./);
  const dotted = `Referee 1
1.1 First thing.
1.2 Second thing.
2.1 Third thing.`;
  assert.deepEqual(outline(dotted, 2), ['Referee 1 | 1.1 | First thing.', 'Referee 1 | 1.2 | Second thing.', 'Referee 1 | 2.1 | Third thing.']);
});

test('a letter pasted from a mail with quote marks, other line ends and hard spaces', () => {
  const letter =
    '> Referee: 1\r\n>\r\n> 1.\u00a0First point\r\n> goes on here and is long enough to be a wrapped line of a mail\r\n> to the end.\r\n>\r\n> 2.\u00a0Second point.\r\n';
  const { points } = splitLetter(letter);
  assert.deepEqual(points, [
    { reviewer: 'Referee 1', part: '', label: '1', text: 'First point goes on here and is long enough to be a wrapped line of a mail to the end.' },
    { reviewer: 'Referee 1', part: '', label: '2', text: 'Second point.' },
  ]);
});

test('a letter without headings is one reviewer, and nothing at all gives nothing', () => {
  assert.deepEqual(outline('The paper is good.\n\nPlease fix the typos.'), ['Reviewer | The paper is good.', 'Reviewer | Please fix the typos.']);
  assert.deepEqual(outline('First Referee\nGood.\n\nSecond Referee\nBad.'), ['Referee 1 | Good.', 'Referee 2 | Bad.']);
  assert.deepEqual(outline("Editor's comments:\nPlease shorten.\n\nReferee report:\nFine."), ['Editor | Please shorten.', 'Referee | Fine.']);
  assert.deepEqual(outline('  \n \n'), []);
  assert.deepEqual(outline('Reviewer 1\n\nReviewer 2\n'), []);
  const long = `Reviewer 1\n${'word '.repeat(200_000)}`;
  assert.equal(splitLetter(long).points.length, 1);
});

const many = (list: Partial<NewPoint>[]) => list.map((p) => ({ reviewer: 'Reviewer 1', part: '', label: '', text: 'x', ...p }));

test('points are added, changed, split, merged and removed, and an old copy is refused', () => {
  const b = new ReplyBook(
    [],
    (() =>
      (
        (n) => () =>
          `p${n++}`
      )(1))(),
    () => 5,
  );
  b.add(
    many([
      { label: '1', text: 'First sentence. Second sentence.' },
      { label: '2', text: 'Other' },
      { reviewer: 'Reviewer 2', label: '1', text: 'Else' },
    ]),
  );
  assert.deepEqual(
    b.points.map((p) => [p.id, p.state, p.version]),
    [
      ['p1', 'todo', 1],
      ['p2', 'todo', 1],
      ['p3', 'todo', 1],
    ],
  );
  assert.equal(pointName(b.points[0]), 'Point 1');

  b.change('p1', 1, { answer: 'We agree.', state: 'done' }, 'Ada');
  assert.deepEqual([b.points[0].answer, b.points[0].state, b.points[0].version, b.points[0].by], ['We agree.', 'done', 2, 'Ada']);
  assert.throws(
    () => b.change('p1', 1, { answer: 'Mine' }, 'Bob'),
    (e: Error & { status: number }) => e.status === 409 && /Ada/.test(e.message),
  );
  assert.throws(() => b.change('nope', 1, { answer: 'x' }, 'Bob'), /no longer there/);
  assert.throws(() => b.change('p1', 2, { state: 'maybe' }, 'Bob'), /state/);

  b.split('p1', 2, 15, 'Ada');
  assert.deepEqual(
    b.points.map((p) => p.text),
    ['First sentence.', 'Second sentence.', 'Other', 'Else'],
  );
  assert.deepEqual([b.points[1].answer, b.points[1].state, b.points[1].label], ['', 'todo', '']);
  assert.throws(() => b.split('p1', 3, 0, 'Ada'), /cursor/);

  b.change('p4', 1, { answer: 'More.' }, 'Ada');
  b.merge('p4', 2, 'Ada');
  assert.deepEqual(b.points[0].text, 'First sentence.\n\nSecond sentence.');
  assert.equal(b.points[0].answer, 'We agree.\n\nMore.');
  assert.equal(b.points[0].state, 'todo', 'a point with something new in it is not done');
  assert.throws(() => b.merge('p1', b.points[0].version, 'Ada'), /first/);
  assert.throws(() => b.merge('p3', 1, 'Ada'), /first/, 'not across reviewers');

  assert.throws(() => b.remove('p1', 1), /changed this point/, 'someone wrote an answer since');
  const p2 = b.points[1];
  b.remove('p2', p2.version);
  assert.deepEqual(
    b.points.map((p) => p.id),
    ['p1', 'p3'],
  );
  b.restore(['p2']);
  assert.deepEqual(b.points[1], p2, 'with its answer, where it stood');
  assert.throws(() => b.restore(['p2']), /cannot be brought back/);
  assert.throws(() => b.restore(['p4']), /joined to another/);
  const all = b.points;
  b.clear();
  assert.deepEqual(b.points, []);
  b.restore(all.map((p) => p.id));
  assert.deepEqual(b.points, all);
});

test('links keep the passage they show, and find it again when lines have moved', () => {
  const b = new ReplyBook(
    [],
    () => 'a',
    () => 0,
  );
  b.add(many([{}]));
  b.change(
    'a',
    1,
    { links: [{ kind: 'place', file: 'main.tex', line: 3, quote: 'New text here.', junk: 1 }, { kind: 'x' }, { kind: 'place', file: '../etc', quote: 'x' }] },
    'Ada',
  );
  assert.deepEqual(b.points[0].links, [{ kind: 'place', file: 'main.tex', line: 3, quote: 'New text here.' }]);
  assert.deepEqual(relocate(b.points[0].links[0], 'one\ntwo\nthree\nfour New  text\nhere. five'), { line: 4, there: true });
  assert.deepEqual(relocate(b.points[0].links[0], 'Nothing like it'), { line: 3, there: false });
});

test('what changed between two versions comes as passages', () => {
  const diff = `diff --git a/main.tex b/main.tex
--- a/main.tex
+++ b/main.tex
@@ -1,4 +1,5 @@
 Same
-Old line
+New line
+Another
 Same
 Same
@@ -20,2 +21,1 @@
 x
-Gone
\\ No newline at end of file
`;
  assert.deepEqual(passagesOf('main.tex', diff), [
    { file: 'main.tex', line: 2, quote: 'New line\nAnother', was: 'Old line' },
    { file: 'main.tex', line: 22, quote: '', was: 'Gone' },
  ]);
});

const sample = () => {
  const b = new ReplyBook(
    [],
    (
      (n) => () =>
        `p${n++}`
    )(1),
    () => 0,
  );
  b.add([
    { reviewer: 'Reviewer 1', part: '', label: '', text: 'A fine paper & a “good” read; 100% new. α ≤ β → γ, naïve Müller 中 #1 a_b x^2 {ok} \\cmd ~ $5 <b>' },
    { reviewer: 'Reviewer 1', part: 'Major comments', label: '1', text: 'First.\n\nSecond paragraph.' },
    { reviewer: 'Referee B', part: '', label: '2', text: 'Wrong.' },
  ]);
  b.change('p1', 1, { answer: 'Thanks. We gain 5% & more, with $E_0 = \\bra{x} \\alpha_1$ in file_name and \\textbf{bold}.', state: 'done' }, 'Ada');
  b.change(
    'p2',
    1,
    {
      answer: 'An open brace { and a lone $ sign.\n\n- one\n- two',
      links: [
        {
          kind: 'version',
          file: 'main.tex',
          line: 12,
          quote: 'We use $\\bra{x}$ from~\\cite{a,b} (see \\eqref{eq:1}). \\label{x} 50\\% \\unknown{z} % a comment',
          was: 'Old.',
        },
        { kind: 'place', file: 'my_file.tex', line: 3, quote: '\\begin{equation}\n a &= b \\\\' },
        { kind: 'change', file: 'main.tex', line: 4, quote: '', was: 'Dropped \\emph{text}.' },
      ],
    },
    'Ada',
  );
  return b.points;
};

test('the letter has every point, answer and quotation, and says what has no answer', () => {
  const tex = letterTex(sample(), { title: 'Engines & Co', macros: macrosOf(['\\newcommand{\\bra}[1]{\\langle #1 |}\n\\newcommand\\unused{x}']) });
  assert.match(tex, /^\\documentclass/);
  assert.match(tex, /Engines \\& Co/);
  assert.match(tex, /\\section\*\{Reviewer 1\}/);
  assert.match(tex, /100\\% new/);
  assert.match(tex, /\\ensuremath\{\\alpha\}/);
  assert.match(tex, /5\\% \\& more/);
  assert.match(tex, /\$E_0 = \\bra\{x\} \\alpha_1\$/);
  assert.match(tex, /file\\_name/);
  assert.match(tex, /\\providecommand\{\\bra\}\[1\]\{\\langle #1 \|\}/);
  assert.doesNotMatch(tex, /unused|a comment/);
  assert.match(tex, /no answer yet/i);
  assert.match(tex, /main\.tex, line 12/);
  const md = letterMarkdown(sample(), { title: 'Engines & Co' });
  assert.match(md, /^# Response to the reviewers\n/);
  assert.match(md, /## Reviewer 1\n/);
  assert.match(md, /### Major comments, point 1\n\n> First\.\n>\n> Second paragraph\.\n/);
  assert.match(md, /\*\*Taken out\*\* \(main\.tex/);
});

test('citations and references in the letter carry the numbers of the paper', () => {
  const answer = (text: string, input: Partial<LetterInput>) => {
    const b = new ReplyBook([], () => 'p1');
    b.add([{ reviewer: 'Reviewer 1', part: '', label: '1', text: 'Why?' }]);
    b.change('p1', 1, { answer: text }, 'Ada');
    return { tex: letterTex(b.points, { title: 'T', ...input }), md: letterMarkdown(b.points, { title: 'T', ...input }) };
  };
  const aux = `\\bibcite{smith2020}{3}
\\bibcite{lee_x}{1}
\\newlabel{eq:1}{{4.2}{7}{Engines}{equation.4.2}{}}
\\newlabel{sec:a}{{2}{3}}`;
  const input = letterInput('T', '', [], { aux: [aux], bbl: null });
  const text =
    'See \\cite{smith2020,lee_x}, \\citep[see][p.~5]{smith2020}, \\cite[Fig. 2]{gone_key}, Eq.~\\eqref{eq:1} on page~\\pageref{eq:1} in Sec.~\\ref{sec:a}, \\ref{new_one}.';
  const { tex, md } = answer(text, input);
  assert.ok(tex.includes('See [3, 1], [see 3, p.~5], [gone\\_key, Fig. 2], Eq.~(4.2) on page~7 in Sec.~2, (new\\_one).'), tex.split('Why?')[1]);
  assert.ok(md.includes('See [3, 1], [see 3, p.~5], [gone_key, Fig. 2], Eq.~(4.2) on page~7'), md);

  const entry = (key: string, fields: string) => `  \\entry{${key}}{article}{}\n${fields}  \\endentry\n`;
  const names = (...list: string[]) =>
    `    \\name{author}{${list.length}}{}{%\n${list.map((n) => `      {{hash=X}{%\n         family={${n}},\n         familyi={X\\bibinitperiod}}}%\n`).join('')}    }\n`;
  const bbl = `\\datalist[entry]{nty/global//global/global}\n${entry('b', `${names('Lee')}    \\field{labelalpha}{Lee21}\n    \\field{year}{2021}\n`)}${entry('a', `${names('Zee', 'Yu', 'Bo')}    \\field{labelalpha}{ZYB20}\n    \\field{year}{2020}\n`)}\\enddatalist\n`;
  const cites = (options: string) => Object.fromEntries(letterInput('T', '', [`\\usepackage[${options}]{biblatex}`], { aux: [], bbl }).cites!);
  assert.deepEqual(cites('backend=biber'), { b: '1', a: '2' });
  assert.deepEqual(cites('style=alphabetic'), { b: 'Lee21', a: 'ZYB20' });
  assert.deepEqual(cites('style=authoryear-comp'), { b: 'Lee, 2021', a: 'Zee et al., 2020' });
});

test('a line is quoted with its paragraph', () => {
  const text = 'One\n\nTwo a\nTwo b\nTwo c\n\nThree';
  assert.deepEqual(paragraphAt(text, 4), { line: 3, quote: 'Two a\nTwo b\nTwo c' });
  assert.deepEqual(paragraphAt(text, 99), { line: 7, quote: 'Three' });
  assert.deepEqual(paragraphAt('\\section{A}\nText\nmore\n\\end{document}', 2), { line: 2, quote: 'Text\nmore' });
  assert.ok(paragraphAt('x\n'.repeat(500), 250).quote.split('\n').length < 40);
});
