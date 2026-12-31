/** Finding out who wrote a paper, and making a copy that does not say so. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorNames, blindBbl, blindCopy, checkBlind, hidePdfAuthor, pdfAuthors, workplaces } from '../shared/blind.js';
import type { Finding } from '../shared/submit.js';

const doc = (preamble: string, body = 'Text.') => `\\documentclass{article}\n${preamble}\n\\begin{document}\n\\maketitle\n${body}\n\\end{document}\n`;

test('names come out of the author blocks that journals ask for', () => {
  const cases: [string, string[]][] = [
    ['\\author{Ada Lovelace}', ['Ada Lovelace']],
    ['\\author{Ada Lovelace \\and Charles Babbage\\thanks{Supported by the Crown.}}', ['Ada Lovelace', 'Charles Babbage']],
    [
      '\\author{Ada Lovelace$^{1,*}$, Charles Babbage$^2$ and Mary Somerville$^{1}$\\\\ $^1$University of London \\\\ $^2$Cambridge}',
      ['Ada Lovelace', 'Charles Babbage', 'Mary Somerville'],
    ],
    ["\\author[1]{Jos\\'e Garc{\\'i}a-L\\'opez}\n\\author[2,*]{B. M\\\"uller}\n\\affil[1]{Universidad de Chile}", ['José García-López', 'B. Müller']],
    [
      '\\author{\\IEEEauthorblockN{Wei Zhang}\n\\IEEEauthorblockA{School of Computing\\\\ Zhejiang University\\\\ wei@zju.edu.cn}\n\\and \\IEEEauthorblockN{Li Na}\\IEEEauthorblockA{MIT}}',
      ['Wei Zhang', 'Li Na'],
    ],
    [
      '\\author{Jan de Vries\\inst{1}\\orcidID{0000-0001-2345-6789} \\and Eva van den Berg\\inst{2}}\n\\institute{TU Delft \\email{jan@tudelft.nl}}',
      ['Jan de Vries', 'Eva van den Berg'],
    ],
    [
      '\\author{Hiro Tanaka}\n\\email{tanaka@riken.jp}\n\\affiliation{RIKEN, Wako, Japan}\n\\author{Yuki Sato}\n\\altaffiliation{Also at Kyoto}',
      ['Hiro Tanaka', 'Yuki Sato'],
    ],
    ['\\author[inst1]{Anna Kowalska\\corref{cor1}}\n\\ead{anna@agh.edu.pl}\n\\cortext[cor1]{Corresponding author}', ['Anna Kowalska']],
    ['\\author[A. Smith et al.]{Alice Smith,$^{1}$\\thanks{E-mail: a@b.org}\nBob Jones$^{2}$}', ['Alice Smith', 'Bob Jones']],
    [
      '\\author{Ada Lovelace \\\\ Department of Mathematics \\\\ University of London \\\\ \\texttt{ada@london.ac.uk} \\And Charles Babbage \\\\ Trinity College}',
      ['Ada Lovelace', 'Charles Babbage'],
    ],
    ['\\author{Anonymous Authors}', []],
    ['\\author{Anonymous Author(s)\\\\ Affiliation \\\\ Address \\\\ email}', []],
    ['\\author{}', []],
    ['% \\author{Real Name}\n\\author{Anonymous}', []],
    ['\\author{The ATLAS Collaboration}', ['The ATLAS Collaboration']],
    ['\\author{Maria~Clara {de}~Souza Jr.}', ['Maria Clara de Souza Jr.']],
    [
      '\\author{Prof. Hans Otto \\and Dr.-Ing. Eva Klein \\and Prof. Dr. rer. nat. Max Weiß \\and Drew Barrymore}',
      ['Hans Otto', 'Eva Klein', 'Max Weiß', 'Drew Barrymore'],
    ],
    [
      '\\begin{icmlauthorlist}\n\\icmlauthor{Ada Lovelace}{equal,lon}\n\\icmlauthor{Charles Babbage}{cam}\n\\end{icmlauthorlist}\n\\icmlaffiliation{lon}{University of London}\\icmlcorrespondingauthor{Ada Lovelace}{ada@x.org}',
      ['Ada Lovelace', 'Charles Babbage'],
    ],
    ['\\name{Ada Lovelace$^1$, Charles Babbage$^{2,3}$}\n\\address{$^1$ University of London}', ['Ada Lovelace', 'Charles Babbage']],
    ['\\name[affiliation={1,2}]{Ada}{Lovelace}\n\\name[affiliation={2}]{Charles}{Babbage}', ['Ada Lovelace', 'Charles Babbage']],
    ['\\name{Ada Lovelace$^{\\star}$ \\qquad Charles Babbage$^{\\dagger}$\\sthanks{Thanks to the Crown.}}', ['Ada Lovelace', 'Charles Babbage']],
    ['\\twoauthors{Ada Lovelace}{London}{Charles Babbage}{Cambridge}', ['Ada Lovelace', 'Charles Babbage']],
    [
      '\\Author{Ada Lovelace $^{1,\\dagger}$\\orcidA{} and Charles Babbage $^{2,}$*}\n\\AuthorNames{Ada Lovelace and Charles Babbage}',
      ['Ada Lovelace', 'Charles Babbage'],
    ],
    ['\\author*[1]{\\fnm{Ada} \\sur{Lovelace}}\\email{a@x.org}', ['Ada Lovelace']],
    ['\\aistatsauthor{Ada Lovelace \\And Charles Babbage}', ['Ada Lovelace', 'Charles Babbage']],
    ['\\newcommand{\\name}{Engine\\xspace}\n\\author{Ada Lovelace}\n\\name{} is fast. \\name{Two Words}', ['Ada Lovelace']],
  ];
  for (const [src, want] of cases) assert.deepEqual(authorNames(src), want, src);
});

const report = (files: Record<string, string>, used = Object.keys(files)) =>
  checkBlind({ mainFile: 'main.tex', files: Object.entries(files).map(([path, text]) => ({ path, text })), used });
const find = (list: Finding[], re: RegExp) => list.find((f) => re.test(f.title));

test('a paper that hides nobody is told where it says who wrote it', () => {
  const r = report({
    'main.tex': doc(
      [
        '\\usepackage[pdfauthor={Ada Lovelace},pdftitle={Engines}]{hyperref}',
        '\\title{Engines\\thanks{Funded by the Royal Society, grant RS-1843-77.}}',
        '\\author{Ada Lovelace \\and Charles Babbage}',
        '% Ada: please check this',
      ].join('\n'),
      [
        'In our previous work~\\cite{ada1842} we described the engine.',
        'As we showed in \\cite{ada1843}, it can do more.',
        'Code is at \\url{https://github.com/alovelace/engine}.',
        'The Lovelace bound is tight.',
        'Our previous section covers the basics. We previously assumed nothing.',
        '\\section*{Acknowledgements}',
        'We thank Mary Somerville. This work was supported by NSF grant PHY-1912345.',
        '\\bibliographystyle{plain}',
        '\\bibliography{refs}',
      ].join('\n'),
    ),
    'refs.bib': '@article{ada1842, author={Lovelace, Ada}, title={Notes}}',
    'figs/lovelace-plot.pdf': '',
  });
  assert.deepEqual(r.names, ['Ada Lovelace', 'Charles Babbage']);
  const f = r.findings;
  assert.deepEqual(find(f, /author block/)!.places, [{ file: 'main.tex', line: 4 }]);
  assert.equal(find(f, /author block/)!.handled, true);
  assert.equal(find(f, /acknowledge/i)!.handled, true);
  assert.equal(find(f, /comment/i)!.handled, true);
  assert.equal(find(f, /PDF.*author/i)!.handled, true);
  const own = find(f, /your own (earlier )?work/)!;
  assert.deepEqual(
    own.places!.map((p) => p.line),
    [8, 9],
  );
  assert.ok(!own.handled);
  assert.deepEqual(find(f, /link/)!.names, ['https://github.com/alovelace/engine']);
  assert.deepEqual(find(f, /name.*text/)!.places, [{ file: 'main.tex', line: 11 }]);
  assert.deepEqual(find(f, /file name/)!.names, ['figs/lovelace-plot.pdf']);
  // The grant is in the acknowledgements and in \thanks, which both go.
  assert.equal(find(f, /grant/i), undefined);
});

test('"names nobody" is only said of an author block that is there and that names nobody', () => {
  const said = (src: string) => find(report({ 'main.tex': src }).findings, /author block/i)!;
  const nobody = said(doc('\\title{T}\n\\author{Anonymous}'));
  assert.deepEqual([nobody.level, nobody.title], ['ok', 'The author block names nobody']);
  assert.equal(said(doc('\\author{}')).level, 'ok');
  // Typed by hand on a title page, or in commands of a class that nobody here knows.
  for (const pre of ['\\title{T}', '\\title{T}\n\\writtenby{Ada Lovelace}', '% \\author{Ada}']) {
    const f = said(doc(pre, '\\begin{center}Ada Lovelace\\end{center}'));
    assert.deepEqual([f.level, f.title, f.handled], ['advice', 'No author block was found', undefined]);
    assert.match(f.detail, /Look at the first page yourself/);
    assert.deepEqual(f.places, [{ file: 'main.tex', line: 3 + pre.split('\n').length }]);
  }
});

test('the authors go out of the copy in the commands of each class', () => {
  const copy = (pre: string) => blindCopy(new Map([['main.tex', doc(pre)]]), 'main.tex', ['main.tex']).files.get('main.tex')!;
  const cases = [
    '\\twocolumn[\\icmltitle{Engines}\n\\begin{icmlauthorlist}\n\\icmlauthor{Ada Lovelace}{lon}\n\\icmlauthor{Charles Babbage}{cam}\n\\end{icmlauthorlist}\n\\icmlaffiliation{lon}{University of London}\n\\icmlaffiliation{cam}{Cambridge}\n\\icmlcorrespondingauthor{Ada Lovelace}{ada@x.org}\n\\icmlcorrespondingauthor{Charles Babbage}{cb@x.org}]',
    '\\name{Ada Lovelace$^1$, Charles Babbage$^2$}\n\\address{$^1$ London \\\\ $^2$ Cambridge}\n\\email{ada@x.org}',
    '\\name[affiliation={1}]{Ada}{Lovelace}\n\\name[affiliation={2}]{Charles}{Babbage}',
    '\\newcommand{\\orcidauthorA}{0000-0001-2345-6789}\n\\Author{Ada Lovelace $^{1}$\\orcidA{}}\n\\AuthorNames{Ada Lovelace}\n\\AuthorCitation{Lovelace, A.}\n\\address{$^{1}$ London}\n\\corres{Correspondence: ada@x.org}\n\\funding{The Crown.}\n\\authorcontributions{A.L., all of it, says Lovelace.}',
    '\\twoauthors{Ada Lovelace}{London}{Charles Babbage}{Cambridge}',
  ];
  for (const src of cases) {
    const out = copy(src);
    assert.doesNotMatch(out, /Ada|Lovelace|Babbage|London|Cambridge|x\.org|2345|Crown/, out);
    assert.match(out, /Anonymous/);
    assert.equal(find(report({ 'main.tex': out }).findings, /author block/i)!.level, 'ok', out);
    assert.ok(find(report({ 'main.tex': doc(src) }).findings, /says who you are/), src);
  }
  assert.match(copy(cases[0]), /\\icmlauthor\{Anonymous authors\}\{anonymous\}\n\\end\{icmlauthorlist\}\n\\icmlaffiliation\{anonymous\}\{Anonymous\}/);
});

test('a co-author with a title is still known by the first name', () => {
  const r = report({ 'main.tex': doc('\\author{Prof. Hans Otto \\and Eva Klein}', 'Hans thinks this is wrong.') });
  assert.deepEqual(find(r.findings, /first name/)!.names, ['Hans']);
});

test('the folders and notes in a list of references stay at home', () => {
  const bib = `% Kept.
@article{a,
  title = {Notes},
  file = {:/home/mkeller/Zotero/storage/X/a.pdf:PDF},
  note = {In press},
  Annote = "Ask {Hans}",
  owner = {mkeller}, year = 1843,
  timestamp = {2020.01.01}
}

@book{b, title={T}, bdsk-file-1 = {YnBsaXN0}}
@Comment{jabref-meta: fileDirectory-mkeller:/home/mkeller/papers;}
@string{pra = "Phys. Rev. A"}
`;
  const files = new Map([
    ['main.tex', doc('\\author{A}')],
    ['refs.bib', bib],
  ]);
  const copy = blindCopy(files, 'main.tex', ['main.tex', 'refs.bib']);
  assert.equal(
    copy.files.get('refs.bib'),
    `% Kept.
@article{a,
  title = {Notes},
  note = {In press},
year = 1843,
}

@book{b, title={T},}

@string{pra = "Phys. Rev. A"}
`,
  );
  assert.ok(
    copy.changes.some((c) => /^refs\.bib: took out file, annote, owner, timestamp, bdsk-file-1, comments/.test(c)),
    copy.changes.join('\n'),
  );
  assert.equal(
    blindBbl('  \\field{year}{1843}\n  \\verb{file}\n  \\verb /home/mkeller/a.pdf\n  \\endverb\n  \\verb{url}\n  \\verb x\n  \\endverb\n'),
    '  \\field{year}{1843}\n  \\verb{url}\n  \\verb x\n  \\endverb\n',
  );
});

test('phrases that give it away, and ones that do not', () => {
  const yes = [
    'In our previous work \\cite{a}, we found this.',
    'This extends our earlier paper~\\citep{a}.',
    'our prior study [3]',
    'We have previously shown \\cite{a} that it holds.',
    'as we demonstrated in \\cite{a}',
    'We refer to our companion paper.',
    'using the data set we introduced in~\\citet{a}',
    'Our group reported this effect in Ref.~\\cite{a}.',
    'my recent article',
    'in our recent publications \\cite{a,b}',
    'our lab has shown \\cite{x}',
  ];
  const no = [
    'In our previous section we set up the model.',
    'Previous work \\cite{a} found this.',
    'We show in Section~\\ref{s} that it holds.',
    'We follow the previous work of Smith \\cite{a}.',
    'Our work is different.',
    'We previously defined $x$.',
    'our previous assumption',
    'Unlike \\cite{a}, we prove more.',
    'We found good agreement with the values of \\cite{a}.',
    'We have shown that this holds, unlike \\cite{a}.',
  ];
  for (const s of yes) assert.ok(find(report({ 'main.tex': doc('', s) }).findings, /your own/), s);
  for (const s of no) assert.equal(find(report({ 'main.tex': doc('', s) }).findings, /your own/), undefined, s);
});

test('grant numbers and personal links are found, ordinary numbers and links are not', () => {
  const grants = [
    'supported by grant No.~DE-SC0021027',
    'NSF award PHY-1720000',
    'Grant Agreement No. 804305',
    'NIH R01 GM123456',
    'EPSRC EP/X012345/1',
    'DFG project number 390831469',
    'SFB 1227',
  ];
  const plain = ['the project 2020 results', 'a contract of 5 years', 'we award 100 points', 'equation 12345', 'in project management'];
  for (const s of grants) assert.ok(find(report({ 'main.tex': doc('', s) }).findings, /grant/i), s);
  for (const s of plain) assert.equal(find(report({ 'main.tex': doc('', s) }).findings, /grant/i), undefined, s);
  const links = [
    '\\url{https://www.uni.edu/~smith/data}',
    '\\href{https://jsmith.github.io}{here}',
    '\\url{https://orcid.org/0000-0001-2345-6789}',
    '\\url{https://gitlab.com/x/y}',
    'mail me at jo@uni.edu',
  ];
  const fine = ['\\url{https://doi.org/10.1000/xyz}', '\\url{https://anonymous.4open.science/r/abc}', '\\url{https://www.python.org}'];
  for (const s of links) assert.ok(find(report({ 'main.tex': doc('', s) }).findings, /link|e-mail/i), s);
  for (const s of fine) assert.equal(find(report({ 'main.tex': doc('', s) }).findings, /link|e-mail/i), undefined, s);
});

test('first names in notes and the place where the authors work are found in the text and in captions', () => {
  const r = report({
    'main.tex': doc(
      '\\author{Anna Schmidt \\and Hans Weber \\and Will Smith \\\\ Heidelberg University, 69120 Heidelberg, Germany}',
      [
        'Text.\\todo{Hans: check the sign}',
        '\\begin{figure}\\caption{Runs on the Heidelberg cluster bwUniCluster.}\\end{figure}',
        'We will see. Will this hold? \\todo{Will: yes}',
        'The University of Oxford and other universities in Germany agree.',
        'A result of Anna Schmidt is old.',
      ].join('\n'),
    ),
  });
  assert.deepEqual(find(r.findings, /first name/)!.places, [
    { file: 'main.tex', line: 5 },
    { file: 'main.tex', line: 7 },
  ]);
  assert.deepEqual(find(r.findings, /first name/)!.names, ['Hans', 'Will']);
  const where = find(r.findings, /where you work/)!;
  assert.deepEqual(where.places, [{ file: 'main.tex', line: 6 }]);
  assert.deepEqual(where.names, ['Heidelberg']);
  assert.ok(!where.handled);
});

test('the words that name a workplace are told from the general ones', () => {
  const at = (block: string, names: string[] = ['Ada Lovelace']) => workplaces(block, names).sort();
  assert.deepEqual(at('\\author{Ada Lovelace\\\\Department of Physics, New Mexico State University, Las Cruces, USA}'), ['New Mexico']);
  assert.deepEqual(at('\\affiliation{University of Cambridge}\\affiliation{CERN, Geneva}'), ['CERN', 'Cambridge']);
  assert.deepEqual(at('\\affil{Institut f\\"ur Informatik, Universit\\"at M\\"unster}'), ['Münster']);
  assert.deepEqual(at('\\address{School of Engineering, Institute of Technology}'), []);
  assert.deepEqual(at('\\author{Anonymous Authors}'), []);
  assert.deepEqual(at('\\IEEEauthorblockA{Massachusetts Institute of Technology\\\\ Cambridge, MA}'), ['Massachusetts']);
});

test('a paper that is anonymous already gets a clean answer', () => {
  const r = report({ 'main.tex': doc('\\author{Anonymous Authors}', 'Smith et al.~\\cite{smith} show this.') });
  assert.deepEqual(r.names, []);
  assert.ok(
    r.findings.every((f) => f.level === 'ok'),
    JSON.stringify(r.findings),
  );
  assert.deepEqual(r.changes, []);
});

test('a name with accents is found on its line, however it is written', () => {
  const body = `${'caf\\\'e na\\"ive '.repeat(30)}\nplain\nThe M{\\"u}ller bound, and M\\"uller again.\nAlso Müller.`;
  const r = report({ 'main.tex': doc('\\author{Eva M\\"uller}', body) });
  assert.deepEqual(
    find(r.findings, /name.*text/)!.places,
    [6, 6, 7].map((line) => ({ file: 'main.tex', line: line + 1 })),
  );
});

test('names in citation keys and in the bibliography are left alone', () => {
  const r = report({
    'main.tex': doc('\\author{Jane Smith}', '\\cite{Smith:2020abc} and \\citep[see][p.~2]{Smith2019}.'),
    'main.bbl': '\\bibitem{x} Jane Smith, Title.',
  });
  assert.equal(find(r.findings, /name.*text/), undefined);
});

const copy = (files: Record<string, string>) => blindCopy(new Map(Object.entries(files)), 'main.tex', Object.keys(files));

test('the copy has no authors, thanks, acknowledgements or comments, and everything else stays', () => {
  const { files, drop, changes } = copy({
    'main.tex': doc(
      '\\usepackage[pdfauthor={Ada Lovelace}, pdftitle={Engines}]{hyperref}\n\\title{Engines\\thanks{Royal Society}}\n\\author{Ada Lovelace\\\\London \\and Charles Babbage}\n\\date{1843}',
      '% Ada wrote this\nThe text. 5\\% of it.\n\n\\section*{Acknowledgments}\\label{sec:ack}\nWe thank M.~Somerville.\n\nAnd the Crown.\n\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\appendix\n\\section{More}\nProofs.',
    ),
    'refs.bib': '@article{a, author={Lovelace, Ada}}',
  });
  const out = files.get('main.tex')!;
  assert.equal(
    out,
    doc(
      '\\usepackage[pdfauthor={}, pdftitle={Engines}]{hyperref}\n\\title{Engines}\n\\author{Anonymous authors}\n\\date{1843}',
      '%\nThe text. 5\\% of it.\n\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\appendix\n\\section{More}\nProofs.',
    ),
  );
  assert.equal(files.get('refs.bib'), '@article{a, author={Lovelace, Ada}}');
  assert.deepEqual(drop, []);
  const said = changes.join('\n');
  assert.match(said, /author block.*line 4/);
  assert.match(said, /acknowledg.*lines 1\d to 1\d/i);
  assert.match(said, /comments/);
  assert.match(said, /PDF/);
});

test('acknowledgements are found in every form that journals use, and end where the next part starts', () => {
  const after = '\n\\bibliography{r}';
  const forms = [
    '\\section*{Acknowledgements}\nTHANKS Bob.\n',
    '\\section{ACKNOWLEDGMENT}\nTHANKS Bob.\n',
    '\\subsection*{Funding}\nTHANKS Bob.\n',
    '\\paragraph{Acknowledgements.} THANKS Bob.\n',
    '\\begin{acknowledgments}\nTHANKS Bob.\n\\end{acknowledgments}\n',
    '\\begin{acks}\nTHANKS Bob.\n\\end{acks}\n',
    '\\begin{ack}\nTHANKS Bob.\n\\end{ack}\n',
    '\\acknowledgments\nTHANKS Bob.\n\nTHANKS Eve.\n',
    '\\acknowledgments{THANKS Bob.}\n',
    '\\ack THANKS Bob.\n',
    '\\bmhead{Acknowledgements} THANKS Bob.\n',
    '\\emph{Acknowledgments.}---THANKS Bob.\n',
    '\\noindent\\textbf{Acknowledgements:} THANKS Bob.\n',
    '{\\bf Acknowledgments.} THANKS Bob.\n',
    '\\section*{Author contributions}\nTHANKS A.L. wrote it.\n',
    '\\begin{IEEEbiography}[{\\includegraphics{me}}]{Ada Lovelace}\nTHANKS was born.\n\\end{IEEEbiography}\n',
  ];
  for (const f of forms) {
    const out = copy({ 'main.tex': doc('', `Before.\n\n${f}${after}`) }).files.get('main.tex')!;
    assert.doesNotMatch(out, /THANKS|Lovelace/, f);
    assert.match(out, /Before\./, f);
    assert.match(out, /\\bibliography\{r\}\n\\end\{document\}/, f);
  }
  const next = copy({ 'main.tex': doc('', '\\section*{Acknowledgements}\nTHANKS\n\\section{Results}\nKept.') }).files.get('main.tex')!;
  assert.match(next, /\\section\{Results\}\nKept\./);
  const chapter = copy({ 'main.tex': doc('', '\\section*{Acknowledgements}\nTHANKS\n\\begin{figure}Kept\\end{figure}') }).files.get('main.tex')!;
  assert.match(chapter, /\\begin\{figure\}Kept/);
  assert.match(copy({ 'main.tex': doc('', 'We acknowledge that this is hard.\nMore.') }).files.get('main.tex')!, /We acknowledge that this is hard/);
});

test('author blocks of every class shrink to one line that still compiles', () => {
  const forms: [string, string][] = [
    ['\\author[1]{Ada}\n\\author[2]{Bob}\n\\affil[1]{London}\n\\affil[2]{Cambridge}\n\\date{}', '\\author{Anonymous authors}\n\\date{}'],
    [
      '\\author{Ada}\n\\email{a@b.c}\n\\affiliation{London}\n\\author{Bob}\n\\noaffiliation\n\\date{}',
      '\\author{Anonymous authors}\n\\noaffiliation\n\\date{}',
    ],
    ['\\author{Ada\\inst{1}}\n\\authorrunning{A. Lovelace}\n\\institute{London \\and Rome}\n\\date{}', '\\author{Anonymous authors}\n\\date{}'],
    ['\\author[a]{Ada\\corref{c}}\n\\ead{a@b.c}\n\\ead[url]{b.c}\n\\cortext[c]{Me}\n\\address[a]{London}\n\\date{}', '\\author{Anonymous authors}\n\\date{}'],
    ['\\markboth{Lovelace \\MakeLowercase{et al.}: Engines}{Lovelace: Engines}\n\\date{}', '\\markboth{}{}\n\\date{}'],
    ['\\preprint{CERN-TH-2020-001}\n\\collaboration{ATLAS}\n\\date{}', '\\date{}'],
  ];
  for (const [src, want] of forms) assert.equal(copy({ 'main.tex': doc(src) }).files.get('main.tex'), doc(want), src);
  // The ACM's class insists on a place for everyone.
  const acm = copy({
    'main.tex': '\\documentclass[sigconf]{acmart}\n\\author{Ada}\n\\affiliation{\\institution{X}\\country{UK}}\n\\begin{document}x\\end{document}',
  });
  assert.match(acm.files.get('main.tex')!, /\\author\{Anonymous authors\}\n?\\affiliation\{\\institution\{Anonymous\}\\country\{Anonymous\}\}/);
  // Changing what \author does is no author block.
  const redefined = doc('\\let\\oldauthor\\author\n\\renewcommand{\\author}[1]{\\oldauthor{#1}}');
  assert.equal(copy({ 'main.tex': redefined }).files.get('main.tex'), redefined);
});

test('a file that only held what went is left out of the copy', () => {
  const { files, drop, changes } = copy({
    'main.tex': doc(
      '\\author{Ada}',
      'Text.\n\\input{sections/method}\n\\section*{Acknowledgements}\n\\input{sections/thanks}\n\\input{back/acknowledgements}\n\\bibliography{r}',
    ),
    'sections/method.tex': 'Method.',
    'sections/thanks.tex': 'We thank Bob.',
    'back/acknowledgements.tex': 'Supported by X.',
  });
  assert.deepEqual(drop.sort(), ['back/acknowledgements.tex', 'sections/thanks.tex']);
  assert.ok(files.has('sections/method.tex'));
  assert.ok(!files.has('sections/thanks.tex'));
  assert.match(changes.join('\n'), /left out sections\/thanks\.tex/i);
});

test('verbatim text and code listings are not touched', () => {
  const src = doc('', '\\begin{verbatim}\n\\author{Example Name} % keep\n\\section*{Acknowledgements}\n\\end{verbatim}');
  assert.equal(copy({ 'main.tex': src }).files.get('main.tex'), src);
});

test('the author of a picture saved as PDF is read and blanked without moving anything', () => {
  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Creator (matplotlib) /Author (Ada \\(AL\\) Lovelace) >>\nendobj\n2 0 obj << /Author <FEFF00410064> >> <rdf:li>x</rdf:li><dc:creator><rdf:Seq><rdf:li>Ada</rdf:li></rdf:Seq></dc:creator>\nxref',
    'latin1',
  );
  assert.deepEqual(pdfAuthors(pdf), ['Ada (AL) Lovelace', 'Ad', 'Ada']);
  const out = Buffer.from(hidePdfAuthor(pdf)!);
  assert.equal(out.length, pdf.length);
  assert.equal(out.indexOf('xref'), pdf.indexOf('xref'));
  assert.doesNotMatch(out.toString('latin1'), /Ada|0041/);
  assert.match(out.toString('latin1'), /matplotlib/);
  assert.equal(hidePdfAuthor(Buffer.from('%PDF-1.4 /Author () nothing')), null);
});

test('portraits of the authors go with their biographies', () => {
  const text = doc('', '\\includegraphics{figs/plot}\n\\begin{IEEEbiography}[{\\includegraphics[width=1in]{ada}}]{Ada}\nBorn.\n\\end{IEEEbiography}');
  const { drop } = blindCopy(new Map([['main.tex', text]]), 'main.tex', ['main.tex', 'figs/plot.pdf', 'photos/ada.jpg']);
  assert.deepEqual(drop, ['photos/ada.jpg']);
});

test('names in commands that the paper made for them are found, and go out of the copy', () => {
  const both = (files: Record<string, string>) => {
    const texts = new Map(Object.entries(files));
    const used = [...texts.keys()];
    const report = checkBlind({ mainFile: 'main.tex', files: used.map((path) => ({ path, text: files[path] })), used });
    return { ...report, copy: [...blindCopy(texts, 'main.tex', used).files.values()].join('\n') };
  };
  const cases: [string, string[], Record<string, string>?][] = [
    ['\\newcommand{\\myauthor}{Maria Keller}\\author{\\myauthor}', ['Maria Keller']],
    ['\\def\\myauthor{Maria Keller \\and Jonas Lindqvist}\n\\author{\\myauthor}', ['Maria Keller', 'Jonas Lindqvist']],
    ['\\providecommand\\who{Maria Keller}\n\\renewcommand*{\\who}{Jonas Lindqvist}\n\\author{\\who}', ['Jonas Lindqvist', 'Maria Keller']],
    ['\\newcommand{\\first}{Maria}\n\\newcommand{\\last}{Keller}\n\\newcommand{\\me}{\\first~\\last}\n\\author{\\me}', ['Maria Keller']],
    [
      '\\newcommand{\\person}[2]{\\textbf{#1}$^{#2}$}\\author{\\person{Maria Keller}{1} \\and \\person{Jonas Lindqvist}{2}}',
      ['Maria Keller', 'Jonas Lindqvist'],
    ],
    ['\\newif\\ifcamera\\ifcamera\\newcommand{\\who}{Maria Keller}\\else\\newcommand{\\who}{Anonymous}\\fi\\author{\\who}', ['Maria Keller']],
    ['\\newcommand{\\a}{Maria Keller}\\let\\b=\\a\\author{\\b}', ['Maria Keller']],
    ['\\input{names}\\author{\\myauthor}', ['Maria Keller'], { 'names.tex': '\\newcommand{\\myauthor}{Maria Keller}\n' }],
    ['\\usepackage{names}\\author{\\myauthor}', ['Maria Keller'], { 'names.sty': '\\newcommand{\\myauthor}{Maria Keller}\n' }],
    ['\\newcommand{\\here}{Universität Heidelberg}\\author{Maria Keller}\\affiliation{\\here}', ['Maria Keller']],
  ];
  for (const [pre, names, more] of cases) {
    const r = both({ 'main.tex': doc(pre), ...more });
    assert.deepEqual(r.names, names, pre);
    assert.ok(!/Maria|Keller|Jonas|Lindqvist|Heidelberg/.test(r.copy), r.copy);
    assert.ok(
      r.findings.every((f) => f.handled),
      JSON.stringify(r.findings),
    );
  }

  // What the text needs for something else stays.
  const r = both({
    'main.tex': doc(
      '\\newcommand{\\mark}[1]{$^{#1}$ too}\\newcommand{\\method}{FastNet}\\newcommand{\\me}{Maria Keller}\\author{\\me\\mark{1}\\thanks{\\method}}',
      'We call it \\method. By \\me. \\mark{2}',
    ),
  });
  assert.match(r.copy, /\\newcommand\{\\mark\}\[1\]\{\$\^\{#1\}\$ too\}\\newcommand\{\\method\}\{FastNet\}\\newcommand\{\\me\}\{Anonymous authors\}/);
  assert.match(r.copy, /We call it \\method\. By \\me\./);
});

test('a command in the author block that nothing explains is left to the person, and not called done', () => {
  for (const block of [
    '\\author{\\myauthor}',
    '\\author{Maria Keller \\and \\myauthor{}}',
    '\\author{\\myauthor{keller}}',
    '\\author{Maria Keller}\\affiliation{\\myauthor}',
  ]) {
    const text = doc(block);
    const r = checkBlind({ mainFile: 'main.tex', files: [{ path: 'main.tex', text }], used: ['main.tex'] });
    const open = r.findings.filter((f) => !f.handled);
    assert.deepEqual(
      open.map((f) => [f.title, f.names]),
      [['A command in the author block could not be read', ['\\myauthor']]],
      block,
    );
    assert.equal(open[0].level, 'problem');
  }
  // Ways to set the names are no names.
  for (const block of ['\\author{\\large Maria Keller \\\\ \\small MIT \\hfill}', '\\author{\\textsc{Maria Keller}\\samethanks}'])
    assert.ok(
      checkBlind({ mainFile: 'main.tex', files: [{ path: 'main.tex', text: doc(block) }], used: ['main.tex'] }).findings.every((f) => f.handled),
      block,
    );
});
