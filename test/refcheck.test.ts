import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arxivIn, doiIn, niceKey, parseBib, samePaper, tidy } from '../shared/bibtex.js';
import {
  checkReferences,
  citationsIn,
  citedEntries,
  fixReferences,
  likeness,
  pickRecord,
  reportText,
  type CheckInput,
  type CrossrefRecord,
} from '../shared/refcheck.js';

const input = (tex: string, bib: string, more: Partial<CheckInput> = {}): CheckInput => ({
  files: [
    { path: 'main.tex', text: tex },
    { path: 'refs.bib', text: bib },
  ],
  ...more,
});
const kinds = (i: CheckInput) => checkReferences(i).findings.map((f) => `${f.kind} ${f.key}`);
/** The files after pressing the button of the finding that matches. */
function fix(i: CheckInput, which: RegExp): Record<string, string> {
  const ids = checkReferences(i)
    .findings.filter((f) => which.test(f.id) && f.fix)
    .map((f) => f.id);
  assert.ok(ids.length, `no fix for ${which}`);
  const { edits, fixed } = fixReferences(i, ids);
  assert.deepEqual(fixed.sort(), ids.sort());
  return Object.fromEntries(
    i.files.map(({ path, text }) => [path, (edits.get(path) ?? []).reduceRight((t, e) => t.slice(0, e.from) + e.insert + t.slice(e.to), text)]),
  );
}
const paper = (key: string, title = key, more = '') =>
  `@article{${key},\n  title = {${title}},\n  author = {Noether, Emmy},\n  journal = {Annals},\n  year = 1918${more}\n}\n`;

