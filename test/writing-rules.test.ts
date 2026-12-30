/** Our own rules for the writing in a paper: what each of them marks, and what it leaves alone. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proseOf } from '../shared/prose.js';
import { lineMarks, scan, sentencesOf, wholePaper, type Language, type WritingMark } from '../shared/writing.js';

/** What is marked in a line, as "words > fix". */
const say = (text: string, marks: WritingMark[]) => marks.map((m) => `${text.slice(m.from, m.to)} > ${m.fixes[0] ?? '?'}`);
const found = (line: string, rule: string, want = {}) =>
  say(
    line,
    lineMarks(line, [], want).filter((m) => m.rule === rule),
  );
/** Sentences with what has to be marked in them, and sentences with nothing to mark. */
const rule = (name: string, wrong: Record<string, string>, right: string[]) =>
  test(`rule ${name}`, () => {
    for (const [line, mark] of Object.entries(wrong)) assert.deepEqual(found(line, name), [mark], line);
    for (const line of right) assert.deepEqual(say(line, lineMarks(line)), [], line);
  });

rule(
  'Agreement',
  {
    'The result show a clear trend.': 'show > shows',
    'We find that the axial charge are consistent with it.': 'are > is',
    'The charge Zed are small.': 'are > is',
    'The measurements was repeated.': 'was > were',
    'Results has been published.': 'has > have',
    'These result are new.': 'result > results',
    'This results are new.': 'This > These',
    'This are the main points.': 'This are > This is',
    'We see that these is true.': 'these is > these are',
    'It allow us to see it.': 'allow > allows',
    'The sheet is thin, and it do not move.': 'do > does',
    'In this paper we presents a method.': 'presents > present',
    'The number of samples are small.': 'are > is',
    'Each of the samples were weighed.': 'were > was',
    'Each frames is stored.': 'frames > frame',
    'There is many reasons for this.': 'is > are',
    'There are a reason for this.': 'are > is',
    'Several problem were found.': 'problem > problems',
    'Many of the sample are bad.': 'sample > samples',
    'A small number of error remain.': 'error > errors',
    'Every samples was tested.': 'samples > sample',
    'Figure 2 show the result.': 'show > shows',
    'The effect of the changes are small.': 'are > is',
    'The authors claims that it works.': 'claims > claim',
    'The value increase with time.': 'increase > increases',
    'The rest of the paper are short.': 'are > is',
    'These outlier were removed.': 'outlier > outliers',
  },
  [
    'We require that the model follow the data.',
    'If the charge were larger, we would see it.',
    'The mass and the charge are known.',
    'Both the model and the data agree.',
    'Both method and theory are old.',
    'The results that are shown here agree.',
    'One of these is wrong.',
    'The two body problem is solved.',
    'A two parameter model is enough.',
    'The temperature increase with time is small.',
    'The set of values are listed below.',
    'There are a number of samples in it.',
    'There is a peak and there are two dips.',
    'Does the model show a peak?',
    'It is known, and it does help.',
    'The data are new, and these data were not used before.',
    'Figures 2 and 3 show the result.',
    'Several error sources remain.',
    'We measure a factor of ten increase in it.',
    'Those who are here know it.',
  ],
);
rule(
  'VerbForm',
  {
    'We did not depended on it.': 'depended > depend',
    'It does not needs contact.': 'needs > need',
    'The film can has a strong effect.': 'has > have',
    'The film may reduces it.': 'reduces > reduce',
    'We can to see the peak.': 'can to > can',
    'It is depend on the mass.': 'is depend > depends',
    'The paper is consisted of three parts.': 'is consisted of > consists of',
    'We seen this before.': 'seen > have seen',
    'We have showed that it works.': 'showed > shown',
    'We suggest to use it.': 'suggest to use > suggest using',
    'We would like to thanks the referee.': 'like to thanks > like to thank',
  },
  ['We can do it.', 'It does not need contact.', 'We have shown it to be so.', 'It is known to depend on the mass.', 'The effect will be small.'],
);
rule('Fewer', { 'We used less particles than before.': 'less > fewer', 'With less errors, it works.': 'less > fewer' }, [
  'It takes less time.',
  'It is less than five particles wide.',
]);
rule(
  'Confused',
  {
    'The method looses accuracy.': 'looses > loses',
    'This is do to the noise.': 'is do to the > is due to the',
    'The model and it’s parameters are fixed.': 'it’s parameters > its parameters',
    "The model and it's parameters are fixed.": "it's parameters > its parameters",
    'Its clear that this fails.': 'Its clear that > It is clear that',
    'We use principle component analysis.': 'principle component > principal component',
    'It was corrected, and than the line was fitted.': 'and than the > and then the',
  },
  ['The principle of it is old.', 'Its value is known.', 'What we do to the sample is simple.', 'It is larger than the first one.'],
);
rule('Usage', { 'In the other hand, it is small.': 'In the other hand > On the other hand', 'We can not exclude it.': 'can not > cannot' }, [
  'On the other hand, it is small.',
  'It is the same as before.',
  'We can not only see it but hear it.',
]);
rule('SpaceAfterStop', { 'We stopped.The next run began.': 'stopped.The > stopped. The' }, [
  'The file main.tex is short.',
  'See e.g. The Book.',
  'It took 3.5 hours.',
]);
rule('SpaceBefore', { 'It was hot , and we waited.': 'hot , > hot,' }, ['It was hot, and we waited.']);
rule('SpaceAfter', { 'We ran it,however it failed.': 'it,however > it, however' }, ['In 1,000 runs it failed.', 'We ran it, and it failed.']);
rule('Capital', { 'We stopped there. the next run began.': 'the > The' }, [
  'We used pip, conda etc. and it ran.',
  'See Smith et al. for more.',
  'We use approx. five of them.',
]);
rule(
  'Wordy',
  {
    'In order to see it, we wait.': 'In order to > To',
    'We wait due to the fact that it is slow.': 'due to the fact that > because',
    'A large number of tests were made.': 'A large number of > Many',
    'We utilized a code.': 'utilized > used',
  },
  ['It moves with respect to the wall.', 'We rely on the fact that it is so.', 'A majority of them voted.', 'We put it in order today.'],
);
rule(
  'Unneeded',
  {
    'It should be noted that the value is small.': 'It should be noted that the > The',
    'Here it is important to note that we wait.': 'it is important to note that we > we',
  },
  ['It should be small.', 'Note that the value is small.'],
);
test('rule Long', () => {
  const long = `${'The value is small and '.repeat(9)}it stays small.`;
  assert.deepEqual(found(long, 'Long'), ['The value > ?']);
  assert.deepEqual(found(long, 'Long', { long: false }), []);
  assert.deepEqual(found(`${'The value is small and '.repeat(8)}it stays.`, 'Long'), [], 'of 42 words');
  assert.deepEqual(found('We ran it. '.repeat(30), 'Long'), [], 'many short ones');
});
test('rule Passive is off until someone wants it', () => {
  const line = 'The samples were measured twice.';
  assert.deepEqual(found(line, 'Passive'), []);
  assert.deepEqual(found(line, 'Passive', { passive: true }), ['were measured > ?']);
  assert.deepEqual(found('We are interested in it, and it is based on that.', 'Passive', { passive: true }), []);
});
test('rule Claim wants a citation in the same sentence', () => {
  const claims = (src: string) => {
    const p = proseOf(src);
    return lineMarks(p.text, p.cites)
      .filter((m) => m.rule === 'Claim')
      .map((m) => p.text.slice(m.from, m.to));
  };
  assert.deepEqual(claims('It is well known that it decays.'), ['It is well known that']);
  assert.deepEqual(claims('Previous studies have shown that it decays.'), ['Previous studies have shown that']);
  assert.deepEqual(claims('It is well known that it decays~\\cite{a}.'), []);
  assert.deepEqual(claims('Studies have shown \\cite{a} that it decays. We agree.'), []);
  assert.deepEqual(claims('It is well known that it decays. We agree~\\cite{a}.'), ['It is well known that']);
  assert.deepEqual(claims('Our studies of it are new.'), []);
});

