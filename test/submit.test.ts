import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { stripComments, checkSubmission, type Finding } from '../shared/submit.js';
import { checkReferences } from '../shared/refcheck.js';
import { anonymousReport, openWork } from '../shared/report.js';
import { client, png, startServer, signedIn, type Client } from './helpers.js';

test('comments go, and everything TeX would print stays the same', () => {
  const src = [
    '% a secret note to my co-author',
    '\\documentclass{article} % draft',
    'Growth was 5\\% last year. % is this right?',
    'A line that must not gain a space%',
    'after it.',
    '   % an indented note',
    'See \\url{https://example.org/a%20b} and \\verb|100% raw|. % gone',
    '\\\\% after a line break',
    '\\begin{verbatim}',
    'keep % this',
    '\\end{verbatim}',
    '\\begin{comment}',
    'a whole hidden paragraph',
    '\\end{comment}',
    'Done.',
  ].join('\n');
  assert.equal(
    stripComments(src),
    [
      '%',
      '\\documentclass{article} %',
      'Growth was 5\\% last year. %',
      'A line that must not gain a space%',
      'after it.',
      '   %',
      'See \\url{https://example.org/a%20b} and \\verb|100% raw|. %',
      '\\\\%',
      '\\begin{verbatim}',
      'keep % this',
      '\\end{verbatim}',
      'Done.',
    ].join('\n'),
  );
});

const files = (list: Record<string, string>) => Object.entries(list).map(([path, text]) => ({ path, size: text.length, text }));
const titles = (f: Finding[]) => f.map((x) => `${x.level}: ${x.title}`);

test('the check names what arXiv turns papers away for', () => {
  const r = checkSubmission({
    mainFile: 'main.tex',
    compiler: 'pdflatex',
    status: 'success',
    entries: [{ severity: 'warning', message: "Reference `fig:gone' on page 1 undefined", file: 'main.tex', line: 9 }],
    files: files({
      'main.tex':
        '\\documentclass{article}\n\\usepackage{minted}\n\\date{\\today}\n\\begin{document}\n\\includegraphics{my figure}\n\\bibliography{refs}\n\\end{document}',
      'my figure.png': 'x',
      'refs.bib': '@article{a}',
      'old.tex': 'not used',
    }),
    used: ['main.tex', 'my figure.png'],
    bbl: null,
  });
  const t = titles(r.arxiv).join('\n');
  assert.match(t, /problem: 1 file name arXiv does not accept/);
  assert.match(t, /advice: The bibliography has not been built/);
  assert.match(t, /problem: 1 reference points nowhere/);
  assert.match(t, /problem: minted/);
  assert.match(t, /advice: The date will change/);
  assert.equal(r.unused.join(), 'old.tex');
});

test('notes to co-authors that are printed are named, and definitions and hidden ones are not', () => {
  const check = (text: string) =>
    checkSubmission({
      mainFile: 'main.tex',
      compiler: 'pdflatex',
      status: 'success',
      entries: [],
      files: files({ 'main.tex': text }),
      used: ['main.tex'],
      bbl: null,
    });
  const has = (text: string) =>
    check(text)
      .arxiv.find((f) => /to yourselves/.test(f.title))
      ?.places?.map((p) => p.line);
  assert.deepEqual(
    has('\\newcommand{\\todo}[1]{\\textcolor{red}{#1}}\nA\\todo{Hans: check}\n\\fixme{x} TODO\nIt is TODO.\n% TODO later\n\\missingfigure{plot}'),
    [2, 3, 4, 6],
  );
  assert.equal(has('\\usepackage[disable]{todonotes}\n\\todo{x}'), undefined);
  assert.equal(has('\\label{TODO} \\input{todo/list} The TODOs.'), undefined);
  // What a command prints is said once, where it is used.
  const own =
    '\\newcommand{\\todo}[1]{\\textcolor{red}{TODO #1}}\n\\def\\later#1{XXX #1}\n\\NewDocumentCommand{\\fix}{o m}{\\textbf{FIXME}: #2}\nA\\todo{Hans: check}';
  assert.deepEqual(has(own), [4]);
  assert.equal(check('A\\todo{x}').arxiv.find((f) => /to yourselves/.test(f.title))!.level, 'problem');
});