test('citations are found in natbib, biblatex and home-made commands, and not in comments', () => {
  const keys = (tex: string) => citationsIn('a.tex', tex).map((g) => g.map((c) => c.key).join('+'));
  assert.deepEqual(keys('\\cite{a} \\citep[see][p.~2]{b, c}\\citet*{d}\n\\nocite{*}'), ['a', 'b+c', 'd', '*']);
  assert.deepEqual(keys('\\parencites[1]{a}[2]{b}{c} \\volcite{2}{d} \\citeauthor {e} \\mycite{f}'), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(keys('% \\cite{a}\n\\verb|\\cite{b}| \\citestyle{plain} \\newcommand{\\x}[1]{\\cite{#1}} \\begin{comment}\\cite{c}\\end{comment}'), []);
  const [g] = citationsIn('a.tex', 'one\ntwo \\cite{ab,\n  cd}');
  assert.deepEqual(
    g.map((c) => c.line),
    [2, 3],
  );
});

test('entries that are missing, never cited, or needed by another one', () => {
  const bib = `${paper('used')}${paper('unused')}@inproceedings{talk, title={Talk}, author={A, B}, crossref={conf}}\n@proceedings{conf, title={Conf}, year=2001}`;
  assert.deepEqual(kinds(input('\\cite{used,gone,talk}', bib)), ['missing gone', 'unused unused']);
  assert.deepEqual(kinds(input('\\cite{gone}\\nocite{*}', bib)), ['missing gone']);
  assert.deepEqual(kinds(input('\\cite{own}\\begin{thebibliography}{9}\\bibitem[O]{own} X\\end{thebibliography}', '')), []);
});

test('a key that is nearly right can be corrected everywhere', () => {
  const i = input('\\cite{Noether_1918} and \\citep[p. 2]{x,Noether_1918}', paper('noether1918') + paper('x', 'Other'));
  assert.equal(checkReferences(i).findings[0].fix, 'Cite noether1918');
  assert.equal(fix(i, /missing/)['main.tex'], '\\cite{noether1918} and \\citep[p. 2]{x,noether1918}');
});

test('two entries for one paper become one, and the citations follow', () => {
  const bib = `${paper('a', 'On {TMD}s')}\n${paper('b', 'On TMDs', ',\n  doi = {https://doi.org/10.1000/ABC}')}\n${paper('c', 'Something else', ',\n  crossref = {a}')}`;
  const i = input('\\cite{a}, \\cite{a,b}, \\cite{b,c,a}, \\cite{c,a,b}', bib);
  const dup = checkReferences(i).findings.find((f) => f.kind === 'duplicate')!;
  // The one with a DOI stays.
  assert.equal(dup.key, 'a');
  assert.match(dup.text, /same title and year as b/);
  const out = fix(i, /duplicate/);
  assert.equal(out['main.tex'], '\\cite{b}, \\cite{b}, \\cite{b,c}, \\cite{c,b}');
  assert.deepEqual(
    parseBib(out['refs.bib']).map((e) => e.key),
    ['b', 'c'],
  );
  assert.match(out['refs.bib'], /^@article\{b/);
  assert.match(out['refs.bib'], /crossref = \{b\}/);
});

test('the same DOI or arXiv number counts, and two introductions by different people do not', () => {
  const one = (s: string) => parseBib(s)[0];
  assert.ok(samePaper(one('@article{a, doi={10.1000/Ab}}'), one('@article{b, doi={https://dx.doi.org/10.1000/aB}}')));
  assert.ok(samePaper(one('@misc{a, eprint={1706.03762v5}, archivePrefix={arXiv}}'), one('@article{b, journal={arXiv preprint arXiv:1706.03762}}')));
  assert.ok(
    !samePaper(
      one('@incollection{a, title={Introduction}, author={Li, A}, year=2020}'),
      one('@incollection{b, title={Introduction}, author={Wu, B}, year=2020}'),
    ),
  );
});

test('a key used twice is a problem; the copy can go when it is the same paper', () => {
  const same = input('\\cite{a}', `${paper('a')}\n${paper('a')}`);
  assert.equal(fix(same, /duplicate/)['refs.bib'].match(/@article/g)!.length, 1);
  const other = checkReferences(input('\\cite{a}', paper('a', 'One') + paper('a', 'Two'))).findings;
  assert.equal(other.length, 1);
  assert.equal(other[0].fix, undefined);
});

test('missing fields, by entry type', () => {
  const text = (bib: string) =>
    checkReferences(input('\\nocite{*}', bib))
      .findings.filter((f) => f.kind === 'fields')
      .map((f) => f.text);
  assert.deepEqual(text('@article{a, title={T}, year=2000}'), ['An @article needs these fields: author and journal.']);
  assert.deepEqual(text('@article{a, title={T}, author={A}, date={2000-01}, journaltitle={J}}'), []);
  assert.deepEqual(text('@article{a, title={T}, author={A}, year=2000, eprint={1706.03762}}'), []);
  assert.deepEqual(text('@phdthesis{a, title={T}, author={A}, year=2000}'), ['An @phdthesis needs this field: school.']);
  assert.match(text('@article{a, title={T}, author={A}')[0], /no closing brace/);
});

test('DOIs and arXiv numbers', () => {
  assert.equal(doiIn('https://doi.org/10.1103/PhysRevD.96.094508.'), '10.1103/PhysRevD.96.094508');
  assert.equal(doiIn('see (10.1000/x)'), '10.1000/x');
  assert.equal(
    doiIn('10.1002/(SICI)1097-0258(19980815)17:15<1661::AID-SIM968>3.0.CO;2-2'),
    '10.1002/(SICI)1097-0258(19980815)17:15<1661::AID-SIM968>3.0.CO;2-2',
  );
  assert.equal(doiIn('10.1000/a\\_b'), '10.1000/a_b');
  assert.equal(doiIn('11.1000/x'), null);
  assert.equal(arxivIn('https://arxiv.org/abs/1706.03762v5'), '1706.03762');
  assert.equal(arxivIn('hep-th/9711200'), 'hep-th/9711200');
  assert.equal(arxivIn('1706.0376299'), null);
  const all = (more: string) => checkReferences(input('\\cite{a}', paper('a', 'T', `, ${more}`))).findings;
  assert.deepEqual(all('doi={10.1000/a_b}'), []);
  assert.deepEqual(all('doi={10.1000/a\\_b}'), []);
  assert.deepEqual(all('eprint={1706.03762v2}, archivePrefix={arXiv}'), []);
  assert.deepEqual(all('eprint={arch-ive/9901001}, eprinttype={arxiv}'), []);
  assert.match(all('doi={PhysRevD.96}')[0].text, /PhysRevD\.96 is not a DOI/);
  assert.match(all('eprint={1799.03762}, archivePrefix={arXiv}')[0].text, /is not an arXiv number/);
  const i = input('\\cite{a}', paper('a', 'T', ',\n  doi = "https://doi.org/10.1000/x",\n  eprint = {arXiv:1706.03762}, archiveprefix = {arXiv}'));
  const out = fix(i, /identifier/)['refs.bib'];
  assert.match(out, /doi = \{10\.1000\/x\},\n  eprint = \{1706\.03762\}/);
});

test('names: et al, capitals, commas between people', () => {
  const by = (author: string) => input('\\cite{a}', `@article{a, author = {${author}}, title={T}, journal={J}, year=2000}`);
  const text = (author: string) => checkReferences(by(author)).findings.map((f) => f.text);
  for (const fine of [
    'Noether, Emmy and others',
    '{CERN}',
    '{ATLAS Collaboration}',
    'van der Berg, J. K.',
    'WHO',
    'Lee, JK',
    '{Barnes and Noble}',
    'Smith, Jr., John',
  ])
    assert.deepEqual(text(fine), [], fine);
  assert.match(fix(by('Smith, J. and Lee, K. et al.'), /etal/)['refs.bib'], /\{Smith, J\. and Lee, K\. and others\}/);
  assert.match(fix(by('SMITH, JOHN and Lee, K. and WU-LI, A.'), /capitals/)['refs.bib'], /\{Smith, John and Lee, K\. and Wu-Li, A\.\}/);
  assert.match(text('MCDONALD, JOHN')[0], /in capitals/);
  assert.equal(checkReferences(by('MCDONALD, JOHN')).findings[0].fix, undefined);
  assert.match(text('Smith, J., Lee, K., Wu, C.')[0], /as one name/);
});

test('capitals in a title are only a hint, and one press protects them', () => {
  const i = input('\\cite{a}', paper('a', 'Lattice QCD and {TMD}s with mRNA in Berlin'));
  const [f] = checkReferences(i).findings;
  assert.equal(f.level, 'hint');
  assert.match(fix(i, /capitals/)['refs.bib'], /title = \{Lattice \{QCD\} and \{TMD\}s with \{mRNA\} in Berlin\}/);
  assert.deepEqual(kinds(input('\\cite{a}', paper('a', '{All of QCD}'))), []);
  assert.deepEqual(kinds(input('\\cite{a}', paper('a', 'ALL OF QCD'))), []);
});

test('all unused entries go at once, and comments between them stay', () => {
  const i = input('\\cite{keep}', `% my list\n${paper('x')}\n${paper('y')}\n${paper('keep')}\n% end\n${paper('z')}`);
  assert.equal(fix(i, /unused/)['refs.bib'], `% my list\n${paper('keep')}\n% end\n`);
});

test('a file that another library fills is not changed', () => {
  const i = input('\\cite{a}', `${paper('a', 'QCD at work')}${paper('b')}`, { linked: ['refs.bib'] });
  const { findings } = checkReferences(i);
  // What the paper doesn't cite from it is none of its business.
  assert.deepEqual(
    findings.map((f) => `${f.kind} ${f.key}`),
    ['capitals a'],
  );
  assert.ok(findings.every((f) => !f.fix));
  assert.equal(
    fixReferences(
      i,
      findings.map((f) => f.id),
    ).edits.size,
    0,
  );
});

test('a .bib file that the paper does not load is left out, and named', () => {
  const files = [
    { path: 'main.tex', text: '\\cite{a,old}% \\bibliography{old}\n\\bibliography{refs}' },
    { path: 'refs.bib', text: paper('a') + paper('b') },
    { path: 'old.bib', text: paper('a') + paper('old') },
  ];
  const r = checkReferences({ files });
  assert.deepEqual([r.files, r.skipped, r.entries], [['refs.bib'], ['old.bib'], 2]);
  assert.deepEqual(
    r.findings.map((f) => `${f.kind} ${f.key}`),
    ['missing old', 'unused b'],
  );
  assert.match(r.findings[0].text, /Its entry is in old\.bib/);
  assert.deepEqual(
    citedEntries({ files }).map((e) => e.key),
    ['a'],
  );
});

const record = (more: Partial<CrossrefRecord> = {}): CrossrefRecord => ({
  doi: '10.1000/x',
  title: 'Invariante Variationsprobleme',
  years: [1918],
  authors: ['Noether'],
  type: 'journal-article',
  venue: 'Annals',
  notices: [],
  noticeOf: null,
  published: null,
  ...more,
});

test('what Crossref says: other title, other year, retracted, corrected, published since', () => {
  const says = (r: CrossrefRecord | null, by: 'doi' | 'title' = 'doi', bib = paper('n', 'Invariante {V}ariationsprobleme')) =>
    checkReferences(input('\\cite{n}', bib, { record: () => ({ by, record: r }) })).findings.filter((f) => f.kind === 'record' || f.kind === 'retracted');
  assert.deepEqual(says(record()), []);
  assert.match(says(record({ title: 'A study of frogs' }))[0].text, /belongs to another title: "A study of frogs" \(1918\)/);
  const year = says(record({ years: [1919, 1920] }))[0];
  assert.match(year.text, /gives the year 1919, and the entry says 1918/);
  assert.equal(year.fix, 'Change it to 1919');
  assert.deepEqual(says(record({ title: 'Invariante Variationsprobleme: with a <i>new</i> translation' })), []);
  const [gone] = says(
    record({
      notices: [
        { type: 'retraction', doi: '10.1000/n' },
        { type: 'retraction', doi: '10.1000/n' },
      ],
    }),
  );
  assert.equal(gone.kind, 'retracted');
  assert.equal(gone.doi, '10.1000/n');
  assert.equal(says(record({ title: 'RETRACTED: Invariante Variationsprobleme' }))[0].kind, 'retracted');
  assert.match(says(record({ notices: [{ type: 'correction', doi: '10.1000/c' }] }))[0].text, /correction/);
  assert.match(says(record({ notices: [{ type: 'expression_of_concern', doi: '10.1000/c' }] }))[0].text, /expression of concern/);
  assert.deepEqual(says(record({ notices: [{ type: 'new_version', doi: '10.1000/c' }] })), []);
  assert.match(says(record({ published: '10.1000/p' }))[0].text, /published since/);
  // Never a verdict: a missing record is only that.
  for (const f of [...says(null), ...says(null, 'title'), ...says(null, 'title', '@book{n, title={A Book}, author={N, E}, year=1918, publisher={P}}')])
    assert.ok(/^Crossref has no record of this (title|DOI)\./.test(f.text) && !/fake|invented|made up|exist/i.test(f.text), f.text);
});

test('a paper found by its title gives its DOI, and one press adds it like the other fields', () => {
  const i = input('\\cite{n}', paper('n', 'Invariante {V}ariationsprobleme'), { record: () => ({ by: 'title', record: record() }) });
  assert.equal(fix(i, /record/)['refs.bib'], paper('n', 'Invariante {V}ariationsprobleme', ',\n  doi = {10.1000/x}'));
});

test('search results: the right paper is picked, and a review of the book is not', () => {
  const [e] = parseBib('@book{b, title={The {TeX}book}, author={Knuth, Donald E.}, year=1984}');
  assert.equal(pickRecord(e, [record({ title: 'The TeXbook', authors: ['Smith'], years: [1985] })]), null);
  assert.equal(pickRecord(e, [record({ title: 'The TeXbook', authors: [], years: [1990] })]), null);
  const good = record({ title: 'The TeXbook', authors: ['Knuth'], years: [1984], doi: '10.1000/good' });
  assert.equal(pickRecord(e, [record({ title: 'The TeXbook', authors: ['Knuth'], years: [1986], type: 'posted-content' }), good])!.doi, '10.1000/good');
  assert.ok(likeness('Attention Is All You Need', 'Attention is all you need!') === 1);
  assert.ok(likeness('Attention is all you need', 'Memory is all you need') < 0.9);
});

test('the report as text', () => {
  const t = reportText(checkReferences(input('\\cite{gone}', '')));
  assert.equal(
    t,
    'References: 0 entries, 1 cited\n\nCited, with no entry (1)\n- gone (main.tex, line 1): No .bib file has this key, so it prints as a question mark.\n',
  );
});

test('a pasted entry cannot break out of its braces, and a big bibliography is quick', () => {
  const [bad] = parseBib('@article{a, title = "x} , y = {z", year = 2000}');
  assert.equal(parseBib(tidy(bad, 'a')).length, 1);
  assert.equal(parseBib(tidy(bad, 'a'))[0].fields.year, '2000');
  assert.equal(niceKey(parseBib('@article{z, title={On the {Theory} of}, author={Müller, A}, year=2001}')[0]), 'muller2001theory');
  const n = 5000;
  const i = input(
    Array.from({ length: n }, (_, k) => `\\cite{k${k}}`).join('\n'),
    Array.from({ length: n }, (_, k) => paper(`k${k}`, `Title ${k}`)).join('\n'),
  );
  const t = performance.now();
  assert.equal(checkReferences(i).findings.length, 0);
  assert.ok(performance.now() - t < 1500, `${performance.now() - t} ms`);
});