test('sentences end where they end', () => {
  const s = 'We see it in Fig. 2 and Ref. 3. It is, e.g. The Book, new! Is it? See Smith et al. (2020) for J. Doe. “Yes.” We do.';
  assert.deepEqual(
    sentencesOf(s).map(([a, b]) => s.slice(a, b)),
    ['We see it in Fig. 2 and Ref. 3.', 'It is, e.g. The Book, new!', 'Is it?', 'See Smith et al. (2020) for J. Doe.', '“Yes.”', 'We do.'],
  );
});

// ---------------------------------------------------------------- the whole paper
const paper = (files: Record<string, string> | string, language: Language = null) => {
  const read = Object.entries(typeof files === 'string' ? { 'main.tex': files } : files).map(([path, src]) => ({ path, src, p: proseOf(src) }));
  const all = wholePaper(
    read.map(({ path, src, p }) => [path, scan(src, p)]),
    language,
  );
  return read.flatMap(({ path, p }) => all.files.get(path)!.map((m) => `${read.length > 1 ? `${path}: ` : ''}${m.rule} ${say(p.text, [m])[0]}`));
};
test('an abbreviation that nobody explains is marked once, where it comes first', () => {
  assert.deepEqual(paper('We use PIV here. Then PIV again, and PIV.'), ['Unexplained PIV > ?']);
  assert.deepEqual(paper({ 'a.tex': 'We use PIV here.', 'b.tex': 'Then PIV again.' }), ['a.tex: Unexplained PIV > ?']);
  assert.deepEqual(paper('We use PIV here, once.'), []);
  assert.deepEqual(paper('We use particle image velocimetry (PIV). Then PIV again.'), []);
  assert.deepEqual(paper('We use PIV (particle image velocimetry). Then PIV again.'), []);
  assert.deepEqual(paper({ 'a.tex': 'Then PIV and PIV.', 'b.tex': 'We use particle image velocimetry (PIV).' }), []);
  assert.deepEqual(paper('\\newacronym{piv}{PIV}{particle image velocimetry} We use PIV and PIV.'), []);
  assert.deepEqual(paper('\\DeclareAcronym{piv}{short=PIV, long=particle image velocimetry} We use PIV and PIV.'), []);
  assert.deepEqual(paper('The DNA and the DNA. Part II and Part II. A CPU has a CPU. The SU(3) of SU(3).'), []);
  assert.deepEqual(paper('ALL THIS SHOUTS AND SHOUTS'), []);
});
test('an abbreviation is explained once, and once more behind the abstract', () => {
  const twice = 'We use particle image velocimetry (PIV). Then particle image velocimetry (PIV) again.';
  assert.deepEqual(paper(twice), ['ExplainedTwice PIV > ?']);
  assert.deepEqual(paper('\\begin{abstract}We use particle image velocimetry (PIV).\\end{abstract} We use particle image velocimetry (PIV) and PIV.'), []);
  assert.deepEqual(paper('We use one group (PIV). It is the other group (PIV) again.'), ['Unexplained PIV > ?'], 'no word there starts with it');
});
test('US and UK spelling side by side: the rarer one is marked', () => {
  assert.deepEqual(paper('The colour and the behaviour of the Color.'), ['Ocean Color > Colour']);
  assert.deepEqual(paper('The color and the behavior of the centre.'), ['Ocean centre > center']);
  assert.deepEqual(paper('We analyse and analyse, then we analyzed.'), ['Ocean analyzed > analysed']);
  assert.deepEqual(paper('The color and the behavior of the center.'), []);
  assert.deepEqual(paper('The colour of a computer program and a voltmeter.'), []);
  assert.deepEqual(paper('The analyses of the color.'), []);
  assert.deepEqual(paper('The colour and the behaviour.', 'us'), ['Ocean colour > color', 'Ocean behaviour > behavior']);
  assert.deepEqual(paper({ 'a.tex': 'The colour and the behaviour.', 'b.tex': 'The color.' }), ['b.tex: Ocean color > colour']);
});
test('-ise and -ize side by side, where a word has both', () => {
  assert.deepEqual(paper('We normalize and organize, and we minimise.'), ['IzeIse minimise > minimize']);
  assert.deepEqual(paper('We normalize the colour, which is Oxford spelling.'), []);
  assert.deepEqual(paper('We normalize the noise, revise it, and otherwise raise a precise size.'), []);
});
test('two right ways to write a thing, in one paper', () => {
  assert.deepEqual(paper('We move towards it, towards it and toward it.'), ['Hyphen toward > towards']);
  assert.deepEqual(paper('The data are new, the data are small and the data is here.'), ['Hyphen is > are']);
  assert.deepEqual(paper('The data is new. The data is small. The data were good.'), ['Hyphen were > was']);
  assert.deepEqual(paper('We take 10,000 steps, 20,000 steps and 30000 steps.'), ['Hyphen 30000 > 30,000']);
  assert.deepEqual(paper('We take a bayesian model, a Bayesian fit and one more Bayesian fit.'), ['Hyphen bayesian > Bayesian']);
  assert.deepEqual(paper('A green line, a green line and the Green function.'), [], 'a name and a colour');
  assert.deepEqual(paper('In the Standard Model, a model is a model.'), []);
});
test('one word written in two ways', () => {
  assert.deepEqual(paper('A nonlinear and a nonlinear and a non-linear one.'), ['Hyphen non-linear > nonlinear']);
  assert.deepEqual(paper('Two non-linear and non-linear and a nonlinear one.'), ['Hyphen nonlinear > non-linear']);
  assert.deepEqual(paper('The dataset, the dataset and the data set.'), ['Hyphen data set > dataset']);
  assert.deepEqual(paper('The cross section, and a cross-section measurement.'), []);
  assert.deepEqual(paper('We recover it and re-cover the chair.'), []);
  assert.deepEqual(paper('See it in Fig.~\\ref{a}, in Fig.~\\ref{b} and in Figure~\\ref{c}.'), ['Reference Figure > Fig.']);
  assert.deepEqual(paper('We see it in Fig.~\\ref{a}. Figure~\\ref{b} has more.'), [], 'a sentence starts with the whole word');
  assert.deepEqual(paper('It is 5\\% of it, 6\\% there and 3 percent here.'), ['Percent percent > %']);
});