test('what waits in the references and the comments gets a line each', () => {
  const bib = `@article{a, author={A. Bee}, title={One thing}, journal={J}, year=2020, doi={10.1000/x}}
@article{b, author={A. Bee}, title={One thing}, journal={J}, year=2020, doi={10.1000/x}}
@article{c, author={C. Dee}, title={Another}, year=2021}
@article{d, title={Not cited}}`;
  const refs = (tex: string) =>
    checkReferences({
      files: [
        { path: 'main.tex', text: `${tex}\\bibliography{refs}` },
        { path: 'refs.bib', text: bib },
      ],
    });
  const [r, c] = openWork(refs('\\cite{a,b,c}'), 2);
  assert.equal(r.title, 'References: 1 duplicate, 1 entry without a journal');
  assert.deepEqual([r.level, r.goTo, c.title, c.goTo], ['advice', 'references', '2 comments are still open', 'notes']);
  assert.deepEqual(titles(openWork(refs('\\cite{a}'), 0)), ['ok: References: nothing to fix'], 'entries that nothing cites are not printed');
});

test('suggestions nobody decided about are named', () => {
  const r = checkSubmission({ mainFile: 'main.tex', compiler: 'pdflatex', status: 'success', entries: [], files: [], used: [], bbl: null, undecided: 2 });
  assert.match(r.arxiv[0].title, /^2 suggestions are not decided/);
});

test('a clean paper passes, and the accessibility list says where to add what', () => {
  const r = checkSubmission({
    mainFile: 'main.tex',
    compiler: 'pdflatex',
    status: 'success',
    entries: [],
    files: files({
      'main.tex': [
        '\\documentclass{article}',
        '\\usepackage{graphicx,hyperref}',
        '\\begin{document}',
        '\\section{One}',
        '\\subsubsection{Too deep}',
        '% \\includegraphics{commented}',
        '\\includegraphics[width=3cm]{plot}',
        '\\includegraphics[alt={Two curves that cross}, width=3cm]{plot2}',
        '\\end{document}',
      ].join('\n'),
      'plot.pdf': 'x',
      'plot2.pdf': 'x',
    }),
    used: ['main.tex', 'plot.pdf', 'plot2.pdf'],
    bbl: null,
  });
  assert.deepEqual(
    r.arxiv.filter((f) => f.level === 'problem'),
    [],
  );
  const alt = r.access.find((f) => /no description/.test(f.title))!;
  assert.deepEqual(alt.places, [{ file: 'main.tex', line: 7 }]);
  assert.match(titles(r.access).join('\n'), /tagged/i);
  assert.deepEqual(r.access.find((f) => /skips a level/.test(f.title))!.places, [{ file: 'main.tex', line: 5 }]);
});

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let id: string;
before(async () => {
  srv = await startServer();
  ada = await signedIn(srv.base);
  ({ id } = await ada.call('POST', '/api/projects', { name: 'My paper', template: 'article' }));
  await ada.call('PUT', `/api/projects/${id}/upload?path=notes/ideas.txt`, Buffer.from('private ideas'), true);
  const main = await (await ada.fetchRaw(`/api/projects/${id}/raw?path=main.tex`)).text();
  await ada.call('PUT', `/api/projects/${id}/upload?path=main.tex`, Buffer.from(main.replace('\\begin{document}', '% SECRET\n\\begin{document}')), true);
});
after(() => srv.stop());

test('the package holds what the paper needs, its bibliography, and no comments', async () => {
  const check = await ada.call('GET', `/api/projects/${id}/submission`);
  assert.equal(check.status, 'success');
  assert.ok(check.unused.includes('notes/ideas.txt'));
  const res = await ada.fetchRaw(`/api/projects/${id}/submission.zip`);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
  assert.deepEqual(Object.keys(zip).sort(), ['main.bbl', 'main.tex', 'references.bib']);
  assert.doesNotMatch(strFromU8(zip['main.tex']), /SECRET/);
  const all = unzipSync(new Uint8Array(await (await ada.fetchRaw(`/api/projects/${id}/submission.zip?comments=1&all=1`)).arrayBuffer()));
  assert.match(strFromU8(all['main.tex']), /SECRET/);
  assert.ok(all['notes/ideas.txt']);
});

test('two people who check at the same time get the same right answer', async () => {
  await ada.call('PUT', `/api/projects/${id}/upload?path=extra.txt`, String(Date.now()), true);
  const url = `/api/projects/${id}/submission`;
  const first = ada.call('GET', url);
  await new Promise((r) => setTimeout(r, 300));
  const [a, b] = await Promise.all([first, ada.call('GET', url)]);
  assert.equal(a.status, 'success');
  assert.deepEqual(a, b);
});

test('the anonymous copy is compiled, measured and there as a PDF', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Blind' })).id}`;
  const src = String.raw`\documentclass{article}\usepackage{hyperref}\hypersetup{pdfauthor={Ada Lovelace}}\author{Ada Lovelace}\title{T}
\begin{document}\maketitle
Text of the first page.\newpage Second page.\newpage
\section*{Acknowledgements}We thank Charles.
\end{document}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, src, true);
  const r = await ada.call('GET', `${p}/submission?blind=1`);
  assert.equal(r.measures.pages, 3);
  assert.equal(r.anonymous.status, 'success');
  assert.equal(r.anonymous.measures.pages, 2, 'the acknowledgements had a page of their own');
  assert.deepEqual(r.anonymous.names, []);
  const res = await ada.fetchRaw(`${p}/submission.pdf`);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.match(res.headers.get('content-disposition')!, /attachment.*anonymous\.pdf/);
  const pdf = Buffer.from(await res.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.doesNotMatch(pdf.toString('latin1'), /Lovelace/);
  assert.match((await ada.fetchRaw(`${p}/submission.pdf?view=1`)).headers.get('content-disposition')!, /^inline/);

  // A name in the title is not taken out, and the copy says that it shows.
  await ada.call('PUT', `${p}/upload?path=main.tex`, src.replace('\\title{T}', '\\title{The Engine of Ada Lovelace}'), true);
  const named = await ada.call('GET', `${p}/submission?blind=1`);
  const built = { status: 'success', entries: [], pages: 1, pdf: true, log: '', toc: '' };
  assert.deepEqual(anonymousReport(named, { ...built, texts: ['The Engine of Ada\nLovelace', 'Ada'] }).names, ['Ada Lovelace']);
  assert.deepEqual(anonymousReport(named, { ...built, texts: ['The Engine', 'Ada Lovelace'] }).names, []);
  // Someone who works on the paper may stand on the page without being in any author block that is known here.
  const page = { ...built, texts: ['The Engine. Charles Babbage, London, with Mary'] };
  assert.deepEqual(anonymousReport(named, page, ['Charles Babbage', 'Mary', 'Ada']).names, ['Charles Babbage']);

  await ada.call('PUT', `${p}/upload?path=main.tex`, src.replace('Second page', '\\undefinedthing \\input{nowhere}'), true);
  const broken = await ada.call('GET', `${p}/submission?blind=1`);
  assert.notEqual(broken.anonymous.status, 'success');
  assert.ok(broken.anonymous.error);
});

test('files in an old encoding and style files go into the package as they are', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Old', template: 'blank' })).id}`;
  const old = Buffer.from('\\documentclass{article}\\usepackage[latin1]{inputenc}\\usepackage{mine}\\begin{document}caf\xe9 % x\n\\end{document}\n', 'latin1');
  const sty = '{\\catcode`\\%=12 \\gdef\\mypct{%}}\n';
  await ada.call('PUT', `${p}/upload?path=main.tex`, old as unknown as string, true);
  await ada.call('PUT', `${p}/upload?path=mine.sty`, sty, true);
  const zip = unzipSync(new Uint8Array(await (await ada.fetchRaw(`${p}/submission.zip`)).arrayBuffer()));
  assert.deepEqual(Buffer.from(zip['main.tex']), old);
  assert.equal(Buffer.from(zip['mine.sty']).toString(), sty);
});

test('the list of references of an old paper is packed as the bytes TeX read, in the anonymous package too', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Old list', template: 'blank' })).id}`;
  const main =
    '\\documentclass{article}\\usepackage[latin1]{inputenc}\\author{Ada Lovelace}\\title{T}\\begin{document}\\maketitle Schr\xf6dinger \\cite{a}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}\n';
  await ada.call('PUT', `${p}/upload?path=main.tex`, Buffer.from(main, 'latin1'), true);
  const bib = '@article{a, title={M\xe9thodes}, author={Poincar\xe9, Henri}, year=1892, journal={J}, file={/home/ada/a.pdf}}\n';
  await ada.call('PUT', `${p}/upload?path=refs.bib`, Buffer.from(bib, 'latin1'), true);
  for (const blind of ['', '?blind=1']) {
    const zip = unzipSync(new Uint8Array(await (await ada.fetchRaw(`${p}/submission.zip${blind}`)).arrayBuffer()));
    assert.match(Buffer.from(zip['main.bbl']).toString('latin1'), /Poincar\xe9.*\s.*M\xe9thodes/, blind);
    const refs = Buffer.from(zip['refs.bib']).toString('latin1');
    assert.match(refs, /M\xe9thodes/);
    assert.equal(/home/.test(refs), !blind);
  }
});

test('pages, abstract, pictures and lines are measured in the finished PDF', async () => {
  const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: 'Measured' })).id}`;
  const src = String.raw`\documentclass{article}\usepackage{graphicx}\author{Ada Lovelace}\title{T}
\begin{document}\maketitle
\begin{abstract}One two three four $x$.\end{abstract}
\includegraphics[width=4in]{coarse}
\cite{a}\newpage More text on the second page.
\noindent\hbox{\vrule width 420pt height 2pt}
\bibliographystyle{plain}\bibliography{refs}\newpage Appendix.
\end{document}`;
  await ada.call('PUT', `${p}/upload?path=main.tex`, src, true);
  await ada.call('PUT', `${p}/upload?path=coarse.png`, png(200, 100), true);
  await ada.call('PUT', `${p}/upload?path=refs.bib`, '@article{a, title={Notes}, author={Lovelace, Ada}, year=1843, journal={J}}', true);
  const r = await ada.call('GET', `${p}/submission`);
  assert.equal(r.status, 'success');
  assert.equal(r.measures.pages, 3);
  assert.equal(r.measures.refs.page, 2);
  assert.equal(r.measures.abstract, 5);
  const layout = titles(r.layout).join('\n');
  assert.match(layout, /1 picture prints at less than 150 dpi/);
  assert.deepEqual(r.layout.find((f: Finding) => /dpi/.test(f.title)).names, ['coarse.png, 50 dpi']);
  assert.match(layout, /1 line runs into the margin/);
  assert.deepEqual(r.blind.names, ['Ada Lovelace']);
});

const SOURCES: Record<string, string> = {
  article: String.raw`\documentclass{article}\usepackage{graphicx}\usepackage[pdfauthor={Ada Lovelace}]{hyperref}
\title{Engines\thanks{Grant RS-18430-77}}\author{Ada Lovelace\\University of London \and Charles Babbage}
\begin{document}\maketitle Text. % Ada: check
\section*{Acknowledgements}We thank Charles Babbage's mother.
\bibliographystyle{plain}\bibliography{refs}\cite{a}\end{document}`,
  IEEEtran: String.raw`\documentclass[conference]{IEEEtran}
\title{Engines}\author{\IEEEauthorblockN{Ada Lovelace}\IEEEauthorblockA{University of London\\ada@london.ac.uk}\and\IEEEauthorblockN{Charles Babbage}\IEEEauthorblockA{Cambridge}}
\begin{document}\maketitle\begin{abstract}A\end{abstract}Text \cite{a}.
\section*{Acknowledgment}Thanks to Babbage.
\bibliographystyle{IEEEtran}\bibliography{refs}\end{document}`,
  'revtex4-2': String.raw`\documentclass[aps,prl,twocolumn]{revtex4-2}
\begin{document}\title{Engines}\author{Ada Lovelace}\email{ada@london.ac.uk}\affiliation{University of London}\author{Charles Babbage}\affiliation{Cambridge}
\begin{abstract}A\end{abstract}\maketitle Text \cite{a}.
\begin{acknowledgments}Thanks to Babbage.\end{acknowledgments}
\bibliography{refs}\end{document}`,
  elsarticle: String.raw`\documentclass{elsarticle}
\begin{document}\begin{frontmatter}\title{Engines}\author[1]{Ada Lovelace\corref{c}}\ead{ada@london.ac.uk}\author[2]{Charles Babbage}\cortext[c]{Ada}
\affiliation[1]{organization={University of London},city={London}}\affiliation[2]{organization={Cambridge}}
\begin{abstract}A\end{abstract}\end{frontmatter}Text \cite{a}.
\section*{Funding}Paid by Babbage.
\bibliographystyle{elsarticle-num}\bibliography{refs}\end{document}`,
  llncs: String.raw`\documentclass{llncs}
\begin{document}\title{Engines}\author{Ada Lovelace\inst{1} \and Charles Babbage\inst{2}}\authorrunning{A. Lovelace}\institute{University of London \email{ada@london.ac.uk} \and Cambridge}
\maketitle\begin{abstract}A\end{abstract}Text \cite{a}.
\subsubsection*{Acknowledgements.} Thanks to Babbage.
\bibliographystyle{splncs04}\bibliography{refs}\end{document}`,
  acmart: String.raw`\documentclass[sigconf,nonacm]{acmart}
\begin{document}\title{Engines}\author{Ada Lovelace}\email{ada@london.ac.uk}\affiliation{\institution{University of London}\country{UK}}
\author{Charles Babbage}\affiliation{\institution{Cambridge}\country{UK}}
\begin{abstract}
A
\end{abstract}
\maketitle Text \cite{a}.
\begin{acks}
Thanks to Babbage.
\end{acks}
\bibliographystyle{ACM-Reference-Format}\bibliography{refs}\end{document}`,
};
for (const [cls, source] of Object.entries(SOURCES))
  test(`the anonymous copy of a paper in ${cls} compiles and its PDF names nobody`, async () => {
    const p = `/api/projects/${(await ada.call('POST', '/api/projects', { name: `Lovelace ${cls}` })).id}`;
    await ada.call('PUT', `${p}/upload?path=main.tex`, source, true);
    await ada.call('PUT', `${p}/upload?path=refs.bib`, '@article{a, title={Notes}, author={Gauss, C. F.}, year=1801, journal={J}}', true);
    const report = await ada.call('GET', `${p}/submission`);
    assert.equal(report.status, 'success', JSON.stringify(report.arxiv[0]));
    assert.deepEqual(report.blind.names, ['Ada Lovelace', 'Charles Babbage']);
    assert.ok(report.blind.changes.length >= 2);
    const res = await ada.fetchRaw(`${p}/submission.zip?blind=1&all=1&comments=1`);
    assert.doesNotMatch(res.headers.get('content-disposition')!, /Lovelace/);
    const zip = new Uint8Array(await res.arrayBuffer());
    for (const [name, data] of Object.entries(unzipSync(zip))) assert.doesNotMatch(strFromU8(data), /Ada|Lovelace|Babbage|London|ada@/, name);
    const copy = `/api/projects/${(await ada.call('POST', '/api/projects/import-zip?name=copy', zip, true)).id}`;
    const built = await ada.call('POST', `${copy}/compile`, {});
    assert.equal(built.status, 'success', JSON.stringify(built.entries[0]));
    const file = path.join(srv.dataDir, `${cls}.pdf`);
    fs.writeFileSync(file, Buffer.from(await (await ada.fetchRaw(`${copy}/output.pdf`)).arrayBuffer()));
    const said = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }) + execFileSync('pdfinfo', [file], { encoding: 'utf8' });
    assert.match(said, /Anonymous authors/i);
    assert.doesNotMatch(said, /Ada|Lovelace|Babbage|London/);
  });

test('only people in the project get its report or its package', async () => {
  await ada.call('POST', '/api/admin/users', { username: 'eve', name: 'Eve', password: 'correct horse' });
  const eve = client(srv.base);
  await eve.call('POST', '/api/login', { username: 'eve', password: 'correct horse' });
  await assert.rejects(eve.call('GET', `/api/projects/${id}/submission`), /404/);
  assert.equal((await eve.fetchRaw(`/api/projects/${id}/submission.zip?blind=1`)).status, 404);
});
